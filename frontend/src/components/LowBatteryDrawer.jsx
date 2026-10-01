import React, { useMemo, useState } from 'react';
import { BatteryCharging, Bike, Check, Clipboard, Copy, Footprints, MapPin } from 'lucide-react';

import EntityCard from './EntityCard.jsx';
import {
  parseUtc, formatWhen, darkTile, gmapsLink, googleStreetView,
} from '../utils/geo.js';

function ageLabel(iso) {
  const d = parseUtc(iso);
  if (!d) return '\u2014';
  const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function battColor(pct) {
  if (pct <= 5) return '#d14d41';
  if (pct <= 10) return '#da702c';
  if (pct < 20) return '#da702c';
  return '#9b9587';
}

export default function LowBatteryDrawer({ isOpen, onClose, bikes = [], events = {}, stations = [], onSelectBike }) {
  const [copiedId, setCopiedId] = useState(null);
  const [showUnknown, setShowUnknown] = useState(false);
  const [showPreviews, setShowPreviews] = useState(false);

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
    <div className="jo-glass-tile" style={{ borderRadius: '12px', padding: '10px' }}>
      <span style={{ fontSize: '9px', color: '#9b9587', textTransform: 'uppercase', fontWeight: 'bold' }}>{label}</span>
      <div style={{ fontSize: '18px', fontWeight: 700, color }}>{value}</div>
    </div>
  );

  const renderButtons = (r) => {
    const { v, lat, lng, address } = r;
    const sv = googleStreetView(lat, lng);
    return (
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        <button onClick={() => copy(v.id, address)} style={btn('#343331', 'rgba(206, 205, 195,0.1)', '#FFFFFF')}>
          {copiedId === v.id ? (<><Check size={12} strokeWidth={1.75} /> Copied</>) : (<><Copy size={12} strokeWidth={1.75} /> Copy</>)}
        </button>
        <a href={gmapsLink(lat, lng, address) || '#'} target="_blank" rel="noopener noreferrer" style={linkBtn('rgba(237, 180, 73,0.1)', 'rgba(237, 180, 73,0.3)', '#edb449')}>
          <MapPin size={12} strokeWidth={1.75} /> Maps
        </a>
        {sv && (
          <a href={sv} target="_blank" rel="noopener noreferrer" style={linkBtn('rgba(58, 169, 159,0.1)', 'rgba(58, 169, 159,0.3)', '#3aa99f')}>
            🚶 Street
          </a>
        )}
        {onSelectBike && (
          <button onClick={() => onSelectBike(v.id)} style={btn('rgba(67, 133, 190,0.12)', 'rgba(67, 133, 190,0.3)', '#4385be')}>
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
    const maps = gmapsLink(lat, lng, address);
    const sv = googleStreetView(lat, lng);
    return (
      <EntityCard
        key={v.id}
        accent={battColor(pct)}
        title={v.name}
        id={v.id}
        subtitle={
          ev.went_low_at
            ? `Went low at ${ev.battery_at_event != null ? `${ev.battery_at_event}%` : '—'} · ${formatWhen(ev.went_low_at)}`
            : 'No low-battery event on record'
        }
        badges={[
          { label: `${pct}%`, color: battColor(pct), bg: `${battColor(pct)}22` },
          { label: v.is_online ? 'Online' : 'Offline', color: v.is_online ? 'var(--jo-success-bright)' : 'var(--jo-faint)' },
        ]}
        stats={[
          { label: 'Battery', value: `${pct}%`, bar: pct, barColor: battColor(pct), color: battColor(pct) },
          { label: 'State', value: v.service_state_code || '—' },
          { label: 'Went low', value: ageLabel(ev.went_low_at), color: 'var(--jo-warning)' },
          { label: 'Location', value: address || 'Address unavailable' },
          { label: 'Coords', value: lat != null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : '—', mono: true },
          { label: 'Dock', value: v.dock_status || '—' },
        ]}
        media={showPreviews && lat != null ? darkTile(lat, lng) : null}
        mediaAlt={`Map around ${v.name}`}
        actions={[
          { label: copiedId === v.id ? 'Copied' : 'Copy', icon: Clipboard, onClick: () => copy(v.id, address) },
          { label: 'Maps', icon: MapPin, href: maps || undefined },
          ...(sv ? [{ label: 'Street', icon: Footprints, href: sv }] : []),
          ...(onSelectBike ? [{ label: 'Telemetry', icon: Bike, onClick: () => onSelectBike(v.id) }] : []),
        ]}
      />
    );
  };


  const renderCompact = (r) => (
    <div key={r.v.id} className="jo-card" style={{
      padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: '700', color: '#cecdc3', fontSize: '12px' }}>
          {r.v.name} <span style={{ color: '#6f6e69', fontSize: '10px' }}>#{r.v.id}</span>
        </span>
        <span style={{ fontSize: '10px', color: '#9b9587' }}>
          {r.v.is_online ? 'online' : 'offline'} · {r.v.dock_status}
        </span>
      </div>
      <span style={{ fontSize: '10px', color: '#6f6e69' }}>
        {r.docked ? 'Docked at ' : 'Last seen '}{r.address || '—'}
      </span>
      {renderButtons(r)}
    </div>
  );

  return (
    <div className="jo-glass-veil" style={{
      position: 'fixed', inset: 0, zIndex: 62, display: 'flex',
      justifyContent: 'flex-end',
    }}>
      <div className="jo-sheet" style={{
        width: '100%', maxWidth: '560px', padding: '24px',
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto' }}>
          <div className="jo-glass-bar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', position: 'sticky', top: 0, zIndex: 3, margin: '-24px -24px 0', padding: '20px 24px 14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ display: 'inline-flex', color: 'var(--jo-subtle)' }}><BatteryCharging size={17} strokeWidth={1.75} /></span>
                <h2 style={{ fontSize: '16px', fontWeight: 700, color: '#FFFFFF', margin: 0, fontFamily: 'var(--jo-font-mono)' }}>
                  Low Battery — overview
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#9b9587', margin: '4px 0 0 0' }}>
                {bikes.length} bikes under 20% · {confirmed.length} confirmed low · {unknown.length} no reading
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--jo-muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={showPreviews}
                  onChange={(e) => setShowPreviews(e.target.checked)}
                />
                Map previews
              </label>
              <button aria-label="Close" onClick={onClose} style={{
                background: '#282726', border: '1px solid rgba(206, 205, 195,0.1)',
                color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer',
              }}>✕</button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
            <Stat label="Confirmed" value={confirmed.length} color="#d14d41" />
            <Stat label="No reading" value={unknown.length} color="#9b9587" />
            <Stat label="Docked" value={dockedCount} color="#3aa99f" />
            <Stat label="Free" value={bikes.length - dockedCount} color="#edb449" />
          </div>

          {rollup.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ fontSize: '10px', color: 'var(--jo-subtle)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                Hotspots by station
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {rollup.map((s) => (
                  <span key={s.id} className="jo-chip" style={{
                    padding: '3px 9px', fontSize: '10px', fontWeight: '700',
                    color: '#da702c', background: 'rgba(209, 77, 65, 0.10)',
                    borderColor: 'rgba(209, 77, 65, 0.28)',
                  }}>
                    #{s.id} · {s.n}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <span style={{ fontSize: '11px', fontWeight: 650, color: '#da702c' }}>
              Confirmed low (1–19%)
            </span>
            {confirmed.length === 0
              ? <span style={{ fontSize: '11px', color: '#6f6e69' }}>None.</span>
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
              <span style={{ fontSize: '11px', fontWeight: 650, color: '#9b9587' }}>
                No reading / offline — 0% ({unknown.length})
              </span>
              <span style={{ fontSize: '11px', color: '#6f6e69' }}>{showUnknown ? '▲ hide' : '▼ show'}</span>
            </button>
            {showUnknown && unknown.map(renderCompact)}
          </div>
        </div>

        <button onClick={onClose} style={{
          width: '100%', marginTop: '16px', padding: '12px', borderRadius: '12px',
          backgroundColor: '#edb449', color: '#000000', fontWeight: 650,
          fontSize: '12px', border: 'none', cursor: 'pointer',
        }}>
          Close
        </button>
      </div>
    </div>
  );
}
