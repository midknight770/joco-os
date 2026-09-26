import React, { useMemo, useState } from 'react';

import {
  parseUtc, formatWhen, esriSnapshot, gmapsLink, googleStreetView,
} from '../utils/geo.js';

const FLAG_META = {
  COLLECT: { label: 'Collect', color: '#FF4D4D', bg: 'rgba(255,77,77,0.15)' },
  SERVICE_ON_SITE: { label: 'Service On Site', color: '#FFB020', bg: 'rgba(255,176,32,0.15)' },
  INSPECT: { label: 'Inspect', color: '#38BDF8', bg: 'rgba(56,189,248,0.15)' },
  ADMIN_DOCK: { label: 'Admin Dock', color: '#A78BFA', bg: 'rgba(167,139,250,0.15)' },
};
const FRESH_COLOR = '#FF2D95';

function ageLabel(iso) {
  const d = parseUtc(iso);
  if (!d) return null;
  const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m ago`;
  return `${Math.floor(hrs / 24)}d ${hrs % 24}h ago`;
}

function FlagBadge({ type }) {
  const meta = FLAG_META[type] || FLAG_META.COLLECT;
  return (
    <span style={{
      padding: '2px 8px', borderRadius: '999px', fontSize: '9px', fontWeight: '800',
      backgroundColor: meta.bg, color: meta.color,
    }}>{meta.label}</span>
  );
}

function Row({ row, adminDocked, onSelectBike, copiedId, onCopy }) {
  const primaryType = row.primary_flag || row.flag_type || 'COLLECT';
  const meta = FLAG_META[primaryType] || FLAG_META.COLLECT;
  const lat = row.coordinates?.lat ?? null;
  const lng = row.coordinates?.lng ?? null;
  const address = row.address || row.location_label || (lat != null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : null);
  const maps = gmapsLink(lat, lng, address);
  const age = ageLabel(row.flagged_at);
  const flags = row.flags && row.flags.length ? row.flags.map((f) => f.flag_type) : [primaryType];

  const copyText = `🚲 ${row.name} #${row.bike_id} — ${meta.label}${row.flagged_by ? ` (flagged by ${row.flagged_by})` : ''} — ${address || 'location unknown'}`;

  return (
    <div style={{
      borderRadius: '14px', backgroundColor: '#181D24',
      border: row.is_fresh ? `1px solid ${FRESH_COLOR}` : `1px solid ${meta.color}40`,
      padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px',
      boxShadow: row.is_fresh ? `0 0 12px ${FRESH_COLOR}55` : 'none',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
        <span style={{ fontWeight: '800', color: '#FFFFFF', fontSize: '14px' }}>
          {row.name} <span style={{ color: '#64748B', fontWeight: '600', fontSize: '11px' }}>#{row.bike_id}</span>
        </span>
        <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
          {row.is_fresh && (
            <span style={{
              padding: '2px 8px', borderRadius: '999px', fontSize: '9px', fontWeight: '800',
              backgroundColor: 'rgba(255,45,149,0.15)', color: FRESH_COLOR,
            }}>NEW ≤1h</span>
          )}
          {flags.map((f) => <FlagBadge key={f} type={f} />)}
          {adminDocked && !flags.includes('ADMIN_DOCK') && <FlagBadge type="ADMIN_DOCK" />}
        </div>
      </div>

      <div style={{ fontSize: '11px', color: '#8A96A3' }}>
        {row.flagged_at
          ? <>Flagged by <strong style={{ color: '#E2E8F0' }}>{row.flagged_by || 'unattributed'}</strong> · {formatWhen(row.flagged_at)}{age ? ` · ${age}` : ''}</>
          : <span style={{ color: '#64748B' }}>Unattributed · no flag time (admin dock)</span>}
      </div>

      <div style={{ display: 'flex', gap: '14px', fontSize: '11px', color: '#CBD5E1' }}>
        <span>🔋 <strong style={{ color: (row.battery_pct ?? 100) < 20 ? '#EF476F' : '#E2E8F0' }}>{row.battery_pct ?? '—'}%</strong></span>
        <span>{row.is_online ? '🟢 online' : '⚪ offline'}</span>
        {row.corroborated && <span style={{ color: '#F59E0B' }}>telemetry agrees</span>}
      </div>

      {lat != null && (
        <div style={{
          position: 'relative', borderRadius: '10px', overflow: 'hidden',
          border: '1px solid rgba(255,255,255,0.08)', lineHeight: 0, backgroundColor: '#0A0D0F',
        }}>
          <img
            src={esriSnapshot(lat, lng)}
            alt={`Map around ${row.name}`}
            loading="lazy"
            style={{ width: '100%', height: '150px', objectFit: 'cover', display: 'block' }}
          />
          <span style={{
            position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-50%)',
            width: '10px', height: '10px', borderRadius: '50%',
            backgroundColor: row.is_fresh ? FRESH_COLOR : meta.color, border: '2px solid #FFFFFF',
            boxShadow: '0 0 8px rgba(0,0,0,0.8)',
          }} />
        </div>
      )}

      <div style={{ fontSize: '11px', lineHeight: 1.5 }}>
        <div style={{ color: '#64748B', fontSize: '10px', textTransform: 'uppercase', fontWeight: 'bold' }}>
          Last known location
        </div>
        <span style={{ color: '#E2E8F0' }}>{address || 'Address unavailable'}</span>
        {lat != null && (
          <div style={{ color: '#64748B', fontFamily: 'monospace', fontSize: '10px', marginTop: '2px' }}>
            {lat.toFixed(5)}, {lng.toFixed(5)}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button
          onClick={() => onCopy(row.bike_id, copyText)}
          style={{
            flex: 1, minWidth: '120px', padding: '7px', borderRadius: '8px',
            backgroundColor: '#20262E', border: '1px solid rgba(255,255,255,0.1)',
            color: '#FFFFFF', fontSize: '10px', fontWeight: '700', cursor: 'pointer',
          }}
        >
          {copiedId === row.bike_id ? '✔ Copied' : '📋 Copy for WhatsApp'}
        </button>
        <a
          href={maps || '#'}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            flex: 1, minWidth: '120px', padding: '7px', borderRadius: '8px', textAlign: 'center',
            backgroundColor: 'rgba(212,255,0,0.1)', border: '1px solid rgba(212,255,0,0.3)',
            color: '#D4FF00', fontSize: '10px', fontWeight: '700', textDecoration: 'none',
          }}
        >
          📍 Maps
        </a>
        {googleStreetView(lat, lng) && (
          <a
            href={googleStreetView(lat, lng)}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              flex: 1, minWidth: '120px', padding: '7px', borderRadius: '8px', textAlign: 'center',
              backgroundColor: 'rgba(0,229,255,0.1)', border: '1px solid rgba(0,229,255,0.3)',
              color: '#00E5FF', fontSize: '10px', fontWeight: '700', textDecoration: 'none',
            }}
          >
            🚶 Street View
          </a>
        )}
        {onSelectBike && (
          <button
            onClick={() => onSelectBike(row.bike_id)}
            style={{
              flex: 1, minWidth: '120px', padding: '7px', borderRadius: '8px',
              backgroundColor: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.3)',
              color: '#38BDF8', fontSize: '10px', fontWeight: '700', cursor: 'pointer',
            }}
          >
            🚲 Telemetry
          </button>
        )}
      </div>
    </div>
  );
}

export default function FlagQueueDrawer({ isOpen, onClose, queue, onSelectBike }) {
  const [copiedId, setCopiedId] = useState(null);

  const adminIds = useMemo(
    () => new Set((queue?.admin_docks || []).map((a) => a.bike_id)),
    [queue]
  );

  const attributed = queue?.attributed || [];
  const adminDocks = queue?.admin_docks || [];
  const summary = queue?.summary || {};

  if (!isOpen) return null;

  const copy = (id, text) => {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    });
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 62, display: 'flex',
      justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(6px)',
    }}>
      <div style={{
        width: '100%', maxWidth: '580px', backgroundColor: '#12161A',
        borderLeft: '1px solid rgba(255,255,255,0.1)', padding: '24px',
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        boxShadow: '-10px 0 30px rgba(0,0,0,0.8)', overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto' }}>
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
            borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '14px',
          }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>🚩</span>
                <h2 style={{ fontSize: '16px', fontWeight: '900', color: '#FFFFFF', margin: 0 }}>
                  Flag Queue — support retrieval
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#8A96A3', margin: '4px 0 0 0' }}>
                {summary.total ?? 0} flagged · {attributed.length} attributed
                ({summary.collect ?? 0} collect · {summary.service_on_site ?? 0} inspect) ·{' '}
                {adminDocks.length} admin dock
                {summary.fresh ? ` · ${summary.fresh} new ≤${queue?.fresh_window_hours ?? 1}h` : ''}
              </p>
            </div>
            <button onClick={onClose} style={{
              background: '#181D24', border: '1px solid rgba(255,255,255,0.1)',
              color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer',
            }}>✕</button>
          </div>

          <div>
            <div style={{
              fontSize: '11px', fontWeight: '800', color: '#F59E0B',
              textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '8px',
            }}>
              Attributed flags · ranked by age + battery
            </div>
            {attributed.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '24px 20px', color: '#8A96A3', fontSize: '12px' }}>
                No open attributed flags.
              </div>
            ) : attributed.map((row) => (
              <div key={row.bike_id} style={{ marginBottom: '12px' }}>
                <Row
                  row={row}
                  adminDocked={adminIds.has(row.bike_id)}
                  onSelectBike={onSelectBike}
                  copiedId={copiedId}
                  onCopy={copy}
                />
              </div>
            ))}
          </div>

          <div>
            <div style={{
              fontSize: '11px', fontWeight: '800', color: '#A78BFA',
              textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '8px',
              marginTop: '8px',
            }}>
              Admin Docks · unattributed · ranked by battery
            </div>
            {adminDocks.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '24px 20px', color: '#8A96A3', fontSize: '12px' }}>
                No admin-docked bikes.
              </div>
            ) : adminDocks.map((row) => (
              <div key={`admin-${row.bike_id}`} style={{ marginBottom: '12px' }}>
                <Row
                  row={{ ...row, primary_flag: 'ADMIN_DOCK' }}
                  adminDocked
                  onSelectBike={onSelectBike}
                  copiedId={copiedId}
                  onCopy={copy}
                />
              </div>
            ))}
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
