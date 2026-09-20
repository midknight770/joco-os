import React, { useMemo, useState } from 'react';
import {
  formatWhen, esriSnapshot, gmapsLink, googleStreetView,
} from '../utils/geo.js';

function battColor(pct) {
  if (pct <= 5) return '#EF476F';
  if (pct <= 10) return '#F97316';
  if (pct < 20) return '#F59E0B';
  return '#8A96A3';
}

export default function LowBatteryDrawer({ isOpen, onClose, bikes = [], events = {}, stations = [], onSelectBike }) {
  const [copiedId, setCopiedId] = useState(null);
  const [showUnknown, setShowUnknown] = useState(false);

  const stationById = useMemo(() => {
    const m = {};
    for (const s of stations) m[s.station_id ?? s.id] = s;
    return m;
  }, [stations]);

  const enriched = useMemo(() => bikes.map((v) => {
    const st = stationById[v.station_id];
    const docked = v.dock_status === 'DOCKED' || v.dock_status === 'DOCKED_UNASSIGNED';
    const lat = v.coordinates?.lat ?? null;
    const lng = v.coordinates?.lng ?? null;
    const address = (docked && st?.address)
      ? st.address
      : (v.address || (lat != null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : null));
    const pct = v.battery_pct ?? 0;
    return { v, ev: events[String(v.id)] || {}, lat, lng, address, docked, pct };
  }), [bikes, events, stationById]);

  const confirmed = useMemo(
    () => enriched.filter((r) => r.pct > 0 && r.pct < 20).sort((a, b) => a.pct - b.pct),
    [enriched]
  );
  const unknown = useMemo(
    () => enriched.filter((r) => r.pct === 0).sort((a, b) => (a.v.name || '').localeCompare(b.v.name || '')),
    [enriched]
  );
  const dockedCount = enriched.filter((r) => r.docked).length;

  const rollup = useMemo(() => {
    const m = {};
    for (const v of bikes) {
      if (v.station_id == null) continue;
      m[v.station_id] = (m[v.station_id] || 0) + 1;
    }
    return Object.entries(m)
      .map(([id, n]) => ({ id: Number(id), n, name: stationById[id]?.name || `Station #${id}` }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 8);
  }, [bikes, stationById]);

  const copy = (id, text) => {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    });
  };

  if (!isOpen) return null;

  const Stat = ({ label, value, color }) => (
    <div style={{ backgroundColor: '#181D24', borderRadius: '10px', padding: '10px', border: '1px solid rgba(255,255,255,0.05)' }}>
      <span style={{ fontSize: '9px', color: '#8A96A3', textTransform: 'uppercase', fontWeight: 'bold' }}>{label}</span>
      <div style={{ fontSize: '18px', fontWeight: '900', color }}>{value}</div>
    </div>
  );

  const renderButtons = (r) => {
    const { v, lat, lng, address } = r;
    const sv = googleStreetView(lat, lng);
    return (
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        <button onClick={() => copy(v.id, address)} style={btn('#20262E', 'rgba(255,255,255,0.1)', '#FFFFFF')}>
          {copiedId === v.id ? '✔ Copied' : '📋 Copy'}
        </button>
        <a href={gmapsLink(lat, lng, address) || '#'} target="_blank" rel="noopener noreferrer" style={linkBtn('rgba(212,255,0,0.1)', 'rgba(212,255,0,0.3)', '#D4FF00')}>
          📍 Maps
        </a>
        {sv && (
          <a href={sv} target="_blank" rel="noopener noreferrer" style={linkBtn('rgba(0,229,255,0.1)', 'rgba(0,229,255,0.3)', '#00E5FF')}>
            🚶 Street
          </a>
        )}
        {onSelectBike && (
          <button onClick={() => onSelectBike(v.id)} style={btn('rgba(56,189,248,0.12)', 'rgba(56,189,248,0.3)', '#38BDF8')}>
            🚲 Telemetry
          </button>
        )}
      </div>
    );
  };

  const btn = (bg, border, color) => ({
    flex: 1, minWidth: '82px', padding: '6px', borderRadius: '8px',
    backgroundColor: bg, border: `1px solid ${border}`, color,
    fontSize: '10px', fontWeight: '700', cursor: 'pointer',
  });
  const linkBtn = (bg, border, color) => ({
    ...btn(bg, border, color), textAlign: 'center', textDecoration: 'none', display: 'inline-block',
  });

  const renderConfirmed = (r) => {
    const { v, ev, lat, lng, address, pct } = r;
    return (
      <div key={v.id} style={{
        borderRadius: '14px', backgroundColor: '#181D24',
        border: `1px solid ${battColor(pct)}55`, padding: '14px',
        display: 'flex', flexDirection: 'column', gap: '10px',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontWeight: '800', color: '#FFFFFF', fontSize: '14px' }}>
            {v.name} <span style={{ color: '#64748B', fontWeight: '600', fontSize: '11px' }}>#{v.id}</span>
          </span>
          <span style={{
            padding: '3px 9px', borderRadius: '999px', fontSize: '11px', fontWeight: '900',
            backgroundColor: `${battColor(pct)}22`, color: battColor(pct),
          }}>{pct}%</span>
        </div>

        <div style={{ fontSize: '11px', color: '#8A96A3' }}>
          {ev.went_low_at
            ? <>Went low at <strong style={{ color: '#E2E8F0' }}>{ev.battery_at_event != null ? `${ev.battery_at_event}%` : ''}</strong> · {formatWhen(ev.went_low_at)}</>
            : <span style={{ color: '#64748B' }}>No low-battery event on record</span>}
        </div>

        {lat != null && (
          <div style={{
            position: 'relative', borderRadius: '10px', overflow: 'hidden',
            border: '1px solid rgba(255,255,255,0.08)', lineHeight: 0, backgroundColor: '#0A0D0F',
          }}>
            <img
              src={esriSnapshot(lat, lng)}
              alt={`Map around ${v.name}`}
              loading="lazy"
              style={{ width: '100%', height: '160px', objectFit: 'cover', display: 'block' }}
            />
            <span style={{
              position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-50%)',
              width: '10px', height: '10px', borderRadius: '50%',
              backgroundColor: '#EF476F', border: '2px solid #FFFFFF',
              boxShadow: '0 0 8px rgba(0,0,0,0.8)',
            }} />
          </div>
        )}

        <div style={{ fontSize: '11px', lineHeight: 1.5 }}>
          <div style={{ color: '#64748B', fontSize: '10px', textTransform: 'uppercase', fontWeight: 'bold' }}>
            {r.docked ? 'Docked at' : 'Last seen'}
          </div>
          <span style={{ color: '#E2E8F0' }}>{address || 'Address unavailable'}</span>
          {lat != null && (
            <div style={{ color: '#64748B', fontFamily: 'monospace', fontSize: '10px', marginTop: '2px' }}>
              {lat.toFixed(5)}, {lng.toFixed(5)}
            </div>
          )}
        </div>

        {renderButtons(r)}
      </div>
    );
  };

  const renderCompact = (r) => (
    <div key={r.v.id} style={{
      borderRadius: '10px', backgroundColor: '#181D24', padding: '10px 12px',
      border: '1px solid rgba(255,255,255,0.05)', display: 'flex', flexDirection: 'column', gap: '6px',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: '700', color: '#E2E8F0', fontSize: '12px' }}>
          {r.v.name} <span style={{ color: '#64748B', fontSize: '10px' }}>#{r.v.id}</span>
        </span>
        <span style={{ fontSize: '10px', color: '#8A96A3' }}>
          {r.v.is_online ? 'online' : 'offline'} · {r.v.dock_status}
        </span>
      </div>
      <span style={{ fontSize: '10px', color: '#64748B' }}>
        {r.docked ? 'Docked at ' : 'Last seen '}{r.address || '—'}
      </span>
      {renderButtons(r)}
    </div>
  );

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 62, display: 'flex',
      justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(6px)',
    }}>
      <div style={{
        width: '100%', maxWidth: '560px', backgroundColor: '#12161A',
        borderLeft: '1px solid rgba(255,255,255,0.1)', padding: '24px',
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        boxShadow: '-10px 0 30px rgba(0,0,0,0.8)', overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>🔋</span>
                <h2 style={{ fontSize: '16px', fontWeight: '900', color: '#FFFFFF', margin: 0 }}>
                  Low Battery — overview
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#8A96A3', margin: '4px 0 0 0' }}>
                {bikes.length} bikes under 20% · {confirmed.length} confirmed low · {unknown.length} no reading
              </p>
            </div>
            <button onClick={onClose} style={{
              background: '#181D24', border: '1px solid rgba(255,255,255,0.1)',
              color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer',
            }}>✕</button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
            <Stat label="Confirmed" value={confirmed.length} color="#EF476F" />
            <Stat label="No reading" value={unknown.length} color="#8A96A3" />
            <Stat label="Docked" value={dockedCount} color="#00E5FF" />
            <Stat label="Free" value={bikes.length - dockedCount} color="#D4FF00" />
          </div>

          {rollup.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ fontSize: '10px', color: '#8A96A3', fontWeight: 'bold', textTransform: 'uppercase' }}>
                Hotspots by station
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {rollup.map((s) => (
                  <span key={s.id} style={{
                    padding: '3px 9px', borderRadius: '999px', fontSize: '10px', fontWeight: '700',
                    backgroundColor: 'rgba(239,71,111,0.12)', color: '#F59E0B',
                    border: '1px solid rgba(239,71,111,0.25)',
                  }}>
                    #{s.id} · {s.n}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <span style={{ fontSize: '11px', fontWeight: '800', color: '#F59E0B' }}>
              Confirmed low (1–19%)
            </span>
            {confirmed.length === 0
              ? <span style={{ fontSize: '11px', color: '#64748B' }}>None.</span>
              : confirmed.map(renderConfirmed)}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <button
              onClick={() => setShowUnknown((s) => !s)}
              style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                background: 'none', border: 'none', cursor: 'pointer', padding: 0,
              }}
            >
              <span style={{ fontSize: '11px', fontWeight: '800', color: '#8A96A3' }}>
                No reading / offline — 0% ({unknown.length})
              </span>
              <span style={{ fontSize: '11px', color: '#64748B' }}>{showUnknown ? '▲ hide' : '▼ show'}</span>
            </button>
            {showUnknown && unknown.map(renderCompact)}
          </div>
        </div>

        <button onClick={onClose} style={{
          width: '100%', marginTop: '16px', padding: '12px', borderRadius: '12px',
          backgroundColor: '#D4FF00', color: '#000000', fontWeight: '800',
          fontSize: '12px', border: 'none', cursor: 'pointer',
        }}>
          Close
        </button>
      </div>
    </div>
  );
}
