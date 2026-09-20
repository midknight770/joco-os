import React, { useState, useEffect } from "react";

const API_BASE = "http://localhost:8000/api/v1";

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

    let color = "#E2E8F0";
    if (part.ref.startsWith("customer:")) color = "#9D4EDD";
    else if (part.ref.startsWith("user:")) color = "#9D4EDD";
    else if (part.ref.startsWith("bike:")) color = "#D4FF00";
    else if (part.ref.startsWith("station:")) color = "#00E5FF";
    else if (part.ref.startsWith("port:")) color = "#38BDF8";
    else if (part.ref.startsWith("rental:")) color = "#F59E0B";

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
    setLoadingActivity(true);
    fetch(`${API_BASE}/vehicles/${bike.id}/activity?limit=50`)
      .then((res) => (res.ok ? res.json() : { timeline: [] }))
      .then((data) => setActivity(data.timeline || []))
      .catch(() => setActivity([]))
      .finally(() => setLoadingActivity(false));
  }, [bike?.id, activeTab]);

  // Fetch per-bike rental history when the tab is active (newest page)
  useEffect(() => {
    if (!bike?.id || activeTab !== "rentals") return;
    let cancelled = false;
    setLoadingRentals(true);
    setRentals([]);
    setRentalsHasMore(false);

    fetch(`${API_BASE}/vehicles/${bike.id}/rentals?limit=50&offset=0&refresh=true`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        setRentals(data && Array.isArray(data.items) ? data.items : []);
        setRentalsHasMore(Boolean(data && data.has_more));
      })
      .catch(() => { if (!cancelled) setRentals([]); })
      .finally(() => { if (!cancelled) setLoadingRentals(false); });

    return () => { cancelled = true; };
  }, [bike?.id, activeTab]);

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

    const load = async (refresh) => {
      const res = await fetch(`${API_BASE}/vehicles/${bike.id}/damages?refresh=${refresh}`);
      return res.ok ? res.json() : [];
    };

    (async () => {
      try {
        let data = await load(false);
        if ((!data || data.length === 0) && !cancelled) {
          data = await load(true);
        }
        if (!cancelled) setDamages(Array.isArray(data) ? data : []);
      } catch (e) {
        if (!cancelled) setDamages([]);
      } finally {
        if (!cancelled) setLoadingDamages(false);
      }
    })();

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

  const battColor = batteryPct >= 50 ? "#00FF66" : batteryPct >= 20 ? "#FFD166" : "#EF476F";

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
    <div style={{
      position: "fixed",
      inset: 0,
      zIndex: 60,
      display: "flex",
      justifyContent: "flex-end",
      backgroundColor: "rgba(0, 0, 0, 0.75)",
      backdropFilter: "blur(6px)"
    }}>
      <div style={{
        width: "100%",
        maxWidth: "500px",
        backgroundColor: "#12161A",
        borderLeft: "1px solid rgba(255, 255, 255, 0.1)",
        padding: "24px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        boxShadow: "-10px 0 30px rgba(0,0,0,0.8)",
        overflowY: "auto"
      }}
        onScroll={handleDrawerScroll}
      >

        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>

          {/* Header */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", borderBottom: "1px solid rgba(255, 255, 255, 0.1)", paddingBottom: "14px" }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontSize: "10px", fontWeight: "bold", color: "#D4FF00", textTransform: "uppercase", letterSpacing: "1px" }}>
                  Asset Telemetry
                </span>
                <span style={{ padding: "2px 7px", fontSize: "9px", fontWeight: "bold", borderRadius: "999px", backgroundColor: "rgba(0,255,102,0.1)", color: "#00FF66" }}>
                  {bike.branch_name || "New York City"}
                </span>
                {/* 🔥 LIVE pulse indicator */}
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "9px", color: "#00FF66", fontWeight: "bold" }}>
                  <span style={{
                    display: "inline-block",
                    width: "6px",
                    height: "6px",
                    borderRadius: "50%",
                    backgroundColor: "#00FF66",
                    boxShadow: "0 0 6px #00FF66",
                    animation: "pulse 2s ease-in-out infinite"
                  }} />
                  LIVE
                </span>
              </div>

              <h2 style={{ fontSize: "22px", fontWeight: "900", color: "#FFFFFF", margin: "4px 0 0 0", letterSpacing: "-0.5px" }}>
                {bike.name || `Bike #${bike.id}`}
              </h2>

              <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "#8A96A3", marginTop: "3px" }}>
                <span>ID: #{bike.id}</span>
                {bike.vin && (
                  <>
                    <span>•</span>
                    <span style={{ fontFamily: "monospace", color: "#E2E8F0" }}>{bike.vin}</span>
                  </>
                )}
              </div>
            </div>

            <div style={{ display: "flex", gap: "6px" }}>
              <button
                onClick={runVerify}
                disabled={verifying}
                style={{ background: "#181D24", border: "1px solid rgba(0,255,102,0.3)", color: "#00FF66", borderRadius: "8px", padding: "6px 10px", cursor: "pointer", fontSize: "10px", fontWeight: "700" }}
              >
                {verifying ? "…" : "✓ Verify"}
              </button>
              <button
                onClick={onClose}
                style={{ background: "#181D24", border: "1px solid rgba(255,255,255,0.1)", color: "#FFFFFF", borderRadius: "8px", padding: "6px 10px", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>
          </div>

          {/* Quick Status Pills */}
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <span style={{ padding: "3px 9px", borderRadius: "6px", fontSize: "10px", fontWeight: "bold", backgroundColor: isAvailable ? "rgba(0,255,102,0.15)" : "rgba(239,71,111,0.15)", color: isAvailable ? "#00FF66" : "#EF476F" }}>
              ● {isAvailable ? "Available" : "Unavailable"}
            </span>
            <span style={{ padding: "3px 9px", borderRadius: "6px", fontSize: "10px", fontWeight: "bold", backgroundColor: "rgba(0,180,216,0.15)", color: "#00B4D8" }}>
              {bike.service_state_code}
            </span>
            <span style={{ padding: "3px 9px", borderRadius: "6px", fontSize: "10px", fontWeight: "bold", backgroundColor: isOnline ? "rgba(0,255,102,0.1)" : "rgba(239,71,111,0.1)", color: isOnline ? "#00FF66" : "#EF476F" }}>
              ● {isOnline ? "Modem Online" : "Modem Offline"}
            </span>
            <span style={{ padding: "3px 9px", borderRadius: "6px", fontSize: "10px", fontWeight: "bold", backgroundColor: chargingState === "CHARGING" ? "rgba(212,255,0,0.15)" : "rgba(255,255,255,0.05)", color: chargingState === "CHARGING" ? "#D4FF00" : "#8A96A3" }}>
              {chargingState === "CHARGING" ? "⚡ Charging" : "Not Charging"}
            </span>
          </div>

          {verify && (
            <div style={{
              borderRadius: "10px", padding: "10px 12px", backgroundColor: "#181D24",
              border: `1px solid ${(verify.findings || []).length ? "rgba(239,71,111,0.35)" : "rgba(0,255,102,0.35)"}`,
              display: "flex", flexDirection: "column", gap: "6px",
            }}>
              <span style={{ fontSize: "10px", fontWeight: "800", color: (verify.findings || []).length ? "#EF476F" : "#00FF66" }}>
                {verify.error
                  ? `Verify failed: ${verify.error}`
                  : (verify.findings || []).length
                    ? `${verify.findings.length} mismatch(es) vs legacy · ${verify.checked} fields checked`
                    : `✅ Matches legacy · ${verify.checked} fields checked`}
              </span>
              {(verify.findings || []).map((f, i) => (
                <span key={i} style={{ fontSize: "10px", color: "#8A96A3" }}>
                  <strong style={{ color: "#E2E8F0" }}>{f.field}</strong>: {f.local_value ?? "—"} → {f.legacy_value ?? "—"}{" "}
                  <em style={{ color: f.classification === "DRIFT" ? "#EF476F" : "#F59E0B" }}>{f.classification}</em>
                </span>
              ))}
            </div>
          )}

          {/* Tabs */}
          <div style={{ display: "flex", backgroundColor: "#181D24", padding: "3px", borderRadius: "10px", border: "1px solid rgba(255,255,255,0.06)", gap: "4px" }}>
            <button
              onClick={() => setActiveTab("telemetry")}
              style={{
                flex: 1, padding: "8px", borderRadius: "8px", fontSize: "11px", fontWeight: "bold",
                border: "none", cursor: "pointer",
                backgroundColor: activeTab === "telemetry" ? "#D4FF00" : "transparent",
                color: activeTab === "telemetry" ? "#000" : "#8A96A3"
              }}
            >
              📊 Telemetry
            </button>
            <button
              onClick={() => setActiveTab("rentals")}
              style={{
                flex: 1, padding: "8px", borderRadius: "8px", fontSize: "11px", fontWeight: "bold",
                border: "none", cursor: "pointer",
                backgroundColor: activeTab === "rentals" ? "#D4FF00" : "transparent",
                color: activeTab === "rentals" ? "#000" : "#8A96A3"
              }}
            >
              🚲 Rentals
            </button>
            <button
              onClick={() => setActiveTab("damages")}
              style={{
                flex: 1, padding: "8px", borderRadius: "8px", fontSize: "11px", fontWeight: "bold",
                border: "none", cursor: "pointer",
                backgroundColor: activeTab === "damages" ? "#D4FF00" : "transparent",
                color: activeTab === "damages" ? "#000" : "#8A96A3"
              }}
            >
              ⚠️ Damages
            </button>
            <button
              onClick={() => setActiveTab("activity")}
              style={{
                flex: 1, padding: "8px", borderRadius: "8px", fontSize: "11px", fontWeight: "bold",
                border: "none", cursor: "pointer",
                backgroundColor: activeTab === "activity" ? "#D4FF00" : "transparent",
                color: activeTab === "activity" ? "#000" : "#8A96A3"
              }}
            >
              📜 Activity
            </button>
          </div>

          {/* ============ TELEMETRY TAB ============ */}
          {activeTab === "telemetry" && (
            <>
              <div style={{ borderRadius: "14px", backgroundColor: "#181D24", padding: "14px", border: "1px solid rgba(255, 255, 255, 0.05)", display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: "10px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>📍 Live GPS</span>
                  <span style={{ fontSize: "10px", fontWeight: "bold", color: "#D4FF00", fontFamily: "monospace" }}>{bike.dock_status}</span>
                </div>
                <div style={{ backgroundColor: "#0A0D0F", borderRadius: "10px", padding: "12px", textAlign: "center", border: "1px solid rgba(255,255,255,0.04)" }}>
                  <span style={{ fontSize: "13px", fontWeight: "bold", color: "#FFFFFF" }}>
                    {bike.location_label || "NYC Geofence"}
                  </span>
                  <span style={{ fontSize: "11px", fontFamily: "monospace", color: "#8A96A3", display: "block", marginTop: "4px" }}>
                    {bike.coordinates ? `${bike.coordinates.lat.toFixed(5)}, ${bike.coordinates.lng.toFixed(5)}` : "Raw IoT Stream"}
                  </span>
                  {portId && (
                    <span style={{ fontSize: "10px", color: "#00E5FF", display: "block", marginTop: "6px", fontFamily: "monospace" }}>
                      🔌 Port: {portId}
                    </span>
                  )}
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <div style={{ padding: "12px", borderRadius: "12px", backgroundColor: "#181D24", border: "1px solid rgba(255,255,255,0.05)" }}>
                  <span style={{ fontSize: "9px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>Battery</span>
                  <div style={{ display: "flex", alignItems: "baseline", gap: "6px", marginTop: "2px" }}>
                    <span style={{ fontSize: "20px", fontWeight: "900", color: battColor }}>{batteryPct}%</span>
                    <span style={{ fontSize: "10px", fontWeight: "bold", color: battColor }}>
                      {batteryPct >= 50 ? "Healthy" : batteryPct >= 20 ? "Mid" : "Critical"}
                    </span>
                  </div>
                </div>

                <div style={{ padding: "12px", borderRadius: "12px", backgroundColor: "#181D24", border: "1px solid rgba(255,255,255,0.05)" }}>
                  <span style={{ fontSize: "9px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>IoT Battery</span>
                  <p style={{ fontSize: "18px", fontWeight: "900", color: "#D4FF00", margin: "2px 0 0 0" }}>
                    {latest.iotBatteryPct ?? bike.iot_battery_pct ?? "—"}
                    {(latest.iotBatteryPct ?? bike.iot_battery_pct) != null && (
                      <span style={{ fontSize: "11px", color: "#8A96A3", fontWeight: "normal" }}>%</span>
                    )}
                  </p>
                </div>

                <div style={{ padding: "12px", borderRadius: "12px", backgroundColor: "#181D24", border: "1px solid rgba(255,255,255,0.05)" }}>
                  <span style={{ fontSize: "9px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>Est. Range</span>
                  <p style={{ fontSize: "16px", fontWeight: "900", color: "#D4FF00", margin: "2px 0 0 0" }}>
                    {rangeKm} <span style={{ fontSize: "11px", color: "#8A96A3", fontWeight: "normal" }}>km</span>
                  </p>
                </div>

                <div style={{ padding: "12px", borderRadius: "12px", backgroundColor: "#181D24", border: "1px solid rgba(255,255,255,0.05)" }}>
                  <span style={{ fontSize: "9px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>Odometer</span>
                  <p style={{ fontSize: "14px", fontWeight: "bold", color: "#FFFFFF", margin: "2px 0 0 0" }}>
                    {odometerKm} <span style={{ fontSize: "11px", color: "#8A96A3", fontWeight: "normal" }}>km</span>
                  </p>
                </div>

                <div style={{ padding: "12px", borderRadius: "12px", backgroundColor: "#181D24", border: "1px solid rgba(255,255,255,0.05)" }}>
                  <span style={{ fontSize: "9px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>Hub Lock</span>
                  <p style={{ fontSize: "13px", fontWeight: "900", color: hubLockState === "LOCKED" ? "#00FF66" : "#FFD166", margin: "4px 0 0 0" }}>
                    {hubLockState === "LOCKED" ? "🔒 Locked" : "🔓 Unlocked"}
                  </p>
                </div>

                <div style={{ padding: "12px", borderRadius: "12px", backgroundColor: "#181D24", border: "1px solid rgba(255,255,255,0.05)" }}>
                  <span style={{ fontSize: "9px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>Cable Lock</span>
                  <p style={{ fontSize: "13px", fontWeight: "bold", color: lockState === "LOCKED" ? "#00FF66" : "#FFD166", margin: "4px 0 0 0" }}>
                    {lockState}
                  </p>
                </div>

                <div style={{ padding: "12px", borderRadius: "12px", backgroundColor: "#181D24", border: "1px solid rgba(255,255,255,0.05)" }}>
                  <span style={{ fontSize: "9px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>Speed</span>
                  <p style={{ fontSize: "13px", fontWeight: "bold", color: "#E2E8F0", margin: "4px 0 0 0" }}>
                    {Number(latest.speed ?? bike.speed_kmh ?? 0).toFixed(1)} km/h
                  </p>
                </div>

                <div style={{ padding: "12px", borderRadius: "12px", backgroundColor: "#181D24", border: "1px solid rgba(255,255,255,0.05)" }}>
                  <span style={{ fontSize: "9px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>Customer</span>
                  <p style={{ fontSize: "13px", fontWeight: "bold", color: customerId ? "#9D4EDD" : "#8A96A3", margin: "4px 0 0 0" }}>
                    {customerId ? `#${customerId}` : "Idle / Parked"}
                  </p>
                </div>
              </div>

              <div style={{ borderRadius: "14px", backgroundColor: "#181D24", padding: "14px", border: "1px solid rgba(255, 255, 255, 0.05)", display: "flex", flexDirection: "column", gap: "10px" }}>
                <span style={{ fontSize: "10px", fontWeight: "bold", color: "#8A96A3", textTransform: "uppercase" }}>🔑 Hardware Credentials</span>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", backgroundColor: "#0A0D0F", padding: "8px 12px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.04)" }}>
                  <div>
                    <span style={{ fontSize: "10px", color: "#8A96A3", display: "block" }}>BLE Key</span>
                    <span style={{ fontFamily: "monospace", fontSize: "12px", fontWeight: "bold", color: "#D4FF00" }}>
                      {bleKey || "Unavailable"}
                    </span>
                    {bleBroadcast && (
                      <span style={{ fontSize: "10px", color: "#8A96A3", display: "block", marginTop: "2px" }}>
                        Broadcast: <span style={{ fontFamily: "monospace", color: "#E2E8F0" }}>{bleBroadcast}</span>
                      </span>
                    )}
                  </div>
                  {bleKey && (
                    <button onClick={() => copyToClipboard(bleKey, "key")} style={{ background: "#181D24", border: "1px solid rgba(255,255,255,0.1)", color: "#FFFFFF", fontSize: "10px", fontWeight: "bold", padding: "4px 8px", borderRadius: "6px", cursor: "pointer" }}>
                      {copiedKey ? "✔ Copied" : "Copy"}
                    </button>
                  )}
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", backgroundColor: "#0A0D0F", padding: "8px 12px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.04)" }}>
                  <div>
                    <span style={{ fontSize: "10px", color: "#8A96A3", display: "block" }}>IoT Module IMEI</span>
                    <span style={{ fontFamily: "monospace", fontSize: "11px", color: "#E2E8F0" }}>
                      {iotImei || "Not Registered"}
                    </span>
                  </div>
                  {iotImei && (
                    <button onClick={() => copyToClipboard(iotImei, "imei")} style={{ background: "#181D24", border: "1px solid rgba(255,255,255,0.1)", color: "#FFFFFF", fontSize: "10px", fontWeight: "bold", padding: "4px 8px", borderRadius: "6px", cursor: "pointer" }}>
                      {copiedImei ? "✔ Copied" : "Copy"}
                    </button>
                  )}
                </div>

                {firmwareId != null && (
                  <div style={{ backgroundColor: "#0A0D0F", padding: "8px 12px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.04)" }}>
                    <span style={{ fontSize: "10px", color: "#8A96A3", display: "block" }}>Firmware ID</span>
                    <span style={{ fontFamily: "monospace", fontSize: "11px", color: "#E2E8F0" }}>
                      v{firmwareId}
                    </span>
                  </div>
                )}
              </div>

              <div style={{ padding: "10px 14px", borderRadius: "10px", backgroundColor: "#181D24", border: "1px solid rgba(255,255,255,0.05)", display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "11px" }}>
                <span style={{ color: "#8A96A3", fontWeight: "bold" }}>Last IoT Heartbeat</span>
                <span style={{ color: "#FFFFFF", fontFamily: "monospace" }}>{formattedHeartbeat}</span>
              </div>
            </>
          )}

          {/* ============ RENTALS TAB ============ */}
          {activeTab === "rentals" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {loadingRentals ? (
                <div style={{ textAlign: "center", padding: "40px", color: "#8A96A3", fontSize: "12px" }}>
                  Loading rentals...
                </div>
              ) : rentals.length === 0 ? (
                <div style={{ textAlign: "center", padding: "40px", color: "#8A96A3", fontSize: "12px" }}>
                  No rentals on record for this bike.
                </div>
              ) : (
                rentals.map((r) => (
                  <div
                    key={r.id}
                    style={{
                      padding: "14px",
                      borderRadius: "12px",
                      backgroundColor: "#181D24",
                      border: "1px solid rgba(255, 255, 255, 0.05)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                      <span style={{ fontSize: "11px", color: "#8A96A3" }}>{formatRentalDate(r.started_at)}</span>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <span style={{ fontSize: "10px", color: "#64748B", fontFamily: "monospace" }}>ID {r.id}</span>
                        <span
                          style={{
                            padding: "2px 8px",
                            borderRadius: "999px",
                            fontSize: "9px",
                            fontWeight: "bold",
                            backgroundColor: r.status === "ACTIVE" ? "rgba(0,255,102,0.15)" : "rgba(138,150,163,0.15)",
                            color: r.status === "ACTIVE" ? "#00FF66" : "#8A96A3",
                          }}
                        >
                          {r.status === "ACTIVE" ? "Active" : r.status === "COMPLETED" ? "Completed" : r.status}
                        </span>
                        {r.late_fee && (
                          <span style={{ padding: "2px 8px", borderRadius: "999px", fontSize: "9px", fontWeight: "bold", backgroundColor: "rgba(245,158,11,0.15)", color: "#F59E0B" }}>
                            Late Fee
                          </span>
                        )}
                      </div>
                    </div>

                    <span style={{ fontSize: "13px", fontWeight: "bold", color: "#FFFFFF" }}>
                      {r.customer_name || (r.customer_id ? `Customer #${r.customer_id}` : "Unknown Customer")}
                    </span>

                    {r.customer_email && (
                      <span style={{ fontSize: "11px", color: "#8A96A3" }}>
                        {r.customer_email}
                      </span>
                    )}

                    {r.pass_name && (
                      <span style={{ fontSize: "11px", color: "#D4FF00", fontWeight: "bold" }}>
                        {r.pass_name}{r.pass_type ? ` · ${r.pass_type}` : ""}
                      </span>
                    )}

                    {r.overage_total > 0 && (
                      <span style={{ fontSize: "12px", fontWeight: "bold", color: "#00FF66" }}>
                        USD {Number(r.overage_total).toFixed(2)}
                      </span>
                    )}

                    <div style={{ display: "flex", justifyContent: "space-between", gap: "12px", fontSize: "11px", color: "#8A96A3" }}>
                      <span style={{ flex: 1, lineHeight: 1.4 }}>
                        {r.start_station_address || (r.start_station_id ? `Station #${r.start_station_id}` : "—")}
                      </span>
                      <span style={{ flex: 1, lineHeight: 1.4, textAlign: "right" }}>
                        {r.end_station_address || (r.end_station_id ? `Station #${r.end_station_id}` : "—")}
                      </span>
                    </div>

                    {(r.duration_minutes != null || r.distance_meters != null) && (
                      <div style={{ display: "flex", gap: "10px", fontSize: "10px", color: "#64748B" }}>
                        {r.duration_minutes != null && <span>{r.duration_minutes} min</span>}
                        {r.distance_meters != null && <span>{(r.distance_meters / 1000).toFixed(2)} km</span>}
                      </div>
                    )}
                  </div>
                ))
              )}
              {rentals.length > 0 && (rentalsHasMore || loadingMoreRentals) && (
                <div style={{ textAlign: "center", padding: "10px", color: "#8A96A3", fontSize: "11px" }}>
                  {loadingMoreRentals ? "Loading more..." : "Scroll for more"}
                </div>
              )}
            </div>
          )}

          {/* ============ DAMAGES TAB ============ */}
          {activeTab === "damages" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {loadingDamages ? (
                <div style={{ textAlign: "center", padding: "40px", color: "#8A96A3", fontSize: "12px" }}>
                  Loading damage reports...
                </div>
              ) : damages.length === 0 ? (
                <div style={{ textAlign: "center", padding: "40px", color: "#8A96A3", fontSize: "12px" }}>
                  No damage reports on record for this bike.
                </div>
              ) : (
                damages.map((d) => (
                  <div
                    key={d.id}
                    style={{
                      padding: "14px",
                      borderRadius: "12px",
                      backgroundColor: "#181D24",
                      border: "1px solid rgba(239, 71, 111, 0.2)",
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
                          fontWeight: "bold",
                          backgroundColor: d.status === "PENDING" ? "rgba(245,158,11,0.15)" : "rgba(138,150,163,0.15)",
                          color: d.status === "PENDING" ? "#F59E0B" : "#8A96A3",
                        }}
                      >
                        {d.status === "PENDING" ? "Active" : d.status}
                      </span>
                      <span style={{ fontSize: "10px", color: "#64748B", fontFamily: "monospace" }}>ID {d.id}</span>
                    </div>

                    <span style={{ fontSize: "11px", color: "#8A96A3" }}>
                      Reported by {d.reported_by}
                      {d.reported_by_id ? ` #${d.reported_by_id}` : ""}
                    </span>

                    <span style={{ fontSize: "14px", fontWeight: "bold", color: "#FFFFFF" }}>{d.title}</span>

                    {d.notes && (
                      <span style={{ fontSize: "11px", color: "#CBD5E1", lineHeight: 1.5 }}>{d.notes}</span>
                    )}

                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "#64748B" }}>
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
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {loadingActivity ? (
                <div style={{ textAlign: "center", padding: "40px", color: "#8A96A3", fontSize: "12px" }}>
                  Loading activity stream...
                </div>
              ) : activity.length === 0 ? (
                <div style={{ textAlign: "center", padding: "40px", color: "#8A96A3", fontSize: "12px" }}>
                  No activity recorded in the last 24 hours.
                </div>
              ) : (
                activity.map((ev) => (
                  <div
                    key={ev.id}
                    style={{
                      padding: "12px 14px",
                      borderRadius: "10px",
                      backgroundColor: "#181D24",
                      border: "1px solid rgba(255, 255, 255, 0.05)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                      <span style={{ fontSize: "11px", fontWeight: "bold", color: ev.badge_color || "#D4FF00" }}>
                        {ev.title}
                      </span>
                      <span style={{ fontSize: "10px", color: "#64748B", fontFamily: "monospace", whiteSpace: "nowrap" }}>
                        {new Date(ev.source_timestamp).toLocaleString([], {
                          month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
                        })}
                      </span>
                    </div>
                    <p style={{ fontSize: "11px", color: "#E2E8F0", margin: 0, lineHeight: "1.55", wordBreak: "break-word" }}>
                      {renderCleanMessage(ev.message)}
                    </p>
                    <div style={{ display: "flex", gap: "8px", fontSize: "9px", color: "#8A96A3", flexWrap: "wrap" }}>
                      <span>Actor: <strong style={{ color: "#CBD5E1" }}>{ev.actor_type}</strong></span>
                      {ev.rental_id && <span>· Rental #{ev.rental_id}</span>}
                      {ev.station_id && <span>· Station #{ev.station_id}</span>}
                      {ev.port_id && <span>· Port {ev.port_id}</span>}
                    </div>
                  </div>
                ))
              )}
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
            backgroundColor: "#D4FF00",
            color: "#000000",
            fontWeight: "800",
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