import React, { useMemo, useState } from 'react';

import {
  parseUtc, formatWhen, esriSnapshot, gmapsLink, googleStreetView,
} from '../utils/geo.js';

const DAY_START = 6;
const DAY_END = 18;

function isDaytime(iso) {
  const d = parseUtc(iso);
  if (!d) return false;
  const h = d.getHours();
  return h >= DAY_START && h < DAY_END;
}

export default function CollectsDrawer({ isOpen, onClose, collects = [], events = {}, stations = [], onSelectBike }) {
  const [daytimeOnly, setDaytimeOnly] = useState(true);
  const [copiedId, setCopiedId] = useState(null);

  const stationById = useMemo(() => {
    const m = {};
    for (const s of stations) m[s.station_id ?? s.id] = s;
    return m;
  }, [stations]);

  const rows = useMemo(() => {
    const enriched = collects
      .map((v) => {
        const ev = events[String(v.id)] || {};
        const st = stationById[v.station_id];
        const isDocked = v.dock_status === 'DOCKED' || v.dock_status === 'DOCKED_UNASSIGNED';
        const stationAddress = isDocked && st ? st.address : null;
        const lat = v.coordinates?.lat ?? null;
        const lng = v.coordinates?.lng ?? null;
        const address = stationAddress || v.address || (lat != null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : null);
        return { v, ev, stationAddress, lat, lng, address, isDocked, daytime: isDaytime(ev.reported_at) };
      })
      .sort((a, b) => {
        const ta = parseUtc(a.ev.reported_at)?.getTime() ?? 0;
        const tb = parseUtc(b.ev.reported_at)?.getTime() ?? 0;
        return tb - ta;
      });
    return daytimeOnly ? enriched.filter((r) => r.daytime) : enriched;
  }, [collects, events, stationById, daytimeOnly]);

  const daytimeCount = useMemo(
    () => collects.filter((v) => isDaytime(events[String(v.id)]?.reported_at)).length,
    [collects, events]
  );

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
        width: '100%', maxWidth: '560px', backgroundColor: '#12161A',
        borderLeft: '1px solid rgba(255,255,255,0.1)', padding: '24px',
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        boxShadow: '-10px 0 30px rgba(0,0,0,0.8)', overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto' }}>
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
            borderBottom: 'rgba(255,255,255,0.1)', paddingBottom: '14px',
          }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>🛑</span>
                <h2 style={{ fontSize: '16px', fontWeight: '900', color: '#FFFFFF', margin: 0 }}>
                  Collects — flagged stolen / lost
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#8A96A3', margin: '4px 0 0 0' }}>
                {rows.length} shown · {collects.length} total · {daytimeCount} flagged during the day
              </p>
            </div>
            <button onClick={onClose} style={{
              background: '#181D24', border: '1px solid rgba(255,255,255,0.1)',
              color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer',
            }}>✕</button>
          </div>

          <label style={{
            display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px',
            color: '#CBD5E1', cursor: 'pointer', userSelect: 'none',
          }}>
            <input type="checkbox" checked={daytimeOnly} onChange={(e) => setDaytimeOnly(e.target.checked)} />
            Daytime only ({DAY_START}:00–{DAY_END}:00 local)
          </label>

          {rows.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '40px 20px', color: '#8A96A3', fontSize: '12px' }}>
              No collects in this window.
            </div>
          ) : (
            rows.map(({ v, ev, stationAddress, lat, lng, address, isDocked }) => {
              const maps = gmapsLink(lat, lng, address);
              return (
                <div key={v.id} style={{
                  borderRadius: '14px', backgroundColor: '#181D24',
                  border: '1px solid rgba(239,71,111,0.25)', padding: '14px',
                  display: 'flex', flexDirection: 'column', gap: '10px',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: '800', color: '#FFFFFF', fontSize: '14px' }}>
                      {v.name} <span style={{ color: '#64748B', fontWeight: '600', fontSize: '11px' }}>#{v.id}</span>
                    </span>
                    <span style={{
                      padding: '2px 8px', borderRadius: '999px', fontSize: '9px', fontWeight: '800',
                      backgroundColor: 'rgba(239,71,111,0.15)', color: '#EF476F',
                    }}>COLLECT</span>
                  </div>

                  <div style={{ fontSize: '11px', color: '#8A96A3' }}>
                    {ev.reported_at
                      ? <>Flagged by <strong style={{ color: '#E2E8F0' }}>{ev.reported_by || `user #${ev.reported_by_id}`}</strong> · {formatWhen(ev.reported_at)}</>
                      : <span style={{ color: '#64748B' }}>No flag event on record</span>}
                  </div>

                  {lat != null && (
                    <div style={{
                      position: 'relative', borderRadius: '10px', overflow: 'hidden',
                      border: '1px solid rgba(255,255,255,0.08)', lineHeight: 0,
                      backgroundColor: '#0A0D0F',
                    }}>
                      <img
                        src={esriSnapshot(lat, lng)}
                        alt={`Map around ${v.name}`}
                        loading="lazy"
                        style={{ width: '100%', height: '170px', objectFit: 'cover', display: 'block' }}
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
                      {stationAddress ? 'Docked at' : isDocked ? 'Station' : 'Last seen'}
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
                      onClick={() => copy(v.id, address)}
                      style={{
                        flex: 1, minWidth: '120px', padding: '7px', borderRadius: '8px',
                        backgroundColor: '#20262E', border: '1px solid rgba(255,255,255,0.1)',
                        color: '#FFFFFF', fontSize: '10px', fontWeight: '700', cursor: 'pointer',
                      }}
                    >
                      {copiedId === v.id ? '✔ Copied' : '📋 Copy address'}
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
                      📍 Open in Google Maps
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
                        onClick={() => onSelectBike(v.id)}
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
            })
          )}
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
