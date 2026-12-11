const { createHash } = require('node:crypto');
const yaml = require('js-yaml');
const { toComponentId } = require('../models/Component');
const { edgeKey, requireInput, text, validateGraph } = require('./topology');

const workloadKinds = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'Pod', 'ReplicaSet']);
const supported = new Set([...workloadKinds, 'Service', 'Ingress', 'ConfigMap', 'Secret', 'PersistentVolumeClaim']);
const values = list => Array.isArray(list) ? list : [];
const key = (kind, namespace, name) => kind + ':' + namespace + '/' + name;
const empty = value => !value || !Object.keys(value).length;

function manifests(files) {
  requireInput(Array.isArray(files) && files.length > 0 && files.length <= 100, 'Choose 1–100 rendered Kubernetes YAML files.');
  const resources = new Map();
  const skippedKinds = new Set();
  let visited = 0;
  const expand = (doc, filename, depth = 0) => {
    if (!doc) return;
    requireInput(++visited <= 5000, 'Too many Kubernetes manifest entries.');
    requireInput(typeof doc === 'object' && depth < 12, 'Invalid Kubernetes document in ' + filename + '.');
    if (Array.isArray(doc) || doc.kind === 'List') {
      for (const item of values(doc.items || doc)) expand(item, filename, depth + 1);
      return;
    }
    if (!supported.has(doc.kind)) {
      skippedKinds.add(String(doc.kind || 'Missing kind').slice(0, 60));
      return;
    }
    const name = text(doc.metadata?.name, 'Kubernetes name', 253);
    const namespace = text(doc.metadata?.namespace || 'default', 'Kubernetes namespace', 63);
    const id = key(doc.kind, namespace, name);
    requireInput(!resources.has(id), 'Duplicate Kubernetes resource ' + id + '.');
    requireInput(resources.size < 1000, 'Import up to 1,000 Kubernetes resources.');
    resources.set(id, { doc, kind: doc.kind, namespace, name, filename });
  };
  for (const file of files) {
    const filename = text(file?.name, 'Manifest filename', 250);
    requireInput(typeof file.content === 'string', 'Expected YAML content for ' + filename + '.');
    let docs;
    try { docs = yaml.loadAll(file.content, { schema: yaml.JSON_SCHEMA }); }
    catch (err) { throw Object.assign(new Error('Invalid YAML in ' + filename + ' · ' + err.reason), { status: 400 }); }
    for (const doc of docs) expand(doc, filename);
  }
  requireInput(resources.size > 0, 'No supported Kubernetes resources found. Import rendered Service or workload YAML.');
  return { resources, skippedKinds };
}

function importKubernetes(files) {
  const { resources, skippedKinds } = manifests(files);
  const nodes = new Map();
  const edges = new Map();
  let unmatchedServices = 0;
  const displayIds = new Set();
  const materialize = (kind, namespace, name) => {
    const identity = key(kind, namespace, name);
    if (nodes.has(identity)) return nodes.get(identity);
    const resource = resources.get(identity);
    const slug = toComponentId(identity);
    const suffix = createHash('sha256').update(identity).digest('hex').slice(0, 12);
    const label = kind + ' ' + namespace + '/' + name;
    const ambiguous = label.length > 120 || displayIds.has(toComponentId(label));
    const display = ambiguous ? label.slice(0, 103) + ' · ' + suffix : label;
    displayIds.add(toComponentId(display));
    const namedOwner = resource?.doc.metadata?.annotations?.['dependency-intelligence.io/owner'];
    const ownership = typeof namedOwner === 'string' && namedOwner.trim()
      ? { owner: text(namedOwner, 'Kubernetes owner') } : undefined;
    const node = {
      id: slug.slice(0, 100) + '-' + suffix, name: display,
      type: kind === 'Ingress' ? 'APPLICATION' : kind === 'PersistentVolumeClaim' ? 'DATABASE' :
        resource?.doc.spec?.type === 'ExternalName' ? 'EXTERNAL' : 'SERVICE',
      sourceFile: resource?.filename || null,
      metadata: { ...(ownership ? { ownership } : {}), kubernetes: { kind, namespace, name, inferred: !resource } }
    };
    nodes.set(identity, node);
    return node;
  };

  function connect(provider, consumer, sourceFile, relationshipKind, optional = false) {
    const edge = { source: provider.id, target: consumer.id, declaredIn: [sourceFile], relationshipKind,
      requirement: optional ? 'optional' : 'required' };
    const id = edgeKey(edge);
    const old = edges.get(id);
    if (!old || old.requirement === 'optional') edges.set(id, { ...edge, id });
  }

  const workloads = [...resources.values()].filter(item => workloadKinds.has(item.kind));
  const podTemplate = ({ doc, kind }) => kind === 'Pod' ? doc : kind === 'CronJob' ? doc.spec?.jobTemplate?.spec?.template : doc.spec?.template;
  const addResourceRef = (kind, ref, consumer, item, optional) => {
    if (typeof ref === 'string' && ref) connect(materialize(kind, item.namespace, ref), consumer, item.filename, 'Kubernetes resource reference', optional);
  };

  for (const item of resources.values()) {
    const { kind, namespace, name, filename, doc } = item;
    const node = materialize(kind, namespace, name);
    if (kind === 'Service' && !empty(doc.spec?.selector)) {
      const selectors = Object.entries(doc.spec.selector);
      const matches = workloads.filter(workload => workload.namespace === namespace && selectors.every(
        ([label, value]) => podTemplate(workload)?.metadata?.labels?.[label] === value
      ));
      const matched = new Set(matches.map(workload => key(workload.kind, namespace, workload.name)));
      const backedBy = matches.filter(workload => {
        const visited = new Set();
        let current = workload;
        while (current && !visited.has(current)) {
          visited.add(current);
          const controller = values(current.doc.metadata?.ownerReferences).find(owner => owner?.controller === true);
          if (!controller) return true;
          const reference = key(controller.kind, namespace, controller.name);
          if (matched.has(reference)) return false;
          current = resources.get(reference);
        }
        return true;
      });
      if (!backedBy.length) unmatchedServices++;
      for (const workload of backedBy) {
        const provider = materialize(workload.kind, namespace, workload.name);
        connect(provider, node, filename, 'Kubernetes Service selector');
        // Several workload controllers can match one service. Their modeled
        // endpoints form one pool, so losing any single controller can be tolerated.
        if (backedBy.length > 1) Object.assign(edges.get(edgeKey({ source: provider.id, target: node.id })),
          { requirement: 'fallback', fallbackGroup: 'service-endpoints' });
      }
    }
    if (kind === 'Ingress') {
      const backends = [doc.spec?.defaultBackend, ...values(doc.spec?.rules).flatMap(rule =>
        values(rule?.http?.paths).map(path => path?.backend))];
      for (const backend of backends) {
        const service = backend?.service?.name || backend?.serviceName;
        if (service) connect(materialize('Service', namespace, service), node, filename, 'Kubernetes Ingress backend');
      }
    }
    if (workloadKinds.has(kind)) {
      const pod = podTemplate(item)?.spec;
      for (const volume of values(pod?.volumes)) {
        addResourceRef('ConfigMap', volume?.configMap?.name, node, item, volume?.configMap?.optional === true);
        addResourceRef('Secret', volume?.secret?.secretName, node, item, volume?.secret?.optional === true);
        addResourceRef('PersistentVolumeClaim', volume?.persistentVolumeClaim?.claimName, node, item);
      }
      for (const container of [...values(pod?.containers), ...values(pod?.initContainers)]) {
        for (const env of values(container?.envFrom)) {
          addResourceRef('ConfigMap', env?.configMapRef?.name, node, item, env?.configMapRef?.optional === true);
          addResourceRef('Secret', env?.secretRef?.name, node, item, env?.secretRef?.optional === true);
        }
        for (const env of values(container?.env)) {
          addResourceRef('ConfigMap', env?.valueFrom?.configMapKeyRef?.name, node, item, env?.valueFrom?.configMapKeyRef?.optional === true);
          addResourceRef('Secret', env?.valueFrom?.secretKeyRef?.name, node, item, env?.valueFrom?.secretKeyRef?.optional === true);
        }
      }
    }
    const annotation = doc.metadata?.annotations?.['dependency-intelligence.io/depends-on'];
    if (typeof annotation === 'string') {
      for (const reference of annotation.split(',').map(value => value.trim()).filter(Boolean)) {
        requireInput(/^[a-z0-9][a-z0-9.-]*(?:\/[a-z0-9][a-z0-9.-]*)?$/.test(reference), 'Invalid Kubernetes dependency reference ' + reference + '.');
        const [targetNamespace, service] = reference.includes('/') ? reference.split('/') : [namespace, reference];
        const provider = materialize('Service', targetNamespace, service);
        requireInput(provider.id !== node.id, 'A service cannot depend on itself.');
        connect(provider, node, filename, 'Kubernetes dependency annotation');
      }
    }
  }
  const graph = validateGraph({ nodes: [...nodes.values()], edges: [...edges.values()] });
  return { graph, summary: { manifests: resources.size, unmatchedServices,
    inferred: graph.nodes.filter(node => node.metadata.kubernetes.inferred).length, skippedKinds: [...skippedKinds] } };
}

module.exports = { importKubernetes };
