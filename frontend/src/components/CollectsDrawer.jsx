import React, { useMemo, useState } from 'react';
import { TriangleAlert } from 'lucide-react';

import {
  parseUtc, darkTile, gmapsLink, googleStreetView,
} from '../utils/geo.js';
import { rowActivation } from '../utils/a11y.js';

const COLLECT_COLS = "96px 122px 62px 1fr 70px 78px";

const DAY_START = 6;
const DAY_END = 19;
const NIGHT_START = 19;
const NIGHT_END = 6;

const FLAG_STYLE = {
  COLLECT: { label: 'COLLECT', color: '#d14d41', bg: 'rgba(209, 77, 65, 0.15)' },
  LOST: { label: 'LOST', color: '#C084FC', bg: 'rgba(157, 78, 221, 0.15)' },
  INSPECT: { label: 'INSPECT', color: '#4385be', bg: 'rgba(67, 133, 190, 0.16)' },
};

function inWindow(iso, start, end) {
  const d = parseUtc(iso);
  if (!d) return false;
  const h = d.getHours();
  if (start < end) return h >= start && h < end;
  return h >= start || h < end; // overnight window (e.g. 19:00 -> 5:00)
}

function isDaytime(iso) {
  return inWindow(iso, DAY_START, DAY_END);
}

function isNighttime(iso) {
  return inWindow(iso, NIGHT_START, NIGHT_END);
}

function ageLabel(iso) {
  const d = parseUtc(iso);
  if (!d) return '\u2014';
  const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export default function CollectsDrawer({ isOpen, onClose, collects = [], events = {}, stations = [], onSelectBike }) {
  const [timeFilter, setTimeFilter] = useState('day'); // 'all' | 'day' | 'night'
  const [showPreviews, setShowPreviews] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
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
        return {
          v, ev, stationAddress, lat, lng, address, isDocked,
          flagType: ev.flag_type || v.flag_type || 'COLLECT',
          daytime: isDaytime(ev.reported_at),
          nighttime: isNighttime(ev.reported_at),
          undated: !ev.reported_at,
        };
      })
      .sort((a, b) => {
        const ta = parseUtc(a.ev.reported_at)?.getTime() ?? 0;
        const tb = parseUtc(b.ev.reported_at)?.getTime() ?? 0;
        return tb - ta;
      });
    if (timeFilter === 'day') return enriched.filter((r) => r.daytime || r.undated);
    if (timeFilter === 'night') return enriched.filter((r) => r.nighttime || r.undated);
    return enriched;
  }, [collects, events, stationById, timeFilter]);

  const daytimeCount = useMemo(
    () => collects.filter((v) => isDaytime(events[String(v.id)]?.reported_at)).length,
    [collects, events]
  );
  const nighttimeCount = useMemo(
    () => collects.filter((v) => isNighttime(events[String(v.id)]?.reported_at)).length,
    [collects, events]
  );
  const undatedCount = useMemo(
    () => collects.filter((v) => !events[String(v.id)]?.reported_at).length,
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
    <div className="jo-glass-veil" style={{
      position: 'fixed', inset: 0, zIndex: 62, display: 'flex',
      justifyContent: 'flex-end',
    }}>
      <div className="jo-sheet" style={{
        width: '100%', maxWidth: '780px', padding: '24px',
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto' }}>
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
            borderBottom: 'rgba(206, 205, 195,0.1)', paddingBottom: '14px',
          }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ display: 'inline-flex', color: 'var(--jo-subtle)' }}><TriangleAlert size={17} strokeWidth={1.75} /></span>
                <h2 style={{ fontSize: '16px', fontWeight: 700, color: '#FFFFFF', margin: 0, fontFamily: 'var(--jo-font-mono)' }}>
                  Retrieve &amp; verify — Collect / Lost / Inspect
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#9b9587', margin: '4px 0 0 0' }}>
                {rows.length} shown · {collects.length} total · {daytimeCount} day · {nighttimeCount} night · {undatedCount} undated
              </p>
            </div>
            <button aria-label="Close" onClick={onClose} style={{
              background: '#282726', border: '1px solid rgba(206, 205, 195,0.1)',
              color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer',
            }}>✕</button>
          </div>

          <label style={{
            display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px',
            color: '#cecdc3', userSelect: 'none',
          }}>
            <select
              value={timeFilter}
              onChange={(e) => setTimeFilter(e.target.value)}
              style={{
                backgroundColor: '#282726', color: '#cecdc3',
                border: '1px solid rgba(206, 205, 195,0.1)', borderRadius: '8px',
                padding: '5px 8px', fontSize: '11px', outline: 'none', cursor: 'pointer',
              }}
            >
              <option value="all">All times</option>
              <option value="day">Daytime only (06:00–19:00 local)</option>
              <option value="night">Night shift (19:00–06:00 local)</option>
            </select>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showPreviews}
                onChange={(e) => setShowPreviews(e.target.checked)}
              />
              Map previews
            </label>
          </label>

          <div className="jo-panel" style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden" }}>
            <div
              className="jo-thead"
              style={{ gridTemplateColumns: COLLECT_COLS, padding: "9px 12px", background: "var(--jo-surface-2)", position: "sticky", top: 0, zIndex: 1 }}
            >
              <span>Bike</span>
              <span>Flag</span>
              <span>Battery</span>
              <span>Flagged by</span>
              <span>Age</span>
              <span />
            </div>

            {rows.length === 0 ? (
              <div style={{ textAlign: "center", padding: "40px 20px", color: "var(--jo-subtle)", fontSize: "12px" }}>
                No bikes in this window.
              </div>
            ) : (
              rows.map(({ v, ev, stationAddress, lat, lng, address, isDocked, flagType, undated }) => {
                const maps = gmapsLink(lat, lng, address);
                const sv = googleStreetView(lat, lng);
                const tile = showPreviews && lat != null ? darkTile(lat, lng) : null;
                const open = expandedId === v.id;
                const batt = v.battery_pct ?? 0;
                const fs = FLAG_STYLE[flagType] || FLAG_STYLE.COLLECT;
                return (
                  <div key={v.id}>
                    <div
                      className="jo-row"
                      {...rowActivation(() => setExpandedId(open ? null : v.id))}
                      style={{
                        gridTemplateColumns: COLLECT_COLS,
                        border: "none",
                        borderTop: "1px solid var(--jo-border)",
                        borderRadius: 0,
                        background: open ? "var(--jo-surface-2)" : "transparent",
                        cursor: "pointer",
                      }}
                    >
                      <span
                        className="jo-mono"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onSelectBike) onSelectBike(v.id);
                        }}
                        style={{ color: "var(--jo-fg-strong)", fontSize: "12px", textDecoration: "underline dotted", textUnderlineOffset: "3px" }}
                      >
                        {v.name}
                      </span>
                      <span style={{ display: "flex", gap: "4px", justifySelf: "start" }}>
                        <span className="jo-badge" style={{ color: fs.color, background: fs.bg }}>
                          {fs.label}
                        </span>
                        {isDocked && <span className="jo-badge" style={{ color: "var(--jo-primary)" }}>Docked</span>}
                      </span>
                      <span className="jo-mono" style={{ fontSize: "11px", color: batt < 20 ? "var(--jo-danger-bright)" : "var(--jo-muted)" }}>
                        {batt}%
                      </span>
                      <span style={{ fontSize: "11px", color: "var(--jo-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {ev.reported_by || (ev.reported_by_id ? `user #${ev.reported_by_id}` : "unattributed")}
                      </span>
                      {undated ? (
                        <span className="jo-badge" style={{ color: "var(--jo-muted)" }}>time unknown</span>
                      ) : (
                        <span className="jo-mono" style={{ fontSize: "11px", color: "var(--jo-warning)" }}>
                          {ageLabel(ev.reported_at)}
                        </span>
                      )}
                      <button
                        className="jo-btn jo-btn-ghost"
                        style={{ padding: "3px 8px", fontSize: "10px", justifySelf: "end" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onSelectBike) onSelectBike(v.id);
                        }}
                      >
                        Telemetry
                      </button>
                    </div>

                    {open && (
                      <div style={{ margin: "10px 12px 12px", padding: "10px 12px", borderRadius: "10px", background: "var(--jo-bg)", border: "1px solid var(--jo-border)", display: "flex", flexDirection: "column", gap: "10px" }}>
                        {tile && (
                          <div style={{ position: "relative", borderRadius: "10px", overflow: "hidden", border: "1px solid var(--jo-border)", height: "148px", background: "var(--jo-bg)" }}>
                            <img
                              src={tile.url}
                              alt={`Map around ${v.name}`}
                              loading="lazy"
                              style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", filter: "saturate(0.85) brightness(0.92)" }}
                            />
                            <span
                              style={{
                                position: "absolute",
                                left: `${(tile.px / tile.size) * 100}%`,
                                top: `${(tile.py / tile.size) * 100}%`,
                                transform: "translate(-50%,-50%)",
                                width: "11px",
                                height: "11px",
                                borderRadius: "50%",
                                background: "var(--jo-danger)",
                                border: "2px solid var(--jo-fg-strong)",
                                boxShadow: "0 0 0 3px rgba(0,0,0,0.45)",
                              }}
                            />
                            <span style={{ position: "absolute", right: "8px", bottom: "6px", fontSize: "9px", color: "var(--jo-muted)", background: "rgba(16,15,15,0.72)", borderRadius: "4px", padding: "1px 5px" }}>
                              dark · {tile.zoom} · {lat.toFixed(5)}, {lng.toFixed(5)}
                            </span>
                          </div>
                        )}

                        <div style={{ display: "flex", flexDirection: "column" }}>
                          {[
                            ["Bike", `${v.name} (#${v.id})`],
                            ["Service state", v.service_state_code || "—"],
                            ["Battery", `${batt}%`],
                            ["IoT", v.is_online === false ? "Offline" : "Online"],
                            ["Flag age", undated ? "time unknown" : ageLabel(ev.reported_at)],
                            ["Flagged by", ev.reported_by || "unattributed"],
                            ["Dock", v.dock_status || "—"],
                            ["Locally pinned", v.is_locally_pinned ? "Yes" : "No"],
                            [stationAddress ? "Docked at" : "Last seen", address || "—"],
                            ["Coords", lat != null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : "—"],
                          ].map(([k, val]) => (
                            <div className="jo-kv" key={k}>
                              <span className="jo-k">{k}</span>
                              <span className="jo-v">{val ?? "—"}</span>
                            </div>
                          ))}
                        </div>

                        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                          <button className="jo-btn jo-btn-ghost" onClick={() => copy(v.id, address)} style={{ fontSize: "10px", padding: "4px 9px" }}>
                            {copiedId === v.id ? "Copied" : "Copy address"}
                          </button>
                          {maps && (
                            <a href={maps} target="_blank" rel="noopener noreferrer" className="jo-btn jo-btn-ghost" style={{ fontSize: "10px", padding: "4px 9px", textDecoration: "none" }}>
                              Open in Maps
                            </a>
                          )}
                          {sv && (
                            <a href={sv} target="_blank" rel="noopener noreferrer" className="jo-btn jo-btn-ghost" style={{ fontSize: "10px", padding: "4px 9px", textDecoration: "none" }}>
                              Street View
                            </a>
                          )}
                          {onSelectBike && (
                            <button className="jo-btn jo-btn-ghost" onClick={() => onSelectBike(v.id)} style={{ fontSize: "10px", padding: "4px 9px" }}>
                              Telemetry
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <button onClick={onClose} style={{
          width: '100%', marginTop: '16px', padding: '12px', borderRadius: '12px',
          backgroundColor: '#edb449', color: '#000000', fontWeight: 650,
          fontSize: '12px', border: 'none', cursor: 'pointer',
        }}>
          Close
        </button>
      </div>
    </div>
  );
}
