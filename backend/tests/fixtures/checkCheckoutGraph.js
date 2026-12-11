const assert = require('node:assert/strict');
const expected = require('./checkout-architecture.json');

function checkCheckoutGraph(graph) {
  const nodes = Object.fromEntries(graph.nodes.map(({ id, type }) => [id, type]));
  assert.equal(graph.nodes.length, Object.keys(expected.components).length, 'Component count');
  assert.deepEqual(nodes, expected.components, 'Exact named components and types');
  const relationships = graph.edges.map(({ source, target, requirement }) => [source, target, requirement]);
  assert.deepEqual(relationships.sort(), [...expected.relationships].sort(), 'Provider → consumer edges and policies');
  const fallback = graph.edges.filter(edge => edge.requirement === 'fallback');
  assert.ok(fallback[0].fallbackGroup, 'Fallback group has a name');
  assert.equal(fallback[0].fallbackGroup, fallback[1].fallbackGroup, 'Primary and replica share one fallback group');
}

module.exports = { expected, checkCheckoutGraph };
