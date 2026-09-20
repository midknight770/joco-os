import React, { useMemo, useState } from 'react';
import { parseUtc, formatWhen } from '../utils/geo.js';

const API_BASE = 'http://localhost:8000/api/v1';

export default function AuditDrawer({ isOpen, onClose, summary, onSelectBike }) {
  const [running, setRunning] = useState(false);

  const findings = summary?.drift_findings || [];
  const grouped = useMemo(() => {
    const m = {};
    for (const f of findings) {
      (m[f.entity_type] = m[f.entity_type] || []).push(f);
    }
    return Object.entries(m);
  }, [findings]);

  const runNow = async () => {
    setRunning(true);
    try {
      await fetch(`${API_BASE}/audit/run?scope=ALL&bike_limit=60`, { method: 'POST' });
    } catch (e) {
      // ignore
    } finally {
      setRunning(false);
    }
  };

  if (!isOpen) return null;

  const Stat = ({ label, value, color }) => (
    <div style={{ backgroundColor: '#181D24', borderRadius: '10px', padding: '10px', border: '1px solid rgba(255,255,255,0.05)' }}>
      <span style={{ fontSize: '9px', color: '#8A96A3', textTransform: 'uppercase', fontWeight: 'bold' }}>{label}</span>
      <div style={{ fontSize: '18px', fontWeight: '900', color }}>{value}</div>
    </div>
  );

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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>🧪</span>
                <h2 style={{ fontSize: '16px', fontWeight: '900', color: '#FFFFFF', margin: 0 }}>
                  Drift Audit — JOCO OS vs Legacy
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#8A96A3', margin: '4px 0 0 0' }}>
                {summary?.has_run
                  ? <>Last run #{summary.run_id} · {formatWhen(summary.finished_at)} · {summary.fields_checked} fields checked</>
                  : 'No audit run yet.'}
              </p>
            </div>
            <button onClick={onClose} style={{ background: '#181D24', border: '1px solid rgba(255,255,255,0.1)', color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer' }}>✕</button>
          </div>

          {summary?.has_run && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
                <Stat label="Match" value={`${summary.match_pct}%`} color="#00FF66" />
                <Stat label="Drift" value={summary.drift} color="#EF476F" />
                <Stat label="Stale" value={summary.stale} color="#F59E0B" />
                <Stat label="Checked" value={summary.fields_checked} color="#E2E8F0" />
              </div>

              <p style={{ fontSize: '10px', color: '#64748B', margin: 0, lineHeight: 1.5 }}>
                <strong style={{ color: '#8A96A3' }}>Drift</strong> = we synced at/after legacy changed and still
                disagree. <strong style={{ color: '#8A96A3' }}>Stale</strong> = our source trails legacy by design
                (e.g. undocked GPS comes from the event stream).
              </p>

              {grouped.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '30px 20px', color: '#00FF66', fontSize: '12px' }}>
                  ✅ Zero unexplained drift in the last run.
                </div>
              ) : (
                grouped.map(([type, items]) => (
                  <div key={type} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <span style={{ fontSize: '11px', fontWeight: '800', color: '#EF476F' }}>
                      {type} · {items.length}
                    </span>
                    {items.map((f, i) => (
                      <div key={i} style={{
                        borderRadius: '10px', backgroundColor: '#181D24', padding: '10px 12px',
                        border: '1px solid rgba(239,71,111,0.2)', display: 'flex',
                        justifyContent: 'space-between', alignItems: 'center', gap: '10px',
                      }}>
                        <div style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                          <span style={{ color: '#FFFFFF', fontWeight: '700' }}>
                            {f.entity_name || `${f.entity_type} #${f.entity_id}`}
                            <span style={{ color: '#64748B', fontWeight: '600' }}> · {f.field}</span>
                          </span>
                          <span style={{ color: '#8A96A3', fontFamily: 'monospace', fontSize: '10px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {f.local_value ?? '—'} → {f.legacy_value ?? '—'}
                          </span>
                          {f.detail && <span style={{ color: '#64748B', fontSize: '10px' }}>{f.detail}</span>}
                        </div>
                        {type === 'BIKE' && onSelectBike && (
                          <button
                            onClick={() => onSelectBike(Number(f.entity_id))}
                            style={{
                              flexShrink: 0, padding: '5px 9px', borderRadius: '8px',
                              backgroundColor: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.3)',
                              color: '#38BDF8', fontSize: '10px', fontWeight: '700', cursor: 'pointer',
                            }}
                          >
                            Inspect
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ))
              )}
            </>
          )}
        </div>

        <div style={{ display: 'flex', gap: '10px', marginTop: '16px' }}>
          <button
            onClick={runNow}
            disabled={running}
            style={{
              flex: 1, padding: '12px', borderRadius: '12px',
              backgroundColor: '#20262E', color: '#FFFFFF', fontWeight: '800',
              fontSize: '12px', border: '1px solid rgba(255,255,255,0.12)', cursor: 'pointer',
            }}
          >
            {running ? 'Running…' : '↻ Run audit now'}
          </button>
          <button onClick={onClose} style={{
            flex: 1, padding: '12px', borderRadius: '12px',
            backgroundColor: '#D4FF00', color: '#000000', fontWeight: '800',
            fontSize: '12px', border: 'none', cursor: 'pointer',
          }}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
