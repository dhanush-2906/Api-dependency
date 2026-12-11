const { pathStepBudget } = require('../graph/analysisBudget');
const { simulateTopologyFailure } = require('../graph/failureModel');
const datasetService = require('./dataset.service');
const { traverseDownstream } = require('../graph/traversal');
const { generateImpactPaths } = require('../graph/pathFinder');
const { ComponentType } = require('../models/ComponentType');

class ImpactService {
  /**
   * Simulates an outage/failure of a given component.
   * Traverses DOWNSTREAM to identify all directly and indirectly affected systems.
   */
  simulateFailure(componentId) {
    return this.simulateFailures([componentId]);
  }

  simulateFailures(ids) {
    const graph = datasetService.getGraph();
    const rootIds = [...new Set(ids)];
    if (!rootIds.length || rootIds.length > 20 || rootIds.some(id => typeof id !== 'string')) {
      throw Object.assign(new Error('Choose 1–20 outage components.'), { status: 400 });
    }
    const rootComponents = rootIds.map(id => {
      const component = graph.getComponent(id);
      if (!component) throw Object.assign(new Error(`Component with ID '${id}' not found.`), { status: 404 });
      return component.toJSON();
    });
    const { unavailable, degraded, protectedByFallback } = simulateTopologyFailure(graph, rootIds);
    const reasons = new Map([...unavailable, ...degraded]);
    const roots = new Set(rootIds);
    const affected = [...reasons].filter(([id]) => !roots.has(id));
    const allImpacted = affected.map(([id, reason]) => ({
      component: graph.getComponent(id).toJSON(),
      distance: reason.distance,
      status: unavailable.has(id) ? 'UNAVAILABLE' : 'DEGRADED'
    }));
    const directImpact = allImpacted.filter(item => item.distance === 1);
    const indirectImpact = allImpacted.filter(item => item.distance > 1);
    const ofType = type => allImpacted.filter(item => item.component.type === type).map(item => item.component);
    let remaining = pathStepBudget;
    const impactPaths = affected.flatMap(([targetId, reason]) => {
      if (reason.distance + 1 > remaining) return [];
      remaining -= reason.distance + 1;
      const nodeIds = [];
      for (let id = targetId; id !== null; id = reasons.get(id).parent) nodeIds.unshift(id);
      const nodeNames = nodeIds.map(id => graph.getComponent(id).name);
      return [{ targetId, nodeIds, nodeNames, length: reason.distance, pathString: nodeNames.join(' → '),
        requirement: reason.requirement, fallbackGroup: reason.group,
        unavailableProviders: reason.providers?.map(id => graph.getComponent(id).name) }];
    });
    const affectedApplications = ofType(ComponentType.APPLICATION);
    const otherNodes = graph.getAllComponents().length - rootIds.length;
    return {
      mode: 'FAILURE_SIMULATION',
      rootComponent: rootComponents[0],
      rootComponents,
      directImpact,
      indirectImpact,
      allImpacted,
      affectedApplications,
      affectedServices: ofType(ComponentType.SERVICE),
      affectedDatabases: ofType(ComponentType.DATABASE),
      affectedExternal: ofType(ComponentType.EXTERNAL),
      protectedByFallback: protectedByFallback.map(item => ({
        component: graph.getComponent(item.target).toJSON(), group: item.group,
        lost: item.lost.map(id => graph.getComponent(id).name),
        available: item.available.map(id => graph.getComponent(id).name)
      })),
      impactPaths,
      metrics: {
        directCount: directImpact.length, indirectCount: indirectImpact.length, totalAffected: allImpacted.length,
        unavailableCount: unavailable.size - rootIds.length, degradedCount: degraded.size,
        affectedApplicationsCount: affectedApplications.length,
        blastRadiusPercent: otherNodes > 0 ? Math.round((allImpacted.length / otherNodes) * 100) : 0
      }
    };
  }

  /**
   * Analyzes the change impact of modifying a given component.
   * Traverses DOWNSTREAM to identify dependent consumers requiring testing/consideration.
   */
  analyzeChangeImpact(componentId) {
    const graph = datasetService.getGraph();
    const component = graph.getComponent(componentId);
    if (!component) {
      throw new Error(`Component with ID '${componentId}' not found.`);
    }

    const traversal = traverseDownstream(graph, componentId);
    const paths = generateImpactPaths(graph, componentId);

    const affectedApplications = traversal.all
      .filter(item => item.component.type === ComponentType.APPLICATION)
      .map(item => item.component);

    const affectedServices = traversal.all
      .filter(item => item.component.type === ComponentType.SERVICE)
      .map(item => item.component);

    return {
      mode: 'CHANGE_IMPACT_ANALYSIS',
      rootComponent: component.toJSON(),
      directImpact: traversal.direct,
      indirectImpact: traversal.indirect,
      allImpacted: traversal.all,
      affectedApplications,
      affectedServices,
      impactPaths: paths,
      metrics: {
        directDependentCount: traversal.direct.length,
        indirectDependentCount: traversal.indirect.length,
        totalDependentCount: traversal.totalCount,
        affectedApplicationsCount: affectedApplications.length
      }
    };
  }
}

module.exports = new ImpactService();
