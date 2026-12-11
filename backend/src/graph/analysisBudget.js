// Automatic rankings scale with the number of independent graph traversals.
// Large topologies can still be explored using their focused analyses.
const automaticTraversalBudget = 8_000_000;
const pathStepBudget = 20_000;

function withinTraversalBudget(nodes, edges, starts) {
  return (nodes + edges) * starts <= automaticTraversalBudget;
}

module.exports = { withinTraversalBudget, pathStepBudget };
