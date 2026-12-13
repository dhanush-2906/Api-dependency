import React, { memo } from 'react';
import { Handle, Position } from '@xyflow/react';
import { 
  Server, 
  AppWindow, 
  Database, 
  Globe, 
  ShieldAlert, 
  Flame, 
  ArrowUpLeft,
  ArrowDownRight
} from 'lucide-react';

function CustomNode({ data, selected }) {
  const { name, type, status, distance, isSelected, isDirectNeighbor, neighborType } = data;

  const getTypeIcon = () => {
    switch (type) {
      case 'APPLICATION': return <AppWindow size={17} />;
      case 'DATABASE': return <Database size={17} />;
      case 'EXTERNAL': return <Globe size={17} />;
      default: return <Server size={17} />;
    }
  };

  let nodeStateClass = '';
  let statusChip = null;

  if (status === 'FAILED_ROOT') {
    nodeStateClass = 'failed-root';
    statusChip = (
      <span className="node-status-chip failed">
        <ShieldAlert size={10} /> Outage Root
      </span>
    );
  } else if (status === 'CHANGE_ROOT') {
    nodeStateClass = 'change-root';
    statusChip = (
      <span className="node-status-chip change">
        <Flame size={10} /> Modified Source
      </span>
    );
  } else if (status === 'DIRECT_IMPACT') {
    nodeStateClass = 'direct-impact';
    statusChip = (
      <span className="node-status-chip direct">
        Direct Impact · Hop 1
      </span>
    );
  } else if (status === 'INDIRECT_IMPACT') {
    nodeStateClass = 'indirect-impact';
    statusChip = (
      <span className="node-status-chip indirect">
        Indirect · Hop {distance}
      </span>
    );
  } else if (status === 'FALLBACK_PROTECTED' || status === 'DEGRADED') {
    statusChip = <span className="node-status-chip">{status === 'DEGRADED' ? 'Degraded' : 'Fallback available'}</span>;
  } else if (status === 'UNAFFECTED') {
    nodeStateClass = 'unaffected-dimmed';
  } else if (status === 'UNCONNECTED_DIMMED') {
    nodeStateClass = 'unaffected-dimmed';
  }

  // Analytical neighbor badge in normal mode
  if (isDirectNeighbor && !statusChip) {
    if (neighborType === 'UPSTREAM') {
      nodeStateClass += ' neighbor-upstream';
      statusChip = (
        <span className="node-status-chip upstream">
          <ArrowUpLeft size={11} /> Provider
        </span>
      );
    } else if (neighborType === 'DOWNSTREAM') {
      nodeStateClass += ' neighbor-downstream';
      statusChip = (
        <span className="node-status-chip downstream">
          <ArrowDownRight size={11} /> Consumer
        </span>
      );
    }
  }

  const isHighlighted = isSelected || selected;

  return (
    <div data-change={data.change} data-node-type={type.toLowerCase()} className={`enterprise-node ${nodeStateClass} ${isHighlighted ? 'selected' : ''}`}>
      <Handle type="target" position={Position.Left} className="atlas-port" />
      <Handle type="target" position={Position.Top} id="top" className="atlas-port" />

      <div className="node-top-row">
        <span className="node-symbol" aria-hidden="true">{getTypeIcon()}</span>
        <div className="node-title-block">
          <div className={`node-type-indicator ${type.toLowerCase()}`}>{type === 'SERVICE' ? 'API service' : type}</div>
          <div className="node-main-name" title={name}>{name}</div>
        </div>
      </div>

      {data.change && <span className="review-node-change">{data.change}</span>}
      {statusChip && (
        <div className="node-status-pill-container">
          {statusChip}
        </div>
      )}

      <Handle type="source" position={Position.Right} className="atlas-port" />
      <Handle type="source" position={Position.Bottom} id="bottom" className="atlas-port" />
    </div>
  );
}

export default memo(CustomNode);
