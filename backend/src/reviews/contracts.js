const yaml = require('js-yaml');
const { requireInput, text } = require('./topology');

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const success = status => /^2(?:\d\d|XX)$/i.test(status);

function parseContract(file) {
  const name = text(file?.name, 'Contract filename', 250);
  requireInput(typeof file.content === 'string', 'Choose an OpenAPI YAML or JSON file.');
  let document;
  try {
    document = yaml.load(file.content, { schema: yaml.JSON_SCHEMA });
  } catch (error) {
    throw Object.assign(new Error('Could not parse ' + name + ' · ' + (error.reason || error.message)), { status: 400 });
  }
  requireInput(object(document) && /^3\.[01]\.\d+(?:[-+].*)?$/.test(document.openapi) && object(document.paths),
    name + ' must be an OpenAPI 3.0 or 3.1 document with paths.');
  return {
    name, document,
    version: String(document.info?.version ?? 'unspecified').slice(0, 120)
  };
}

function resolver(document, warnings, label) {
  return (value, location) => {
    const encountered = new Set();
    while (object(value) && typeof value.$ref === 'string') {
      const ref = value.$ref;
      if (Object.keys(value).some(key => !['$ref', 'description', 'summary'].includes(key))) {
        warnings.add(label + ' · Reference sibling constraints need manual review at ' + location);
      }
      if (!ref.startsWith('#/') || encountered.has(ref)) {
        warnings.add(label + ' · Unsupported or circular reference at ' + location);
        return undefined;
      }
      encountered.add(ref);
      try {
        value = decodeURIComponent(ref.slice(2)).split('/').reduce((part, key) => {
          const property = key.replace(/~1/g, '/').replace(/~0/g, '~');
          return part && Object.hasOwn(part, property) ? part[property] : undefined;
        }, document);
      } catch {
        value = undefined;
      }
      if (value === undefined) warnings.add(label + ' · Unresolved reference at ' + location);
    }
    return value;
  };
}

function operations(contract, resolve) {
  const result = new Map();
  for (const [path, raw] of Object.entries(contract.document.paths)) {
    if (!path.startsWith('/')) continue;
    const item = resolve(raw, path);
    for (const method of methods) {
      if (object(item?.[method])) {
        const key = method.toUpperCase() + ' ' + path;
        result.set(key, { method: method.toUpperCase(), path, item, operation: item[method] });
      }
    }
  }
  requireInput(result.size <= 1000, 'Compare contracts with up to 1,000 operations each.');
  return result;
}

const values = value => Array.isArray(value) ? value : [];
const properties = value => object(value) ? Object.entries(value) : [];
const scalarValue = value => value === null || ['number', 'string', 'boolean'].includes(typeof value);
function typeSet(schema) {
  const types = values(Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []);
  return new Set(schema.nullable === true && types.length ? [...types, 'null'] : types);
}

function checkSchema(beforeRaw, afterRaw, path, output, direction, state, depth = 0) {
  if (++state.visits > 15000 || depth > 64) {
    state.warnings.add('Schema analysis limit reached. Review deeply nested or repeated schemas manually.');
    return;
  }
  const before = state.before(beforeRaw, path);
  const after = state.after(afterRaw, path);
  if (!object(before) || !object(after)) {
    if (before !== after) state.warnings.add('Schema coverage changed at ' + path);
    return;
  }
  if (state.stack.some(pair => pair[0] === before && pair[1] === after)) return;
  if (['allOf', 'anyOf', 'oneOf', 'not', 'if', 'patternProperties', 'dependentSchemas', 'prefixItems', 'pattern', 'unevaluatedProperties', 'multipleOf', 'const', 'additionalProperties', 'exclusiveMinimum', 'exclusiveMaximum', 'uniqueItems']
    .some(keyword => before[keyword] !== undefined || after[keyword] !== undefined)) {
    state.warnings.add('Schema constraints need manual review at ' + path);
  }

  // Requests must still accept old inputs. Responses must remain within old promises.
  const request = direction === 'request';
  const [accepted, produced] = request ? [after, before] : [before, after];
  const allowed = typeSet(accepted);
  const offered = typeSet(produced);
  if (allowed.size && (!offered.size || [...offered].some(type =>
    !allowed.has(type) && !(type === 'integer' && allowed.has('number'))))) {
    output('breaking', 'Schema type became incompatible', path);
  }
  if (produced.format !== accepted.format && (produced.format || accepted.format)) {
    output('review', 'Schema format changed', path);
  }
  if (Array.isArray(accepted.enum)) {
    if (!accepted.enum.every(scalarValue) || (Array.isArray(produced.enum) && !produced.enum.every(scalarValue))) {
      state.warnings.add('Structured enum values need manual review at ' + path);
    } else if (!Array.isArray(produced.enum) || produced.enum.some(value => !accepted.enum.includes(value))) {
      output('breaking', 'Allowed values became incompatible', path);
    }
  }
  for (const [minimum, maximum] of [['minimum', 'maximum'], ['minLength', 'maxLength'], ['minItems', 'maxItems'], ['minProperties', 'maxProperties']]) {
    if ((typeof accepted[minimum] === 'number' && (produced[minimum] ?? -Infinity) < accepted[minimum]) ||
        (typeof accepted[maximum] === 'number' && (produced[maximum] ?? Infinity) > accepted[maximum])) {
      output('breaking', 'Schema bounds became incompatible', path + ' (' + minimum + '/' + maximum + ')');
    }
  }
  const visible = (schema, resolve) => new Map(properties(schema.properties).filter(([name, field]) => {
    const definition = resolve(field, path + '.' + name);
    return request ? !definition?.readOnly : !definition?.writeOnly;
  }));
  const oldFields = visible(before, state.before);
  const newFields = visible(after, state.after);
  const currentRequired = new Set(values(after.required));
  if (request) {
    const previousRequired = new Set(values(before.required));
    for (const field of currentRequired) {
      if (!previousRequired.has(field) && (newFields.has(field) || !Object.hasOwn(after.properties || {}, field))) {
        output('breaking', 'Request field became required', path + '.' + field);
      }
    }
  } else {
    for (const field of oldFields.keys()) {
      if (!newFields.has(field)) output('breaking', 'Response field removed', path + '.' + field);
    }
    for (const field of values(before.required)) {
      if (newFields.has(field) && !currentRequired.has(field)) output('breaking', 'Response field no longer guaranteed', path + '.' + field);
    }
  }

  state.stack.push([before, after]);
  for (const [name, schema] of oldFields) {
    if (newFields.has(name)) checkSchema(schema, newFields.get(name), path + '.' + name, output, direction, state, depth + 1);
  }
  if (before.items !== undefined || after.items !== undefined) {
    checkSchema(before.items, after.items, path + '[]', output, direction, state, depth + 1);
  }
  state.stack.pop();
}

function parameters(entry, resolve, key) {
  const map = new Map();
  for (const raw of [...values(entry.item.parameters), ...values(entry.operation.parameters)]) {
    const param = resolve(raw, key + ' parameters');
    if (param?.name && param.in) {
      const name = param.in === 'header' ? param.name.toLowerCase() : param.name;
      map.set(param.in + ' ' + name, param);
    }
  }
  return map;
}

function compareMedia(before, after, location, output, direction, state) {
  const oldMedia = new Map(properties(before));
  const newMedia = new Map(properties(after));
  for (const [name, media] of oldMedia) {
    const label = location + ' ' + name;
    if (!newMedia.has(name)) {
      const generalized = name.split('/')[0] + '/*';
      output(newMedia.has(generalized) || newMedia.has('*/*') ? 'review' : 'breaking', 'Media type removed', label);
    }
    else checkSchema(media?.schema, newMedia.get(name)?.schema, label, output, direction, state);
  }
}

function compareContracts(baseFile, proposedFile) {
  const base = parseContract(baseFile);
  const proposed = parseContract(proposedFile);
  const warnings = new Set();
  const state = {
    warnings, visits: 0, stack: [],
    before: resolver(base.document, warnings, 'Baseline'),
    after: resolver(proposed.document, warnings, 'Proposed')
  };
  const before = operations(base, state.before);
  const after = operations(proposed, state.after);
  const findings = [];
  let omitted = 0;
  let breakingCount = 0;
  for (const [key, older] of before) {
    const newer = after.get(key);
    const output = (severity, message, location = key) => {
      if (severity === 'breaking') breakingCount++;
      if (findings.length >= 2000) { omitted++; return; }
      findings.push({ severity, message, location, method: older.method, path: older.path });
    };
    if (!newer) {
      // A document can describe the endpoint through a reference we could not resolve.
      if (Object.hasOwn(proposed.document.paths, older.path) &&
          !state.after(proposed.document.paths[older.path], older.path)) continue;
      output('breaking', 'Operation removed');
      continue;
    }
    const oldParams = parameters(older, state.before, key);
    const newParams = parameters(newer, state.after, key);
    for (const [name, param] of newParams) {
      const previous = oldParams.get(name);
      if (param.required && !previous?.required) output('breaking', 'Parameter became required', name);
      if (previous) {
        checkSchema(previous.schema, param.schema, name, output, 'request', state);
        compareMedia(previous.content, param.content, name, output, 'request', state);
      }
    }
    for (const [name] of oldParams) {
      if (!newParams.has(name)) output('review', 'Parameter removed', name);
    }
    const oldBody = state.before(older.operation.requestBody, key + ' request body');
    const newBody = state.after(newer.operation.requestBody, key + ' request body');
    if (newBody?.required && !oldBody?.required) output('breaking', 'Request body became required');
    if (newBody || !newer.operation.requestBody) compareMedia(oldBody?.content, newBody?.content, 'Request body', output, 'request', state);
    const newResponses = newer.operation.responses || {};
    for (const [status, raw] of properties(older.operation.responses).filter(([code]) => success(code))) {
      const response = newResponses[status] ?? (/^2\d\d$/.test(status) ? newResponses['2XX'] : undefined);
      if (!response) {
        output(Object.hasOwn(newResponses, 'default') ? 'review' : 'breaking', 'Success response removed', status);
        continue;
      }
      const oldResponse = state.before(raw, key + ' ' + status);
      const newResponse = state.after(response, key + ' ' + status);
      if (oldResponse && newResponse) compareMedia(oldResponse.content, newResponse.content, 'Response ' + status, output, 'response', state);
    }
    const oldSecurity = older.operation.security ?? base.document.security ?? [];
    const newSecurity = newer.operation.security ?? proposed.document.security ?? [];
    if (JSON.stringify(oldSecurity) !== JSON.stringify(newSecurity)) output('review', 'Security requirements changed');
    if (newer.operation.deprecated && !older.operation.deprecated) output('notice', 'Operation deprecated');
  }
  for (const [key, { method, path }] of after) {
    if (!before.has(key)) {
      if (findings.length >= 2000) omitted++;
      else findings.push({ severity: 'notice', message: 'Operation added', location: key, method, path });
    }
  }
  return {
    baseline: { name: base.name, version: base.version, operations: before.size },
    proposed: { name: proposed.name, version: proposed.version, operations: after.size },
    findings, omitted, breakingCount,
    warnings: [...warnings].slice(0, 50), omittedWarnings: Math.max(0, warnings.size - 50)
  };
}

module.exports = { compareContracts };
