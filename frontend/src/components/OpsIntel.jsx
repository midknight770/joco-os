import React, { useEffect, useState } from 'react';

import { formatWhen } from '../utils/geo.js';

const API_BASE = '/api/v1';

const STATE_COLORS = {
  RENTABLE: '#879a39',
  IN_TRANSIT: '#4385be',
  FLAGGED_COLLECT: '#d14d41',
  FLAGGED_INSPECT: '#4385be',
  FLAGGED_SERVICE_ON_SITE: '#FFB020',
  ADMIN_DOCKED: '#8b7ec8',
  DOCKED_UNRENTABLE: '#b7b1a4',
  LOST_SUSPECT: '#d14d41',
  ABANDONED_SUSPECT: '#da702c',
  IDLE_UNDOCKED: '#6f6e69',
  OFFLINE: '#575653',
  IDLE: '#575653',
};

const VIEWS = [
  ['states', '🧠 States'],
  ['sla', '⏱ SLA'],
  ['forecast', '📈 Forecast'],
  ['anomalies', '🚨 Anomalies'],
  ['replay', '🎬 Replay'],
];

function Tile({ label, value, color }) {
  return (
    <div style={{
      backgroundColor: '#1c1b1a', border: '1px solid rgba(206, 205, 195,0.06)',
      borderRadius: '12px', padding: '10px 14px', minWidth: '110px', flex: 1,
    }}>
      <div style={{ fontSize: '9px', color: '#9b9587', fontWeight: 'bold', textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: '18px', fontWeight: 900, color: color || '#FFFFFF' }}>{value}</div>
    </div>
  );
}

function Chip({ active, onClick, color, label, count }) {
  return (
    <button
      onClick={onClick}
      style={{
        display: 'flex', alignItems: 'center', gap: '6px',
        padding: '5px 10px', borderRadius: '999px', cursor: 'pointer',
        border: `1px solid ${active ? (color || '#edb449') : 'rgba(206, 205, 195,0.12)'}`,
        backgroundColor: active ? 'rgba(206, 205, 195,0.06)' : 'transparent',
        color: active ? '#FFFFFF' : '#9b9587', fontSize: '11px', fontWeight: 700,
      }}
    >
      {color && <span style={{ width: 8, height: 8, borderRadius: '50%', background: color }} />}
      {label}
      {count != null && <span style={{ color: '#6f6e69' }}>{count}</span>}
    </button>
  );
}

function Bars({ values, color, max }) {
  const m = max || Math.max(1, ...values);
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: '2px', height: '28px' }}>
      {values.map((v, i) => (
        <div key={i} style={{
          width: '8px', height: `${Math.max(2, (v / m) * 26)}px`,
          background: color, borderRadius: '2px', opacity: 0.85,
        }} title={String(v)} />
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
  const [expanded, setExpanded] = useState(null);
  const [expandedInsight, setExpandedInsight] = useState(null);
  const [breachedOnly, setBreachedOnly] = useState(false);
  const [alertsOnly, setAlertsOnly] = useState(true);
  const [replayType, setReplayType] = useState('bike');
  const [replayId, setReplayId] = useState('');
  const [replayHours, setReplayHours] = useState(24);
  const [replay, setReplay] = useState(null);
  const [replaying, setReplaying] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (view !== 'states') return;
    const params = new URLSearchParams();
    if (stateFilter !== 'ALL') params.set('state', stateFilter);
    if (anomaliesOnly) params.set('anomalies_only', 'true');
    if (search.trim()) params.set('search', search.trim());
    params.set('limit', '200');
    fetch(`${API_BASE}/insights/bikes?` + params.toString())
      .then((r) => (r.ok ? r.json() : null)).then(setBikes).catch(() => {});
  }, [view, stateFilter, anomaliesOnly, search]);

  useEffect(() => {
    if (view !== 'sla') return;
    fetch(`${API_BASE}/insights/sla?breached_only=${breachedOnly}&limit=200`)
      .then((r) => (r.ok ? r.json() : null)).then(setSla).catch(() => {});
  }, [view, breachedOnly]);

  useEffect(() => {
    if (view !== 'forecast') return;
    fetch(`${API_BASE}/insights/stations/forecast?alerts_only=${alertsOnly}`)
      .then((r) => (r.ok ? r.json() : null)).then(setForecast).catch(() => {});
  }, [view, alertsOnly]);

  useEffect(() => {
    if (view !== 'anomalies') return;
    fetch(`${API_BASE}/insights/fleet`)
      .then((r) => (r.ok ? r.json() : null)).then(setFleet).catch(() => {});
  }, [view]);

  const loadInsight = async (bikeId) => {
    if (expandedInsight === bikeId) { setExpandedInsight(null); return; }
    setExpandedInsight(bikeId);
    const r = await fetch(`${API_BASE}/insights/bikes/${bikeId}`);
    if (r.ok) {
      const d = await r.json();
      setBikes((prev) => {
        if (!prev) return prev;
        return { ...prev, items: prev.items.map((i) => (i.bike_id === bikeId ? { ...i, evidence: d.evidence } : i)) };
      });
    }
  };

  const runReplay = async () => {
    if (!replayId.trim()) return;
    setReplaying(true);
    try {
      const r = await fetch(`${API_BASE}/replay?entity_type=${replayType}&entity_id=${replayId.trim()}&hours=${replayHours}&limit=400`);
      if (r.ok) setReplay(await r.json());
    } finally {
      setReplaying(false);
    }
  };

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await fetch(`${API_BASE}/insights/refresh?forecasts=true`, { method: 'POST' });
      setView((v) => (v === 'states' ? 'sla' : 'states')); // force refetch
      setTimeout(() => setView((v) => (v === 'states' ? 'sla' : 'states')), 50);
    } finally {
      setRefreshing(false);
    }
  };

  const distribution = bikes?.distribution || fleet?.distribution || {};

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '18px 24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: '16px', fontWeight: 'bold', margin: 0, color: '#edb449' }}>🧠 Ops Intel</h2>
        <div style={{ display: 'flex', gap: '4px', backgroundColor: '#1c1b1a', borderRadius: '12px', padding: '3px' }}>
          {VIEWS.map(([key, label]) => (
            <button
              key={key}
              onClick={() => setView(key)}
              style={{
                padding: '6px 12px', borderRadius: '9px', border: 'none', cursor: 'pointer',
                fontSize: '11px', fontWeight: 700,
                backgroundColor: view === key ? '#edb449' : 'transparent',
                color: view === key ? '#000000' : '#9b9587',
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          onClick={refreshAll}
          disabled={refreshing}
          style={{
            marginLeft: 'auto', padding: '7px 14px', borderRadius: '10px',
            backgroundColor: 'rgba(237, 180, 73,0.12)', border: '1px solid #edb449',
            color: '#edb449', fontSize: '11px', fontWeight: 800,
            cursor: refreshing ? 'wait' : 'pointer',
          }}
        >
          {refreshing ? '⏳ Recomputing…' : '🔄 Recompute intel'}
        </button>
      </div>

      {/* ---------------- F1 STATES ---------------- */}
      {view === 'states' && (
        <>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <Chip label="All" active={stateFilter === 'ALL'} onClick={() => setStateFilter('ALL')} count={bikes?.total} />
            {Object.entries(distribution).sort((a, b) => b[1] - a[1]).map(([s, n]) => (
              <Chip key={s} label={s} count={n} color={STATE_COLORS[s]} active={stateFilter === s} onClick={() => setStateFilter(s)} />
            ))}
          </div>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="🔎 Bike code"
              style={{
                background: '#1c1b1a', border: '1px solid rgba(206, 205, 195,0.1)', borderRadius: '10px',
                padding: '8px 12px', color: '#FFF', fontSize: '12px', outline: 'none', minWidth: '180px',
              }}
            />
            <Chip label="Anomalies only" active={anomaliesOnly} onClick={() => setAnomaliesOnly((v) => !v)} />
            <span style={{ fontSize: '11px', color: '#9b9587' }}>
              {bikes ? `${bikes.items.length} shown · ${bikes.changed_since_last || 0} state changes since last pass` : 'loading…'}
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {(bikes?.items || []).map((b) => {
              const color = STATE_COLORS[b.believed_state] || '#b7b1a4';
              const open = expandedInsight === b.bike_id;
              return (
                <div key={b.bike_id} style={{
                  backgroundColor: '#1c1b1a', border: `1px solid ${color}44`,
                  borderRadius: '12px', padding: '10px 12px',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 900, color: '#FFF', fontSize: '13px' }}>{b.bike_name}</span>
                    <span style={{ padding: '2px 8px', borderRadius: '999px', fontSize: '9px', fontWeight: 800, backgroundColor: `${color}22`, color }}>{b.believed_state}</span>
                    <span style={{ fontSize: '10px', color: '#9b9587' }}>conf {(b.confidence * 100).toFixed(0)}%</span>
                    <span style={{ fontSize: '10px', color: b.health_score < 60 ? '#d14d41' : '#9b9587' }}>health {b.health_score}</span>
                    {b.battery_pct != null && <span style={{ fontSize: '10px', color: b.battery_pct < 20 ? '#d14d41' : '#9b9587' }}>🔋{b.battery_pct}%</span>}
                    {b.anomalies?.length > 0 && (
                      <span style={{ fontSize: '9px', color: '#da702c' }}>{b.anomalies.join(' · ')}</span>
                    )}
                    <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px' }}>
                      <button onClick={() => loadInsight(b.bike_id)} style={miniBtn}>{open ? '▴ Why' : '▾ Why'}</button>
                      {onSelectBike && (
                        <button onClick={() => onSelectBike(b.bike_id)} style={miniBtn}>🚲 Telemetry</button>
                      )}
                    </div>
                  </div>
                  {open && (
                    <div style={{ marginTop: '8px', borderTop: '1px solid rgba(206, 205, 195,0.08)', paddingTop: '8px' }}>
                      {(b.evidence || []).map((e, i) => (
                        <div key={i} style={{ fontSize: '10px', color: '#b7b1a4', fontFamily: 'monospace' }}>
                          {e.signal}: {String(e.value)}
                          {e.age_hours != null ? ` (age ${e.age_hours}h)` : ''}
                        </div>
                      ))}
                      <div style={{ fontSize: '10px', color: '#6f6e69', marginTop: '4px' }}>
                        {b.prev_state ? `was ${b.prev_state} · ` : ''}changed {b.state_changed_at ? formatWhen(b.state_changed_at) : '—'}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ---------------- F2 SLA ---------------- */}
      {view === 'sla' && (
        <>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <Tile label="Open flags" value={sla?.summary?.open ?? '—'} />
            <Tile label="SLA breached" value={sla?.summary?.breached ?? '—'} color="#da702c" />
            <Tile label="Critical (2× SLA)" value={sla?.summary?.critical ?? '—'} color="#d14d41" />
            <Tile label="Untouched" value={sla?.summary?.untouched ?? '—'} color="#b7b1a4" />
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <Chip label="Breached only" active={breachedOnly} onClick={() => setBreachedOnly((v) => !v)} />
            <span style={{ fontSize: '10px', color: '#6f6e69' }}>
              SLA: Collect 24h · Service On Site 48h · Inspect 72h · Admin Dock 96h
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {(sla?.items || []).map((r) => {
              const pct = Math.min(100, Math.round(((r.age_minutes || 0) / (r.sla_minutes || 1)) * 100));
              const color = r.critical ? '#d14d41' : r.breached ? '#da702c' : '#879a39';
              return (
                <div key={r.bike_id} style={{
                  display: 'grid', gridTemplateColumns: '90px 130px 90px 1fr 90px 120px',
                  gap: '10px', alignItems: 'center', backgroundColor: '#1c1b1a',
                  border: `1px solid ${color}33`, borderRadius: '12px', padding: '9px 12px',
                }}>
                  <span style={{ fontWeight: 800, color: '#FFF', fontSize: '12px' }}>{r.bike_name}</span>
                  <span style={{ fontSize: '10px', color: '#cecdc3' }}>{r.flag_type}</span>
                  <span style={{ fontSize: '11px', fontWeight: 800, color }}>{r.age_hours}h</span>
                  <div style={{ height: '6px', background: 'rgba(206, 205, 195,0.08)', borderRadius: '3px', overflow: 'hidden' }}>
                    <div style={{ width: `${pct}%`, height: '100%', background: color }} />
                  </div>
                  <span style={{ fontSize: '10px', color: '#6f6e69' }}>SLA {r.sla_minutes / 60}h</span>
                  <span style={{ fontSize: '10px', color: r.breached ? '#da702c' : '#6f6e69' }}>
                    {r.breached ? (r.critical ? 'CRITICAL' : 'BREACHED') : 'on track'} · {r.action_count} actions
                  </span>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ---------------- F3 FORECAST ---------------- */}
      {view === 'forecast' && (
        <>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <Tile label="Stations" value={forecast?.summary?.stations ?? '—'} />
            <Tile label="Stockout alerts" value={forecast?.summary?.stockout_alerts ?? '—'} color="#d14d41" />
            <Tile label="Overcapacity alerts" value={forecast?.summary?.overcapacity_alerts ?? '—'} color="#da702c" />
            <Tile label="Horizon" value={`${forecast?.summary?.horizon_hours ?? 12}h`} />
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <Chip label="Alerts only" active={alertsOnly} onClick={() => setAlertsOnly((v) => !v)} />
            <span style={{ fontSize: '10px', color: '#6f6e69' }}>
              Projection is next-{forecast?.summary?.horizon_hours ?? 12}h from hour-of-week rental history (28d)
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {(forecast?.items || []).map((s) => {
              const open = expanded === s.station_id;
              const proj = s.forecast || [];
              return (
                <div key={s.station_id} style={{
                  backgroundColor: '#1c1b1a', borderRadius: '12px', padding: '10px 12px',
                  border: `1px solid ${s.stockout_at ? 'rgba(209, 77, 65,0.35)' : s.overcapacity_at ? 'rgba(218, 112, 44,0.35)' : 'rgba(206, 205, 195,0.06)'}`,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 800, color: '#FFF', fontSize: '12px' }}>{s.name || `Station #${s.station_id}`}</span>
                    <span style={{ fontSize: '10px', color: '#9b9587' }}>rentable {s.rentable_now}/{s.total_docks} · occupied {s.occupied_now}</span>
                    {s.stockout_at && <span style={{ fontSize: '10px', fontWeight: 800, color: '#d14d41' }}>⚠ stockout ~{formatWhen(s.stockout_at)}</span>}
                    {s.overcapacity_at && <span style={{ fontSize: '10px', fontWeight: 800, color: '#da702c' }}>⚠ full ~{formatWhen(s.overcapacity_at)}</span>}
                    {s.already_low && <span style={{ fontSize: '10px', color: '#da702c' }}>already low</span>}
                    <span style={{ fontSize: '10px', color: '#6f6e69' }}>conf {(s.confidence * 100).toFixed(0)}% · {s.history_rentals} flows/28d</span>
                    <button onClick={() => setExpanded(open ? null : s.station_id)} style={{ ...miniBtn, marginLeft: 'auto' }}>
                      {open ? '▴ Hide' : '▾ Projection'}
                    </button>
                  </div>
                  {open && (
                    <div style={{ marginTop: '10px' }}>
                      <div style={{ fontSize: '10px', color: '#6f6e69', marginBottom: '4px' }}>projected rentable (next {proj.length}h)</div>
                      <Bars values={proj.map((p) => p.projected_rentable)} color="#4385be" max={s.total_docks || undefined} />
                      <div style={{ display: 'flex', gap: '2px', marginTop: '4px' }}>
                        {proj.map((p) => (
                          <span key={p.at} style={{ width: '8px', fontSize: '8px', color: '#575653', textAlign: 'center' }}>{p.hour}</span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ---------------- F4 ANOMALIES ---------------- */}
      {view === 'anomalies' && (
        <>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <Tile
              label="Stream health"
              value={fleet?.stream_health?.status || '—'}
              color={fleet?.stream_health?.status === 'OK' ? '#879a39' : '#d14d41'}
            />
            <Tile label="Events 24h" value={fleet?.stream_health?.last_24h_events ?? '—'} />
            <Tile label="Daily baseline" value={fleet?.stream_health?.daily_baseline ?? '—'} />
            <Tile label="Ratio" value={fleet?.stream_health?.ratio ?? '—'} />
          </div>
          <div style={{ backgroundColor: '#1c1b1a', borderRadius: '12px', padding: '12px', border: '1px solid rgba(206, 205, 195,0.06)' }}>
            <div style={{ fontSize: '10px', color: '#9b9587', marginBottom: '6px' }}>daily event volume (7d)</div>
            <Bars values={Object.values(fleet?.stream_health?.daily_volumes || {})} color="#3aa99f" />
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {Object.entries(fleet?.anomaly_counts || {}).map(([a, n]) => (
              <Chip key={a} label={a} count={n} color="#da702c" active />
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {(fleet?.top_anomalies || []).map((b) => (
              <div key={b.bike_id} style={{
                display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
                backgroundColor: '#1c1b1a', borderRadius: '12px', padding: '9px 12px',
                border: '1px solid rgba(209, 77, 65,0.2)',
              }}>
                <span style={{ fontWeight: 800, color: '#FFF', fontSize: '12px' }}>{b.bike_name}</span>
                <span style={{ fontSize: '10px', color: '#9b9587' }}>{b.believed_state}</span>
                <span style={{ fontSize: '10px', color: b.health_score < 60 ? '#d14d41' : '#da702c' }}>health {b.health_score}</span>
                <span style={{ fontSize: '9px', color: '#da702c' }}>{b.anomalies.join(' · ')}</span>
                {onSelectBike && (
                  <button onClick={() => onSelectBike(b.bike_id)} style={{ ...miniBtn, marginLeft: 'auto' }}>🚲 Telemetry</button>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {/* ---------------- F5 REPLAY ---------------- */}
      {view === 'replay' && (
        <>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: '4px', backgroundColor: '#1c1b1a', borderRadius: '10px', padding: '3px' }}>
              {[['bike', 'Bike'], ['station', 'Station']].map(([k, l]) => (
                <button key={k} onClick={() => setReplayType(k)} style={{
                  padding: '5px 10px', borderRadius: '8px', border: 'none', cursor: 'pointer',
                  fontSize: '11px', fontWeight: 700,
                  backgroundColor: replayType === k ? '#edb449' : 'transparent',
                  color: replayType === k ? '#000' : '#9b9587',
                }}>{l}</button>
              ))}
            </div>
            <input
              value={replayId}
              onChange={(e) => setReplayId(e.target.value)}
              placeholder={replayType === 'bike' ? 'Bike ID (e.g. 3224)' : 'Station ID (e.g. 958)'}
              style={{
                background: '#1c1b1a', border: '1px solid rgba(206, 205, 195,0.1)', borderRadius: '10px',
                padding: '8px 12px', color: '#FFF', fontSize: '12px', outline: 'none', minWidth: '190px',
              }}
            />
            <select value={replayHours} onChange={(e) => setReplayHours(Number(e.target.value))} style={selectStyle}>
              <option value={6}>last 6h</option>
              <option value={24}>last 24h</option>
              <option value={72}>last 3d</option>
              <option value={168}>last 7d</option>
              <option value={336}>last 14d</option>
            </select>
            <button onClick={runReplay} disabled={replaying} style={{
              padding: '8px 16px', borderRadius: '10px', cursor: replaying ? 'wait' : 'pointer',
              backgroundColor: 'rgba(58, 169, 159,0.12)', border: '1px solid #3aa99f', color: '#3aa99f',
              fontSize: '11px', fontWeight: 800,
            }}>
              {replaying ? '⏳ Loading…' : '🎬 Load replay'}
            </button>
            {replay && (
              <span style={{ fontSize: '11px', color: '#9b9587' }}>
                {replay.events} events · {replay.positions} with GPS
              </span>
            )}
          </div>
          {replay && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {replay.timeline.map((e) => (
                <div key={e.id} style={{
                  display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap',
                  backgroundColor: '#1c1b1a', borderRadius: '10px', padding: '7px 12px',
                  fontSize: '11px',
                }}>
                  <span style={{ fontFamily: 'monospace', color: '#6f6e69', fontSize: '10px', minWidth: '120px' }}>
                    {formatWhen(e.timestamp)}
                  </span>
                  <span style={{ fontWeight: 800, color: '#3aa99f', fontSize: '10px', minWidth: '150px' }}>{e.event_type}</span>
                  <span style={{ color: '#cecdc3', flex: 1 }}>{e.message}</span>
                  {e.lat != null && (
                    <a
                      href={`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${e.lat},${e.lng}`}
                      target="_blank" rel="noopener noreferrer"
                      style={{ fontSize: '9px', color: '#edb449', textDecoration: 'none' }}
                    >
                      📍 {Number(e.lat).toFixed(4)}, {Number(e.lng).toFixed(4)}
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
          {!replay && (
            <div style={{ textAlign: 'center', padding: '40px', color: '#9b9587', fontSize: '12px' }}>
              Pick a bike or station and hit <strong>Load replay</strong> — a scrub-style timeline over the event history.
            </div>
          )}
        </>
      )}
    </div>
  );
}

const miniBtn = {
  padding: '4px 9px', borderRadius: '7px', cursor: 'pointer',
  backgroundColor: 'rgba(206, 205, 195,0.06)', border: '1px solid rgba(206, 205, 195,0.12)',
  color: '#cecdc3', fontSize: '10px', fontWeight: 700,
};

const selectStyle = {
  backgroundColor: '#282726', color: '#cecdc3', border: '1px solid rgba(206, 205, 195,0.1)',
  borderRadius: '8px', padding: '6px 8px', fontSize: '11px', outline: 'none', cursor: 'pointer',
};
