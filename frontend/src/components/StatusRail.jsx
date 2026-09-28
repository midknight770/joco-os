import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bike,
  Brain,
  CircleAlert,
  ClipboardList,
  Radio,
  TriangleAlert,
  Zap,
  Flag,
  BatteryCharging,
  ShieldCheck,
} from 'lucide-react';

const API_BASE = '/api/v1';

function Section({ title, icon, count, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="jo-section">
      <button className="jo-section-head" data-open={open} onClick={() => setOpen((o) => !o)}>
        <span style={{ display: 'inline-flex', color: 'var(--jo-subtle)' }}>{icon}</span>
        <span>{title}</span>
        {count != null && <span style={{ marginLeft: 'auto', color: 'var(--jo-subtle)', fontWeight: 600 }}>{count}</span>}
        <span className="jo-chev" style={count != null ? { marginLeft: '8px' } : undefined}>⌄</span>
      </button>
      {open && <div style={{ paddingBottom: '8px' }}>{children}</div>}
    </div>
  );
}

function KV({ label, value, color, bar, barColor }) {
  return (
    <>
      <div className="jo-kv">
        <span className="jo-k">{label}</span>
        <span className="jo-v" style={color ? { color } : undefined}>{value}</span>
      </div>
      {bar != null && (
        <div className="jo-bar">
          <i style={{
            width: `${Math.max(0, Math.min(100, bar))}%`,
            background: barColor || 'var(--jo-primary)',
          }} />
        </div>
      )}
    </>
  );
}

function fmtAge(iso) {
  if (!iso) return '—';
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m ago`;
  return `${Math.floor(h / 24)}d ${h % 24}h ago`;
}

export default function StatusRail({
  vehicles = [],
  stations = [],
  flagQueue,
  tripWatch,
  rentableSummary,
  auditSummary,
  rentalsFeed,
  onOpenDrawer,
}) {
  const [fleet, setFleet] = useState(null);
  const [sla, setSla] = useState(null);
  const [forecast, setForecast] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch(`${API_BASE}/insights/fleet`).then((r) => (r.ok ? r.json() : null)).then((d) => { if (!cancelled && d) setFleet(d); }).catch(() => {});
      fetch(`${API_BASE}/insights/sla`).then((r) => (r.ok ? r.json() : null)).then((d) => { if (!cancelled && d) setSla(d); }).catch(() => {});
      fetch(`${API_BASE}/insights/stations/forecast?alerts_only=true`).then((r) => (r.ok ? r.json() : null)).then((d) => { if (!cancelled && d) setForecast(d); }).catch(() => {});
    };
    load();
    const id = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  const dist = fleet?.distribution || {};
  const inTransit = dist.IN_TRANSIT ?? vehicles.filter((v) => v.is_in_rental).length;
  const rentable = rentableSummary?.rentable ?? dist.RENTABLE ?? 0;
  const lowBatt = vehicles.filter((v) => (v.battery_pct || 0) < 20).length;
  const offline = (dist.OFFLINE || 0) + (dist.LOST_SUSPECT || 0);

  const totalDocks = stations.reduce((a, s) => a + (s?.total_docks || 0), 0);
  const occupied = stations.reduce(
    (a, s) => a + (s?.ports?.filter((p) => p.state === 'OCCUPIED').length || s?.hardware_snapshot?.occupied_ports_count || 0),
    0
  );

  const openFlags = sla?.summary?.open ?? flagQueue?.summary?.total ?? 0;
  const breached = sla?.summary?.breached ?? 0;
  const critical = sla?.summary?.critical ?? 0;
  const breachedPct = openFlags ? (breached / openFlags) * 100 : 0;

  const matchPct = auditSummary?.has_run ? auditSummary.match_pct : null;
  const streamRatio = fleet?.stream_health?.ratio;
  const anomalies = Object.values(fleet?.anomaly_counts || {}).reduce((a, b) => a + b, 0);

  return (
    <aside className="jo-inspector">
      <Section title="Fleet" icon={<Bike size={14} strokeWidth={1.75} />} count={vehicles.length || null}>
        <KV
          label="Rentable"
          value={rentable.toLocaleString()}
          color="var(--jo-success-bright)"
          bar={vehicles.length ? (rentable / vehicles.length) * 100 : 0}
          barColor="var(--jo-success)"
        />
        <KV label="In transit" value={inTransit.toLocaleString()} color="var(--jo-info-bright)" />
        <KV label="Dead battery <20%" value={lowBatt.toLocaleString()} color="var(--jo-danger-bright)" />
        <KV label="Offline / lost" value={offline.toLocaleString()} color="var(--jo-subtle)" />
        {rentableSummary?.not_confirmed > 0 && (
          <KV label="Not confirmed at dock" value={rentableSummary.not_confirmed} color="var(--jo-warning)" />
        )}
      </Section>

      <Section title="Flags & SLA" icon={<Flag size={14} strokeWidth={1.75} />} count={openFlags || null}>
        <KV
          label="Breached SLA"
          value={`${breached}${critical ? ` · ${critical} critical` : ''}`}
          color={breached ? 'var(--jo-danger-bright)' : 'var(--jo-success-bright)'}
          bar={breachedPct}
          barColor={breachedPct > 30 ? 'var(--jo-danger)' : 'var(--jo-warning)'}
        />
        <KV label="Collect" value={flagQueue?.summary?.collect ?? '—'} />
        <KV label="Inspect" value={flagQueue?.summary?.inspect ?? '—'} />
        <KV label="Service on site" value={flagQueue?.summary?.service_on_site ?? '—'} />
        <KV label="Admin dock" value={flagQueue?.summary?.admin_dock ?? '—'} />
        <KV
          label="Flagged ≤1h"
          value={flagQueue?.summary?.fresh ?? 0}
          color={flagQueue?.summary?.fresh ? 'var(--jo-magenta)' : 'var(--jo-subtle)'}
        />
      </Section>

      <Section title="Stations" icon={<Zap size={14} strokeWidth={1.75} />} count={stations.length || null}>
        <KV
          label="Dock occupancy"
          value={`${occupied} / ${totalDocks}`}
          color="var(--jo-primary)"
          bar={totalDocks ? (occupied / totalDocks) * 100 : 0}
        />
        <KV
          label="Stockout alerts (12h)"
          value={forecast?.summary?.stockout_alerts ?? '—'}
          color={forecast?.summary?.stockout_alerts ? 'var(--jo-danger-bright)' : 'var(--jo-subtle)'}
        />
        <KV
          label="Overcapacity alerts"
          value={forecast?.summary?.overcapacity_alerts ?? '—'}
          color={forecast?.summary?.overcapacity_alerts ? 'var(--jo-warning)' : 'var(--jo-subtle)'}
        />
      </Section>

      <Section title="Live rentals" icon={<Activity size={14} strokeWidth={1.75} />} count={rentalsFeed?.active_count ?? null}>
        <KV label="Active now" value={rentalsFeed?.active_count ?? '—'} color="var(--jo-success-bright)" />
        <KV
          label="Latest start"
          value={rentalsFeed?.items?.length ? fmtAge(rentalsFeed.items[0]?.started_at) : '—'}
        />
        <KV
          label="Feed generated"
          value={fmtAge(rentalsFeed?.generated_at)}
          color="var(--jo-subtle)"
        />
      </Section>

      <Section title="Trip watch" icon={<ClipboardList size={14} strokeWidth={1.75} />} count={tripWatch?.report?.total_trips ?? null}>
        <KV
          label="Need recovery"
          value={tripWatch?.report?.needs_recovery ?? '—'}
          color="var(--jo-danger-bright)"
        />
        <KV label="Over 6h" value={tripWatch?.report?.total_trips ?? '—'} />
        <KV
          label="Snapshot"
          value={fmtAge(tripWatch?.report?.generated_at)}
          color="var(--jo-subtle)"
        />
      </Section>

      <Section title="Data health" icon={<Brain size={14} strokeWidth={1.75} />} count={matchPct != null ? `${matchPct}%` : null}>
        <KV
          label="Integrity match"
          value={matchPct != null ? `${matchPct}%` : '—'}
          color={matchPct != null && matchPct >= 98 ? 'var(--jo-success-bright)' : 'var(--jo-warning)'}
          bar={matchPct ?? 0}
          barColor="var(--jo-success)"
        />
        <KV label="Drift / stale" value={`${auditSummary?.drift ?? '—'} / ${auditSummary?.stale ?? '—'}`} />
        <KV
          label="Event stream"
          value={streamRatio != null ? `${streamRatio}× baseline` : '—'}
          color={streamRatio != null && streamRatio < 0.5 ? 'var(--jo-danger-bright)' : 'var(--jo-subtle)'}
          bar={streamRatio != null ? Math.min(100, streamRatio * 50) : 0}
          barColor="var(--jo-info)"
        />
        <KV
          label="Anomalies"
          value={anomalies || '—'}
          color={anomalies ? 'var(--jo-warning)' : 'var(--jo-success-bright)'}
        />
      </Section>

      <Section title="Coverage" icon={<Radio size={14} strokeWidth={1.75} />} defaultOpen={false}>
        <KV label="Bikes tracked" value={vehicles.length.toLocaleString()} />
        <KV label="Stations synced" value={stations.length} />
        <KV label="States modelled" value={Object.keys(dist).length || '—'} />
        <KV label="Streams" value="stations · vehicles · rentals · events · customers" color="var(--jo-subtle)" />
      </Section>

      {onOpenDrawer && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', padding: '12px 14px' }}>
          <button className="jo-chip" onClick={() => onOpenDrawer('alerts')}><CircleAlert size={13} strokeWidth={1.75} /> Alerts</button>
          <button className="jo-chip" onClick={() => onOpenDrawer('flags')}><Flag size={13} strokeWidth={1.75} /> Flags</button>
          <button className="jo-chip" onClick={() => onOpenDrawer('collects')}><TriangleAlert size={13} strokeWidth={1.75} /> Collects</button>
          <button className="jo-chip" onClick={() => onOpenDrawer('battery')}><BatteryCharging size={13} strokeWidth={1.75} /> Battery</button>
          <button className="jo-chip" onClick={() => onOpenDrawer('tripwatch')}><ClipboardList size={13} strokeWidth={1.75} /> Trip watch</button>
          <button className="jo-chip" onClick={() => onOpenDrawer('audit')}><ShieldCheck size={13} strokeWidth={1.75} /> Audit</button>
        </div>
      )}
    </aside>
  );
}
