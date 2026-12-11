// Backstage entity refs default to the current entity namespace.
function entityRef(value, kind, namespace) {
  const [specifiedKind, qualified] = value.includes(':') ? value.split(':') : [kind, value];
  const [ns, name] = qualified.includes('/') ? qualified.split('/') : [namespace, qualified];
  return (specifiedKind + ':' + ns + '/' + name).toLowerCase();
}

function backstageRecord(doc, filename, validate, text) {
  const { kind, metadata, spec = {} } = doc;
  const types = { component: 'SERVICE', api: 'SERVICE', resource: 'EXTERNAL' };
  const entityKind = kind.toLowerCase();
  validate(Object.hasOwn(types, entityKind), 'Unsupported Backstage kind in ' + filename + '. Choose Component, API or Resource entities.');
  const namespace = text(metadata.namespace || 'default', 'Backstage namespace');
  const name = text(metadata.name, 'Backstage entity name');
  validate(Array.isArray(metadata.links ?? []), 'Backstage links must be an array.');
  const ref = entityRef(name, entityKind, namespace);
  const relations = (field, defaultKind) => {
    const list = spec[field] ?? [];
    validate(Array.isArray(list) && list.length <= 1000, 'Backstage ' + field + ' must be an array of entity references.');
    return list.map(value => entityRef(text(value, field), defaultKind, namespace));
  };
  return {
    name: ref,
    type: spec.type === 'website' ? 'APPLICATION' : spec.type === 'database' ? 'DATABASE' : types[entityKind],
    dependencies: [...relations('dependsOn', 'component'), ...relations('consumesApis', 'api')],
    consumers: relations('dependencyOf', 'component'),
    provided: relations('providesApis', 'api'),
    owner: spec.owner,
    repository: metadata.links?.find(link => link?.type === 'repo')?.url,
    runbook: metadata.links?.find(link => link?.type === 'runbook')?.url
  };
}

module.exports = { backstageRecord };
