const { edgeKey, requireInput, text, validateGraph } = require('./topology');
const { toComponentId } = require('../models/Component');

const kinds = new Map([
  ['2', 'SERVER'], ['3', 'CLIENT'], ['4', 'PRODUCER'], ['5', 'CONSUMER'],
  ['SPAN_KIND_SERVER', 'SERVER'], ['SPAN_KIND_CLIENT', 'CLIENT'],
  ['SPAN_KIND_PRODUCER', 'PRODUCER'], ['SPAN_KIND_CONSUMER', 'CONSUMER']
]);
const methods = new Set(['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH', 'TRACE', 'CONNECT']);
const strings = attributes => new Map((Array.isArray(attributes) ? attributes : [])
  .filter(attribute => typeof attribute?.key === 'string' && typeof attribute.value?.stringValue === 'string')
  .map(attribute => [attribute.key, attribute.value.stringValue]));
const sequence = value => Array.isArray(value) ? value : [];
const nanos = value => typeof value === 'string' && /^\d{1,19}$/.test(value) ? BigInt(value) : null;

function utcTime(value) {
  const instant = nanos(value);
  if (!instant) return null;
  return new Date(Number(instant / 1000000n)).toISOString();
}

function wireId(value, length) {
  if (typeof value !== 'string' || value.length !== length || !/^[\da-f]+$/i.test(value) || /^0+$/.test(value)) return null;
  return value.toLowerCase();
}

function readTraces(files) {
  requireInput(Array.isArray(files) && files.length > 0 && files.length <= 20, 'Choose 1–20 OTLP JSON trace files.');
  const spans = new Map();
  const skipped = { noServiceOrId: 0, duplicates: 0, unmatched: 0, sameService: 0 };
  let received = 0;
  for (const file of files) {
    const filename = text(file?.name, 'Trace filename', 250);
    requireInput(typeof file.content === 'string', 'Choose a JSON trace export.');
    let data;
    try { data = JSON.parse(file.content); } catch {
      requireInput(false, 'Invalid trace JSON in ' + filename + '.');
    }
    requireInput(Array.isArray(data?.resourceSpans), filename + ' must contain an OTLP resourceSpans array.');
    for (const resource of data.resourceSpans) {
      const attrs = strings(resource?.resource?.attributes);
      const service = attrs.get('service.name')?.trim();
      const namespace = attrs.get('service.namespace')?.trim();
      const name = namespace ? namespace + '/' + service : service;
      for (const scope of sequence(resource?.scopeSpans)) {
        for (const entry of sequence(scope?.spans)) {
          requireInput(++received <= 50000, 'An import supports up to 50,000 spans.');
          const traceId = wireId(entry?.traceId, 32);
          const spanId = wireId(entry?.spanId, 16);
          const kind = kinds.get(String(entry?.kind));
          if (!service || !name || !toComponentId(name) || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name) || !traceId || !spanId) {
            skipped.noServiceOrId++;
            continue;
          }
          if (!kind) continue;
          const key = traceId + spanId;
          if (spans.has(key)) { skipped.duplicates++; continue; }
          const attributes = strings(entry.attributes);
          const method = attributes.get('http.request.method') || attributes.get('http.method');
          const route = attributes.get('http.route');
          const parentId = wireId(entry.parentSpanId, 16);
          const start = nanos(entry.startTimeUnixNano);
          const end = nanos(entry.endTimeUnixNano);
          spans.set(key, {
            parent: parentId && traceId + parentId, name, kind,
            endpoint: methods.has(method) && route?.startsWith('/') && route.length <= 256 && !/[?#\s]/.test(route) ? { method, path: route } : null,
            time: utcTime(entry.endTimeUnixNano) || utcTime(entry.startTimeUnixNano),
            durationMs: start && end && end >= start ? Number(end - start) / 1e6 : null,
            error: entry.status?.code === 2 || entry.status?.code === 'STATUS_CODE_ERROR'
          });
        }
      }
    }
  }
  return { spans, received, skipped };
}

function componentResolver(nodes) {
  const names = new Map(nodes.map(node => [node.name.toLowerCase(), node.id]));
  const aliases = new Map(nodes.map(node => [toComponentId(node.name), node]));
  const ids = new Set(nodes.map(node => node.id));
  return name => {
    const key = toComponentId(name);
    if (names.has(name.toLowerCase())) return names.get(name.toLowerCase());
    // Reuse conventional hyphenated IDs or a namespaced ID from the same service.
    const existing = aliases.get(key);
    const simple = !name.includes('/') && existing && !existing.name.includes('/');
    if (simple && name.toLowerCase().replace(/[-_ ]+/g, '-') === existing.name.toLowerCase().replace(/[-_ ]+/g, '-')) return existing.id;
    requireInput(!ids.has(key) && !aliases.has(key),
      'Telemetry service "' + name + '" conflicts with a topology identity. Use an unambiguous service name or namespace.');
    ids.add(key);
    aliases.set(key, { id: key, name });
    names.set(name.toLowerCase(), key);
    nodes.push({ id: key, name, type: 'SERVICE', sourceFile: null, metadata: { observedService: true } });
    return key;
  };
}

function importTelemetry(files, baseline) {
  const { spans, received, skipped } = readTraces(files);
  const nodes = [...baseline.nodes];
  const resolveService = componentResolver(nodes);
  const edges = new Map(baseline.edges.map(edge => [edgeKey(edge), edge]));
  const observations = new Map();
  for (const span of spans.values()) {
    if (span.kind !== 'SERVER' && span.kind !== 'CONSUMER') continue;
    const parent = spans.get(span.parent);
    if (!parent || parent.kind !== (span.kind === 'SERVER' ? 'CLIENT' : 'PRODUCER')) {
      skipped.unmatched++;
      continue;
    }
    if (parent.name.toLowerCase() === span.name.toLowerCase()) { skipped.sameService++; continue; }
    // A consumer calls its provider, but the topology points from provider to consumer.
    const source = resolveService(span.kind === 'SERVER' ? span.name : parent.name);
    const target = resolveService(span.kind === 'SERVER' ? parent.name : span.name);
    if (source === target) { skipped.sameService++; continue; }
    const key = edgeKey({ source, target });
    let sample = observations.get(key);
    if (!sample) {
      sample = { source, target, count: 0, errors: 0, durationMs: 0, timed: 0,
        firstSeen: null, lastSeen: null, endpoints: new Map(), omittedEndpoints: 0 };
      observations.set(key, sample);
    }
    sample.count++;
    sample.errors += Number(span.error || parent.error);
    if (span.kind === 'SERVER' && span.durationMs !== null) { sample.durationMs += span.durationMs; sample.timed++; }
    if (span.time) {
      if (!sample.firstSeen || span.time < sample.firstSeen) sample.firstSeen = span.time;
      if (!sample.lastSeen || span.time > sample.lastSeen) sample.lastSeen = span.time;
    }
    if (span.kind === 'SERVER' && span.endpoint) {
      const endpoint = JSON.stringify(span.endpoint);
      const seen = sample.endpoints.get(endpoint);
      if (seen) seen.count++;
      else if (sample.endpoints.size < 100) sample.endpoints.set(endpoint, { ...span.endpoint, count: 1 });
      else sample.omittedEndpoints++;
    }
  }
  requireInput(observations.size > 0, 'No cross-service span pairs matched. Include both sides of a distributed trace with service.name.');
  let observedOnly = 0;
  let corroborated = 0;
  for (const [key, sample] of observations) {
    const { source, target, count, errors, durationMs, timed, firstSeen, lastSeen, endpoints, omittedEndpoints } = sample;
    const previous = edges.get(key);
    const observed = {
      count, errors, firstSeen, lastSeen, averageServerMs: timed ? Math.round(durationMs / timed * 100) / 100 : null,
      endpoints: [...endpoints.values()].sort((a, b) => b.count - a.count), omittedEndpoints
    };
    const observationOnly = !previous || previous.observedOnly === true;
    if (observationOnly) observedOnly++;
    else corroborated++;
    edges.set(key, { ...(previous || { id: key, source, target, declaredIn: [], origins: [] }), observed, observedOnly: observationOnly });
  }
  return {
    sample: [...observations.keys()].map(key => edges.get(key)),
    graph: validateGraph({ nodes, edges: [...edges.values()] }),
    summary: { received, skipped, newComponents: nodes.length - baseline.nodes.length, observedOnly, corroborated,
      declaredWithoutMatch: baseline.edges.filter(edge => !edge.observedOnly && !observations.has(edgeKey(edge))).length }
  };
}

function annotateConsumers(report, graph, providerId) {
  const provider = graph.nodes.find(node => node.id === providerId);
  requireInput(provider, 'Choose a provider in the comparison topology.');
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const edges = graph.edges.filter(edge => edge.source === provider.id);
  const candidates = edges.filter(edge => !edge.observedOnly).map(edge => ({ id: edge.target, name: nodes.get(edge.target).name,
    owner: nodes.get(edge.target).metadata?.ownership?.owner }));
  const operations = new Map();
  for (const finding of report.findings) {
    const key = finding.method + ' ' + finding.path;
    if (operations.has(key)) continue;
    const observed = edges.flatMap(edge => {
      const endpoint = edge.observed?.endpoints.find(item => item.path === finding.path && item.method === finding.method);
      return endpoint ? [{ id: edge.target, name: nodes.get(edge.target).name, count: endpoint.count, lastSeen: edge.observed.lastSeen }] : [];
    });
    operations.set(key, { method: finding.method, path: finding.path, observed });
  }
  return { provider: { id: provider.id, name: provider.name }, candidates, operations: [...operations.values()] };
}

module.exports = { importTelemetry, annotateConsumers };
