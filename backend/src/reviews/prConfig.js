const configuration = '.github/dependency-review.json';
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function isPath(value, extension) {
  return typeof value === 'string' && value.length <= 250 && extension.test(value) &&
    !/[\u0000-\u001f\u007f:\\]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..');
}

function parseReviewConfig(content) {
  if (content == null) return { contracts: new Map(), traces: [] };
  let data;
  try {
    data = JSON.parse(content);
  } catch {
    throw new Error(configuration + ' must contain valid JSON.');
  }
  if (!object(data) || Object.keys(data).some(key => !['contracts', 'traces'].includes(key))) {
    throw new Error(configuration + ' accepts contracts and traces.');
  }
  const { contracts = {}, traces = [] } = data;
  if (!object(contracts) || Object.keys(contracts).length > 50 ||
      Object.entries(contracts).some(([id, path]) => id.length > 120 ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || !isPath(path, /\.(?:ya?ml|json)$/i))) {
    throw new Error('Configure up to 50 provider IDs with repository-relative OpenAPI file paths.');
  }
  if (new Set(Object.values(contracts)).size !== Object.keys(contracts).length) {
    throw new Error('Map each OpenAPI file to one provider ID.');
  }
  if (!Array.isArray(traces) || traces.length > 20 || traces.some(path => !isPath(path, /\.json$/i))) {
    throw new Error('Configure up to 20 repository-relative OTLP JSON trace files.');
  }
  return { contracts: new Map(Object.entries(contracts)), traces: [...new Set(traces)] };
}

module.exports = { configuration, parseReviewConfig };
