import React, { useEffect, useState } from 'react';

const API_BASE = '/api/v1';

const ACTION_STYLE = {
  DEPLOY_STOCK: { color: 'var(--jo-info-bright)', bg: 'rgba(67, 133, 190, 0.14)' },
  INSPECT_ON_SITE: { color: 'var(--jo-warning)', bg: 'rgba(218, 112, 44, 0.14)' },
  COLLECT_TO_VAN: { color: 'var(--jo-danger-bright)', bg: 'rgba(209, 77, 65, 0.14)' },
};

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

  const steps = routeManifest?.manifest || routeManifest?.steps || [];
  const totalLifts = routeManifest?.total_lifts ?? 0;
  const maxCeiling = routeManifest?.max_lift_ceiling || dispatchParams.custom_max_lifts || 30;

  useEffect(() => {
    if (routeManifest?.slack_route) setRouteText(routeManifest.slack_route);
  }, [routeManifest]);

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
      if (r.ok) setPostMsg({ ok: true, text: '✔ Posted to the field channel' });
      else setPostMsg({ ok: false, text: d.detail || 'Could not post to Slack' });
    } catch (e) {
      setPostMsg({ ok: false, text: 'Network error posting to Slack' });
    } finally {
      setPosting(false);
    }
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center',
      justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.8)', backdropFilter: 'blur(8px)',
    }}>
      <div style={{
        width: '94%', maxWidth: '1120px', maxHeight: '92vh', backgroundColor: 'var(--jo-surface)',
        borderRadius: '14px', border: '1px solid var(--jo-border)', padding: '20px',
        display: 'flex', flexDirection: 'column', gap: '14px', overflow: 'hidden',
      }}>
        {/* header */}
        <div style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
          borderBottom: '1px solid var(--jo-border)', paddingBottom: '12px',
        }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="jo-label" style={{ color: 'var(--jo-primary)' }}>CVRP dispatch engine</span>
              <span className="jo-badge" style={{ color: 'var(--jo-muted)' }}>
                {dispatchParams.custom_max_lifts || 30}-lift cap
              </span>
            </div>
            <h2 className="jo-heading" style={{ fontSize: '17px', margin: '4px 0 0 0' }}>
              Route — {dispatchParams.associate_name}
            </h2>
          </div>
          <button onClick={onClose} className="jo-btn jo-btn-ghost">✕</button>
        </div>

        {/* controls */}
        <div className="jo-card" style={{
          display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr 1fr auto', gap: '10px', alignItems: 'end',
        }}>
          <div>
            <label className="jo-label">Vehicle</label>
            <select
              className="jo-select"
              style={{ width: '100%', marginTop: '4px' }}
              value={dispatchParams.vehicle_type}
              onChange={(e) => setDispatchParams({ ...dispatchParams, vehicle_type: e.target.value })}
            >
              <option value="TRUCK">Box truck (24)</option>
              <option value="UHAUL">U-Haul (11)</option>
              <option value="VAN">Van (9)</option>
            </select>
          </div>
          <div>
            <label className="jo-label">Assigned driver</label>
            <input
              className="jo-input"
              style={{ width: '100%', marginTop: '4px' }}
              value={dispatchParams.associate_name}
              onChange={(e) => setDispatchParams({ ...dispatchParams, associate_name: e.target.value })}
            />
          </div>
          <div>
            <label className="jo-label">Initial stock</label>
            <input
              className="jo-input"
              type="number"
              style={{ width: '100%', marginTop: '4px' }}
              value={dispatchParams.warehouse_functional_stock}
              onChange={(e) => setDispatchParams({ ...dispatchParams, warehouse_functional_stock: e.target.value })}
            />
          </div>
          <div>
            <label className="jo-label">Max lifts</label>
            <input
              className="jo-input"
              type="number"
              style={{ width: '100%', marginTop: '4px' }}
              value={dispatchParams.custom_max_lifts || 30}
              onChange={(e) => setDispatchParams({ ...dispatchParams, custom_max_lifts: Number(e.target.value) })}
            />
          </div>
          <button onClick={onRecalculate} disabled={loading} className="jo-btn jo-btn-primary">
            {loading ? 'Optimizing…' : 'Re-calculate'}
          </button>
        </div>

        {/* metrics */}
        <div style={{
          display: 'flex', gap: '18px', alignItems: 'center', flexWrap: 'wrap',
          padding: '9px 14px', borderRadius: 'var(--jo-radius)',
          background: 'var(--jo-surface-2)', border: '1px solid var(--jo-border)',
          fontSize: '12px', color: 'var(--jo-muted)',
        }}>
          <span>Stops <strong className="jo-value">{steps.length}</strong></span>
          <span>
            Lifts <strong style={{ color: totalLifts >= maxCeiling ? 'var(--jo-danger-bright)' : 'var(--jo-primary)' }}>
              {totalLifts} / {maxCeiling}
            </strong>
          </span>
          <span>Final cargo <strong className="jo-value">{routeManifest?.final_van_cargo || 0} bikes</strong></span>
        </div>

        {/* two panes: manifest + slack route */}
        <div style={{ display: 'flex', gap: '14px', flex: 1, minHeight: 0, flexWrap: 'wrap' }}>
          {/* manifest */}
          <div style={{
            flex: '1.5 1 420px', minHeight: 0, display: 'flex', flexDirection: 'column',
            border: '1px solid var(--jo-border)', borderRadius: 'var(--jo-radius)', overflow: 'hidden',
          }}>
            <div className="jo-thead" style={{ gridTemplateColumns: '40px 130px 1fr 1fr 80px', padding: '9px 12px', background: 'var(--jo-surface-2)' }}>
              <span>#</span><span>Action</span><span>Target</span><span>Details</span><span>Load</span>
            </div>
            <div style={{ overflowY: 'auto', flex: 1 }}>
              {steps.length === 0 ? (
                <div style={{ padding: '30px', textAlign: 'center', color: 'var(--jo-subtle)', fontSize: '12px' }}>
                  No stops required — fleet balanced.
                </div>
              ) : steps.map((step, idx) => {
                const a = ACTION_STYLE[step.type] || ACTION_STYLE.COLLECT_TO_VAN;
                return (
                  <div key={idx} className="jo-row" style={{
                    gridTemplateColumns: '40px 130px 1fr 1fr 80px',
                    border: 'none', borderTop: '1px solid var(--jo-border)', borderRadius: 0,
                    background: 'transparent',
                  }}>
                    <span className="jo-mono" style={{ color: 'var(--jo-primary)', fontSize: '11px' }}>
                      {step.step || idx + 1}
                    </span>
                    <span className="jo-badge" style={{ color: a.color, background: a.bg, justifySelf: 'start' }}>
                      {step.type}
                    </span>
                    <span style={{ color: 'var(--jo-fg-strong)', fontSize: '12px' }}>{step.target}</span>
                    <span style={{ color: 'var(--jo-subtle)', fontSize: '11px' }}>{step.details}</span>
                    <span className="jo-mono" style={{ color: 'var(--jo-info-bright)', fontSize: '11px' }}>
                      {step.van_cargo || '—'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* slack route */}
          <div style={{ flex: '1 1 320px', display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="jo-label">Route message (editable)</span>
            </div>
            <textarea
              value={routeText}
              onChange={(e) => setRouteText(e.target.value)}
              spellCheck={false}
              style={{
                flex: 1, minHeight: '260px', resize: 'vertical',
                background: 'var(--jo-bg)', border: '1px solid var(--jo-border)',
                borderRadius: 'var(--jo-radius)', color: 'var(--jo-fg)',
                fontFamily: 'var(--jo-font-mono)', fontSize: '12px', lineHeight: 1.6,
                padding: '12px', outline: 'none',
              }}
            />
            <div style={{ display: 'flex', gap: '8px' }}>
              <button onClick={copy} className="jo-btn jo-btn-primary" style={{ flex: 1 }}>
                {copied ? '✔ Copied' : '📋 Copy for Slack'}
              </button>
              <button onClick={postToSlack} disabled={posting} className="jo-btn jo-btn-ghost" style={{ flex: 1 }}>
                {posting ? '⏳ Sending…' : '# Send to channel'}
              </button>
            </div>
            {postMsg && (
              <div style={{
                fontSize: '11px', color: postMsg.ok ? 'var(--jo-success-bright)' : 'var(--jo-warning)',
              }}>
                {postMsg.text}
              </div>
            )}
            <div style={{ fontSize: '10px', color: 'var(--jo-faint)' }}>
              Copy pastes straight into Slack. “Send to channel” auto-posts if a Slack bot token is
              configured (see README/env).
            </div>
          </div>
        </div>

        <button onClick={onClose} className="jo-btn" style={{ width: '100%', justifyContent: 'center' }}>
          Close route
        </button>
      </div>
    </div>
  );
}
