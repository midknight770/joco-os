import React, { useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { parseUtc, formatWhen } from '../utils/geo.js';

const API_BASE = '/api/v1';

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
    <div style={{ backgroundColor: '#282726', borderRadius: '10px', padding: '10px', border: '1px solid rgba(206, 205, 195,0.05)' }}>
      <span style={{ fontSize: '9px', color: '#9b9587', textTransform: 'uppercase', fontWeight: 'bold' }}>{label}</span>
      <div style={{ fontSize: '18px', fontWeight: 700, color }}>{value}</div>
    </div>
  );

  return (
    <div className="jo-glass-veil" style={{
      position: 'fixed', inset: 0, zIndex: 62, display: 'flex',
      justifyContent: 'flex-end',
    }}>
      <div className="jo-sheet" style={{
        width: '100%', maxWidth: '580px', padding: '24px',
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid rgba(206, 205, 195,0.1)', paddingBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ display: 'inline-flex', color: 'var(--jo-subtle)' }}><ShieldCheck size={17} strokeWidth={1.75} /></span>
                <h2 style={{ fontSize: '16px', fontWeight: 700, color: '#FFFFFF', margin: 0, fontFamily: 'var(--jo-font-mono)' }}>
                  Drift Audit — JOCO OS vs Legacy
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#9b9587', margin: '4px 0 0 0' }}>
                {summary?.has_run
                  ? <>Last run #{summary.run_id} · {formatWhen(summary.finished_at)} · {summary.fields_checked} fields checked</>
                  : 'No audit run yet.'}
              </p>
            </div>
            <button aria-label="Close" onClick={onClose} style={{ background: '#282726', border: '1px solid rgba(206, 205, 195,0.1)', color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer' }}>✕</button>
          </div>

          {summary?.has_run && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
                <Stat label="Match" value={`${summary.match_pct}%`} color="#879a39" />
                <Stat label="Drift" value={summary.drift} color="#d14d41" />
                <Stat label="Stale" value={summary.stale} color="#da702c" />
                <Stat label="Checked" value={summary.fields_checked} color="#cecdc3" />
              </div>

              <p style={{ fontSize: '10px', color: '#6f6e69', margin: 0, lineHeight: 1.5 }}>
                <strong style={{ color: '#9b9587' }}>Drift</strong> = we synced at/after legacy changed and still
                disagree. <strong style={{ color: '#9b9587' }}>Stale</strong> = our source trails legacy by design
                (e.g. undocked GPS comes from the event stream).
              </p>

              {grouped.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '30px 20px', color: '#879a39', fontSize: '12px' }}>
                  ✅ Zero unexplained drift in the last run.
                </div>
              ) : (
                grouped.map(([type, items]) => (
                  <div key={type} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <span style={{ fontSize: '11px', fontWeight: 650, color: '#d14d41' }}>
                      {type} · {items.length}
                    </span>
                    {items.map((f, i) => (
                      <div key={i} style={{
                        borderRadius: '10px', backgroundColor: '#282726', padding: '10px 12px',
                        border: '1px solid rgba(209, 77, 65,0.2)', display: 'flex',
                        justifyContent: 'space-between', alignItems: 'center', gap: '10px',
                      }}>
                        <div style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                          <span style={{ color: '#FFFFFF', fontWeight: '700' }}>
                            {f.entity_name || `${f.entity_type} #${f.entity_id}`}
                            <span style={{ color: '#6f6e69', fontWeight: '600' }}> · {f.field}</span>
                          </span>
                          <span style={{ color: '#9b9587', fontFamily: 'var(--jo-font-mono)', fontSize: '10px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {f.local_value ?? '—'} → {f.legacy_value ?? '—'}
                          </span>
                          {f.detail && <span style={{ color: '#6f6e69', fontSize: '10px' }}>{f.detail}</span>}
                        </div>
                        {type === 'BIKE' && onSelectBike && (
                          <button
                            onClick={() => onSelectBike(Number(f.entity_id))}
                            style={{
                              flexShrink: 0, padding: '5px 9px', borderRadius: '8px',
                              backgroundColor: 'rgba(67, 133, 190,0.12)', border: '1px solid rgba(67, 133, 190,0.3)',
                              color: '#4385be', fontSize: '10px', fontWeight: '700', cursor: 'pointer',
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
              backgroundColor: '#343331', color: '#FFFFFF', fontWeight: 650,
              fontSize: '12px', border: '1px solid rgba(206, 205, 195,0.12)', cursor: 'pointer',
            }}
          >
            {running ? 'Running…' : '↻ Run audit now'}
          </button>
          <button onClick={onClose} style={{
            flex: 1, padding: '12px', borderRadius: '12px',
            backgroundColor: '#edb449', color: '#000000', fontWeight: 650,
            fontSize: '12px', border: 'none', cursor: 'pointer',
          }}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
