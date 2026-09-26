import React, { useMemo, useState } from 'react';

import { parseUtc, formatWhen, gmapsLink } from '../utils/geo.js';

const OUTCOME_OPTIONS = [
  { value: '', label: '— call outcome —' },
  { value: 'VOICEMAIL', label: 'Went to voicemail' },
  { value: 'RETURNING', label: 'Returning soon' },
  { value: 'RECOVERED', label: 'Recovered' },
  { value: 'ALREADY_RETURNED', label: 'Already returned' },
  { value: 'OTHER', label: 'Other (note below)' },
];

function ageLabel(iso) {
  const d = parseUtc(iso);
  if (!d) return '—';
  const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  const days = Math.floor(mins / 1440);
  const hrs = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return `${days}d ${hrs}h ${m}m`;
}

function Row({ row, kind, onSelectBike, onAnnotate, copiedId, onCopy }) {
  const [notes, setNotes] = useState(row.outcome_notes || '');
  const isRecovery = kind === 'NEEDS_RECOVERY';
  const accent = isRecovery ? '#FF4D4D' : '#38BDF8';
  const lat = row.coordinates?.lat ?? null;
  const lng = row.coordinates?.lng ?? null;
  const maps = gmapsLink(lat, lng, row.address);

  const annotate = (call_outcome) => {
    onAnnotate(row.id, { call_outcome: call_outcome || null, outcome_notes: notes || null });
  };

  return (
    <div style={{
      borderRadius: '14px', backgroundColor: '#181D24',
      border: `1px solid ${accent}40`, padding: '12px 14px',
      display: 'flex', flexDirection: 'column', gap: '8px',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
        <span style={{ fontWeight: '800', color: '#FFFFFF', fontSize: '14px' }}>
          {row.bike_name} <span style={{ color: '#64748B', fontWeight: '600', fontSize: '11px' }}>#{row.bike_id}</span>
        </span>
        <span style={{
          padding: '2px 8px', borderRadius: '999px', fontSize: '9px', fontWeight: '800',
          backgroundColor: isRecovery ? 'rgba(255,77,77,0.15)' : 'rgba(56,189,248,0.12)',
          color: accent,
        }}>
          {row.age_label}
        </span>
      </div>

      <div style={{ fontSize: '11px', color: '#8A96A3' }}>
        <strong style={{ color: '#E2E8F0' }}>{row.customer_email || 'email unavailable'}</strong>
        {' · '}state <strong style={{ color: '#CBD5E1' }}>{row.service_state_code || '—'}</strong>
        {' · '}🔋 <strong style={{ color: (row.battery_pct ?? 100) < 20 ? '#EF476F' : '#E2E8F0' }}>{row.battery_pct ?? '—'}%</strong>
        {row.call_outcome && (
          <span style={{ color: '#F59E0B' }}> · {row.call_outcome.toLowerCase().replace('_', ' ')}{row.outcome_notes ? `: ${row.outcome_notes}` : ''}</span>
        )}
      </div>

      <div style={{ fontSize: '11px', color: '#64748B' }}>
        {row.address || (lat != null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : 'location unknown')}
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          onClick={() => onCopy(row.bike_id, `${row.age_label} ${row.bike_name} - ${row.customer_email || 'unknown'}`)}
          style={{
            padding: '6px 10px', borderRadius: '8px', backgroundColor: '#20262E',
            border: '1px solid rgba(255,255,255,0.1)', color: '#FFFFFF',
            fontSize: '10px', fontWeight: '700', cursor: 'pointer',
          }}
        >
          {copiedId === row.bike_id ? '✔' : '📋'}
        </button>
        {maps && (
          <a
            href={maps}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              padding: '6px 10px', borderRadius: '8px', textAlign: 'center',
              backgroundColor: 'rgba(212,255,0,0.1)', border: '1px solid rgba(212,255,0,0.3)',
              color: '#D4FF00', fontSize: '10px', fontWeight: '700', textDecoration: 'none',
            }}
          >
            📍 Maps
          </a>
        )}
        {onSelectBike && (
          <button
            onClick={() => onSelectBike(row.bike_id)}
            style={{
              padding: '6px 10px', borderRadius: '8px',
              backgroundColor: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.3)',
              color: '#38BDF8', fontSize: '10px', fontWeight: '700', cursor: 'pointer',
            }}
          >
            🚲 Telemetry
          </button>
        )}
        <select
          value={row.call_outcome || ''}
          onChange={(e) => annotate(e.target.value)}
          style={{
            flex: 1, minWidth: '150px', backgroundColor: '#20262E', color: '#FFFFFF',
            border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px',
            padding: '6px 8px', fontSize: '10px', outline: 'none', cursor: 'pointer',
          }}
        >
          {OUTCOME_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>

      {(row.call_outcome === 'OTHER' || notes) && (
        <input
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => annotate(row.call_outcome || 'OTHER')}
          placeholder="notes (saved locally)"
          style={{
            backgroundColor: '#20262E', color: '#FFFFFF', border: '1px solid rgba(255,255,255,0.1)',
            borderRadius: '8px', padding: '6px 8px', fontSize: '10px', outline: 'none',
          }}
        />
      )}
    </div>
  );
}

export default function TripWatchDrawer({
  isOpen, onClose, tripWatch, onRegenerate, onAnnotate, onSelectBike,
}) {
  const [copiedId, setCopiedId] = useState(null);
  const [busy, setBusy] = useState(false);

  const report = tripWatch?.report || null;
  const recovery = tripWatch?.needs_recovery || [];
  const noAction = tripWatch?.no_action || [];

  const whatsappText = useMemo(() => report?.whatsapp_text || '', [report]);
  const hasAnnotations = useMemo(
    () => [...recovery, ...noAction].some((r) => r.call_outcome),
    [recovery, noAction]
  );

  if (!isOpen) return null;

  const copy = (id, text) => {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    });
  };

  const regenerate = async () => {
    if (!onRegenerate || busy) return;
    setBusy(true);
    try { await onRegenerate(); } finally { setBusy(false); }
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
                <span style={{ fontSize: '18px' }}>📋</span>
                <h2 style={{ fontSize: '16px', fontWeight: '900', color: '#FFFFFF', margin: 0 }}>
                  Trip Watch — 6 Hour Report
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#8A96A3', margin: '4px 0 0 0' }}>
                {report
                  ? <>Snapshot {formatWhen(report.generated_at)} ({report.trigger}) · {report.total_trips} trips over 6h · {report.needs_recovery} need recovery</>
                  : 'No report generated yet'}
              </p>
            </div>
            <button onClick={onClose} style={{
              background: '#181D24', border: '1px solid rgba(255,255,255,0.1)',
              color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer',
            }}>✕</button>
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              onClick={regenerate}
              disabled={busy}
              style={{
                flex: 1, minWidth: '140px', padding: '8px', borderRadius: '8px',
                backgroundColor: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.3)',
                color: '#38BDF8', fontSize: '11px', fontWeight: '800', cursor: busy ? 'wait' : 'pointer',
              }}
            >
              {busy ? '⏳ Generating…' : '🔄 Regenerate now'}
            </button>
            <button
              onClick={() => copy('wa', whatsappText)}
              style={{
                flex: 1, minWidth: '140px', padding: '8px', borderRadius: '8px',
                backgroundColor: 'rgba(0,255,102,0.1)', border: '1px solid rgba(0,255,102,0.3)',
                color: '#00FF66', fontSize: '11px', fontWeight: '800', cursor: 'pointer',
              }}
            >
              {copiedId === 'wa' ? '✔ Copied report' : '💬 Copy as WhatsApp'}
            </button>
          </div>

          {!report && (
            <div style={{ textAlign: 'center', padding: '40px 20px', color: '#8A96A3', fontSize: '12px' }}>
              No Trip Watch snapshot yet — hit “Regenerate now”.
            </div>
          )}

          {report && (
            <>
              <div>
                <div style={{
                  fontSize: '11px', fontWeight: '800', color: '#FF4D4D',
                  textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '8px',
                }}>
                  Need to recover ({recovery.length})
                </div>
                {recovery.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '18px', color: '#8A96A3', fontSize: '12px' }}>
                    Nothing flagged for recovery.
                  </div>
                ) : recovery.map((row) => (
                  <div key={row.id} style={{ marginBottom: '10px' }}>
                    <Row
                      row={row}
                      kind="NEEDS_RECOVERY"
                      onSelectBike={onSelectBike}
                      onAnnotate={onAnnotate}
                      copiedId={copiedId}
                      onCopy={copy}
                    />
                  </div>
                ))}
              </div>

              <div>
                <div style={{
                  fontSize: '11px', fontWeight: '800', color: '#38BDF8',
                  textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '8px', marginTop: '8px',
                }}>
                  Trip over 6 hours · no action required ({noAction.length})
                </div>
                {noAction.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '18px', color: '#8A96A3', fontSize: '12px' }}>
                    No long-running trips.
                  </div>
                ) : noAction.map((row) => (
                  <div key={row.id} style={{ marginBottom: '10px' }}>
                    <Row
                      row={row}
                      kind="NO_ACTION"
                      onSelectBike={onSelectBike}
                      onAnnotate={onAnnotate}
                      copiedId={copiedId}
                      onCopy={copy}
                    />
                  </div>
                ))}
              </div>

              {hasAnnotations && (
                <div style={{ fontSize: '10px', color: '#64748B', paddingBottom: '8px' }}>
                  Call outcomes are stored locally only — the legacy API is never written.
                </div>
              )}
            </>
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
