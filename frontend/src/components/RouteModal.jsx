import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, RefreshCw, Rocket } from 'lucide-react';

const API_BASE = '/api/v1';

const ACTION_STYLE = {
  DEPLOY_STOCK: { color: 'var(--jo-info-bright)', bg: 'rgba(67, 133, 190, 0.14)' },
  INSPECT_ON_SITE: { color: 'var(--jo-warning)', bg: 'rgba(218, 112, 44, 0.14)' },
  COLLECT_TO_VAN: { color: 'var(--jo-danger-bright)', bg: 'rgba(209, 77, 65, 0.14)' },
  WAREHOUSE: { color: 'var(--jo-primary)', bg: 'rgba(237, 180, 73, 0.14)' },
};

const MODES = [
  ['collect', 'Collections only'],
  ['both', 'Both'],
  ['deploy', 'Deploys only'],
];

const COLS = '34px 118px 1fr 1fr 92px';

export default function RouteModal({
  isOpen,
  onClose,
  routeManifest,
  dispatchParams,
  setDispatchParams,
  onRecalculate,
  loading,
}) {
  const [routeText, setRouteText] = useState('');
  const [copied, setCopied] = useState(false);
  const [posting, setPosting] = useState(false);
  const [postMsg, setPostMsg] = useState(null);

  const steps = routeManifest?.manifest || [];
  const capacity = routeManifest?.capacity || 0;
  const mode = routeManifest?.mode || dispatchParams.mode || 'collect';

  useEffect(() => {
    if (routeManifest?.slack_route) setRouteText(routeManifest.slack_route);
  }, [routeManifest]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const legs = useMemo(() => {
    if (!steps.length) return [];
    const out = [];
    for (const s of steps) {
      const leg = out.find((l) => l.leg === s.leg);
      if (leg) leg.steps.push(s);
      else out.push({ leg: s.leg, steps: [s] });
    }
    return out;
  }, [steps]);

  if (!isOpen) return null;

  const copy = () => {
    if (!routeText) return;
    navigator.clipboard.writeText(routeText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const postToSlack = async () => {
    setPosting(true);
    setPostMsg(null);
    try {
      const r = await fetch(`${API_BASE}/dispatch/slack-route`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: routeText, associate_name: dispatchParams.associate_name }),
      });
      const d = await r.json().catch(() => ({}));
      setPostMsg(r.ok ? { ok: true, text: 'Posted to the field channel' } : { ok: false, text: d.detail || 'Could not post' });
    } catch {
      setPostMsg({ ok: false, text: 'Network error posting to Slack' });
    } finally {
      setPosting(false);
    }
  };

  const remaining = routeManifest?.remaining_pickups ?? 0;
  const remainingDrop = routeManifest?.remaining_dropoffs ?? 0;

  return (
    <div className="jo-glass-veil" style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div className="jo-glass-strong" style={{ width: '94%', maxWidth: '1180px', height: '92vh', borderRadius: '14px', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', padding: '14px 18px', borderBottom: '1px solid var(--jo-border)', flexShrink: 0 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Rocket size={15} strokeWidth={1.75} color="var(--jo-primary)" />
              <span className="jo-heading" style={{ fontSize: '15px' }}>Route — {dispatchParams.associate_name}</span>
              <span className="jo-badge">{routeManifest?.legs?.length || 0} legs</span>
              <span className="jo-badge" style={{ color: 'var(--jo-primary)' }}>
                {MODES.find(([m]) => m === mode)?.[1] || mode}
              </span>
            </div>
          </div>
          <button className="jo-btn jo-btn-ghost" aria-label="Close" onClick={onClose}>✕</button>
        </div>

        {/* controls */}
        <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr 1fr 1.5fr 0.8fr auto', gap: '10px', alignItems: 'end', padding: '12px 18px', borderBottom: '1px solid var(--jo-border)', flexShrink: 0 }}>
          <div>
            <label className="jo-label">Vehicle</label>
            <select className="jo-select" style={{ width: '100%', marginTop: '4px' }} value={dispatchParams.vehicle_type} onChange={(e) => setDispatchParams({ ...dispatchParams, vehicle_type: e.target.value })}>
              <option value="TRUCK">Box truck (24)</option>
              <option value="UHAUL">U-Haul (11)</option>
              <option value="VAN">Van (9)</option>
            </select>
          </div>
          <div>
            <label className="jo-label">Assigned driver</label>
            <input className="jo-input" style={{ width: '100%', marginTop: '4px' }} value={dispatchParams.associate_name} onChange={(e) => setDispatchParams({ ...dispatchParams, associate_name: e.target.value })} />
          </div>
          <div>
            <label className="jo-label">Warehouse stock</label>
            <input className="jo-input" type="number" min="0" style={{ width: '100%', marginTop: '4px' }} value={dispatchParams.warehouse_stock} onChange={(e) => setDispatchParams({ ...dispatchParams, warehouse_stock: Number(e.target.value) })} />
          </div>
          <div>
            <label className="jo-label">Mode</label>
            <div style={{ display: 'flex', gap: '2px', background: 'var(--jo-bg)', border: '1px solid var(--jo-border)', borderRadius: 'var(--jo-radius)', padding: '3px', marginTop: '4px' }}>
              {MODES.map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setDispatchParams({ ...dispatchParams, mode: key })}
                  style={{
                    flex: 1, padding: '5px 8px', borderRadius: '7px', border: 'none', cursor: 'pointer',
                    fontFamily: 'inherit', fontSize: '11px', fontWeight: 600, whiteSpace: 'nowrap',
                    background: dispatchParams.mode === key ? 'var(--jo-primary)' : 'transparent',
                    color: dispatchParams.mode === key ? 'var(--jo-primary-fg)' : 'var(--jo-subtle)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="jo-label">Max legs</label>
            <input className="jo-input" type="number" min="1" max="12" style={{ width: '100%', marginTop: '4px' }} value={dispatchParams.max_legs} onChange={(e) => setDispatchParams({ ...dispatchParams, max_legs: Number(e.target.value) })} />
          </div>
          <button className="jo-btn jo-btn-primary" onClick={onRecalculate} disabled={loading}>
            {loading ? 'Optimizing…' : 'Re-calculate'}
          </button>
        </div>

        {/* summary */}
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', padding: '10px 18px', borderBottom: '1px solid var(--jo-border)', flexShrink: 0, fontSize: '12px', color: 'var(--jo-muted)' }}>
          <span>Stops <strong className="jo-value">{routeManifest?.total_stops ?? 0}</strong></span>
          <span>Lifts <strong className="jo-value">{routeManifest?.total_lifts ?? 0}</strong></span>
          <span>Deposited <strong className="jo-value">{routeManifest?.deposited_total ?? 0}</strong></span>
          <span>Loaded <strong className="jo-value">{routeManifest?.loaded_total ?? 0}</strong></span>
          <span>Capacity <strong className="jo-value">{capacity}</strong></span>
          <span>Warehouse left <strong className="jo-value">{routeManifest?.warehouse_stock_remaining ?? 0}</strong></span>
        </div>

        {/* notices */}
        {(routeManifest?.stock_clamped || routeManifest?.truncated) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', padding: '8px 18px', borderBottom: '1px solid var(--jo-border)', flexShrink: 0 }}>
            {routeManifest?.stock_clamped && (
              <span style={{ fontSize: '11px', color: 'var(--jo-warning)' }}>
                Warehouse stock {routeManifest.warehouse_stock_requested} exceeds the vehicle capacity {capacity} — loading {capacity} per deploy leg.
              </span>
            )}
            {routeManifest?.truncated && (
              <span style={{ fontSize: '11px', color: 'var(--jo-subtle)' }}>
                Route stops at {routeManifest.legs?.length} leg(s): {remaining} collect(s) and {remainingDrop} deficit station(s) remain — raise “Max legs” or run another shift.
                {mode === 'collect' && (routeManifest?.warehouse_stock_remaining ?? 0) > 0 ? '' : ''}
              </span>
            )}
          </div>
        )}

        {/* body */}
        <div className="jo-route-body">
          <div className="jo-panel jo-route-manifest">
            <div className="jo-thead" style={{ gridTemplateColumns: COLS, padding: '9px 12px', background: 'var(--jo-surface-2)', position: 'sticky', top: 0, zIndex: 1 }}>
              <span>#</span><span>Action</span><span>Target</span><span>Details</span><span>Load</span>
            </div>
            {legs.length === 0 ? (
              <div style={{ padding: '30px', textAlign: 'center', color: 'var(--jo-subtle)', fontSize: '12px' }}>
                No stops — nothing to collect or deploy.
              </div>
            ) : (
              legs.map((leg) => (
                <div key={leg.leg}>
                  <div style={{ padding: '7px 12px', background: 'var(--jo-surface-2)', borderTop: '1px solid var(--jo-border)', fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: leg.kind === 'COLLECT' ? 'var(--jo-danger-bright)' : 'var(--jo-info-bright)' }}>
                    Leg {leg.leg} · {leg.kind === 'COLLECT' ? 'collections' : leg.kind === 'DEPLOY' ? 'deployments' : leg.kind}{leg.deposited ? ` · deposits ${leg.deposited}` : ''}{leg.loaded ? ` · loads ${leg.loaded}` : ''}
                  </div>
                  {leg.steps.map((step) => {
                    const a = ACTION_STYLE[step.type] || ACTION_STYLE.COLLECT_TO_VAN;
                    const cargo = step.cargo_after ?? 0;
                    return (
                      <div key={step.step} className="jo-row" style={{ gridTemplateColumns: COLS, border: 'none', borderTop: '1px solid var(--jo-border)', borderRadius: 0, background: 'transparent' }}>
                        <span className="jo-mono" style={{ color: 'var(--jo-primary)', fontSize: '11px' }}>{step.step}</span>
                        <span className="jo-badge" style={{ color: a.color, background: a.bg, justifySelf: 'start' }}>{step.type}</span>
                        <span style={{ color: 'var(--jo-fg-strong)', fontSize: '12px' }}>{step.target}</span>
                        <span style={{ color: 'var(--jo-subtle)', fontSize: '11px' }}>{step.details}</span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                          <span className="jo-bar" style={{ flex: 1, margin: 0 }}>
                            <i style={{ width: `${capacity ? (cargo / capacity) * 100 : 0}%`, background: cargo >= capacity ? 'var(--jo-danger)' : 'var(--jo-info)' }} />
                          </span>
                          <span className="jo-mono" style={{ fontSize: '10px', color: 'var(--jo-muted)', width: '38px' }}>{step.van_cargo}</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className="jo-route-msg">
            <span className="jo-label">Route message (editable)</span>
            <textarea
              value={routeText}
              onChange={(e) => setRouteText(e.target.value)}
              spellCheck={false}
              style={{
                flex: 1, minHeight: 0, resize: 'none',
                background: 'var(--jo-bg)', border: '1px solid var(--jo-border)',
                borderRadius: 'var(--jo-radius)', color: 'var(--jo-fg)',
                fontFamily: 'var(--jo-font-mono)', fontSize: '12px', lineHeight: 1.6,
                padding: '12px', outline: 'none',
              }}
            />
            <div style={{ display: 'flex', gap: '8px' }}>
              <button onClick={copy} className="jo-btn jo-btn-primary" style={{ flex: 1 }}>{copied ? (<><Check size={12} strokeWidth={1.75} /> Copied</>) : (<><Copy size={12} strokeWidth={1.75} /> Copy for Slack</>)}</button>
              <button onClick={postToSlack} disabled={posting} className="jo-btn jo-btn-ghost" style={{ flex: 1 }}>
                {posting ? (<><RefreshCw size={12} strokeWidth={1.75} className="jo-spin" /> Sending…</>) : '# Send to channel'}
              </button>
            </div>
            {postMsg && (
              <div style={{ fontSize: '11px', color: postMsg.ok ? 'var(--jo-success-bright)' : 'var(--jo-warning)' }}>{postMsg.text}</div>
            )}
            <div style={{ fontSize: '10px', color: 'var(--jo-faint)' }}>
              Legs end at the warehouse: collections fill the van → drop off, then deploy legs reload.
            </div>
          </div>
        </div>

        {/* footer */}
        <div style={{ padding: '12px 18px', borderTop: '1px solid var(--jo-border)', flexShrink: 0 }}>
          <button className="jo-btn" style={{ width: '100%', justifyContent: 'center' }} onClick={onClose}>Close route</button>
        </div>
      </div>
    </div>
  );
}
