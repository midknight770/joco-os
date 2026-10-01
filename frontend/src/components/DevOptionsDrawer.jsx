import React, { useCallback, useEffect, useState } from 'react';
import { SlidersHorizontal, RefreshCw } from 'lucide-react';

const API_BASE = '/api/v1';

function Segmented({ options, value, disabled, onChange }) {
  return (
    <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
      {options.map((opt) => (
        <button
          key={String(opt)}
          type="button"
          className="jo-chip"
          data-active={opt === value}
          disabled={disabled}
          onClick={() => onChange(opt)}
          style={{ minWidth: '46px', justifyContent: 'center' }}
        >
          {opt === 0 ? 'Off' : String(opt)}
        </button>
      ))}
    </div>
  );
}

export default function DevOptionsDrawer({ isOpen, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState(null);
  const [error, setError] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionResult, setActionResult] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/admin/options`);
      if (res.ok) setData(await res.json());
      else setError(`Failed to load options (${res.status})`);
    } catch {
      setError('Failed to load options');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen, load]);

  const setOption = async (key, value) => {
    setSavingKey(key);
    setError(null);
    const previous = data;
    setData((d) => (d ? { ...d, values: { ...d.values, [key]: value } } : d));
    try {
      const res = await fetch(`${API_BASE}/admin/options`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: { [key]: value } }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || `Update failed (${res.status})`);
      }
      const body = await res.json();
      setData((d) => (d ? { ...d, values: body.values } : d));
    } catch (e) {
      setData(previous);
      setError(String(e.message || e));
    } finally {
      setSavingKey(null);
    }
  };

  const resetAll = async () => {
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/admin/options/reset`, { method: 'POST' });
      if (res.ok) {
        const body = await res.json();
        setData((d) => (d ? { ...d, values: body.values } : d));
      }
    } catch {
      setError('Reset failed');
    }
  };

  const runAction = async (path, label) => {
    setActionBusy(true);
    setError(null);
    setActionResult(null);
    try {
      const res = await fetch(`${API_BASE}/admin/maintenance/${path}`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.detail || `Failed (${res.status})`);
      setActionResult(`${label}: ${JSON.stringify(body)}`);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setActionBusy(false);
    }
  };

  if (!isOpen) return null;

  const schema = data?.schema || {};
  const values = data?.values || {};
  const groups = [];
  for (const [key, spec] of Object.entries(schema)) {
    let group = groups.find((g) => g.name === spec.group);
    if (!group) {
      group = { name: spec.group, items: [] };
      groups.push(group);
    }
    group.items.push([key, spec]);
  }

  return (
    <div
      className="jo-glass-veil"
      style={{ position: 'fixed', inset: 0, zIndex: 63, display: 'flex', justifyContent: 'flex-end' }}
    >
      <div
        className="jo-sheet"
        style={{ width: '100%', maxWidth: '460px', padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px', overflow: 'hidden' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <SlidersHorizontal size={16} strokeWidth={1.75} color="var(--jo-primary)" />
              <h2 className="jo-heading" style={{ fontSize: '15px', margin: 0 }}>Developer options</h2>
            </div>
            <p style={{ fontSize: '11px', color: 'var(--jo-subtle)', margin: '4px 0 0 0' }}>
              Runtime knobs for the background loops — changes apply on the next cycle and persist.
            </p>
          </div>
          <button className="jo-btn jo-btn-ghost" aria-label="Close" onClick={onClose}>✕</button>
        </div>

        {error && (
          <div style={{ fontSize: '11px', color: 'var(--jo-danger-bright)', border: '1px solid var(--jo-danger)', borderRadius: '8px', padding: '8px 10px' }}>
            {error}
          </div>
        )}

        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px', paddingRight: '2px' }}>
          {loading && !data && (
            <div style={{ color: 'var(--jo-subtle)', fontSize: '12px', padding: '12px 2px' }}>Loading options…</div>
          )}
          {groups.map((group) => (
            <div key={group.name} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--jo-faint)', fontWeight: 700 }}>
                {group.name}
              </div>
              {group.items.map(([key, spec]) => {
                const value = values[key];
                const saving = savingKey === key;
                return (
                  <div
                    key={key}
                    style={{
                      background: 'var(--jo-surface)',
                      border: '1px solid var(--jo-border)',
                      borderRadius: '10px',
                      padding: '10px 12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--jo-fg-strong)' }}>{spec.label}</span>
                      {saving && <span style={{ fontSize: '10px', color: 'var(--jo-subtle)' }}>saving…</span>}
                    </div>
                    {spec.help && (
                      <span style={{ fontSize: '10.5px', color: 'var(--jo-subtle)', lineHeight: 1.4 }}>{spec.help}</span>
                    )}
                    <div>
                      {spec.type === 'bool' ? (
                        <button
                          type="button"
                          className="jo-chip"
                          data-active={!!value}
                          disabled={saving}
                          onClick={() => setOption(key, !value)}
                          style={{ minWidth: '64px', justifyContent: 'center' }}
                        >
                          {value ? 'On' : 'Off'}
                        </button>
                      ) : spec.choices ? (
                        <Segmented
                          options={spec.choices}
                          value={value}
                          disabled={saving}
                          onChange={(v) => setOption(key, v)}
                        />
                      ) : (
                        <input
                          type="number"
                          value={value ?? ''}
                          min={spec.min}
                          max={spec.max}
                          disabled={saving}
                          onChange={(e) => setOption(key, e.target.value)}
                          style={{
                            width: '90px',
                            background: '#282726',
                            color: '#cecdc3',
                            border: '1px solid rgba(206, 205, 195,0.1)',
                            borderRadius: '8px',
                            padding: '5px 8px',
                            fontSize: '11px',
                            outline: 'none',
                          }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--jo-faint)', fontWeight: 700 }}>
              Maintenance actions
            </div>
            <div
              style={{
                background: 'var(--jo-surface)',
                border: '1px solid var(--jo-border)',
                borderRadius: '10px',
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--jo-fg-strong)' }}>Database upkeep</span>
              <span style={{ fontSize: '10.5px', color: 'var(--jo-subtle)', lineHeight: 1.4 }}>
                Prune past-retention rows, or reclaim free pages and truncate the WAL. Shrinks the DB and every query with it.
              </span>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button className="jo-chip" disabled={actionBusy} onClick={() => runAction('prune', 'Prune')}>
                  Prune now
                </button>
                <button className="jo-chip" disabled={actionBusy} onClick={() => runAction('reclaim', 'Reclaim')}>
                  Reclaim space
                </button>
                <button className="jo-chip" disabled={actionBusy} onClick={() => runAction('vacuum', 'Compact')}>
                  Full compact
                </button>
              </div>
              {actionResult && (
                <span style={{ fontSize: '10.5px', color: 'var(--jo-muted)', wordBreak: 'break-all' }}>{actionResult}</span>
              )}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="jo-btn jo-btn-ghost" style={{ flex: 1, justifyContent: 'center' }} onClick={load} disabled={loading}>
            <RefreshCw size={13} strokeWidth={1.75} className={loading ? 'jo-spin' : undefined} />
            Reload
          </button>
          <button className="jo-btn jo-btn-ghost" style={{ flex: 1, justifyContent: 'center' }} onClick={resetAll}>
            Reset to defaults
          </button>
          <button className="jo-btn" style={{ flex: 1, justifyContent: 'center' }} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
