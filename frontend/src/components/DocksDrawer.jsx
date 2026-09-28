import React, { useEffect, useState } from 'react';
import { CircleAlert, Plug } from 'lucide-react';

const API_BASE = '/api/v1';

function Tile({ label, value, sub, color, bar, barColor }) {
  return (
    <div className="jo-card" style={{ flex: 1, minWidth: '124px' }}>
      <div className="jo-label">{label}</div>
      <div className="jo-value" style={{ fontSize: '17px', color: color || 'var(--jo-fg-strong)' }}>{value}</div>
      {bar != null && (
        <div className="jo-bar" style={{ margin: '5px 0 3px' }}>
          <i style={{ width: `${Math.max(0, Math.min(100, bar))}%`, background: barColor || 'var(--jo-primary)' }} />
        </div>
      )}
      {sub && <div style={{ fontSize: '10px', color: 'var(--jo-faint)' }}>{sub}</div>}
    </div>
  );
}

export default function DocksDrawer({ isOpen, onClose, onSelectStation }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState('stations');

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    fetch(`${API_BASE}/docks/summary`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [isOpen]);

  if (!isOpen) return null;

  const t = data?.totals || {};
  const issues = data?.issues || [];
  const byType = issues.reduce((acc, i) => {
    acc[i.type] = (acc[i.type] || 0) + 1;
    return acc;
  }, {});

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 62, display: 'flex',
      justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(6px)',
    }}>
      <div style={{
        width: '100%', maxWidth: '620px', backgroundColor: 'var(--jo-bg)',
        borderLeft: '1px solid var(--jo-border)', padding: '20px',
        display: 'flex', flexDirection: 'column', gap: '12px', overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Plug size={16} strokeWidth={1.75} color="var(--jo-primary)" />
              <h2 className="jo-heading" style={{ fontSize: '15px', margin: 0 }}>Hardware docks</h2>
            </div>
            <p style={{ fontSize: '11px', color: 'var(--jo-subtle)', margin: '4px 0 0 0' }}>
              {loading && !data ? 'loading…' : `${t.docks || 0} docks across ${data?.stations?.length || 0} stations`}
            </p>
          </div>
          <button className="jo-btn jo-btn-ghost" onClick={onClose}>✕</button>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <Tile label="Docks" value={t.docks ?? '—'} sub={`${data?.stations?.length || 0} stations`} />
          <Tile
            label="Occupied"
            value={`${t.occupied ?? '—'}`}
            sub={`${t.docks ? Math.round((t.occupied / t.docks) * 100) : 0}% of docks`}
            bar={t.docks ? (t.occupied / t.docks) * 100 : 0}
            barColor="var(--jo-primary)"
          />
          <Tile label="Vacant" value={t.vacant ?? '—'} color="var(--jo-success-bright)" sub="rentable capacity" />
          <Tile
            label="Telemetry coverage"
            value={`${data?.telemetry_coverage_pct ?? 0}%`}
            color={(data?.telemetry_coverage_pct ?? 0) > 50 ? 'var(--jo-success-bright)' : 'var(--jo-warning)'}
            sub={`${t.telemetry ?? 0} docks report a bike`}
            bar={data?.telemetry_coverage_pct ?? 0}
            barColor="var(--jo-info)"
          />
          <Tile label="Charging now" value={t.charging ?? '—'} color="var(--jo-success-bright)" sub="docks charging" />
          <Tile
            label="Dock disputes"
            value={issues.length}
            color={issues.length ? 'var(--jo-danger-bright)' : 'var(--jo-success-bright)'}
            sub="dock vs bike telemetry"
          />
        </div>

        <div style={{ display: 'flex', gap: '4px', background: 'var(--jo-surface)', border: '1px solid var(--jo-border)', borderRadius: 'var(--jo-radius)', padding: '3px' }}>
          {[['stations', 'By station'], ['issues', `Dock issues (${issues.length})`]].map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              style={{
                padding: '6px 12px', borderRadius: '7px', border: 'none', cursor: 'pointer',
                fontSize: '11px', fontWeight: 600,
                background: tab === k ? 'var(--jo-primary)' : 'transparent',
                color: tab === k ? 'var(--jo-primary-fg)' : 'var(--jo-subtle)',
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div style={{ flex: 1, overflowY: 'auto' }}>
          {tab === 'stations' && (
            <div className="jo-panel" style={{ overflow: 'hidden' }}>
              <div className="jo-thead" style={{ gridTemplateColumns: '1fr 150px 60px 74px 74px', padding: '8px 12px', background: 'var(--jo-surface-2)' }}>
                <span>Station</span><span>Occupancy</span><span>O/V</span><span>Telemetry</span><span>Charging</span>
              </div>
              {(data?.stations || []).map((s) => (
                <div
                  key={s.station_id}
                  className="jo-row"
                  onClick={() => onSelectStation && onSelectStation(s.station_id)}
                  style={{
                    gridTemplateColumns: '1fr 150px 60px 74px 74px',
                    border: 'none', borderTop: '1px solid var(--jo-border)', borderRadius: 0,
                    background: 'transparent', cursor: 'pointer',
                  }}
                >
                  <span style={{ fontSize: '12px', color: 'var(--jo-fg-strong)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.name}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span className="jo-bar" style={{ flex: 1, margin: 0 }}>
                      <i style={{ width: `${s.occupied_pct}%`, background: s.occupied_pct > 90 ? 'var(--jo-danger)' : 'var(--jo-primary)' }} />
                    </span>
                    <span className="jo-mono" style={{ fontSize: '10px', color: 'var(--jo-subtle)', width: '34px' }}>
                      {s.occupied_pct}%
                    </span>
                  </span>
                  <span className="jo-mono" style={{ fontSize: '11px', color: 'var(--jo-muted)' }}>
                    {s.occupied}/{s.total}
                  </span>
                  <span className="jo-mono" style={{ fontSize: '11px', color: s.telemetry_ports ? 'var(--jo-info-bright)' : 'var(--jo-faint)' }}>
                    {s.telemetry_ports}
                  </span>
                  <span className="jo-mono" style={{ fontSize: '11px', color: s.charging_ports ? 'var(--jo-success-bright)' : 'var(--jo-faint)' }}>
                    {s.charging_ports}
                  </span>
                </div>
              ))}
            </div>
          )}

          {tab === 'issues' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {Object.entries(byType).map(([type, n]) => (
                  <span key={type} className="jo-badge" style={{ color: 'var(--jo-warning)' }}>
                    {type} · {n}
                  </span>
                ))}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--jo-subtle)' }}>
                A dispute is where the dock hardware and the bike's own telemetry disagree — i.e. the
                dock reports occupied but legacy knows no bike in it (or a bike claims a vacant dock).
              </div>
              {issues.slice(0, 200).map((i, idx) => (
                <div key={idx} className="jo-card" style={{ padding: '9px 12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <CircleAlert size={13} strokeWidth={1.75} color={i.type === 'BIKE_CLAIMS_VACANT_PORT' ? 'var(--jo-danger-bright)' : 'var(--jo-warning)'} />
                    <span className="jo-mono" style={{ fontSize: '11px', color: 'var(--jo-fg-strong)' }}>{i.port_id}</span>
                    <span style={{ fontSize: '11px', color: 'var(--jo-muted)' }}>
                      {i.bike_name ? `bike ${i.bike_name}` : 'bike unknown'}
                    </span>
                    <span style={{ fontSize: '10px', color: 'var(--jo-faint)', marginLeft: 'auto' }}>
                      {i.station_name}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <button className="jo-btn" style={{ width: '100%', justifyContent: 'center' }} onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
