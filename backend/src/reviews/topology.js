const yaml = require('js-yaml');
const { backstageRecord } = require('./backstage');
const { normalizeDataset } = require('../graph/normalization');
const { toComponentId } = require('../models/Component');
const { ComponentType } = require('../models/ComponentType');

const types = Object.keys(ComponentType);
const edgeKey = ({ source, target }) => JSON.stringify([source, target]);
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function requireInput(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { status: 400 });
}

function text(value, label, max = 120) {
  requireInput(typeof value === 'string' && value.trim().length > 0 &&
    value.trim().length <= max && !/[\u0000-\u001f\u007f]/.test(value), label + ' must contain 1–' + max + ' characters on one line.');
  return value.trim();
}

function ownership(value) {
  const result = {};
  for (const field of ['owner', 'repository', 'runbook', 'tests']) {
    if (!value?.[field]) continue;
    const entry = text(value[field], field, 500);
    if (['repository', 'runbook'].includes(field)) {
      requireInput(/^https?:\/\/[^\s]+$/i.test(entry), field + ' must be an HTTP or HTTPS URL.');
    }
    result[field] = entry;
  }
  return result;
}

function relationshipPolicy(value) {
  const requirement = value.requirement || 'required';
  requireInput(['required', 'optional', 'fallback'].includes(requirement), 'Choose required, optional, or fallback.');
  const fallbackGroup = requirement === 'fallback' ? text(value.fallbackGroup, 'Fallback group', 60) : undefined;
  return { requirement, fallbackGroup };
}

function validateGraph(graph) {
  requireInput(Buffer.byteLength(JSON.stringify(graph), 'utf8') <= 4 * 1024 * 1024,
    'A review supports a topology of up to 4 MiB including relationship data.');
  const ids = new Set();
  const names = new Set();
  for (const node of graph.nodes) {
    const nameKey = toComponentId(text(node.name, 'Component name'));
    requireInput(nameKey && slug.test(node.id) && node.id.length <= 120 && !ids.has(node.id) &&
      !names.has(nameKey) && types.includes(node.type), 'Invalid or duplicate component ' + node.name + '.');
    ids.add(node.id);
    names.add(nameKey);
  }
  requireInput(graph.nodes.every(node => !ids.has(toComponentId(node.name)) || node.id === toComponentId(node.name)),
    'A component name conflicts with another component ID.');
  const keys = new Set();
  for (const edge of graph.edges) {
    const key = edgeKey(edge);
    requireInput(ids.has(edge.source) && ids.has(edge.target) && !keys.has(key), 'Invalid or duplicate relationship.');
    keys.add(key);
  }
  return graph;
}

// Each document can hold one service record or an array of service records.
function importManifests(files) {
  requireInput(Array.isArray(files) && files.length > 0 && files.length <= 250, 'Choose 1–250 YAML files.');
  const records = [];
  const ids = new Set();
  for (const file of files) {
    const filename = text(file?.name, 'Filename', 250);
    requireInput(/\.ya?ml$/i.test(filename) && typeof file.content === 'string', 'Expected YAML for ' + filename + '.');
    let documents;
    try {
      documents = yaml.loadAll(file.content, { schema: yaml.JSON_SCHEMA });
    } catch (error) {
      throw Object.assign(new Error('Invalid YAML in ' + filename + ': ' + error.reason), { status: 400 });
    }
    for (let doc of documents.flat()) {
      requireInput(doc && typeof doc === 'object' && !Array.isArray(doc), 'Expected a component record in ' + filename + '.');
      if (typeof doc.apiVersion === 'string' && doc.apiVersion.startsWith('backstage.io/')) {
        requireInput(typeof doc.kind === 'string' && doc.metadata, 'Backstage entities require kind and metadata.');
        doc = backstageRecord(doc, filename, requireInput, text);
        // An implemented API depends on the component that serves it.
        doc.consumers.push(...doc.provided);
      }
      const serviceName = text(doc.service ?? doc.name ?? doc.component, 'Component name in ' + filename);
      const id = toComponentId(serviceName);
      requireInput(id && !ids.has(id), 'Duplicate or invalid component ' + serviceName + ' in ' + filename + '.');
      ids.add(id);
      const relations = {};
      for (const field of ['dependencies', 'consumers']) {
        const list = doc[field] ?? [];
        requireInput(Array.isArray(list) && list.length <= 1000, field + ' must be an array of component names.');
        relations[field] = list.map(name => text(name, field));
      }
      const aliases = new Map([['API', 'SERVICE'], ['APP', 'APPLICATION'], ['DB', 'DATABASE'], ['GATEWAY', 'EXTERNAL']]);
      const suppliedType = doc.type == null ? undefined : text(doc.type, 'Component type').toUpperCase();
      const type = aliases.get(suppliedType) || suppliedType;
      requireInput(!type || types.includes(type), 'Unknown type for ' + serviceName + '.');
      records.push({ serviceName, type, ...relations, filename, ownership: ownership(doc) });
    }
  }
  requireInput(records.length > 0, 'The manifest set is empty.');
  const normalized = normalizeDataset(records);
  return validateGraph({ nodes: normalized.components.map(component => component.toJSON()), edges: normalized.edges });
}

function editDraft(graph, edit) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  let edges = graph.edges;
  const component = nodes.get(edit?.id);
  switch (edit?.operation) {
    case 'addComponent':
    case 'editComponent': {
      const name = text(edit.name, 'Component name');
      const id = edit.operation === 'editComponent' ? edit.id : toComponentId(name);
      requireInput(edit.operation === 'editComponent' ? component : !nodes.has(id), 'The component no longer matches this draft.');
      nodes.set(id, { ...component, id, name, type: edit.type,
        metadata: { ...component?.metadata, ownership: ownership(edit) }, sourceFile: component ? component.sourceFile : 'user-created' });
      break;
    }
    case 'removeComponent':
      requireInput(component, 'Choose a component to remove.');
      nodes.delete(component.id);
      edges = edges.filter(edge => edge.source !== component.id && edge.target !== component.id);
      break;
    case 'addRelationship':
    case 'removeRelationship':
    case 'editRelationship': {
      const { source, target } = edit;
      requireInput(nodes.has(source) && nodes.has(target), 'Choose a provider and consumer.');
      const match = edges.find(edge => edge.source === source && edge.target === target);
      if (edit.operation === 'addRelationship') {
        requireInput(source !== target && !match, 'Choose two different components without an existing relationship in this direction.');
        edges = [...edges, { id: edgeKey(edit), source, target, declaredIn: ['What-if draft'], ...relationshipPolicy(edit) }];
      } else {
        requireInput(match, 'That relationship is already absent.');
        edges = edit.operation === 'editRelationship'
          ? edges.map(edge => edge === match ? { ...edge, ...relationshipPolicy(edit) } : edge)
          : edges.filter(edge => edge !== match);
      }
      break;
    }
    default:
      requireInput(false, 'Choose a draft operation.');
  }
  return validateGraph({ nodes: [...nodes.values()], edges });
}

module.exports = { edgeKey, requireInput, text, types, importManifests, editDraft, validateGraph, relationshipPolicy };
