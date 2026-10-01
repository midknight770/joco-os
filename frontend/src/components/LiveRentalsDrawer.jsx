import React, { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { formatWhen } from '../utils/geo.js';
import { rowActivation } from '../utils/a11y.js';

const API_BASE = '/api/v1';
const COLS = '78px 118px minmax(0,1fr) 122px 66px';

function fmtDur(mins) {
  if (mins == null) return '—';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return `${h}h ${m}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export default function LiveRentalsDrawer({ isOpen, onClose, onSelectBike, onOpenRentalsTab }) {
  const [feed, setFeed] = useState(null);
  const [counts, setCounts] = useState(null);
  const [loading, setLoading] = useState(false);
  const [reconciling, setReconciling] = useState(false);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      const [feedRes, countRes] = await Promise.all([
        fetch(`${API_BASE}/rentals/feed?status=ACTIVE&limit=1000`),
        fetch(`${API_BASE}/legacy/counts${refresh ? '?refresh=true' : ''}`),
      ]);
      if (feedRes.ok) setFeed(await feedRes.json());
      if (countRes.ok) setCounts(await countRes.json());
    } catch {
      setFeed(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) load(false);
  }, [isOpen, load]);

  const reconcile = async () => {
    setReconciling(true);
    try {
      await load(true);
    } finally {
      setReconciling(false);
    }
  };

  if (!isOpen) return null;

  const items = feed?.items || [];
  const authoritative = counts?.active_rentals?.value;
  const mirror = counts?.active_rentals?.mirror ?? feed?.active_count;

  return (
    <div
      className="jo-glass-veil"
      style={{ position: 'fixed', inset: 0, zIndex: 62, display: 'flex', justifyContent: 'flex-end' }}
    >
      <div
        className="jo-sheet"
        style={{ width: '100%', maxWidth: '760px', padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', overflow: 'hidden' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Activity size={16} strokeWidth={1.75} color="var(--jo-primary)" />
              <h2 className="jo-heading" style={{ fontSize: '15px', margin: 0 }}>Live rentals</h2>
            </div>
            <p style={{ fontSize: '11px', color: 'var(--jo-subtle)', margin: '4px 0 0 0' }}>
              {loading && !feed
                ? 'loading…'
                : `${items.length} active trip${items.length === 1 ? '' : 's'}${authoritative != null ? ` · legacy ${authoritative} · mirror ${mirror}` : ''}${counts?.auto_reconciled ? ' · auto-reconciled' : ''}`}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              className="jo-btn jo-btn-ghost"
              onClick={reconcile}
              disabled={reconciling}
              aria-label="Reconcile active rentals with legacy"
              title="Pull the authoritative active-rental total from legacy"
            >
              <RefreshCw size={13} strokeWidth={1.75} className={reconciling ? 'jo-spin' : undefined} />
              Reconcile
            </button>
            <button className="jo-btn jo-btn-ghost" aria-label="Close" onClick={onClose}>✕</button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto' }}>
          <div className="jo-panel" style={{ overflow: 'hidden' }}>
            <div className="jo-rental-head" style={{ gridTemplateColumns: COLS, padding: '9px 12px', background: 'var(--jo-surface-2)', position: 'sticky', top: 0, zIndex: 1 }}>
              <span>ID</span>
              <span>Vehicle</span>
              <span>Customer</span>
              <span>Started</span>
              <span style={{ textAlign: 'right' }}>Duration</span>
            </div>
            {items.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '36px 20px', color: 'var(--jo-subtle)', fontSize: '12px' }}>
                {loading ? 'Loading live rentals…' : 'No active rentals right now.'}
              </div>
            ) : (
              items.map((r) => (
                <div
                  key={r.id}
                  className="jo-rental-row"
                  data-active={true}
                  {...rowActivation(() => onSelectBike && r.bike_id && onSelectBike(r.bike_id))}
                  style={{ gridTemplateColumns: COLS, cursor: 'pointer' }}
                  title={r.bike_name ? 'Open telemetry' : undefined}
                >
                  <span className="jo-rental-meta" style={{ fontSize: '11px' }}>#{r.id}</span>
                  <span className="jo-rental-vehicle" style={{ fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {r.bike_name || '—'} <span className="jo-rental-meta">#{r.bike_id}</span>
                  </span>
                  <span style={{ minWidth: 0, fontSize: '11px', color: 'var(--jo-fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {r.customer_name || '—'} <span className="jo-rental-meta">#{r.customer_id}</span>
                  </span>
                  <span className="jo-rental-time">{formatWhen(r.started_at)}</span>
                  <span className="jo-rental-duration" style={{ textAlign: 'right' }}>{fmtDur(r.duration_minutes_live)}</span>
                </div>
              ))
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          {onOpenRentalsTab && (
            <button className="jo-btn jo-btn-ghost" style={{ flex: 1, justifyContent: 'center' }} onClick={onOpenRentalsTab}>
              Open full Rentals view
            </button>
          )}
          <button className="jo-btn" style={{ flex: 1, justifyContent: 'center' }} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
