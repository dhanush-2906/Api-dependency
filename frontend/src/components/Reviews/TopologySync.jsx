import React, { useEffect, useState } from 'react';
import { reviewRequest } from '../../services/api';

function Timestamp({ value }) {
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>;
}

export default function TopologySync({ onReview, busy }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    reviewRequest('/sync').then(data => {
      if (active) setStatus(data);
    }).catch(err => {
      if (active) setError(err.response?.data?.error || err.message);
    });
    return () => { active = false; };
  }, [refresh]);

  return <section className="review-draft">
    <h3>Scheduled imports</h3>
    {error && <p className="review-error" role="alert">{error}</p>}
    {!status && !error && <p role="status">Loading import status…</p>}
    {status && <>
      <p>{status.enabled
        ? 'Checks run every ' + status.intervalSeconds + ' seconds. New imports are saved as review snapshots.'
        : 'Scheduled imports are paused. Set TOPOLOGY_SYNC_DIR on the server to enable them.'}</p>
      {status.sources.map(source => {
        const { details } = source;
        const counts = details?.counts;
        return <section className="review-import-preview" key={source.id}>
          <h4>{source.label}</h4>
          {source.status === 'waiting' && <p>Waiting for export files.</p>}
          {source.error && <p className="review-error">{source.error}</p>}
          {source.checkedAt && <p>Last check <Timestamp value={source.checkedAt} /></p>}
          {source.importedAt && <p>Last import <Timestamp value={source.importedAt} /></p>}
          {details?.observedAt && <p>Newest observed call <Timestamp value={details.observedAt} /></p>}
          {details?.observedOnly !== undefined && <p>
            {details.observedOnly} observed-only relationships · {details.declaredWithoutMatch} declared relationships unmatched in this sample
          </p>}
          {counts && <p>{counts.components} component changes · {counts.addedRelationships} relationships added · {counts.removedRelationships} removed
            {(counts.policyChanges > 0 || counts.evidenceChanges > 0) &&
              ' · ' + counts.policyChanges + ' policy changes · ' + counts.evidenceChanges + ' evidence updates'}</p>}
          {source.baselineId && source.snapshotId &&
            <button type="button" className="btn btn-secondary" disabled={busy}
              onClick={() => onReview(source.baselineId, source.snapshotId)}>Review {source.label} changes</button>}
          {source.snapshotId && !source.baselineId && <p>First snapshot saved as the comparison baseline.</p>}
        </section>;
      })}
    </>}
    <button type="button" className="btn btn-secondary" onClick={() => {
      setError('');
      setRefresh(value => value + 1);
    }}>Refresh status</button>
  </section>;
}
