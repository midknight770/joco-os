import React, { useMemo, useState } from 'react';
import { Wrench } from 'lucide-react';
import { darkTile, formatWhen } from '../utils/geo.js';

import ExpandRowTable from './ExpandRowTable.jsx';

const COLS = '96px 140px 62px 132px 1fr 82px';

export default function ServiceExternalDrawer({ isOpen, onClose, bikes = [], onSelectBike }) {
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(null);
  const [limit, setLimit] = useState(150);
  const [showPreviews, setShowPreviews] = useState(false);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bikes
      .filter((v) => (v.service_state_code || '').toUpperCase() === 'SERVICE_EXTERNAL')
      .filter((v) =>
        !q
          ? true
          : (v.name || '').toLowerCase().includes(q) ||
            (v.address || '').toLowerCase().includes(q) ||
            String(v.id).includes(q)
      )
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }, [bikes, search]);

  if (!isOpen) return null;

  const shown = rows.slice(0, limit);

  const MapPreview = ({ v }) => {
    if (!showPreviews || v.last_lat == null) return null;
    const tile = darkTile(v.last_lat, v.last_lng);
    if (!tile) return null;
    return (
      <div style={{ position: 'relative', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--jo-border)', height: '148px', background: 'var(--jo-bg)' }}>
        <img
          src={tile.url}
          alt={`Map around ${v.name}`}
          loading="lazy"
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', filter: 'saturate(0.85) brightness(0.92)' }}
        />
        <span style={{ position: 'absolute', left: `${(tile.px / tile.size) * 100}%`, top: `${(tile.py / tile.size) * 100}%`, transform: 'translate(-50%,-50%)', width: '11px', height: '11px', borderRadius: '50%', background: 'var(--jo-purple)', border: '2px solid var(--jo-fg-strong)', boxShadow: '0 0 0 3px rgba(0,0,0,0.45)' }} />
        <span style={{ position: 'absolute', right: '8px', bottom: '6px', fontSize: '9px', color: 'var(--jo-muted)', background: 'rgba(16,15,15,0.72)', borderRadius: '4px', padding: '1px 5px' }}>
          dark · {tile.zoom} · {v.last_lat.toFixed(5)}, {v.last_lng.toFixed(5)}
        </span>
      </div>
    );
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 62, display: 'flex', justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(6px)' }}>
      <div style={{ width: '100%', maxWidth: '820px', backgroundColor: 'var(--jo-bg)', borderLeft: '1px solid var(--jo-border)', padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', overflow: 'hidden' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Wrench size={16} strokeWidth={1.75} color="var(--jo-purple)" />
              <h2 className="jo-heading" style={{ fontSize: '15px', margin: 0 }}>Service external — in warehouse</h2>
            </div>
            <p style={{ fontSize: '11px', color: 'var(--jo-subtle)', margin: '4px 0 0 0' }}>
              {rows.length} bikes marked by field associates and returned to the warehouse
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--jo-muted)', cursor: 'pointer' }}>
              <input type="checkbox" checked={showPreviews} onChange={(e) => setShowPreviews(e.target.checked)} />
              Map previews
            </label>
            <button className="jo-btn jo-btn-ghost" onClick={onClose}>✕</button>
          </div>
        </div>

        <input className="jo-input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="🔎 Search bike code, address or ID" />

        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <ExpandRowTable
            headers={['Bike', 'State', 'Battery', 'Last seen', 'Location', '']}
            columns={COLS}
            rows={shown}
            rowKey={(v) => v.id}
            expandedKey={expanded}
            onToggle={setExpanded}
            emptyText="No service-external bikes match."
            renderCells={(v) => {
              const batt = v.battery_pct ?? 0;
              return (
                <>
                  <span className="jo-mono" style={{ color: 'var(--jo-fg-strong)', fontSize: '12px' }}>{v.name}</span>
                  <span style={{ justifySelf: 'start' }}>
                    <span className="jo-badge" style={{ color: 'var(--jo-purple)' }}>{v.service_state_code}</span>
                  </span>
                  <span className="jo-mono" style={{ fontSize: '11px', color: batt < 20 ? 'var(--jo-danger-bright)' : 'var(--jo-muted)' }}>{batt}%</span>
                  <span style={{ fontSize: '11px', color: 'var(--jo-subtle)', whiteSpace: 'nowrap' }}>{v.last_online ? formatWhen(v.last_online) : '—'}</span>
                  <span style={{ fontSize: '11px', color: 'var(--jo-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.address || v.location_label || '—'}</span>
                  <button className="jo-btn jo-btn-ghost" style={{ padding: '3px 8px', fontSize: '10px', justifySelf: 'end' }} onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(v.id); }}>Telemetry</button>
                </>
              );
            }}
            renderDetail={(v) => {
              const batt = v.battery_pct ?? 0;
              return (
                <>
                  <MapPreview v={v} />
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    {[
                      ['Bike', `${v.name} (#${v.id})`],
                      ['Service state', v.service_state_code],
                      ['Battery', `${batt}%`],
                      ['Range est.', v.estimated_range_km != null ? `${Number(v.estimated_range_km).toFixed(1)} km` : '—'],
                      ['Odometer', v.odometer_km != null ? `${Math.round(v.odometer_km)} km` : '—'],
                      ['Lock', v.lock_state === 'UNLOCKED' ? 'Unlocked' : 'Locked'],
                      ['Online', v.is_online === false ? 'Offline' : 'Online'],
                      ['Last seen', v.last_online ? formatWhen(v.last_online) : '—'],
                      ['Location', v.address || v.location_label || '—'],
                      ['Locally pinned', v.is_locally_pinned ? 'Yes' : 'No'],
                    ].map(([k, val]) => (
                      <div className="jo-kv" key={k}>
                        <span className="jo-k">{k}</span>
                        <span className="jo-v">{val ?? '—'}</span>
                      </div>
                    ))}
                  </div>
                  {onSelectBike && (
                    <button className="jo-btn jo-btn-ghost" style={{ alignSelf: 'flex-start', fontSize: '10px', padding: '4px 9px' }} onClick={() => onSelectBike(v.id)}>
                      Open telemetry
                    </button>
                  )}
                </>
              );
            }}
          />
        </div>

        {rows.length > shown.length && (
          <button className="jo-btn" style={{ justifyContent: 'center' }} onClick={() => setLimit((n) => n + 150)}>
            Load more ({shown.length} of {rows.length})
          </button>
        )}

        <button className="jo-btn" style={{ justifyContent: 'center' }} onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
