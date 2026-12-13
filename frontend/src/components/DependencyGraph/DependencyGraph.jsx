import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ReactFlow,
  Controls,
  Background,
  MiniMap,
  MarkerType,
  useNodesInitialized,
  useNodesState,
  useEdgesState,
  useReactFlow
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { 
  Maximize2, 
  Minimize2,
  LayoutGrid, 
  Eye, 
  EyeOff,
  Focus,
  LoaderCircle,
  Network
} from 'lucide-react';

import CustomNode from './CustomNode';
import PathExplorer, { findDependencyPath } from './PathExplorer';
import EdgeEvidence, { evidenceLabel } from "./EdgeEvidence";
import Legend from './Legend';
import { getLayoutedElements, usesOverviewLayout } from '../../utils/layout';

const nodeTypes = {
  custom: CustomNode
};

function GraphInner({
  graphData,
  selectedComponentId,
  selectedDetails,
  onSelectComponent,
  mode,
  loadingImpact,
  impactData,
  layoutDirection,
  onToggleLayout,
  onReset,
  panel,
  expanded,
  onToggleExpanded,
  reviewChanges,
  settings,
  onSettingsChange
}) {
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [showMinimap, setShowMinimap] = useState(false);

  const [localSettings, setLocalSettings] = useState(() => ({
    scope: !reviewChanges && window.innerWidth <= 600 ? 'focus' : 'all', depth: 1, source: '', target: ''
  }));
  const [evidenceKey, setEvidenceKey] = useState(null);
  const { scope, depth, source: pathSource, target: pathTarget } = settings || localSettings;
  const updateSettings = onSettingsChange || setLocalSettings;
  const setScope = value => updateSettings(current => ({ ...current, scope: value }));
  const setDepth = value => updateSettings(current => ({ ...current, depth: value }));
  const setPathSource = value => updateSettings(current => ({ ...current, source: value }));
  const setPathTarget = value => updateSettings(current => ({ ...current, target: value }));
  const path = useMemo(() => scope === 'path' ? findDependencyPath(graphData, pathSource, pathTarget) : [],
    [graphData, scope, pathSource, pathTarget]);
  const { fitView, setCenter, getNode } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const overviewLayout = usesOverviewLayout(nodes.length, edges.length);
  const minZoom = nodes.length > 80 ? 0.01 : 0.2;
  const fitMaxZoom = 1.05;
  const motionDuration = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300;

  // Process nodes and layout
  useEffect(() => {
    if (!graphData || !graphData.nodes) return;

    const statusMap = new Map();
    const distanceMap = new Map();

    // Map direct upstream & downstream neighbors when in NORMAL mode with a selection
    const directUpstreamSet = new Set(
      selectedDetails?.directUpstream?.map(u => u.id) || []
    );
    const directDownstreamSet = new Set(
      selectedDetails?.directDownstream?.map(d => d.id) || []
    );

    if (mode === 'FAILURE_SIMULATION' && impactData) {
      for (const root of impactData.rootComponents || [impactData.rootComponent]) {
        statusMap.set(root.id, 'FAILED_ROOT');
        distanceMap.set(root.id, 0);
      }
      for (const entry of impactData.protectedByFallback || []) statusMap.set(entry.component.id, 'FALLBACK_PROTECTED');

      impactData.directImpact.forEach(item => {
        statusMap.set(item.component.id, item.status === 'DEGRADED' ? 'DEGRADED' : 'DIRECT_IMPACT');
        distanceMap.set(item.component.id, 1);
      });

      impactData.indirectImpact.forEach(item => {
        statusMap.set(item.component.id, item.status === 'DEGRADED' ? 'DEGRADED' : 'INDIRECT_IMPACT');
        distanceMap.set(item.component.id, item.distance);
      });
    } else if (mode === 'CHANGE_IMPACT_ANALYSIS' && impactData) {
      statusMap.set(impactData.rootComponent.id, 'CHANGE_ROOT');
      distanceMap.set(impactData.rootComponent.id, 0);

      impactData.directImpact.forEach(item => {
        statusMap.set(item.component.id, 'DIRECT_IMPACT');
        distanceMap.set(item.component.id, 1);
      });

      impactData.indirectImpact.forEach(item => {
        statusMap.set(item.component.id, 'INDIRECT_IMPACT');
        distanceMap.set(item.component.id, item.distance);
      });
    }

    const subset = mode === 'NORMAL'
      ? new Set([selectedComponentId, ...directUpstreamSet, ...directDownstreamSet])
      : new Set(statusMap.keys());
    if (mode === 'NORMAL' && scope === 'focus') {
      for (const entry of selectedDetails?.upstreamReach || []) if (entry.distance <= depth) subset.add(entry.component.id);
      for (const entry of selectedDetails?.downstreamReach || []) if (entry.distance <= depth) subset.add(entry.component.id);
    }
    const edgeKey = edge => JSON.stringify([edge.source, edge.target]);
    const pathEdges = new Set(path.map(edgeKey));
    const pathNodes = new Set(path.flatMap(edge => [edge.source, edge.target]));
    const visible = id => scope === 'path' ? !path.length || pathNodes.has(id) : scope === 'all' || !selectedComponentId || subset.has(id);
    const rawNodes = graphData.nodes.filter(n => visible(n.id)).map(n => {
      let nodeStatus = 'NORMAL';
      let isDirectNeighbor = false;
      let neighborType = null;

      if (mode !== 'NORMAL') {
        if (statusMap.has(n.id)) {
          nodeStatus = statusMap.get(n.id);
        } else {
          nodeStatus = 'UNAFFECTED';
        }
      } else if (selectedComponentId) {
        // Analytical highlighting in Normal Mode
        if (n.id === selectedComponentId) {
          nodeStatus = 'SELECTED';
        } else if (directUpstreamSet.has(n.id)) {
          isDirectNeighbor = true;
          neighborType = 'UPSTREAM';
        } else if (directDownstreamSet.has(n.id)) {
          isDirectNeighbor = true;
          neighborType = 'DOWNSTREAM';
        } else {
          nodeStatus = 'NORMAL';
        }
      }

      return {
        id: n.id,
        type: 'custom',
        data: {
          id: n.id,
          name: n.name,
          change: reviewChanges?.[n.id],
          type: n.type,
          status: nodeStatus,
          distance: distanceMap.get(n.id),
          isSelected: n.id === selectedComponentId,
          isDirectNeighbor,
          neighborType
        },
        position: { x: 0, y: 0 }
      };
    });

    const rawEdges = graphData.edges.filter(e => path.length ? pathEdges.has(edgeKey(e)) : visible(e.source) && visible(e.target)).map(e => {
      let edgeColor = '#52717e';
      let strokeWidth = 1.8;
      let activePath = false;
      let emphasized = false;

      if (mode !== 'NORMAL') {
        const isImpactedSource = statusMap.has(e.source);
        const isProtected = statusMap.get(e.target) === "FALLBACK_PROTECTED";
        const isImpactedTarget = statusMap.has(e.target) && !isProtected;
        const isImpactEdge = isImpactedSource && isImpactedTarget;

        if (isProtected && isImpactedSource) {
          edgeColor = "#9be6be";
          strokeWidth = 2.5;
          emphasized = true;
        } else if (isImpactEdge) {
          edgeColor = mode === 'FAILURE_SIMULATION' ? '#fa9090' : '#ffbf7d';
          strokeWidth = 3;
          activePath = true;
          emphasized = true;
        } else {
          edgeColor = '#29414a';
        }
      } else if (selectedComponentId) {
        // Highlight edges directly touching selected component in normal mode
        if (e.source === selectedComponentId || e.target === selectedComponentId) {
          edgeColor = e.target === selectedComponentId ? '#afa7f2' : '#64e4c4';
          strokeWidth = 2.7;
          activePath = true;
          emphasized = true;
        }
      }

      if (pathEdges.has(edgeKey(e))) {
        edgeColor = '#9af3d4';
        strokeWidth = 3.3;
        emphasized = true;
        activePath = true;
      }

      if (e.observed && edgeColor === '#52717e') edgeColor = '#75baf4';

      if (e.change) {
        edgeColor = { added: '#9be6be', removed: '#f6a0a9', evidence: '#75baf4', policy: '#e8bf91' }[e.change];
        strokeWidth = 3;
        emphasized = true;
      }

      return {
        id: edgeKey(e),
        source: e.source,
        target: e.target,
        ariaLabel: evidenceLabel(e) + " relationship from " + e.source + " to " + e.target,
        focusable: true,
        className: 'atlas-edge' + (emphasized ? ' is-emphasized' : '') + (activePath ? ' is-active-path' : ''),
        sourceHandle: layoutDirection === 'TB' ? 'bottom' : undefined,
        targetHandle: layoutDirection === 'TB' ? 'top' : undefined,
        style: {
          stroke: edgeColor,
          strokeWidth,
          strokeDasharray: e.change === "removed" || e.observedOnly ? "6 4" : undefined
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: edgeColor
        }
      };
    });

    const layouted = getLayoutedElements(rawNodes, rawEdges, layoutDirection);
    setNodes(layouted.nodes);
    setEdges(layouted.edges);
  }, [graphData, selectedComponentId, selectedDetails, mode, impactData, layoutDirection, scope, reviewChanges, depth, path]);

  useEffect(() => {
    if (mode !== 'NORMAL' && scope === 'path') setScope('all');
    if (!nodesInitialized && !overviewLayout) return;
    const frame = requestAnimationFrame(() => fitView({ padding: 0.15, minZoom, maxZoom: fitMaxZoom }));
    return () => cancelAnimationFrame(frame);
  }, [fitView, graphData, scope, layoutDirection, scope === 'focus' ? selectedDetails : null, mode, panel, expanded, depth, path, minZoom, nodesInitialized, overviewLayout]);

  const onNodeClick = useCallback((_, node) => {
    onSelectComponent?.(node.id);
  }, [onSelectComponent]);

  const handleFitView = () => {
    fitView({ padding: 0.2, duration: motionDuration(), minZoom, maxZoom: fitMaxZoom });
  };

  const handleCenterSelected = () => {
    if (selectedComponentId) {
      const targetNode = getNode(selectedComponentId);
      if (targetNode) {
        setCenter(
          targetNode.position.x + (targetNode.measured?.width ?? 186) / 2,
          targetNode.position.y + (targetNode.measured?.height ?? 88) / 2,
          { zoom: 1.1, duration: motionDuration() }
        );
      }
    }
  };

  const explanation = mode !== 'NORMAL'
    ? impactData?.impactPaths?.find(item => item.targetId === selectedComponentId)
    : null;

  const evidence = evidenceKey && graphData?.edges.find(edge => JSON.stringify([edge.source, edge.target]) === evidenceKey);
  const nodeName = id => graphData.nodes.find(node => node.id === id)?.name || id;

  return (
    <section className="map-panel" data-layout={overviewLayout ? 'grid' : undefined} data-direction={layoutDirection}>
      <div className="map-header"><div className="map-heading">
        <span className="map-heading-icon"><Network size={18} aria-hidden="true" /></span>
        <div><h2>Dependency map</h2><small>Provider → consumer</small></div>
      </div>
        {!reviewChanges && <select aria-label="Map scope" value={scope} onChange={event => setScope(event.target.value)}>
          <option value="all">Full graph</option><option value="focus" disabled={!selectedComponentId}>{mode === 'NORMAL' ? 'Selected neighborhood' : 'Affected systems'}</option>
          {mode === 'NORMAL' && <option value="path">Trace path</option>}
        </select>}
      </div>
      {scope === 'focus' && mode === 'NORMAL' && !reviewChanges &&
        <label className="graph-depth">Hop depth<select value={depth} onChange={event => setDepth(Number(event.target.value))}>
          {[1, 2, 3, 4, 5].map(hops => <option key={hops} value={hops}>{hops}</option>)}
        </select></label>}
      {scope === 'path' && <PathExplorer nodes={graphData?.nodes || []} source={pathSource} target={pathTarget}
        onSource={setPathSource} onTarget={setPathTarget} path={path} />}
      {mode !== 'NORMAL' && <div className="analysis-state" role="status">
        <span>{mode === 'FAILURE_SIMULATION' ? 'Outage simulation' : 'Change analysis'} · {(impactData?.rootComponents || [impactData?.rootComponent]).map(root => root?.name).join(", ")}</span><button onClick={onReset}>Exit analysis ×</button>
      </div>}
      <nav className="graph-floating-toolbar" aria-label="Graph controls">
        <button 
          className="toolbar-btn" 
          onClick={onToggleLayout}
          title="Toggle Hierarchical Flow Direction"
        >
          <LayoutGrid size={13} />
          <span>{layoutDirection === 'LR' ? 'Horizontal' : 'Vertical'}</span>
        </button>

        <span className="toolbar-divider" aria-hidden="true" />

        <button className="toolbar-btn" onClick={handleFitView} title="Fit Entire Topology to Canvas">
          <Maximize2 size={13} />
          <span>Fit View</span>
        </button>

        {selectedComponentId && (
          <button className="toolbar-btn" onClick={handleCenterSelected} title="Center on Selected Component">
            <Focus size={13} color="var(--brand-primary)" />
            <span>Focus</span>
          </button>
        )}

        <button 
          className="toolbar-btn" 
          aria-pressed={showMinimap}
          onClick={() => setShowMinimap(!showMinimap)}
          title="Toggle MiniMap"
        >
          {showMinimap ? <EyeOff size={13} /> : <Eye size={13} />}
          <span>MiniMap</span>
        </button>
        {onToggleExpanded && <button className="toolbar-btn map-expand-action" onClick={onToggleExpanded}
          aria-pressed={expanded} title={expanded ? 'Restore panels (Esc)' : 'Expand map'}>
          {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          <span>{expanded ? 'Restore panels' : 'Expand map'}</span>
        </button>}
      </nav>

      <div className="graph-canvas-container">
      {loadingImpact && <div className="map-analysis-progress analysis-progress" aria-hidden="true"><LoaderCircle size={15} /> Analyzing topology</div>}
      <ReactFlow
        nodes={nodes}
        nodesDraggable={!reviewChanges}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={(event, node) => { setEvidenceKey(null); onNodeClick(event, node); }}
        onEdgeClick={(_, edge) => setEvidenceKey(edge.id)}
        onSelectionChange={({ edges: selected }) => { if (selected.length) setEvidenceKey(selected[0].id); }}
        onPaneClick={() => setEvidenceKey(null)}
        fitView
        fitViewOptions={{ padding: 0.2, minZoom, maxZoom: fitMaxZoom }}
        minZoom={minZoom}
        onlyRenderVisibleElements={overviewLayout}
        maxZoom={1.8}
      >
        <Background color="var(--canvas-dot)" gap={24} size={1.2} />
        <Controls position="bottom-left" showInteractive={false} showFitView={false} />
        {showMinimap && (
          <MiniMap
            nodeColor={(node) => {
              const t = node.data?.type;
              if (t === 'SERVICE') return '#38bdf8';
              if (t === 'APPLICATION') return '#34d399';
              if (t === 'DATABASE') return '#c084fc';
              if (t === 'EXTERNAL') return '#fbbf24';
              return '#64748b';
            }}
            maskColor="rgba(7, 11, 20, 0.85)"
            style={{ 
              background: '#0c1220', 
              border: '1px solid var(--border-default)', 
              borderRadius: '8px',
              bottom: 16,
              right: 16
            }}
          />
        )}
      </ReactFlow>

      </div>
      {evidence && <EdgeEvidence edge={evidence} source={nodeName(evidence.source)} target={nodeName(evidence.target)}
        onClose={() => setEvidenceKey(null)} />}
      {explanation && <div className="graph-explanation" role="status">
        <strong>Why this component is affected</strong>
        <span>{explanation.nodeNames.join(' → ')}</span>
      </div>}
      {overviewLayout && <p className="map-overview-note">Grid overview</p>}
      <details className="map-legend"><summary>Map legend</summary><Legend mode={mode} showEvidence={mode === "NORMAL" && graphData?.edges.some(edge => edge.observed)} /></details>
    </section>
  );
}

export default function DependencyGraph(props) {
  return <GraphInner {...props} />;
}
