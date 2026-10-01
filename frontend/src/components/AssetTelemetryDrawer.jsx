import React, { useState, useEffect, useRef } from "react";
import { Bike, Gauge, ScrollText, ShieldCheck, TriangleAlert } from "lucide-react";
import BikeTrail from "./BikeTrail.jsx";
import { parseUtc } from "../utils/geo.js";
import { rowActivation } from "../utils/a11y.js";

const API_BASE = "/api/v1";

const RENTAL_COLS = "132px minmax(150px, 1.5fr) 116px 108px 104px";
const ACTIVITY_COLS = "112px 1fr 82px minmax(180px, 1.4fr)";

/**
 * Parse legacy messages like:
 *   ##Omar Bah##(customer:163341) completed ##Rental 1518929##(rental:1518929)
 * and return JSX with clean text and colorized tokens.
 */
function renderCleanMessage(rawMessage) {
  if (!rawMessage) return null;

  const regex = /##([^#]+)##\(([^)]+)\)/g;
  const parts = [];
  let lastIndex = 0;
  let match;

  while ((match = regex.exec(rawMessage)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: "text", value: rawMessage.slice(lastIndex, match.index) });
    }
    parts.push({ type: "token", value: match[1], ref: match[2] });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < rawMessage.length) {
    parts.push({ type: "text", value: rawMessage.slice(lastIndex) });
  }

  return parts.map((part, i) => {
    if (part.type === "text") return <span key={i}>{part.value}</span>;

    let color = "#cecdc3";
    if (part.ref.startsWith("customer:")) color = "#9D4EDD";
    else if (part.ref.startsWith("user:")) color = "#9D4EDD";
    else if (part.ref.startsWith("bike:")) color = "#edb449";
    else if (part.ref.startsWith("station:")) color = "#3aa99f";
    else if (part.ref.startsWith("port:")) color = "#4385be";
    else if (part.ref.startsWith("rental:")) color = "#da702c";

    return (
      <span key={i} style={{ color, fontWeight: 600 }}>
        {part.value}
      </span>
    );
  });
}

function formatRentalDate(iso) {
  if (!iso) return "—";
  const d = new Date(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + "Z");
  return d.toLocaleString([], {
    month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit"
  });
}

function rentalDatePart(iso) {
  if (!iso) return "—";
  const d = new Date(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + "Z");
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

function rentalTimePart(iso) {
  if (!iso) return "";
  const d = new Date(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + "Z");
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function rentalStatusLabel(status) {
  const v = (status || "").toUpperCase();
  if (v === "COMPLETED") return { label: "Completed", color: "var(--jo-muted)" };
  if (v === "ACTIVE") return { label: "Active", color: "var(--jo-success-bright)" };
  if (v.startsWith("RESERVATION")) return { label: "Reserved", color: "var(--jo-info-bright)" };
  if (v.startsWith("CANCEL")) return { label: "Cancelled", color: "var(--jo-warning)" };
  return { label: status || "—", color: "var(--jo-muted)" };
}

function FetchFailed({ onRetry }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "8px", padding: "40px 20px", textAlign: "center" }}>
      <span style={{ display: "inline-flex", color: "var(--jo-subtle)" }}><TriangleAlert size={17} strokeWidth={1.75} /></span>
      <span style={{ fontSize: "12px", fontWeight: 700, color: "var(--jo-warning)" }}>Fetch failed</span>
      <span style={{ fontSize: "11px", color: "var(--jo-subtle)", maxWidth: "320px" }}>
        Backend unreachable — the data may exist, we just couldn't load it.
      </span>
      <button
        onClick={onRetry}
        style={{ marginTop: "2px", padding: "6px 14px", borderRadius: "9px", border: "1px solid var(--jo-border-strong)", background: "var(--jo-surface-2)", color: "var(--jo-fg-strong)", fontSize: "11px", fontWeight: 700, cursor: "pointer" }}
      >
        Retry
      </button>
    </div>
  );
}

export default function AssetTelemetryDrawer(props) {
  const bike = props.selectedBike || props.bike || props.asset;
  const onClose = props.onClose || props.closeDrawer || (() => {});

  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedImei, setCopiedImei] = useState(false);

  const [verify, setVerify] = useState(null);
  const [verifying, setVerifying] = useState(false);

  const runVerify = async () => {
    if (!bike?.id) return;
    setVerifying(true);
    try {
      const res = await fetch(`${API_BASE}/audit/bike/${bike.id}`);
      setVerify(res.ok ? await res.json() : null);
    } catch (e) {
      setVerify(null);
    } finally {
      setVerifying(false);
    }
  };

  const [activeTab, setActiveTab] = useState("telemetry");
  const trailRef = useRef(null);
  const [expandedRental, setExpandedRental] = useState(null);
  const [expandedActivity, setExpandedActivity] = useState(null);

  const [detail, setDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [activity, setActivity] = useState([]);
  const [loadingActivity, setLoadingActivity] = useState(false);

  const [rentals, setRentals] = useState([]);
  const [loadingRentals, setLoadingRentals] = useState(false);
  const [loadingMoreRentals, setLoadingMoreRentals] = useState(false);
  const [rentalsHasMore, setRentalsHasMore] = useState(false);

  const [damages, setDamages] = useState([]);
  const [loadingDamages, setLoadingDamages] = useState(false);

  const [rentalsError, setRentalsError] = useState(false);
  const [activityError, setActivityError] = useState(false);
  const [damagesError, setDamagesError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [trends, setTrends] = useState(null);

  // Reset state when bike changes
  useEffect(() => {
    setActiveTab("telemetry");
    setDetail(null);
    setActivity([]);
    setRentals([]);
    setDamages([]);
    setVerify(null);
  }, [bike?.id]);

  // Fetch live detail when drawer opens
  useEffect(() => {
    if (!bike?.id) return;
    setLoadingDetail(true);
    fetch(`${API_BASE}/vehicles/${bike.id}/detail`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setDetail(data))
      .catch(() => setDetail(null))
      .finally(() => setLoadingDetail(false));
  }, [bike?.id]);

  // Fetch activity stream when the tab is active
  useEffect(() => {
    if (!bike?.id || activeTab !== "activity") return;
    let cancelled = false;
    setLoadingActivity(true);
    setActivityError(false);
    fetch(`${API_BASE}/vehicles/${bike.id}/activity?limit=50`)
      .then((res) => {
        if (!res.ok) throw new Error(`http ${res.status}`);
        return res.json();
      })
      .then((data) => { if (!cancelled) setActivity(data.timeline || []); })
      .catch(() => { if (!cancelled) { setActivity([]); setActivityError(true); } })
      .finally(() => { if (!cancelled) setLoadingActivity(false); });
    return () => { cancelled = true; };
  }, [bike?.id, activeTab, reloadKey]);

  // Fetch per-bike rental history when the tab is active (newest page)
  useEffect(() => {
    if (!bike?.id || activeTab !== "rentals") return;
    let cancelled = false;
    setLoadingRentals(true);
    setRentals([]);
    setRentalsHasMore(false);
    setRentalsError(false);

    fetch(`${API_BASE}/vehicles/${bike.id}/rentals?limit=50&offset=0&refresh=true`)
      .then((res) => {
        if (!res.ok) throw new Error(`http ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        setRentals(data && Array.isArray(data.items) ? data.items : []);
        setRentalsHasMore(Boolean(data && data.has_more));
      })
      .catch(() => { if (!cancelled) { setRentals([]); setRentalsError(true); } })
      .finally(() => { if (!cancelled) setLoadingRentals(false); });

    return () => { cancelled = true; };
  }, [bike?.id, activeTab, reloadKey]);

  const loadMoreRentals = async () => {
    if (!bike?.id || loadingRentals || loadingMoreRentals || !rentalsHasMore) return;
    const offset = rentals.length;
    setLoadingMoreRentals(true);
    try {
      const res = await fetch(`${API_BASE}/vehicles/${bike.id}/rentals?limit=50&offset=${offset}&refresh=false`);
      const data = res.ok ? await res.json() : null;
      const items = data && Array.isArray(data.items) ? data.items : [];
      setRentals((prev) => [...prev, ...items]);
      setRentalsHasMore(Boolean(data && data.has_more));
    } catch (e) {
      setRentalsHasMore(false);
    } finally {
      setLoadingMoreRentals(false);
    }
  };

  const handleDrawerScroll = (e) => {
    if (activeTab !== "rentals") return;
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 140) {
      loadMoreRentals();
    }
  };

  // Fetch per-bike damage reports when the tab is active (cache-first)
  useEffect(() => {
    if (!bike?.id || activeTab !== "damages") return;
    let cancelled = false;
    setLoadingDamages(true);
    setDamagesError(false);

    const load = async (refresh) => {
      const res = await fetch(`${API_BASE}/vehicles/${bike.id}/damages?refresh=${refresh}`);
      if (!res.ok) throw new Error(`http ${res.status}`);
      return res.json();
    };

    (async () => {
      try {
        let data = await load(false);
        if ((!data || data.length === 0) && !cancelled) {
          data = await load(true);
        }
        if (!cancelled) setDamages(Array.isArray(data) ? data : []);
      } catch (e) {
        if (!cancelled) { setDamages([]); setDamagesError(true); }
      } finally {
        if (!cancelled) setLoadingDamages(false);
      }
    })();

    return () => { cancelled = true; };
  }, [bike?.id, activeTab, reloadKey]);

  // Reliability trend (week-over-week command failures) for the Activity tab
  useEffect(() => {
    if (!bike?.id || activeTab !== "activity") return;
    let cancelled = false;
    setTrends(null);
    fetch(`${API_BASE}/ops/bike-trends/${bike.id}?weeks=4`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setTrends(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [bike?.id, activeTab]);

  // 🔥 LIVE: Subscribe to SSE — refetch when fleet syncs
  useEffect(() => {
    if (!bike?.id) return;
    let eventSource;
    try {
      eventSource = new EventSource(`${API_BASE}/stream`);
      eventSource.onmessage = () => {
        fetch(`${API_BASE}/vehicles/${bike.id}/detail`)
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => setDetail(data))
          .catch(() => {});

        if (activeTab === "activity") {
          fetch(`${API_BASE}/vehicles/${bike.id}/activity?limit=50`)
            .then((res) => (res.ok ? res.json() : { timeline: [] }))
            .then((data) => setActivity(data.timeline || []))
            .catch(() => {});
        }

        if (activeTab === "rentals") {
          fetch(`${API_BASE}/vehicles/${bike.id}/rentals?limit=50&offset=0&refresh=false`)
            .then((res) => (res.ok ? res.json() : null))
            .then((data) => {
              setRentals(data && Array.isArray(data.items) ? data.items : []);
              setRentalsHasMore(Boolean(data && data.has_more));
            })
            .catch(() => {});
        }

        if (activeTab === "damages") {
          fetch(`${API_BASE}/vehicles/${bike.id}/damages?refresh=false`)
            .then((res) => (res.ok ? res.json() : []))
            .then((data) => setDamages(Array.isArray(data) ? data : []))
            .catch(() => {});
        }
      };
    } catch (e) {}
    return () => { if (eventSource) eventSource.close(); };
  }, [bike?.id, activeTab]);

  if (!bike) return null;

  const iotModule = detail?.iotModule || {};
  const latest = detail?.vehicleLatestState || {};

  const batteryPct = latest.batteryPct ?? bike.battery_pct ?? 0;
  const rangeKm = bike.estimated_range_km
    ? Number(bike.estimated_range_km).toFixed(1)
    : (batteryPct * 0.55).toFixed(1);
  const rawOdoKm = (latest.totalMileage != null)
    ? Number(latest.totalMileage) / 1000
    : Number(bike.odometer_km || 0);
  const odometerKm = rawOdoKm.toLocaleString(undefined, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });

  const isAvailable = Boolean(bike.is_available);
  const isOnline = detail?.isOnline ?? Boolean(bike.is_online);
  const lockState = (typeof latest.isLocked === "boolean")
    ? (latest.isLocked ? "LOCKED" : "UNLOCKED")
    : (bike.lock_state || "LOCKED");
  const hubLockState = bike.hub_lock_state || "LOCKED";
  const chargingState = (typeof latest.isCharging === "boolean")
    ? (latest.isCharging ? "CHARGING" : "NOT_CHARGING")
    : (bike.charging_state || "NOT_CHARGING");
  const inRental = Boolean(bike.is_in_rental) || (detail?.rentalState === "in-trip");
  const customerId = detail?.customerId ?? bike.customer_id;

  const bleKey = iotModule.bleKey || bike.ble_key;
  const bleBroadcast = iotModule.bleBroadcastName || bike.ble_broadcast_name;
  const firmwareId = iotModule.firmwareId ?? bike.firmware_id;
  const iotImei = iotModule.IMEI || bike.iot_imei;
  const portId = latest.portId || bike.port_id;

  const formattedHeartbeat = (detail?.lastOnline || bike.last_online)
    ? new Date(detail?.lastOnline || bike.last_online).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "Online (Active)";

  const battColor = batteryPct >= 50 ? "#879a39" : batteryPct >= 20 ? "#FFD166" : "#d14d41";

  const copyToClipboard = (text, type) => {
    if (!text || text === "Unavailable") return;
    navigator.clipboard.writeText(text);
    if (type === "key") {
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 1500);
    } else {
      setCopiedImei(true);
      setTimeout(() => setCopiedImei(false), 1500);
    }
  };

  return (
    <div className="jo-glass-veil" style={{
      position: "fixed",
      inset: 0,
      zIndex: 60,
      display: "flex",
      justifyContent: "flex-end"
    }}>
      <div className="jo-sheet" style={{
        width: "100%",
        maxWidth: "700px",
        padding: "24px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        overflowY: "auto"
      }}
        onScroll={handleDrawerScroll}
      >

        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>

          {/* Header */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", borderBottom: "1px solid var(--jo-border)", paddingBottom: "12px", gap: "12px" }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "7px", flexWrap: "wrap" }}>
                <span className="jo-label" style={{ color: "var(--jo-primary)" }}>Asset telemetry</span>
                <span className="jo-badge">{bike.branch_name || "New York City"}</span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "10px", color: "var(--jo-success-bright)", fontWeight: 600 }}>
                  <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: "var(--jo-success)", animation: "pulse 2s ease-in-out infinite" }} />
                  LIVE
                </span>
              </div>
              <h2 className="jo-mono" style={{ fontSize: "20px", fontWeight: 600, color: "var(--jo-fg-strong)", margin: "6px 0 0 0", letterSpacing: "0.02em" }}>
                {bike.name || `Bike #${bike.id}`}
              </h2>
              <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "var(--jo-faint)", marginTop: "3px" }}>
                <span>#{bike.id}</span>
                {bike.vin && (<><span>·</span><span className="jo-mono" style={{ color: "var(--jo-muted)" }}>{bike.vin}</span></>)}
              </div>
            </div>
            <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
              <button className="jo-btn jo-btn-ghost" onClick={runVerify} disabled={verifying} style={{ fontSize: "10px" }}>
                <ShieldCheck size={12} strokeWidth={1.75} />
                {verifying ? "Verifying…" : "Verify"}
              </button>
              <button className="jo-btn jo-btn-ghost" aria-label="Close" onClick={onClose}>✕</button>
            </div>
          </div>

          {/* Quick status */}
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <span className="jo-badge" style={{ color: isAvailable ? "var(--jo-success-bright)" : "var(--jo-danger-bright)" }}>
              {isAvailable ? "Available" : "Unavailable"}
            </span>
            <span className="jo-badge" style={{ color: "var(--jo-info-bright)" }}>{bike.service_state_code}</span>
            <span className="jo-badge" style={{ color: isOnline ? "var(--jo-success-bright)" : "var(--jo-danger-bright)" }}>
              {isOnline ? "Modem online" : "Modem offline"}
            </span>
            <span className="jo-badge" style={{ color: chargingState === "CHARGING" ? "var(--jo-primary)" : "var(--jo-faint)" }}>
              {chargingState === "CHARGING" ? "Charging" : "Not charging"}
            </span>
          </div>

          {verify && (
            <div className="jo-card" style={{ borderColor: (verify.findings || []).length ? "rgba(209, 77, 65, 0.35)" : "var(--jo-border)", display: "flex", flexDirection: "column", gap: "6px" }}>
              <span style={{ fontSize: "11px", fontWeight: 600, color: (verify.findings || []).length ? "var(--jo-danger-bright)" : "var(--jo-success-bright)" }}>
                {verify.error
                  ? `Verify failed: ${verify.error}`
                  : (verify.findings || []).length
                    ? `${verify.findings.length} mismatch(es) vs legacy · ${verify.checked} fields checked`
                    : `Matches legacy · ${verify.checked} fields checked`}
              </span>
              {(verify.findings || []).map((f, i) => (
                <span key={i} style={{ fontSize: "10.5px", color: "var(--jo-subtle)" }}>
                  <strong style={{ color: "var(--jo-fg)" }}>{f.field}</strong>: {f.local_value ?? "—"} → {f.legacy_value ?? "—"}{" "}
                  <em style={{ color: f.classification === "DRIFT" ? "var(--jo-danger-bright)" : "var(--jo-warning)" }}>{f.classification}</em>
                </span>
              ))}
            </div>
          )}

          {/* Tabs */}
          <div style={{ display: "flex", background: "var(--jo-surface)", border: "1px solid var(--jo-border)", borderRadius: "var(--jo-radius)", padding: "3px", gap: "2px" }}>
            {[
              ["telemetry", Gauge, "Telemetry"],
              ["rentals", Bike, "Rentals"],
              ["damages", TriangleAlert, "Damages"],
              ["activity", ScrollText, "Activity"],
            ].map(([key, Icon, label]) => (
              <button
                key={key}
                onClick={() => setActiveTab(key)}
                style={{
                  flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px",
                  padding: "7px 8px", borderRadius: "7px", border: "none", cursor: "pointer",
                  fontFamily: "inherit", fontSize: "11.5px", fontWeight: 600,
                  background: activeTab === key ? "var(--jo-primary)" : "transparent",
                  color: activeTab === key ? "var(--jo-primary-fg)" : "var(--jo-subtle)",
                }}
              >
                <Icon size={13} strokeWidth={1.75} />
                {label}
              </button>
            ))}
          </div>

          {/* ============ TELEMETRY TAB ============ */}
          {activeTab === "telemetry" && (
            <>
              <div className="jo-card" style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                <span className="jo-label" style={{ marginBottom: "4px" }}>Live position</span>
                <div className="jo-kv"><span className="jo-k">Location</span><span className="jo-v">{bike.location_label || "NYC geofence"}</span></div>
                <div className="jo-kv"><span className="jo-k">Coordinates</span><span className="jo-v jo-mono">{bike.coordinates ? `${bike.coordinates.lat.toFixed(5)}, ${bike.coordinates.lng.toFixed(5)}` : "raw IoT stream"}</span></div>
                <div className="jo-kv"><span className="jo-k">Dock status</span><span className="jo-v">{bike.dock_status}</span></div>
                {portId && <div className="jo-kv"><span className="jo-k">Port</span><span className="jo-v jo-mono">{portId}</span></div>}
              </div>

              <div className="jo-card" style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                <div style={{ marginBottom: "6px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px" }}>
                    <span className="jo-k">Battery</span>
                    <span className="jo-v" style={{ color: battColor }}>
                      {batteryPct}% · {batteryPct >= 50 ? "healthy" : batteryPct >= 20 ? "mid" : "critical"}
                    </span>
                  </div>
                  <div className="jo-meter"><i style={{ width: `${Math.max(0, Math.min(100, batteryPct))}%`, background: battColor }} /></div>
                </div>
                <div className="jo-kv"><span className="jo-k">IoT battery</span><span className="jo-v jo-mono">{latest.iotBatteryPct ?? bike.iot_battery_pct ?? "—"}{(latest.iotBatteryPct ?? bike.iot_battery_pct) != null ? "%" : ""}</span></div>
                <div className="jo-kv"><span className="jo-k">Est. range</span><span className="jo-v jo-mono">{rangeKm} km</span></div>
                <div className="jo-kv"><span className="jo-k">Odometer</span><span className="jo-v jo-mono">{odometerKm} km</span></div>
                <div className="jo-kv"><span className="jo-k">Hub lock</span><span className="jo-v" style={{ color: hubLockState === "LOCKED" ? "var(--jo-success-bright)" : "var(--jo-warning)" }}>{hubLockState === "LOCKED" ? "Locked" : "Unlocked"}</span></div>
                <div className="jo-kv"><span className="jo-k">Cable lock</span><span className="jo-v" style={{ color: lockState === "LOCKED" ? "var(--jo-success-bright)" : "var(--jo-warning)" }}>{lockState}</span></div>
                <div className="jo-kv"><span className="jo-k">Speed</span><span className="jo-v jo-mono">{Number(latest.speed ?? bike.speed_kmh ?? 0).toFixed(1)} km/h</span></div>
                <div className="jo-kv"><span className="jo-k">Customer</span><span className="jo-v" style={{ color: customerId ? "var(--jo-purple)" : "var(--jo-faint)" }}>{customerId ? `#${customerId}` : "idle / parked"}</span></div>
              </div>

              <div className="jo-card" style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                <span className="jo-label" style={{ marginBottom: "4px" }}>Hardware credentials</span>
                <div className="jo-kv">
                  <span className="jo-k">BLE key</span>
                  <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span className="jo-v jo-mono" style={{ color: bleKey ? "var(--jo-primary)" : "var(--jo-faint)" }}>{bleKey || "Unavailable"}</span>
                    {bleKey && (
                      <button className="jo-btn jo-btn-ghost" style={{ fontSize: "10px", padding: "2px 7px" }} onClick={() => copyToClipboard(bleKey, "key")}>
                        {copiedKey ? "Copied" : "Copy"}
                      </button>
                    )}
                  </span>
                </div>
                {bleBroadcast && (
                  <div className="jo-kv"><span className="jo-k">Broadcast</span><span className="jo-v jo-mono">{bleBroadcast}</span></div>
                )}
                <div className="jo-kv">
                  <span className="jo-k">IoT IMEI</span>
                  <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span className="jo-v jo-mono">{iotImei || "Not registered"}</span>
                    {iotImei && (
                      <button className="jo-btn jo-btn-ghost" style={{ fontSize: "10px", padding: "2px 7px" }} onClick={() => copyToClipboard(iotImei, "imei")}>
                        {copiedImei ? "Copied" : "Copy"}
                      </button>
                    )}
                  </span>
                </div>
                {firmwareId != null && (
                  <div className="jo-kv"><span className="jo-k">Firmware</span><span className="jo-v jo-mono">v{firmwareId}</span></div>
                )}
              </div>

              <div className="jo-card" style={{ padding: "4px 12px" }}>
                <div className="jo-kv"><span className="jo-k">Last IoT heartbeat</span><span className="jo-v jo-mono">{formattedHeartbeat}</span></div>
              </div>
            </>
          )}

          {/* ============ RENTALS TAB ============ */}
          {activeTab === "rentals" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {loadingRentals ? (
                <div style={{ textAlign: "center", padding: "40px", color: "var(--jo-subtle)", fontSize: "12px" }}>Loading rentals…</div>
              ) : rentalsError ? (
                <FetchFailed onRetry={() => setReloadKey((k) => k + 1)} />
              ) : rentals.length === 0 ? (
                <div style={{ textAlign: "center", padding: "40px", color: "var(--jo-subtle)", fontSize: "12px" }}>No rentals on record for this bike.</div>
              ) : (
                <div className="jo-panel" style={{ overflow: "hidden" }}>
                  <div className="jo-thead" style={{ gridTemplateColumns: RENTAL_COLS, padding: "9px 12px", background: "var(--jo-surface-2)", position: "sticky", top: 0, zIndex: 1 }}>
                    <span>Started</span><span>Customer</span><span>Pass</span><span>Trip</span><span>Status</span>
                  </div>
                  {rentals.map((r) => {
                    const open = expandedRental === r.id;
                    return (
                      <div key={r.id}>
                        <div
                          className="jo-row"
                          {...rowActivation(() => setExpandedRental(open ? null : r.id))}
                          style={{ gridTemplateColumns: RENTAL_COLS, border: "none", borderTop: "1px solid var(--jo-border)", borderRadius: 0, background: open ? "var(--jo-surface-2)" : "transparent", cursor: "pointer" }}
                        >
                          <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: "1px", lineHeight: 1.25 }}>
                            <span className="jo-mono" style={{ fontSize: "10.5px", color: "var(--jo-subtle)", whiteSpace: "nowrap" }}>{rentalDatePart(r.started_at)}</span>
                            <span className="jo-mono" style={{ fontSize: "10px", color: "var(--jo-faint)", whiteSpace: "nowrap" }}>{rentalTimePart(r.started_at)}</span>
                          </span>
                          <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: "1px", lineHeight: 1.25 }}>
                            <span style={{ fontSize: "12px", color: "var(--jo-fg-strong)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {r.customer_name || (r.customer_id ? `Customer #${r.customer_id}` : "Unknown")}
                            </span>
                            {r.customer_email && (
                              <span style={{ fontSize: "10px", color: "var(--jo-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.customer_email}</span>
                            )}
                          </span>
                          <span style={{ minWidth: 0, fontSize: "10.5px", color: "var(--jo-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {r.pass_name || "—"}
                          </span>
                          <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: "1px", lineHeight: 1.25 }}>
                            <span className="jo-mono" style={{ fontSize: "11px", color: "var(--jo-fg)", whiteSpace: "nowrap" }}>
                              {r.duration_minutes != null ? `${r.duration_minutes} min` : "—"}
                            </span>
                            <span className="jo-mono" style={{ fontSize: "10px", color: "var(--jo-faint)", whiteSpace: "nowrap" }}>
                              {r.distance_meters != null ? `${(Math.abs(r.distance_meters) / 1000).toFixed(1)} km` : "—"}
                            </span>
                          </span>
                          <span style={{ minWidth: 0, display: "flex", gap: "4px", alignItems: "center", overflow: "hidden" }}>
                            <span className="jo-badge" title={r.status} style={{ color: rentalStatusLabel(r.status).color, overflow: "hidden", textOverflow: "ellipsis" }}>
                              {rentalStatusLabel(r.status).label}
                            </span>
                            {r.late_fee && <span className="jo-badge" style={{ color: "var(--jo-warning)" }}>Late</span>}
                          </span>
                        </div>
                        {open && (
                          <div style={{ margin: "10px 12px 12px", padding: "8px 12px", borderRadius: "10px", background: "var(--jo-bg)", border: "1px solid var(--jo-border)" }}>
                            {[
                              ["Rental ID", `#${r.id}`],
                              ["Status", r.status],
                              ["Pass", r.pass_name ? `${r.pass_name}${r.pass_type ? ` · ${r.pass_type}` : ""}` : "—"],
                              ["Duration", r.duration_minutes != null ? `${r.duration_minutes} min` : "—"],
                              ["Distance", r.distance_meters != null ? `${(Math.abs(r.distance_meters) / 1000).toFixed(2)} km` : "—"],
                              ["Overage", r.overage_total > 0 ? `USD ${Number(r.overage_total).toFixed(2)}` : "—"],
                              ["Late fee", r.late_fee ? (r.late_fee_charged_at ? formatRentalDate(r.late_fee_charged_at) : "charged") : "—"],
                              ["Start", r.start_station_address || (r.start_station_id ? `Station #${r.start_station_id}` : r.start ? `${r.start.lat?.toFixed(4)}, ${r.start.lng?.toFixed(4)}` : "—")],
                              ["End", r.end_station_address || (r.end_station_id ? `Station #${r.end_station_id}` : r.end ? `${r.end.lat?.toFixed(4)}, ${r.end.lng?.toFixed(4)}` : "—")],
                            ].map(([k, v]) => (
                              <div className="jo-kv" key={k}>
                                <span className="jo-k">{k}</span>
                                <span className="jo-v">{v ?? "—"}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {rentals.length > 0 && (rentalsHasMore || loadingMoreRentals) && (
                <div style={{ textAlign: "center", padding: "10px", color: "var(--jo-faint)", fontSize: "11px" }}>
                  {loadingMoreRentals ? "Loading more…" : "Scroll for more"}
                </div>
              )}
            </div>
          )}

          {/* ============ DAMAGES TAB ============ */}
          {activeTab === "damages" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {loadingDamages ? (
                <div style={{ textAlign: "center", padding: "40px", color: "#9b9587", fontSize: "12px" }}>
                  Loading damage reports...
                </div>
              ) : damagesError ? (
                <FetchFailed onRetry={() => setReloadKey((k) => k + 1)} />
              ) : damages.length === 0 ? (
                <div style={{ textAlign: "center", padding: "40px", color: "#9b9587", fontSize: "12px" }}>
                  No damage reports on record for this bike.
                </div>
              ) : (
                damages.map((d) => (
                  <div
                    key={d.id}
                    style={{
                      padding: "14px",
                      borderRadius: "12px",
                      backgroundColor: "#282726",
                      border: "1px solid rgba(209, 77, 65, 0.2)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                      <span
                        style={{
                          padding: "2px 8px",
                          borderRadius: "999px",
                          fontSize: "9px",
                          fontWeight: 600,
                          backgroundColor: d.status === "PENDING" ? "rgba(218, 112, 44,0.15)" : "rgba(138,150,163,0.15)",
                          color: d.status === "PENDING" ? "#da702c" : "#9b9587",
                        }}
                      >
                        {d.status === "PENDING" ? "Active" : d.status}
                      </span>
                      <span style={{ fontSize: "10px", color: "#6f6e69", fontFamily: "var(--jo-font-mono)" }}>ID {d.id}</span>
                    </div>

                    <span style={{ fontSize: "11px", color: "#9b9587" }}>
                      Reported by {d.reported_by}
                      {d.reported_by_id ? ` #${d.reported_by_id}` : ""}
                    </span>

                    <span style={{ fontSize: "14px", fontWeight: 600, color: "#FFFFFF" }}>{d.title}</span>

                    {d.notes && (
                      <span style={{ fontSize: "11px", color: "#cecdc3", lineHeight: 1.5 }}>{d.notes}</span>
                    )}

                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "#6f6e69" }}>
                      <span>{formatRentalDate(d.created_at)}</span>
                      {d.rental_id && <span>Rental #{d.rental_id}</span>}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* ============ ACTIVITY TAB ============ */}
          {activeTab === "activity" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              {trends && (
                <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "8px 12px", border: "1px solid var(--jo-border)", borderRadius: "10px", background: "var(--jo-surface)" }}>
                  <span style={{ fontSize: "9.5px", textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--jo-faint)" }}>Reliability · 4w</span>
                  <div style={{ display: "flex", alignItems: "flex-end", gap: "4px", height: "26px" }}>
                    {trends.series.map((s, i) => (
                      <span
                        key={i}
                        title={`${s.week_start.slice(0, 10)} · ${s.failures} failures / ${s.commands} commands`}
                        style={{ width: "12px", height: `${Math.max(3, Math.min(26, s.failures * 4))}px`, background: s.failures ? "var(--jo-warning)" : "var(--jo-surface-3)", borderRadius: "2px" }}
                      />
                    ))}
                  </div>
                  <span style={{ fontSize: "11px", color: "var(--jo-muted)" }}>
                    {trends.series[trends.series.length - 1]?.failures || 0} fails / {trends.series[trends.series.length - 1]?.commands || 0} cmds this wk
                  </span>
                  <span className="jo-badge" style={{ marginLeft: "auto", color: trends.trend === "worsening" ? "var(--jo-danger-bright)" : trends.trend === "improving" ? "var(--jo-success-bright)" : "var(--jo-muted)" }}>
                    {trends.trend}
                  </span>
                </div>
              )}
              <BikeTrail ref={trailRef} bike={bike} battery={bike?.battery_pct} />
            <div className="jo-panel" style={{ overflow: "hidden" }}>
              <div className="jo-thead" style={{ gridTemplateColumns: ACTIVITY_COLS, padding: "9px 12px", background: "var(--jo-surface-2)", position: "sticky", top: 0, zIndex: 1 }}>
                <span>Time</span><span>Event</span><span>Actor</span><span>Detail</span>
              </div>
              {loadingActivity ? (
                <div style={{ textAlign: "center", padding: "40px", color: "var(--jo-subtle)", fontSize: "12px" }}>Loading activity stream…</div>
              ) : activityError ? (
                <FetchFailed onRetry={() => setReloadKey((k) => k + 1)} />
              ) : activity.length === 0 ? (
                <div style={{ textAlign: "center", padding: "40px", color: "var(--jo-subtle)", fontSize: "12px" }}>No activity recorded.</div>
              ) : (
                activity.map((ev) => {
                  const open = expandedActivity === ev.id;
                  return (
                    <div key={ev.id}>
                      <div
                        className="jo-row"
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setExpandedActivity(open ? null : ev.id);
                          trailRef.current?.focusTime(ev.source_timestamp);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
                            event.preventDefault();
                            setExpandedActivity(open ? null : ev.id);
                            trailRef.current?.focusTime(ev.source_timestamp);
                          }
                        }}
                        style={{ gridTemplateColumns: ACTIVITY_COLS, border: "none", borderTop: "1px solid var(--jo-border)", borderRadius: 0, background: open ? "var(--jo-surface-2)" : "transparent", cursor: "pointer" }}
                      >
                        <span className="jo-mono" style={{ fontSize: "10.5px", color: "var(--jo-subtle)", whiteSpace: "nowrap" }}>
                          {(() => {
                            const d = parseUtc(ev.source_timestamp);
                            return d
                              ? d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
                              : "—";
                          })()}
                        </span>
                        <span style={{ fontSize: "11px", fontWeight: 600, color: ev.badge_color || "var(--jo-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {ev.title}
                        </span>
                        <span className="jo-badge" style={{ justifySelf: "start", color: ev.actor_type === "CUSTOMER" ? "var(--jo-info-bright)" : "var(--jo-muted)" }}>
                          {ev.actor_type}
                        </span>
                        <span style={{ fontSize: "11px", color: "var(--jo-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {renderCleanMessage(ev.message)}
                        </span>
                      </div>
                      {open && (
                        <div style={{ margin: "10px 12px 12px", padding: "8px 12px", borderRadius: "10px", background: "var(--jo-bg)", border: "1px solid var(--jo-border)" }}>
                          <div style={{ fontSize: "11.5px", color: "var(--jo-fg)", lineHeight: 1.55, marginBottom: "6px", wordBreak: "break-word" }}>
                            {renderCleanMessage(ev.message)}
                          </div>
                          {[
                            ["Event", ev.event_type],
                            ["Actor", ev.actor_type],
                            ["Time", (() => { const d = parseUtc(ev.source_timestamp); return d ? d.toLocaleString() : "—"; })()],
                            ["Rental", ev.rental_id ? `#${ev.rental_id}` : "—"],
                            ["Station", ev.station_id ? `#${ev.station_id}` : "—"],
                            ["Port", ev.port_id || "—"],
                            ["Customer", ev.customer_id ? `#${ev.customer_id}` : "—"],
                            ["Position", ev.position ? `${ev.position.lat?.toFixed(5)}, ${(ev.position.lon ?? ev.position.lng)?.toFixed(5)}` : "—"],
                          ].map(([k, v]) => (
                            <div className="jo-kv" key={k}>
                              <span className="jo-k">{k}</span>
                              <span className="jo-v">{v ?? "—"}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            </div>
          )}

        </div>

        <button
          onClick={onClose}
          style={{
            width: "100%",
            marginTop: "16px",
            padding: "12px",
            borderRadius: "12px",
            backgroundColor: "#edb449",
            color: "#000000",
            fontWeight: 650,
            fontSize: "12px",
            border: "none",
            cursor: "pointer"
          }}
        >
          Close Drawer
        </button>
      </div>
    </div>
  );
}