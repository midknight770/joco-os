import React, { useState } from 'react';
import { Flag } from 'lucide-react';
import { parseUtc, darkTile, gmapsLink, formatWhen } from '../utils/geo.js';

import ExpandRowTable from './ExpandRowTable.jsx';

const ATTRIBUTED_COLS = '96px 148px 62px 1fr 72px 78px';
const ADMIN_COLS = '96px 118px 62px 1fr 78px';

function ageLabel(iso) {
  if (!iso) return '—';
  const d = parseUtc(iso);
  if (!d) return '—';
  const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function MapPreview({ lat, lng, name, accent, show, label }) {
  if (!show || lat == null) return null;
  const tile = darkTile(lat, lng);
  if (!tile) return null;
  return (
    <div style={{ position: 'relative', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--jo-border)', height: '148px', background: 'var(--jo-bg)' }}>
      <img
        src={tile.url}
        alt={`Map around ${name}`}
        loading="lazy"
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', filter: 'saturate(0.85) brightness(0.92)' }}
      />
      <span style={{ position: 'absolute', left: `${(tile.px / tile.size) * 100}%`, top: `${(tile.py / tile.size) * 100}%`, transform: 'translate(-50%,-50%)', width: '11px', height: '11px', borderRadius: '50%', background: accent || 'var(--jo-danger)', border: '2px solid var(--jo-fg-strong)', boxShadow: '0 0 0 3px rgba(0,0,0,0.45)' }} />
      <span style={{ position: 'absolute', right: '8px', bottom: '6px', fontSize: '9px', color: 'var(--jo-muted)', background: 'rgba(16,15,15,0.72)', borderRadius: '4px', padding: '1px 5px' }}>
        {label || 'dark'} · {tile.zoom} · {lat.toFixed(5)}, {lng.toFixed(5)}
      </span>
    </div>
  );
}

function FlagBadges({ types }) {
  const colors = {
    COLLECT: 'var(--jo-danger-bright)',
    INSPECT: 'var(--jo-info-bright)',
    SERVICE_ON_SITE: 'var(--jo-warning)',
    ADMIN_DOCK: 'var(--jo-purple)',
  };
  return (
    <span style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', justifySelf: 'start' }}>
      {types.map((t) => (
        <span key={t} className="jo-badge" style={{ color: colors[t] || 'var(--jo-muted)', background: 'var(--jo-surface-2)' }}>
          {t === 'SERVICE_ON_SITE' ? 'SERVICE_ON_SITE' : t}
        </span>
      ))}
    </span>
  );
}

export default function FlagQueueDrawer({ isOpen, onClose, queue, onSelectBike }) {
  const [expanded, setExpanded] = useState(null);
  const [showPreviews, setShowPreviews] = useState(false);

  if (!isOpen) return null;

  const attributed = queue?.attributed || [];
  const adminDocks = queue?.admin_docks || [];
  const summary = queue?.summary || {};

  const attributedDetail = (row) => {
    const primary = row.primary_flag || 'COLLECT';
    const accent =
      primary === 'COLLECT' ? 'var(--jo-danger)'
      : primary === 'INSPECT' ? 'var(--jo-info)'
      : primary === 'SERVICE_ON_SITE' ? 'var(--jo-warning)'
      : 'var(--jo-purple)';
    return (
      <>
        <MapPreview lat={row.coordinates?.lat} lng={row.coordinates?.lng} name={row.name} accent={accent} show={showPreviews} />
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {[
            ['Bike', `${row.name} (#${row.bike_id})`],
            ['Flags', (row.flags || []).map((f) => f.label).join(' · ') || primary],
            ['Flagged by', (row.flags || []).map((f) => f.flagged_by).filter(Boolean).join(', ') || 'unattributed'],
            ['Flagged at', row.flagged_at ? formatWhen(row.flagged_at) : '—'],
            ['Flag age', ageLabel(row.flagged_at)],
            ['Battery', `${row.battery_pct ?? '—'}%`],
            ['IoT', row.is_online === false ? 'Offline' : 'Online'],
            ['Service state', row.service_state_code || '—'],
            ['Location', row.location_label || row.address || '—'],
            ['Coords', row.coordinates ? `${row.coordinates.lat?.toFixed(5)}, ${row.coordinates.lng?.toFixed(5)}` : '—'],
            ['Urgency', row.urgency != null ? row.urgency : '—'],
            ['Corroborated', row.corroborated ? 'telemetry agrees' : 'no corroboration'],
          ].map(([k, v]) => (
            <div className="jo-kv" key={k}>
              <span className="jo-k">{k}</span>
              <span className="jo-v">{v ?? '—'}</span>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {row.coordinates && (
            <a className="jo-btn jo-btn-ghost" style={{ fontSize: '10px', padding: '4px 9px', textDecoration: 'none' }} target="_blank" rel="noopener noreferrer" href={gmapsLink(row.coordinates.lat, row.coordinates.lng, row.address) || '#'}>
              Open in Maps
            </a>
          )}
          {onSelectBike && (
            <button className="jo-btn jo-btn-ghost" style={{ fontSize: '10px', padding: '4px 9px' }} onClick={() => onSelectBike(row.bike_id)}>
              Open telemetry
            </button>
          )}
        </div>
      </>
    );
  };

  return (
    <div className="jo-glass-veil" style={{ position: 'fixed', inset: 0, zIndex: 62, display: 'flex', justifyContent: 'flex-end' }}>
      <div className="jo-sheet" style={{ width: '100%', maxWidth: '820px', padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', overflow: 'hidden' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ display: 'inline-flex', color: 'var(--jo-subtle)' }}><Flag size={15} strokeWidth={1.75} /></span>
              <h2 className="jo-heading" style={{ fontSize: '15px', margin: 0 }}>Flag queue — support retrieval</h2>
            </div>
            <p style={{ fontSize: '11px', color: 'var(--jo-subtle)', margin: '4px 0 0 0' }}>
              {summary.total ?? 0} flagged · {attributed.length} attributed
              ({summary.collect ?? 0} collect · {summary.inspect ?? 0} inspect · {summary.service_on_site ?? 0} on site) ·{' '}
              {adminDocks.length} admin dock
              {summary.fresh ? ` · ${summary.fresh} new ≤${queue?.fresh_window_hours ?? 1}h` : ''}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--jo-muted)', cursor: 'pointer' }}>
              <input type="checkbox" checked={showPreviews} onChange={(e) => setShowPreviews(e.target.checked)} />
              Map previews
            </label>
            <button className="jo-btn jo-btn-ghost" aria-label="Close" onClick={onClose}>✕</button>
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '10px', overflowY: 'auto' }}>
          <div className="jo-label" style={{ color: 'var(--jo-warning)' }}>
            Attributed flags · ranked by age + battery
          </div>
          <ExpandRowTable
            headers={['Bike', 'Flags', 'Battery', 'Flagged by', 'Age', '']}
            columns={ATTRIBUTED_COLS}
            rows={attributed}
            rowKey={(r) => `a-${r.bike_id}`}
            expandedKey={expanded}
            onToggle={setExpanded}
            emptyText="No open attributed flags."
            renderCells={(r) => {
              const batt = r.battery_pct ?? 0;
              const types = (r.flags || []).map((f) => f.flag_type);
              const accentCell =
                r.primary_flag === 'COLLECT' ? 'var(--jo-danger-bright)'
                : r.primary_flag === 'INSPECT' ? 'var(--jo-info-bright)'
                : r.primary_flag === 'SERVICE_ON_SITE' ? 'var(--jo-warning)'
                : 'var(--jo-purple)';
              return (
                <>
                  <span
                    className="jo-mono"
                    onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(r.bike_id); }}
                    style={{ color: 'var(--jo-fg-strong)', fontSize: '12px', textDecoration: 'underline dotted', textUnderlineOffset: '3px' }}
                  >
                    {r.name}
                  </span>
                  <FlagBadges types={types} />
                  <span className="jo-mono" style={{ fontSize: '11px', color: batt < 20 ? 'var(--jo-danger-bright)' : 'var(--jo-muted)' }}>{batt}%</span>
                  <span style={{ fontSize: '11px', color: 'var(--jo-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {(r.flags || [])[0]?.flagged_by || 'unattributed'}
                  </span>
                  <span className="jo-mono" style={{ fontSize: '11px', color: accentCell }}>{ageLabel(r.flagged_at)}</span>
                  <button className="jo-btn jo-btn-ghost" style={{ padding: '3px 8px', fontSize: '10px', justifySelf: 'end' }} onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(r.bike_id); }}>
                    Telemetry
                  </button>
                </>
              );
            }}
            renderDetail={attributedDetail}
          />

          <div className="jo-label" style={{ color: 'var(--jo-purple)', marginTop: '6px' }}>
            Admin docks · unattributed · ranked by battery
          </div>
          <ExpandRowTable
            headers={['Bike', 'Flag', 'Battery', 'Station', '']}
            columns={ADMIN_COLS}
            rows={adminDocks}
            rowKey={(r) => `d-${r.bike_id}`}
            expandedKey={expanded}
            onToggle={setExpanded}
            emptyText="No admin-docked bikes."
            renderCells={(r) => {
              const batt = r.battery_pct ?? 0;
              return (
                <>
                  <span
                    className="jo-mono"
                    onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(r.bike_id); }}
                    style={{ color: 'var(--jo-fg-strong)', fontSize: '12px', textDecoration: 'underline dotted', textUnderlineOffset: '3px' }}
                  >
                    {r.name}
                  </span>
                  <FlagBadges types={['ADMIN_DOCK']} />
                  <span className="jo-mono" style={{ fontSize: '11px', color: batt < 20 ? 'var(--jo-danger-bright)' : 'var(--jo-muted)' }}>{batt}%</span>
                  <span style={{ fontSize: '11px', color: 'var(--jo-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {r.station_id ? `Station #${r.station_id}` : 'no station'} · {r.location_label}
                  </span>
                  <button className="jo-btn jo-btn-ghost" style={{ padding: '3px 8px', fontSize: '10px', justifySelf: 'end' }} onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(r.bike_id); }}>
                    Telemetry
                  </button>
                </>
              );
            }}
            renderDetail={(r) => (
              <>
                <MapPreview lat={r.coordinates?.lat} lng={r.coordinates?.lng} name={r.name} accent="var(--jo-purple)" show={showPreviews} label="admin dock" />
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {[
                    ['Bike', `${r.name} (#${r.bike_id})`],
                    ['Flag', 'ADMIN_DOCK (unattributed)'],
                    ['Battery', `${r.battery_pct ?? '—'}%`],
                    ['IoT', r.is_online === false ? 'Offline' : 'Online'],
                    ['Service state', r.service_state_code || '—'],
                    ['Station', r.station_id ? `Station #${r.station_id}` : 'no station'],
                    ['Location', r.location_label || r.address || '—'],
                    ['Coords', r.coordinates ? `${r.coordinates.lat?.toFixed(5)}, ${r.coordinates.lng?.toFixed(5)}` : '—'],
                    ['Corroborated', r.corroborated ? 'telemetry agrees' : 'no corroboration'],
                  ].map(([k, v]) => (
                    <div className="jo-kv" key={k}>
                      <span className="jo-k">{k}</span>
                      <span className="jo-v">{v ?? '—'}</span>
                    </div>
                  ))}
                </div>
                {onSelectBike && (
                  <button className="jo-btn jo-btn-ghost" style={{ alignSelf: 'flex-start', fontSize: '10px', padding: '4px 9px' }} onClick={() => onSelectBike(r.bike_id)}>
                    Open telemetry
                  </button>
                )}
              </>
            )}
          />
        </div>

        <button className="jo-btn" style={{ justifyContent: 'center' }} onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
