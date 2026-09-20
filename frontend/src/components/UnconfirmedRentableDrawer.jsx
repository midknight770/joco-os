import React, { useMemo } from 'react';

const REASON_META = {
  LINKED_TO_VACANT_PORT: {
    label: 'Bike says DOCKED · dock says VACANT',
    color: '#F59E0B',
    hint: 'The bike reports a dock, but the station feed marks that dock empty.',
  },
  NO_PORT_ID: {
    label: 'No dock reported',
    color: '#EF476F',
    hint: 'The bike is rentable but its telemetry reports no dock at all.',
  },
  PORT_NOT_IN_INVENTORY: {
    label: 'Dock not in station inventory',
    color: '#EF476F',
    hint: 'The bike reports a dock id that no station advertises.',
  },
};

function formatWhen(iso) {
  if (!iso) return '—';
  const d = new Date(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + 'Z');
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default function UnconfirmedRentableDrawer({ isOpen, onClose, summary, onSelectBike }) {
  const bikes = summary?.bikes || [];
  const breakdown = summary?.breakdown || {};

  const grouped = useMemo(() => {
    const order = ['LINKED_TO_VACANT_PORT', 'NO_PORT_ID', 'PORT_NOT_IN_INVENTORY'];
    const groups = {};
    for (const b of bikes) {
      (groups[b.reason] = groups[b.reason] || []).push(b);
    }
    return order.filter((r) => groups[r]?.length).map((r) => [r, groups[r]]);
  }, [bikes]);

  if (!isOpen) return null;

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 61, display: 'flex',
      justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(6px)'
    }}>
      <div style={{
        width: '100%', maxWidth: '520px', backgroundColor: '#12161A',
        borderLeft: '1px solid rgba(255,255,255,0.1)', padding: '24px',
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        boxShadow: '-10px 0 30px rgba(0,0,0,0.8)', overflow: 'hidden'
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', overflowY: 'auto' }}>
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
            borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '14px'
          }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>🔎</span>
                <h2 style={{ fontSize: '16px', fontWeight: '900', color: '#FFFFFF', margin: 0 }}>
                  Unconfirmed Rentable Bikes
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#8A96A3', margin: '4px 0 0 0' }}>
                {summary?.not_confirmed ?? bikes.length} rentable bikes not tied to an occupied dock.
                {' '}This is a data-integrity signal, not proof a bike is broken.
              </p>
            </div>
            <button onClick={onClose} style={{
              background: '#181D24', border: '1px solid rgba(255,255,255,0.1)',
              color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer'
            }}>✕</button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
            {[
              ['Vacant dock', breakdown.linked_to_vacant_port, '#F59E0B'],
              ['No dock', breakdown.no_port_id, '#EF476F'],
              ['Unknown dock', breakdown.port_not_in_inventory, '#EF476F'],
            ].map(([label, count, color]) => (
              <div key={label} style={{
                backgroundColor: '#181D24', borderRadius: '10px', padding: '10px',
                border: '1px solid rgba(255,255,255,0.05)'
              }}>
                <span style={{ fontSize: '9px', color: '#8A96A3', textTransform: 'uppercase', fontWeight: 'bold' }}>
                  {label}
                </span>
                <div style={{ fontSize: '18px', fontWeight: '900', color }}>{count ?? 0}</div>
              </div>
            ))}
          </div>

          {grouped.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '40px 20px', color: '#8A96A3' }}>
              ✅ Every rentable bike is confirmed at an occupied dock.
            </div>
          ) : (
            grouped.map(([reason, items]) => {
              const meta = REASON_META[reason] || { label: reason, color: '#8A96A3', hint: '' };
              return (
                <div key={reason} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontSize: '11px', fontWeight: '800', color: meta.color }}>
                      {meta.label}
                    </span>
                    <span style={{
                      padding: '1px 7px', borderRadius: '999px', fontSize: '9px',
                      fontWeight: '800', backgroundColor: 'rgba(255,255,255,0.06)', color: '#8A96A3'
                    }}>{items.length}</span>
                  </div>
                  {meta.hint && (
                    <span style={{ fontSize: '10px', color: '#64748B' }}>{meta.hint}</span>
                  )}

                  {items.map((b) => (
                    <div key={b.id} style={{
                      borderRadius: '12px', backgroundColor: '#181D24',
                      border: `1px solid ${meta.color}33`, padding: '12px',
                      display: 'flex', flexDirection: 'column', gap: '6px'
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontWeight: '800', color: '#FFFFFF', fontSize: '13px' }}>
                          {b.name} <span style={{ color: '#64748B', fontWeight: '600', fontSize: '11px' }}>#{b.id}</span>
                        </span>
                        <span style={{ fontSize: '10px', color: b.is_online ? '#00FF66' : '#EF476F', fontWeight: '700' }}>
                          ● {b.is_online ? 'Online' : 'Offline'}
                        </span>
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '10px', color: '#8A96A3' }}>
                        <span>Dock: <strong style={{ color: '#E2E8F0', fontFamily: 'monospace' }}>{b.port_id || '—'}</strong></span>
                        <span>Dock state: <strong style={{ color: meta.color }}>{b.port_state || 'unknown'}</strong></span>
                        <span>Bike: <strong style={{ color: '#E2E8F0' }}>{b.dock_status}</strong></span>
                        <span>Battery: <strong style={{ color: '#E2E8F0' }}>{b.battery_pct ?? '—'}%</strong></span>
                        <span>Station: <strong style={{ color: '#E2E8F0' }}>{b.station_id ?? '—'}</strong></span>
                        <span>Last online: <strong style={{ color: '#E2E8F0' }}>{formatWhen(b.last_online)}</strong></span>
                      </div>

                      {onSelectBike && (
                        <button
                          onClick={() => onSelectBike(b.id)}
                          style={{
                            marginTop: '4px', padding: '6px', borderRadius: '8px',
                            backgroundColor: 'rgba(212,255,0,0.1)', border: '1px solid rgba(212,255,0,0.3)',
                            color: '#D4FF00', fontSize: '10px', fontWeight: '700', cursor: 'pointer'
                          }}
                        >
                          Open telemetry & rentals →
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              );
            })
          )}
        </div>

        <button onClick={onClose} style={{
          width: '100%', marginTop: '16px', padding: '12px', borderRadius: '12px',
          backgroundColor: '#D4FF00', color: '#000000', fontWeight: '800',
          fontSize: '12px', border: 'none', cursor: 'pointer'
        }}>
          Close
        </button>
      </div>
    </div>
  );
}
