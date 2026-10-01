import React, { useState } from 'react';
import { Check, ClipboardList, RefreshCw } from 'lucide-react';
import { formatWhen, darkTile, gmapsLink } from '../utils/geo.js';

import ExpandRowTable from './ExpandRowTable.jsx';

const COLS = '96px 1fr 78px 128px 62px 82px';

const OUTCOME_OPTIONS = [
  { value: '', label: '— call outcome —' },
  { value: 'VOICEMAIL', label: 'Went to voicemail' },
  { value: 'RETURNING', label: 'Returning soon' },
  { value: 'RECOVERED', label: 'Recovered' },
  { value: 'ALREADY_RETURNED', label: 'Already returned' },
  { value: 'OTHER', label: 'Other (note)' },
];

function MapPreview({ row, show, accent }) {
  if (!show || row.coordinates?.lat == null) return null;
  const tile = darkTile(row.coordinates.lat, row.coordinates.lng);
  if (!tile) return null;
  return (
    <div style={{ position: 'relative', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--jo-border)', height: '148px', background: 'var(--jo-bg)' }}>
      <img
        src={tile.url}
        alt={`Map around ${row.bike_name}`}
        loading="lazy"
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', filter: 'saturate(0.85) brightness(0.92)' }}
      />
      <span style={{ position: 'absolute', left: `${(tile.px / tile.size) * 100}%`, top: `${(tile.py / tile.size) * 100}%`, transform: 'translate(-50%,-50%)', width: '11px', height: '11px', borderRadius: '50%', background: accent, border: '2px solid var(--jo-fg-strong)', boxShadow: '0 0 0 3px rgba(0,0,0,0.45)' }} />
      <span style={{ position: 'absolute', right: '8px', bottom: '6px', fontSize: '9px', color: 'var(--jo-muted)', background: 'rgba(16,15,15,0.72)', borderRadius: '4px', padding: '1px 5px' }}>
        dark · {tile.zoom} · {row.coordinates.lat.toFixed(5)}, {row.coordinates.lng.toFixed(5)}
      </span>
    </div>
  );
}

function Detail({ row, kind, showPreviews, onAnnotate, onSelectBike }) {
  const [notes, setNotes] = useState(row.outcome_notes || '');
  const accent = kind === 'NEEDS_RECOVERY' ? 'var(--jo-danger)' : 'var(--jo-info)';
  return (
    <>
      <MapPreview row={row} show={showPreviews} accent={accent} />
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {[
          ['Bike', `${row.bike_name} (#${row.bike_id})`],
          ['Customer', row.customer_email || 'email unavailable'],
          ['Trip age', row.age_label],
          ['Started', row.started_at ? formatWhen(row.started_at) : '—'],
          ['Bucket', kind === 'NEEDS_RECOVERY' ? 'NEED TO RECOVER' : 'OVER 6 HOURS (NO ACTION)'],
          ['Service state', row.service_state_code || '—'],
          ['Battery', `${row.battery_pct ?? '—'}%`],
          ['IoT', row.is_online === false ? 'Offline' : 'Online'],
          ['Location', row.address || '—'],
          ['Coords', row.coordinates ? `${row.coordinates.lat?.toFixed(5)}, ${row.coordinates.lng?.toFixed(5)}` : '—'],
        ].map(([k, v]) => (
          <div className="jo-kv" key={k}>
            <span className="jo-k">{k}</span>
            <span className="jo-v">{v ?? '—'}</span>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
        <select
          className="jo-select"
          value={row.call_outcome || ''}
          onChange={(e) => onAnnotate(row.id, { call_outcome: e.target.value || null, outcome_notes: notes || null })}
          style={{ minWidth: '170px' }}
        >
          {OUTCOME_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <input
          className="jo-input"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => onAnnotate(row.id, { call_outcome: row.call_outcome || 'OTHER', outcome_notes: notes || null })}
          placeholder="notes (saved locally)"
          style={{ flex: 1, minWidth: '160px' }}
        />
        {row.coordinates && (
          <a className="jo-btn jo-btn-ghost" style={{ fontSize: '10px', padding: '4px 9px', textDecoration: 'none' }} target="_blank" rel="noopener noreferrer" href={gmapsLink(row.coordinates.lat, row.coordinates.lng, row.address) || '#'}>
            Maps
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
}

export default function TripWatchDrawer({ isOpen, onClose, tripWatch, onRegenerate, onAnnotate, onSelectBike }) {
  const [expanded, setExpanded] = useState(null);
  const [busy, setBusy] = useState(false);
  const [showPreviews, setShowPreviews] = useState(false);
  const [copied, setCopied] = useState(false);

  const report = tripWatch?.report || null;
  const recovery = tripWatch?.needs_recovery || [];
  const noAction = tripWatch?.no_action || [];

  if (!isOpen) return null;

  const copy = () => {
    if (!report?.whatsapp_text) return;
    navigator.clipboard.writeText(report.whatsapp_text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const regenerate = async () => {
    if (!onRegenerate || busy) return;
    setBusy(true);
    try { await onRegenerate(); } finally { setBusy(false); }
  };

  const shared = {
    columns: COLS,
    expandedKey: expanded,
    onToggle: setExpanded,
  };

  const cells = (kind) => (row) => {
    const accent = kind === 'NEEDS_RECOVERY' ? 'var(--jo-danger-bright)' : 'var(--jo-info-bright)';
    return (
      <>
        <span
          className="jo-mono"
          onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(row.bike_id); }}
          style={{ color: 'var(--jo-fg-strong)', fontSize: '12px', textDecoration: 'underline dotted', textUnderlineOffset: '3px' }}
        >
          {row.bike_name}
        </span>
        <span style={{ fontSize: '11px', color: 'var(--jo-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {row.customer_email || '—'}
        </span>
        <span className="jo-mono" style={{ fontSize: '11px', color: accent }}>{row.age_label}</span>
        <span style={{ justifySelf: 'start' }}>
          <span className="jo-badge" style={{ color: 'var(--jo-muted)' }}>{row.service_state_code || '—'}</span>
        </span>
        <span className="jo-mono" style={{ fontSize: '11px', color: (row.battery_pct ?? 100) < 20 ? 'var(--jo-danger-bright)' : 'var(--jo-muted)' }}>
          {row.battery_pct ?? '—'}%
        </span>
        <button className="jo-btn jo-btn-ghost" style={{ padding: '3px 8px', fontSize: '10px', justifySelf: 'end' }} onClick={(e) => { e.stopPropagation(); if (onSelectBike) onSelectBike(row.bike_id); }}>
          Telemetry
        </button>
      </>
    );
  };

  return (
    <div className="jo-glass-veil" style={{ position: 'fixed', inset: 0, zIndex: 62, display: 'flex', justifyContent: 'flex-end' }}>
      <div className="jo-sheet" style={{ width: '100%', maxWidth: '860px', padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', overflow: 'hidden' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ display: 'inline-flex', color: 'var(--jo-subtle)' }}><ClipboardList size={15} strokeWidth={1.75} /></span>
              <h2 className="jo-heading" style={{ fontSize: '15px', margin: 0 }}>Trip Watch — 6 hour report</h2>
            </div>
            <p style={{ fontSize: '11px', color: 'var(--jo-subtle)', margin: '4px 0 0 0' }}>
              {report
                ? <>Snapshot {formatWhen(report.generated_at)} ({report.trigger}) · {report.total_trips} trips over 6h · {report.needs_recovery} need recovery</>
                : 'No report generated yet'}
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

        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <button className="jo-btn jo-btn-primary" onClick={regenerate} disabled={busy} style={{ fontSize: '11px' }}>
            {busy ? (<><RefreshCw size={12} strokeWidth={1.75} className="jo-spin" /> Generating…</>) : 'Regenerate now'}
          </button>
          <button className="jo-btn jo-btn-ghost" onClick={copy} style={{ fontSize: '11px' }}>
            {copied ? (<><Check size={12} strokeWidth={1.75} /> Copied report</>) : 'Copy as WhatsApp'}
          </button>
        </div>

        {!report ? (
          <div style={{ textAlign: 'center', padding: '40px', color: 'var(--jo-subtle)', fontSize: '12px' }}>
            No Trip Watch snapshot yet — hit “Regenerate now”.
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '10px', overflowY: 'auto' }}>
            <div className="jo-label" style={{ color: 'var(--jo-danger-bright)' }}>Need to recover ({recovery.length})</div>
            <ExpandRowTable
              {...shared}
              headers={['Bike', 'Customer', 'Age', 'State', 'Battery', '']}
              rows={recovery}
              rowKey={(r) => `r-${r.id}`}
              detailAccent="var(--jo-danger-bright)"
              emptyText="Nothing flagged for recovery."
              renderCells={cells('NEEDS_RECOVERY')}
              renderDetail={(row) => <Detail row={row} kind="NEEDS_RECOVERY" showPreviews={showPreviews} onAnnotate={onAnnotate} onSelectBike={onSelectBike} />}
            />

            <div className="jo-label" style={{ color: 'var(--jo-info-bright)', marginTop: '6px' }}>
              Trip over 6 hours · no action required ({noAction.length})
            </div>
            <ExpandRowTable
              {...shared}
              headers={['Bike', 'Customer', 'Age', 'State', 'Battery', '']}
              rows={noAction}
              rowKey={(r) => `n-${r.id}`}
              detailAccent="var(--jo-info-bright)"
              emptyText="No long-running trips."
              renderCells={cells('NO_ACTION')}
              renderDetail={(row) => <Detail row={row} kind="NO_ACTION" showPreviews={showPreviews} onAnnotate={onAnnotate} onSelectBike={onSelectBike} />}
            />
          </div>
        )}

        <button className="jo-btn" style={{ justifyContent: 'center' }} onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
