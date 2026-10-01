import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Brain,
  Clock,
  TrendingUp,
  TriangleAlert,
  Film,
  DollarSign,
} from 'lucide-react';

import { formatWhen, darkTile, gmapsLink } from '../utils/geo.js';
import { rowActivation } from '../utils/a11y.js';

const API_BASE = '/api/v1';

const STATE_COLORS = {
  RENTABLE: '#879a39',
  IN_TRANSIT: '#4385be',
  FLAGGED_COLLECT: '#d14d41',
  FLAGGED_INSPECT: '#4385be',
  FLAGGED_SERVICE_ON_SITE: '#da702c',
  ADMIN_DOCKED: '#8b7ec8',
  DOCKED_UNRENTABLE: '#b7b1a4',
  LOST_SUSPECT: '#d14d41',
  ABANDONED_SUSPECT: '#da702c',
  IDLE_UNDOCKED: '#6f6e69',
  OFFLINE: '#575653',
  IDLE: '#575653',
};

// Human labels for the estimator's internal state keys. The raw key stays on
// the title attribute so nothing is lost, but the UI never shows
// FLAGGED_SERVICE_ON_SITE to a supervisor.
const STATE_LABELS = {
  RENTABLE: 'Rentable',
  IN_TRANSIT: 'In Transit',
  FLAGGED_COLLECT: 'Collect',
  FLAGGED_INSPECT: 'Inspect',
  FLAGGED_SERVICE_ON_SITE: 'Service On Site',
  ADMIN_DOCKED: 'Admin Docked',
  DOCKED_UNRENTABLE: 'Docked',
  LOST_SUSPECT: 'Lost?',
  ABANDONED_SUSPECT: 'Abandoned?',
  IDLE_UNDOCKED: 'Idle · Undocked',
  OFFLINE: 'Offline',
  IDLE: 'Idle',
};

const stateLabel = (s) => STATE_LABELS[s] || s || '—';

const VIEWS = [
  ['states', Brain, 'States'],
  ['sla', Clock, 'SLA'],
  ['forecast', TrendingUp, 'Forecast'],
  ['anomalies', TriangleAlert, 'Anomalies'],
  ['rentals', Activity, 'Rentals'],
  ['economics', DollarSign, 'Economics'],
  ['replay', Film, 'Replay'],
];

const RENTAL_STATE = {
  ACTIVE: { label: 'Active', color: 'var(--jo-success-bright)' },
  RESERVED: { label: 'Reserved', color: 'var(--jo-info-bright)' },
  COMPLETED: { label: 'Completed', color: 'var(--jo-subtle)' },
  RESERVATION_EXPIRED: { label: 'Reservation expired', color: 'var(--jo-warning)' },
  RESERVATION_CANCELLED: { label: 'Reservation cancelled', color: 'var(--jo-danger-bright)' },
  CANCELLED: { label: 'Cancelled', color: 'var(--jo-danger-bright)' },
  FAILED: { label: 'Failed', color: 'var(--jo-danger-bright)' },
};

const rentalState = (status) =>
  RENTAL_STATE[(status || '').toUpperCase()] || { label: status || '—', color: 'var(--jo-muted)' };

const RENTALS_COLS = '72px 122px 104px minmax(0,1fr) 62px';

const STATES_COLS = '104px 156px 50px 50px 54px 58px 1fr 36px';

function fmtEta(min) {
  if (min == null) return '—';
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  return `${h}h ${min % 60}m`;
}
const SLA_COLS = '104px 132px 66px 1fr 92px 82px';
const FORECAST_COLS = '1fr 150px 78px 128px 66px 82px';
const ANOM_COLS = '104px 160px 66px 1fr 82px';
const REPLAY_COLS = '150px 176px 1fr 120px';
const ECON_COLS = '104px 118px 66px 80px 84px 84px 82px';

function RowTable({ headers, columns, rows, rowKey, renderCells, selectedKey, onSelect, empty, style }) {
  return (
    <div className="jo-panel" style={{ overflowY: 'auto', overflowX: 'hidden', ...(style || {}) }}>
      <div
        className="jo-thead"
        style={{ gridTemplateColumns: columns, padding: '9px 12px', background: 'var(--jo-surface-2)', position: 'sticky', top: 0, zIndex: 1 }}
      >
        {headers.map((h, i) => <span key={i}>{h}</span>)}
      </div>
      {rows.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '36px 20px', color: 'var(--jo-subtle)', fontSize: '12px' }}>{empty}</div>
      ) : rows.map((row) => {
        const key = rowKey(row);
        return (
          <div
            key={key}
            className="jo-row"
            data-selected={selectedKey === key}
            {...rowActivation(() => onSelect(selectedKey === key ? null : row))}
            style={{
              gridTemplateColumns: columns,
              border: 'none',
              borderTop: '1px solid var(--jo-border)',
              borderRadius: 0,
              background: 'transparent',
              cursor: 'pointer',
            }}
          >
            {renderCells(row)}
          </div>
        );
      })}
    </div>
  );
}

function Meter({ pct, color, label, value }) {
  return (
    <div style={{ marginBottom: '2px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11.5px' }}>
        <span className="jo-k">{label}</span>
        <span className="jo-v">{value}</span>
      </div>
      <div className="jo-meter">
        <i style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color }} />
      </div>
    </div>
  );
}

function KVList({ rows }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {rows.map(([k, v]) => (
        <div className="jo-kv" key={k}>
          <span className="jo-k">{k}</span>
          <span className="jo-v">{v ?? '—'}</span>
        </div>
      ))}
    </div>
  );
}

function InspectorMap({ lat, lng, accent, show, label }) {
  if (!show || lat == null) return null;
  const tile = darkTile(lat, lng);
  if (!tile) return null;
  return (
    <div style={{ position: 'relative', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--jo-border)', height: '170px', background: 'var(--jo-bg)' }}>
      <img src={tile.url} alt="map" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', filter: 'saturate(0.85) brightness(0.92)' }} />
      <span style={{ position: 'absolute', left: `${(tile.px / tile.size) * 100}%`, top: `${(tile.py / tile.size) * 100}%`, transform: 'translate(-50%,-50%)', width: '11px', height: '11px', borderRadius: '50%', background: accent, border: '2px solid var(--jo-fg-strong)', boxShadow: '0 0 0 3px rgba(0,0,0,0.45)' }} />
      <span style={{ position: 'absolute', right: '8px', bottom: '6px', fontSize: '9px', color: 'var(--jo-muted)', background: 'rgba(16,15,15,0.72)', borderRadius: '4px', padding: '1px 5px' }}>
        {label || 'dark'} · {tile.zoom} · {lat.toFixed(5)}, {lng.toFixed(5)}
      </span>
    </div>
  );
}

function BarRow({ values, max, color }) {
  const m = max || Math.max(1, ...values);
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: '3px', height: '46px' }}>
      {values.map((v, i) => (
        <span key={i} title={String(v)} style={{ width: '10px', height: `${Math.max(2, (v / m) * 44)}px`, background: color, borderRadius: '2px', opacity: 0.85 }} />
      ))}
    </div>
  );
}

export default function OpsIntel({ onSelectBike }) {
  const [view, setView] = useState('states');
  const [bikes, setBikes] = useState(null);
  const [sla, setSla] = useState(null);
  const [forecast, setForecast] = useState(null);
  const [fleet, setFleet] = useState(null);
  const [stateFilter, setStateFilter] = useState('ALL');
  const [anomaliesOnly, setAnomaliesOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [breachedOnly, setBreachedOnly] = useState(false);
  const [alertsOnly, setAlertsOnly] = useState(true);
  const [selected, setSelected] = useState(null);
  const [showPreviews, setShowPreviews] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [replayType, setReplayType] = useState('bike');
  const [replayId, setReplayId] = useState('');
  const [replayHours, setReplayHours] = useState(24);
  const [replay, setReplay] = useState(null);
  const [replayEvent, setReplayEvent] = useState(null);
  const [replaying, setReplaying] = useState(false);
  const [etaById, setEtaById] = useState({});
  const [economics, setEconomics] = useState(null);
  const [rentalStateFilter, setRentalStateFilter] = useState('ALL');
  const [rentals, setRentals] = useState(null);

  useEffect(() => { setSelected(null); }, [view]);

  useEffect(() => {
    if (view !== 'states') return;
    const params = new URLSearchParams();
    if (stateFilter !== 'ALL') params.set('state', stateFilter);
    if (anomaliesOnly) params.set('anomalies_only', 'true');
    if (search.trim()) params.set('search', search.trim());
    params.set('limit', '300');
    fetch(`${API_BASE}/insights/bikes?` + params.toString()).then((r) => (r.ok ? r.json() : null)).then(setBikes).catch(() => {});
  }, [view, stateFilter, anomaliesOnly, search]);

  useEffect(() => {
    if (view !== 'sla') return;
    fetch(`${API_BASE}/insights/sla?breached_only=${breachedOnly}&limit=300`).then((r) => (r.ok ? r.json() : null)).then(setSla).catch(() => {});
  }, [view, breachedOnly]);

  useEffect(() => {
    if (view !== 'forecast') return;
    fetch(`${API_BASE}/insights/stations/forecast?alerts_only=${alertsOnly}`).then((r) => (r.ok ? r.json() : null)).then(setForecast).catch(() => {});
  }, [view, alertsOnly]);

  useEffect(() => {
    if (view !== 'anomalies') return;
    fetch(`${API_BASE}/insights/fleet`).then((r) => (r.ok ? r.json() : null)).then(setFleet).catch(() => {});
  }, [view]);

  useEffect(() => {
    if (view !== 'states') return;
    fetch(`${API_BASE}/ops/battery-eta`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const m = {};
        for (const row of d?.items || []) m[row.bike_id] = row;
        setEtaById(m);
      })
      .catch(() => {});
  }, [view]);

  useEffect(() => {
    if (view !== 'economics') return;
    fetch(`${API_BASE}/ops/economics?days=30`).then((r) => (r.ok ? r.json() : null)).then(setEconomics).catch(() => {});
  }, [view]);

  useEffect(() => {
    if (view !== 'rentals') return;
    const p = new URLSearchParams({ limit: '100' });
    if (rentalStateFilter !== 'ALL') p.set('status', rentalStateFilter);
    fetch(`${API_BASE}/rentals/feed?` + p.toString()).then((r) => (r.ok ? r.json() : null)).then(setRentals).catch(() => {});
  }, [view, rentalStateFilter]);

  const total = bikes?.total || fleet?.total || 0;

  const runReplay = async () => {
    if (!replayId.trim()) return;
    setReplaying(true);
    try {
      const r = await fetch(`${API_BASE}/replay?entity_type=${replayType}&entity_id=${replayId.trim()}&hours=${replayHours}&limit=400`);
      if (r.ok) { setReplay(await r.json()); setReplayEvent(null); }
    } finally {
      setReplaying(false);
    }
  };

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await fetch(`${API_BASE}/insights/refresh?forecasts=true`, { method: 'POST' });
      const r = await fetch(`${API_BASE}/insights/fleet`);
      if (r.ok) setFleet(await r.json());
      if (view === 'states') {
        const p = new URLSearchParams({ limit: '300' });
        if (stateFilter !== 'ALL') p.set('state', stateFilter);
        const rb = await fetch(`${API_BASE}/insights/bikes?` + p.toString());
        if (rb.ok) setBikes(await rb.json());
      }
    } finally {
      setRefreshing(false);
    }
  };

  const segments = useMemo(
    () => Object.entries(bikes?.distribution || fleet?.distribution || {}).sort((a, b) => b[1] - a[1]),
    [bikes, fleet]
  );

  return (
    <div className="jo-split">
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '14px 20px 10px', flexWrap: 'wrap' }}>
          <span className="jo-heading" style={{ fontSize: '15px' }}>Ops Intel</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px', background: 'var(--jo-surface)', border: '1px solid var(--jo-border)', borderRadius: 'var(--jo-radius)', padding: '3px' }}>
            {VIEWS.map(([key, Icon, label]) => (
              <button
                key={key}
                onClick={() => setView(key)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '6px',
                  padding: '5px 11px', borderRadius: '7px', border: 'none', cursor: 'pointer',
                  fontFamily: 'inherit', fontSize: '11.5px', fontWeight: 600,
                  background: view === key ? 'var(--jo-primary)' : 'transparent',
                  color: view === key ? 'var(--jo-primary-fg)' : 'var(--jo-subtle)',
                }}
              >
                <Icon size={13} strokeWidth={1.75} />
                {label}
              </button>
            ))}
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--jo-muted)', cursor: 'pointer', marginLeft: 'auto' }}>
            <input type="checkbox" checked={showPreviews} onChange={(e) => setShowPreviews(e.target.checked)} />
            Map previews
          </label>
          <button className="jo-btn jo-btn-ghost" onClick={refreshAll} disabled={refreshing} style={{ fontSize: '11px' }}>
            {refreshing ? 'Recomputing…' : 'Recompute intel'}
          </button>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 20px 16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {/* ---------------- STATES ---------------- */}
          {view === 'states' && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                <div className="jo-stack-bar">
                  {segments.map(([s, n]) => (
                    <span
                      key={s}
                      title={`${s} · ${n}`}
                      onClick={() => setStateFilter(stateFilter === s ? 'ALL' : s)}
                      style={{ width: `${(n / (total || 1)) * 100}%`, background: STATE_COLORS[s] || '#6f6e69' }}
                    />
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button className="jo-chip" data-active={stateFilter === 'ALL'} onClick={() => setStateFilter('ALL')}>
                    All <span style={{ color: 'var(--jo-faint)' }}>{total}</span>
                  </button>
                  {segments.map(([s, n]) => (
                    <button key={s} className="jo-chip" data-active={stateFilter === s} title={s} onClick={() => setStateFilter(stateFilter === s ? 'ALL' : s)}>
                      <span style={{ width: 7, height: 7, borderRadius: '50%', background: STATE_COLORS[s] || '#6f6e69' }} />
                      {stateLabel(s)} <span style={{ color: 'var(--jo-faint)' }}>{n}</span>
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <input className="jo-input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="🔎 Bike code" style={{ minWidth: '180px' }} />
                  <button className="jo-chip" data-active={anomaliesOnly} onClick={() => setAnomaliesOnly((v) => !v)}>Anomalies only</button>
                  <span style={{ fontSize: '11px', color: 'var(--jo-faint)' }}>
                    {bikes ? `${bikes.items.length} shown · ${bikes.changed_since_last || 0} state changes since last pass` : 'loading…'}
                  </span>
                </div>
              </div>

              <RowTable
                headers={['Bike', 'Believed state', 'Conf', 'Health', 'Battery', 'ETA', 'Issues', '']}
                columns={STATES_COLS}
                rows={bikes?.items || []}
                rowKey={(b) => b.bike_id}
                selectedKey={selected?.bike_id}
                onSelect={setSelected}
                empty="No bikes match."
                renderCells={(b) => {
                  const color = STATE_COLORS[b.believed_state] || 'var(--jo-muted)';
                  return (
                    <>
                      <span className="jo-mono" style={{ color: 'var(--jo-fg-strong)', fontSize: '12px' }}>{b.bike_name}</span>
                      <span style={{ justifySelf: 'start', minWidth: 0, width: '100%', overflow: 'hidden' }}>
                        <span
                          className="jo-badge"
                          title={b.believed_state}
                          style={{
                            color,
                            background: 'var(--jo-surface-2)',
                            maxWidth: '100%',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {stateLabel(b.believed_state)}
                        </span>
                      </span>
                      <span className="jo-mono" style={{ fontSize: '11px', color: 'var(--jo-muted)' }}>{Math.round((b.confidence || 0) * 100)}%</span>
                      <span className="jo-mono" style={{ fontSize: '11px', color: b.health_score < 60 ? 'var(--jo-danger-bright)' : 'var(--jo-muted)' }}>{b.health_score}</span>
                      <span className="jo-mono" style={{ fontSize: '11px', color: (b.battery_pct ?? 100) < 20 ? 'var(--jo-danger-bright)' : 'var(--jo-muted)' }}>{b.battery_pct ?? '—'}%</span>
                      {(() => {
                        const eta = etaById[b.bike_id];
                        const urgent = eta && eta.eta_min != null && eta.eta_min <= 30;
                        return (
                          <span className="jo-mono" title={eta?.moving ? 'moving — live speed' : 'parked — estimated at 15 km/h'} style={{ fontSize: '11px', color: urgent ? 'var(--jo-danger-bright)' : 'var(--jo-muted)' }}>
                            {eta ? fmtEta(eta.eta_min) : '—'}
                          </span>
                        );
                      })()}
                      <span style={{ minWidth: 0, fontSize: '10px', color: 'var(--jo-warning)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {(b.anomalies || []).join(' · ') || '—'}
                      </span>
                      <button className="jo-btn jo-btn-ghost" aria-label="Open telemetry" title="Open telemetry" style={{ padding: '2px 7px', fontSize: '11px', justifySelf: 'end' }} onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(b.bike_id); }}>
                        ›
                      </button>
                    </>
                  );
                }}
              />
            </>
          )}

          {/* ---------------- SLA ---------------- */}
          {view === 'sla' && (
            <>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <button className="jo-chip" data-active={breachedOnly} onClick={() => setBreachedOnly((v) => !v)}>Breached only</button>
                <span style={{ fontSize: '11px', color: 'var(--jo-faint)' }}>
                  SLA: Collect 24h · Service On Site 48h · Inspect 72h · Admin Dock 96h
                </span>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {[
                  ['Open flags', sla?.summary?.open, 'var(--jo-fg-strong)'],
                  ['Breached', sla?.summary?.breached, 'var(--jo-warning)'],
                  ['Critical (2×)', sla?.summary?.critical, 'var(--jo-danger-bright)'],
                  ['Untouched', sla?.summary?.untouched, 'var(--jo-muted)'],
                ].map(([l, v, c]) => (
                  <div key={l} className="jo-card" style={{ flex: 1, minWidth: '128px' }}>
                    <div className="jo-label">{l}</div>
                    <div className="jo-value" style={{ fontSize: '17px', color: c }}>{v ?? '—'}</div>
                  </div>
                ))}
              </div>
              <RowTable
                headers={['Bike', 'Flag', 'Age', 'SLA', 'Status', '']}
                columns={SLA_COLS}
                rows={sla?.items || []}
                rowKey={(r) => r.bike_id}
                selectedKey={selected?.bike_id}
                onSelect={setSelected}
                empty="No open flags."
                renderCells={(r) => {
                  const pct = Math.min(100, Math.round(((r.age_minutes || 0) / (r.sla_minutes || 1)) * 100));
                  const color = r.critical ? 'var(--jo-danger)' : r.breached ? 'var(--jo-warning)' : 'var(--jo-success)';
                  return (
                    <>
                      <span className="jo-mono" style={{ color: 'var(--jo-fg-strong)', fontSize: '12px' }}>{r.bike_name}</span>
                      <span style={{ fontSize: '11px', color: 'var(--jo-muted)' }}>{r.flag_type}</span>
                      <span className="jo-mono" style={{ fontSize: '11px', color }}>{r.age_hours}h</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span className="jo-bar" style={{ flex: 1, margin: 0 }}><i style={{ width: `${pct}%`, background: color }} /></span>
                        <span className="jo-mono" style={{ fontSize: '10px', color: 'var(--jo-faint)', width: '46px' }}>{r.sla_minutes / 60}h</span>
                      </span>
                      <span style={{ fontSize: '10px', color: r.breached ? 'var(--jo-warning)' : 'var(--jo-faint)' }}>
                        {r.critical ? 'CRITICAL' : r.breached ? 'BREACHED' : 'on track'} · {r.action_count} acts
                      </span>
                      <button className="jo-btn jo-btn-ghost" style={{ padding: '3px 8px', fontSize: '10px', justifySelf: 'end' }} onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(r.bike_id); }}>
                        Telemetry
                      </button>
                    </>
                  );
                }}
              />
            </>
          )}

          {/* ---------------- FORECAST ---------------- */}
          {view === 'forecast' && (
            <>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <button className="jo-chip" data-active={alertsOnly} onClick={() => setAlertsOnly((v) => !v)}>Alerts only</button>
                <span style={{ fontSize: '11px', color: 'var(--jo-faint)' }}>
                  Projection = next {forecast?.summary?.horizon_hours ?? 12}h from hour-of-week rental history (28d)
                </span>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {[
                  ['Stations', forecast?.summary?.stations, 'var(--jo-fg-strong)'],
                  ['Stockout alerts', forecast?.summary?.stockout_alerts, 'var(--jo-danger-bright)'],
                  ['Overcapacity', forecast?.summary?.overcapacity_alerts, 'var(--jo-warning)'],
                ].map(([l, v, c]) => (
                  <div key={l} className="jo-card" style={{ flex: 1, minWidth: '128px' }}>
                    <div className="jo-label">{l}</div>
                    <div className="jo-value" style={{ fontSize: '17px', color: c }}>{v ?? '—'}</div>
                  </div>
                ))}
              </div>
              <RowTable
                headers={['Station', 'Occupancy', 'Rentable', 'Stockout', 'Conf', '']}
                columns={FORECAST_COLS}
                rows={forecast?.items || []}
                rowKey={(s) => s.station_id}
                selectedKey={selected?.station_id}
                onSelect={setSelected}
                empty="No stations."
                renderCells={(s) => (
                  <>
                    <span style={{ fontSize: '12px', color: 'var(--jo-fg-strong)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span className="jo-bar" style={{ flex: 1, margin: 0 }}>
                        <i style={{ width: `${s.total_docks ? (s.occupied_now / s.total_docks) * 100 : 0}%`, background: s.stockout_at ? 'var(--jo-danger)' : 'var(--jo-primary)' }} />
                      </span>
                      <span className="jo-mono" style={{ fontSize: '10px', color: 'var(--jo-subtle)', width: '42px' }}>{s.occupied_now}/{s.total_docks}</span>
                    </span>
                    <span className="jo-mono" style={{ fontSize: '11px', color: s.rentable_now <= 2 ? 'var(--jo-danger-bright)' : 'var(--jo-muted)' }}>{s.rentable_now}</span>
                    <span style={{ fontSize: '10.5px', color: s.stockout_at ? 'var(--jo-danger-bright)' : 'var(--jo-faint)' }}>
                      {s.stockout_at ? formatWhen(s.stockout_at) : s.already_low ? 'already low' : '—'}
                    </span>
                    <span className="jo-mono" style={{ fontSize: '11px', color: 'var(--jo-muted)' }}>{Math.round((s.confidence || 0) * 100)}%</span>
                    <span style={{ fontSize: '10px', color: 'var(--jo-faint)', justifySelf: 'end' }}>{s.history_rentals} fl</span>
                  </>
                )}
              />
            </>
          )}

          {/* ---------------- ANOMALIES ---------------- */}
          {view === 'anomalies' && (
            <>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {[
                  ['Stream health', fleet?.stream_health?.status, fleet?.stream_health?.status === 'OK' ? 'var(--jo-success-bright)' : 'var(--jo-danger-bright)'],
                  ['Events 24h', fleet?.stream_health?.last_24h_events, 'var(--jo-fg-strong)'],
                  ['Daily baseline', fleet?.stream_health?.daily_baseline, 'var(--jo-muted)'],
                  ['Ratio', fleet?.stream_health?.ratio, 'var(--jo-info-bright)'],
                ].map(([l, v, c]) => (
                  <div key={l} className="jo-card" style={{ flex: 1, minWidth: '128px' }}>
                    <div className="jo-label">{l}</div>
                    <div className="jo-value" style={{ fontSize: '16px', color: c }}>{v ?? '—'}</div>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {Object.entries(fleet?.anomaly_counts || {}).map(([a, n]) => (
                  <span key={a} className="jo-badge" style={{ color: 'var(--jo-warning)' }}>{a} · {n}</span>
                ))}
              </div>
              <RowTable
                headers={['Bike', 'Believed state', 'Health', 'Anomalies', '']}
                columns={ANOM_COLS}
                rows={fleet?.top_anomalies || []}
                rowKey={(b) => b.bike_id}
                selectedKey={selected?.bike_id}
                onSelect={setSelected}
                empty="No anomalies."
                renderCells={(b) => (
                  <>
                    <span className="jo-mono" style={{ color: 'var(--jo-fg-strong)', fontSize: '12px' }}>{b.bike_name}</span>
                    <span style={{ fontSize: '11px', color: 'var(--jo-muted)' }}>{stateLabel(b.believed_state)}</span>
                    <span className="jo-mono" style={{ fontSize: '11px', color: b.health_score < 60 ? 'var(--jo-danger-bright)' : 'var(--jo-warning)' }}>{b.health_score}</span>
                    <span style={{ fontSize: '10px', color: 'var(--jo-warning)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{(b.anomalies || []).join(' · ')}</span>
                    <button className="jo-btn jo-btn-ghost" style={{ padding: '3px 8px', fontSize: '10px', justifySelf: 'end' }} onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(b.bike_id); }}>
                      Telemetry
                    </button>
                  </>
                )}
              />
            </>
          )}

          {/* ---------------- ECONOMICS ---------------- */}
          {view === 'rentals' && (
            <>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {(() => {
                  const counts = rentals?.status_counts || {};
                  const states = ['ALL', ...Object.keys(counts).sort((a, b) => counts[b] - counts[a])];
                  return states.map((s) => {
                    const meta = s === 'ALL' ? { label: 'All', color: 'var(--jo-fg)' } : rentalState(s);
                    const n = s === 'ALL'
                      ? Object.values(counts).reduce((a, b) => a + b, 0)
                      : counts[s];
                    return (
                      <button
                        key={s}
                        className="jo-chip"
                        data-active={rentalStateFilter === s}
                        onClick={() => setRentalStateFilter(s)}
                      >
                        <span style={{ color: meta.color }}>{meta.label}</span>
                        <span className="jo-mono" style={{ color: 'var(--jo-faint)' }}>{n != null ? n.toLocaleString() : '—'}</span>
                      </button>
                    );
                  });
                })()}
              </div>
              <RowTable
                headers={['ID', 'Status', 'Vehicle', 'Customer', 'Duration']}
                columns={RENTALS_COLS}
                rows={rentals?.items || []}
                rowKey={(r) => r.id}
                selectedKey={selected?.id}
                onSelect={setSelected}
                empty="No rentals in this state."
                renderCells={(r) => {
                  const meta = rentalState(r.status);
                  const isActive = r.status === 'ACTIVE';
                  return (
                    <>
                      <span className="jo-rental-meta" style={{ fontSize: '11px' }}>#{r.id}</span>
                      <span className="jo-rental-status" data-active={isActive}>
                        <span className="jo-dot" data-active={isActive} />
                        <span style={{ color: meta.color }}>{meta.label}</span>
                      </span>
                      <span className="jo-rental-vehicle" style={{ fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.bike_name || '—'} <span className="jo-rental-meta">#{r.bike_id}</span>
                      </span>
                      <span style={{ minWidth: 0, fontSize: '11px', color: 'var(--jo-fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.customer_name || '—'} <span className="jo-rental-meta">#{r.customer_id}</span>
                      </span>
                      <span className="jo-rental-duration" data-active={isActive}>
                        {fmtEta(r.duration_minutes_live)}
                      </span>
                    </>
                  );
                }}
              />
            </>
          )}

          {view === 'economics' && (
            <>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                {[
                  ['Bikes', economics?.summary?.bikes ?? '—'],
                  ['Rentals (30d)', economics ? economics.summary.total_rentals.toLocaleString() : '—'],
                  ['Distance (30d)', economics ? `${economics.summary.total_distance_km.toLocaleString()} km` : '—'],
                  ['Avg utilisation', economics ? `${economics.summary.avg_utilisation_pct}%` : '—'],
                  ['Idle bikes', economics?.summary?.idle_bikes ?? '—'],
                ].map(([k, v]) => (
                  <div key={k} style={{ background: 'var(--jo-surface)', border: '1px solid var(--jo-border)', borderRadius: 'var(--jo-radius)', padding: '9px 14px', minWidth: '118px' }}>
                    <div style={{ fontSize: '9.5px', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--jo-faint)' }}>{k}</div>
                    <div className="jo-mono" style={{ fontSize: '17px', fontWeight: 700, color: 'var(--jo-fg-strong)', marginTop: '2px' }}>{v}</div>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                {[
                  [`Total revenue (${economics?.summary?.days ?? 30}d)`, economics?.revenue ? `$${economics.revenue.total.toLocaleString()}` : '—'],
                  ['Subscription', economics?.revenue ? `$${economics.revenue.subscription_total.toLocaleString()}` : '—'],
                  ['Overage / late fees', economics?.revenue ? `$${economics.revenue.overage_total.toLocaleString()}` : '—'],
                  ['Outstanding debt', economics?.debt ? `$${economics.debt.total_outstanding.toLocaleString()}` : '—'],
                  ['Debtors', economics?.debt?.debtors ?? '—'],
                  ['Avg debt', economics?.debt ? `$${economics.debt.avg_debt.toLocaleString()}` : '—'],
                ].map(([k, v]) => (
                  <div key={k} style={{ background: 'var(--jo-surface)', border: '1px solid var(--jo-border)', borderRadius: 'var(--jo-radius)', padding: '9px 14px', minWidth: '128px' }}>
                    <div style={{ fontSize: '9.5px', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--jo-faint)' }}>{k}</div>
                    <div className="jo-mono" style={{ fontSize: '17px', fontWeight: 700, color: 'var(--jo-fg-strong)', marginTop: '2px' }}>{v}</div>
                  </div>
                ))}
              </div>

              {(economics?.revenue?.weekly || []).length > 0 && (
                <div>
                  <div className="jo-label">Subscription revenue by week</div>
                  <BarRow values={economics.revenue.weekly.map((w) => w.subscription)} color="var(--jo-success)" />
                  <div className="jo-label" style={{ marginTop: '8px' }}>Overage revenue by week</div>
                  <BarRow values={economics.revenue.weekly.map((w) => w.overage)} color="var(--jo-primary)" />
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '9px', color: 'var(--jo-faint)', marginTop: '3px' }}>
                    <span>{economics.revenue.weekly[0]?.week}</span>
                    <span>{economics.revenue.weekly[economics.revenue.weekly.length - 1]?.week}</span>
                  </div>
                </div>
              )}

              {(economics?.debt?.top || []).length > 0 && (
                <RowTable
                  headers={['Top debtors', 'Debt']}
                  columns="1fr 120px"
                  rows={economics.debt.top}
                  rowKey={(r) => r.customer_id}
                  onSelect={() => {}}
                  empty="No outstanding debt."
                  style={{ flexShrink: 0 }}
                  renderCells={(r) => (
                    <>
                      <span style={{ fontSize: '12px', color: 'var(--jo-fg-strong)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.name} <span className="jo-rental-meta">#{r.customer_id}</span>
                      </span>
                      <span className="jo-rental-duration" style={{ textAlign: 'right', color: 'var(--jo-warning)' }}>${r.debt.toLocaleString()}</span>
                    </>
                  )}
                />
              )}

              <div style={{ fontSize: '11px', color: 'var(--jo-faint)' }}>
                <strong style={{ color: 'var(--jo-muted)' }}>Two revenue streams.</strong> Subscription = distinct pass
                purchases ({economics?.revenue?.purchases_priced ?? 0}/{economics?.revenue?.purchases_total ?? 0} priced;{' '}
                {economics?.revenue?.purchases_exact ?? 0} exact post-tax, rest catalog base price ex-tax — a bounded
                background job refines the rest). Overage = per-rental extra / late charges. Debt is over{' '}
                {economics?.debt?.customers_mirror?.toLocaleString?.() ?? '—'} of{' '}
                {economics?.debt?.customers_legacy?.toLocaleString?.() ?? '—'} customers
                {economics?.debt?.coverage_pct != null ? ` (${economics.debt.coverage_pct}%)` : ''}. Utilisation = rental
                minutes ÷ available time.
              </div>
              {[
                ['Least utilised (30d)', economics?.worst || []],
                ['Most utilised (30d)', economics?.best || []],
              ].map(([heading, rows]) => (
                <RowTable
                  key={heading}
                  headers={[heading, 'State', 'Rentals', 'Minutes', 'Distance', 'Utilisation', '']}
                  columns={ECON_COLS}
                  rows={rows}
                  rowKey={(b) => b.bike_id}
                  selectedKey={selected?.bike_id}
                  onSelect={setSelected}
                  empty={economics ? 'No data.' : 'Loading…'}
                  style={{ flexShrink: 0 }}
                  renderCells={(b) => (
                    <>
                      <span className="jo-mono" style={{ color: 'var(--jo-fg-strong)', fontSize: '12px' }}>{b.name}</span>
                      <span style={{ fontSize: '10.5px', color: 'var(--jo-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.service_state_code || '—'}</span>
                      <span className="jo-mono" style={{ fontSize: '11px', color: 'var(--jo-muted)' }}>{b.rentals}</span>
                      <span className="jo-mono" style={{ fontSize: '11px', color: 'var(--jo-muted)' }}>{b.minutes.toLocaleString()}</span>
                      <span className="jo-mono" style={{ fontSize: '11px', color: 'var(--jo-muted)' }}>{b.distance_km} km</span>
                      <span className="jo-mono" style={{ fontSize: '11px', color: b.utilisation_pct < 5 ? 'var(--jo-danger-bright)' : 'var(--jo-muted)' }}>{b.utilisation_pct}%</span>
                      <button className="jo-btn jo-btn-ghost" style={{ padding: '3px 8px', fontSize: '10px', justifySelf: 'end' }} onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(b.bike_id); }}>
                        Telemetry
                      </button>
                    </>
                  )}
                />
              ))}
            </>
          )}

          {/* ---------------- REPLAY ---------------- */}
          {view === 'replay' && (
            <>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: '2px', background: 'var(--jo-surface)', border: '1px solid var(--jo-border)', borderRadius: 'var(--jo-radius)', padding: '3px' }}>
                  {[['bike', 'Bike'], ['station', 'Station']].map(([k, l]) => (
                    <button key={k} onClick={() => setReplayType(k)} style={{
                      padding: '5px 10px', borderRadius: '7px', border: 'none', cursor: 'pointer',
                      fontFamily: 'inherit', fontSize: '11.5px', fontWeight: 600,
                      background: replayType === k ? 'var(--jo-primary)' : 'transparent',
                      color: replayType === k ? 'var(--jo-primary-fg)' : 'var(--jo-subtle)',
                    }}>{l}</button>
                  ))}
                </div>
                <input className="jo-input" value={replayId} onChange={(e) => setReplayId(e.target.value)} placeholder={replayType === 'bike' ? 'Bike code (36FUQP) or ID' : 'Station ID (e.g. 958)'} style={{ minWidth: '190px' }} />
                <select className="jo-select" value={replayHours} onChange={(e) => setReplayHours(Number(e.target.value))}>
                  <option value={6}>last 6h</option>
                  <option value={24}>last 24h</option>
                  <option value={72}>last 3d</option>
                  <option value={168}>last 7d</option>
                  <option value={336}>last 14d</option>
                </select>
                <button className="jo-btn jo-btn-primary" onClick={runReplay} disabled={replaying} style={{ fontSize: '11px' }}>
                  {replaying ? 'Loading…' : 'Load replay'}
                </button>
                {replay && (replay.resolved === false ? (
                  <span style={{ fontSize: '11px', color: 'var(--jo-warning)' }}>
                    No bike found for “{replayId.trim()}”
                  </span>
                ) : (
                  <span style={{ fontSize: '11px', color: 'var(--jo-subtle)' }}>{replay.events} events · {replay.positions} with GPS</span>
                ))}
              </div>
              {replay ? (
                <RowTable
                  headers={['Time', 'Event', 'Message', 'GPS']}
                  columns={REPLAY_COLS}
                  rows={replay.timeline}
                  rowKey={(e) => e.id}
                  selectedKey={replayEvent?.id}
                  onSelect={setReplayEvent}
                  empty={replay.resolved === false ? `No bike found for “${replayId.trim()}”.` : "No events in this window."}
                  renderCells={(e) => (
                    <>
                      <span className="jo-mono" style={{ fontSize: '10px', color: 'var(--jo-subtle)' }}>{formatWhen(e.timestamp)}</span>
                      <span className="jo-mono" style={{ fontSize: '10px', color: 'var(--jo-info-bright)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.event_type}</span>
                      <span style={{ fontSize: '11px', color: 'var(--jo-fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.message}</span>
                      <span className="jo-mono" style={{ fontSize: '10px', color: e.lat != null ? 'var(--jo-primary)' : 'var(--jo-faint)' }}>
                        {e.lat != null ? `${e.lat.toFixed(4)}, ${e.lng.toFixed(4)}` : '—'}
                      </span>
                    </>
                  )}
                />
              ) : (
                <div style={{ textAlign: 'center', padding: '40px', color: 'var(--jo-subtle)', fontSize: '12px' }}>
                  Pick a bike or station and load a replay — a scrub-style timeline over the event history.
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* ---------------- INSPECTOR ---------------- */}
      <aside className="jo-inspector-pane">
        {!selected ? (
          <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--jo-faint)', fontSize: '11.5px', maxWidth: '220px' }}>
            Select a row to inspect its telemetry, evidence and location.
          </div>
        ) : view === 'states' || view === 'anomalies' ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span className="jo-mono" style={{ fontSize: '14px', color: 'var(--jo-fg-strong)' }}>{selected.bike_name}</span>
              <span className="jo-badge" title={selected.believed_state} style={{ color: STATE_COLORS[selected.believed_state] || 'var(--jo-muted)' }}>{stateLabel(selected.believed_state)}</span>
            </div>
            <Meter label="Confidence" value={`${Math.round((selected.confidence || 0) * 100)}%`} pct={(selected.confidence || 0) * 100} color="var(--jo-primary)" />
            <Meter label="Health" value={selected.health_score} pct={selected.health_score} color={selected.health_score < 60 ? 'var(--jo-danger)' : 'var(--jo-success)'} />
            <InspectorMap lat={selected.coordinates?.lat} lng={selected.coordinates?.lng} accent={STATE_COLORS[selected.believed_state] || 'var(--jo-danger)'} show={showPreviews} label={selected.believed_state} />
            <div className="jo-label">Why — evidence</div>
            {(() => {
              const ev = Object.fromEntries((selected.evidence || []).map((e) => [e.signal, e]));
              const age = (h) => (h == null ? '—' : `${h}h`);
              return (
                <>
                  <KVList rows={[
                    ['Service state', selected.service_state_code || '—'],
                    ['Flag', selected.flag_type || '—'],
                    ['Battery', `${selected.battery_pct ?? '—'}%`],
                    ['IoT', selected.is_online === false ? 'Offline' : 'Online'],
                    ['Dock', ev.dock_status?.value || '—'],
                    ['Position age', age(ev.position_age_hours?.value)],
                    ['Last moved', age(ev.last_moved_age_hours?.value)],
                    ['Previous state', selected.prev_state || '—'],
                    ['Changed at', selected.state_changed_at ? formatWhen(selected.state_changed_at) : '—'],
                    ['Location', selected.address || '—'],
                  ]} />
                  <div className="jo-label" style={{ marginTop: '2px' }}>Anomalies</div>
                  <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', padding: '2px 14px' }}>
                    {(selected.anomalies || []).length === 0 ? (
                      <span className="jo-badge" style={{ color: 'var(--jo-success-bright)' }}>none</span>
                    ) : (
                      (selected.anomalies || []).map((a) => (
                        <span key={a} className="jo-badge" style={{ color: 'var(--jo-warning)' }}>{a}</span>
                      ))
                    )}
                  </div>
                </>
              );
            })()}
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {selected.coordinates && (
                <a className="jo-btn jo-btn-ghost" style={{ fontSize: '10px', padding: '4px 9px', textDecoration: 'none' }} target="_blank" rel="noopener noreferrer" href={gmapsLink(selected.coordinates.lat, selected.coordinates.lng, selected.address) || '#'}>Maps</a>
              )}
              {onSelectBike && (
                <button className="jo-btn jo-btn-ghost" style={{ fontSize: '10px', padding: '4px 9px' }} onClick={() => onSelectBike(selected.bike_id)}>Open telemetry</button>
              )}
            </div>
          </>
        ) : view === 'sla' ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="jo-mono" style={{ fontSize: '14px', color: 'var(--jo-fg-strong)' }}>{selected.bike_name}</span>
              <span className="jo-badge" style={{ color: 'var(--jo-warning)' }}>{selected.flag_type}</span>
            </div>
            <Meter
              label="Age vs SLA"
              value={`${selected.age_hours}h / ${selected.sla_minutes / 60}h`}
              pct={Math.min(100, ((selected.age_minutes || 0) / (selected.sla_minutes || 1)) * 100)}
              color={selected.critical ? 'var(--jo-danger)' : selected.breached ? 'var(--jo-warning)' : 'var(--jo-success)'}
            />
            <KVList rows={[
              ['Status', selected.critical ? 'CRITICAL (2× SLA)' : selected.breached ? 'BREACHED' : 'on track'],
              ['Opened at', selected.opened_at ? formatWhen(selected.opened_at) : '—'],
              ['Age', `${selected.age_hours}h`],
              ['Actions taken', selected.action_count],
              ['Service state', selected.service_state_code || '—'],
              ['Station', selected.station_id ? `Station #${selected.station_id}` : '—'],
            ]} />
            {onSelectBike && (
              <button className="jo-btn jo-btn-ghost" style={{ fontSize: '10px', padding: '4px 9px', alignSelf: 'flex-start' }} onClick={() => onSelectBike(selected.bike_id)}>Open telemetry</button>
            )}
          </>
        ) : view === 'forecast' ? (
          <>
            <span className="jo-heading" style={{ fontSize: '13px' }}>{selected.name}</span>
            <Meter label="Occupancy" value={`${selected.occupied_now}/${selected.total_docks}`} pct={selected.total_docks ? (selected.occupied_now / selected.total_docks) * 100 : 0} color="var(--jo-primary)" />
            <div className="jo-label">Projected rentable · next {selected.forecast?.length || 0}h</div>
            <BarRow values={(selected.forecast || []).map((f) => f.projected_rentable)} max={selected.total_docks || undefined} color={selected.stockout_at ? 'var(--jo-danger)' : 'var(--jo-info)'} />
            <KVList rows={[
              ['Rentable now', selected.rentable_now],
              ['Stockout', selected.stockout_at ? formatWhen(selected.stockout_at) : selected.already_low ? 'already low' : 'none in horizon'],
              ['Overcapacity', selected.overcapacity_at ? formatWhen(selected.overcapacity_at) : 'none in horizon'],
              ['Confidence', `${Math.round((selected.confidence || 0) * 100)}%`],
              ['History flows (28d)', selected.history_rentals],
              ['Computed', selected.computed_at ? formatWhen(selected.computed_at) : '—'],
            ]} />
          </>
        ) : view === 'rentals' ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span className="jo-mono" style={{ fontSize: '14px', color: 'var(--jo-fg-strong)' }}>Rental #{selected.id}</span>
              <span className="jo-badge" style={{ color: rentalState(selected.status).color }}>{rentalState(selected.status).label}</span>
            </div>
            <KVList rows={[
              ['Vehicle', selected.bike_name ? `${selected.bike_name} #${selected.bike_id}` : `#${selected.bike_id}`],
              ['Customer', selected.customer_name || '—'],
              ['Email', selected.customer_email || '—'],
              ['Started', selected.started_at ? formatWhen(selected.started_at) : '—'],
              ['Ended', selected.ended_at ? formatWhen(selected.ended_at) : '—'],
              ['Duration', fmtEta(selected.duration_minutes_live)],
              ['Distance', selected.distance_meters ? `${(selected.distance_meters / 1000).toFixed(1)} km` : '—'],
              ['Pass', selected.pass_name || selected.pass_type || '—'],
              ['Start', selected.start_station_address || '—'],
              ['End', selected.end_station_address || '—'],
              ['Late fee', selected.late_fee ? 'yes' : 'no'],
            ]} />
            {onSelectBike && selected.bike_id && (
              <button className="jo-btn jo-btn-ghost" style={{ fontSize: '10px', padding: '4px 9px', alignSelf: 'flex-start' }} onClick={() => onSelectBike(selected.bike_id)}>Open telemetry</button>
            )}
          </>
        ) : (
          <>
            <span className="jo-mono" style={{ fontSize: '13px', color: 'var(--jo-fg-strong)' }}>{replayEvent?.event_type}</span>
            <div style={{ fontSize: '11.5px', color: 'var(--jo-fg)' }}>{replayEvent?.message}</div>
            <InspectorMap lat={replayEvent?.lat} lng={replayEvent?.lng} accent="var(--jo-info)" show={showPreviews} label="event" />
            <KVList rows={[
              ['Time', replayEvent?.timestamp ? formatWhen(replayEvent.timestamp) : '—'],
              ['Type', replayEvent?.event_type],
              ['Rental', replayEvent?.rental_id ?? '—'],
              ['Station', replayEvent?.station_id ?? '—'],
              ['Customer', replayEvent?.customer_id ?? '—'],
              ['Coords', replayEvent?.lat != null ? `${replayEvent.lat.toFixed(5)}, ${replayEvent.lng.toFixed(5)}` : '—'],
            ]} />
          </>
        )}
      </aside>
    </div>
  );
}
