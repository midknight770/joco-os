import React, { useState, useEffect, useMemo, useRef } from "react";
import RouteModal from "./components/RouteModal.jsx";
import LiveFleetMap from "./components/LiveFleetMap.jsx";
import DiscrepancyDrawer from "./components/DiscrepancyDrawer.jsx";
import AssetTelemetryDrawer from "./components/AssetTelemetryDrawer.jsx";
import UnconfirmedRentableDrawer from "./components/UnconfirmedRentableDrawer.jsx";
import CollectsDrawer from "./components/CollectsDrawer.jsx";
import LowBatteryDrawer from "./components/LowBatteryDrawer.jsx";
import AuditDrawer from "./components/AuditDrawer.jsx";
import FlagQueueDrawer from "./components/FlagQueueDrawer.jsx";
import TripWatchDrawer from "./components/TripWatchDrawer.jsx";

const API_BASE = "/api/v1";

export default function App() {
  const [activeTab, setActiveTab] = useState("map");
  const [stations, setStations] = useState([]);
  const [branches, setBranches] = useState([]);
  const [branchFilter, setBranchFilter] = useState(1);
  const branchFilterRef = useRef(1);
  const [vehicles, setVehicles] = useState([]);
  const [flagQueue, setFlagQueue] = useState(null);
  const [tripWatch, setTripWatch] = useState(null);
  const [misplacedBikes, setMisplacedBikes] = useState([]);
  const [maintenanceTickets, setMaintenanceTickets] = useState([]);
  const [parityAudit, setParityAudit] = useState(null);
  const [rentableSummary, setRentableSummary] = useState(null);

  const [selectedStation, setSelectedStation] = useState(null);
  const [stationDrawerTab, setStationDrawerTab] = useState("ports");
  const [stationLogs, setStationLogs] = useState([]);
  const [loadingStationLogs, setLoadingStationLogs] = useState(false);
  const [selectedVehicle, setSelectedVehicle] = useState(null);

  const collectVehicles = useMemo(
    () =>
      vehicles.filter((v) => {
        const local = (v.service_state_code || "").toUpperCase();
        const legacy = (v.legacy_service_state_code || "").toUpperCase();
        return local === "COLLECT" || legacy === "COLLECT";
      }),
    [vehicles]
  );

  const lowBattVehicles = useMemo(
    () => vehicles.filter((v) => (v.battery_pct || 0) < 20),
    [vehicles]
  );

  const flaggedVehicles = useMemo(() => {
    const out = [];
    for (const v of vehicles) {
      const local = (v.service_state_code || "").toUpperCase();
      const legacy = (v.legacy_service_state_code || "").toUpperCase();
      const isCollect = local === "COLLECT" || legacy === "COLLECT";
      const isOnSite = local === "SERVICE_ON_SITE" || legacy === "SERVICE_ON_SITE";
      const isInspect = local === "INSPECT" || legacy === "INSPECT";
      const isAdmin = (v.legacy_dock_status || "").toUpperCase() === "ADMIN_DOCKED";
      if (isCollect || isOnSite || isInspect || isAdmin) {
        out.push({
          ...v,
          flag_type: isCollect
            ? "COLLECT"
            : isOnSite
            ? "SERVICE_ON_SITE"
            : isInspect
            ? "INSPECT"
            : "ADMIN_DOCK",
        });
      }
    }
    return out;
  }, [vehicles]);

  const flagFreshById = useMemo(() => {
    const m = {};
    for (const e of flagQueue?.attributed || []) m[e.bike_id] = e.is_fresh;
    return m;
  }, [flagQueue]);

  const flagVehicles = useMemo(
    () => flaggedVehicles.map((v) => ({ ...v, is_fresh: Boolean(flagFreshById[v.id]) })),
    [flaggedVehicles, flagFreshById]
  );

  const [showRouteModal, setShowRouteModal] = useState(false);
  const [showDiscrepancyDrawer, setShowDiscrepancyDrawer] = useState(false);
  const [showUnconfirmedDrawer, setShowUnconfirmedDrawer] = useState(false);
  const [showCollectsDrawer, setShowCollectsDrawer] = useState(false);
  const [collectEvents, setCollectEvents] = useState({});
  const [showLowBatteryDrawer, setShowLowBatteryDrawer] = useState(false);
  const [lowBatteryEvents, setLowBatteryEvents] = useState({});
  const [showAuditDrawer, setShowAuditDrawer] = useState(false);
  const [auditSummary, setAuditSummary] = useState(null);
  const [showFlagDrawer, setShowFlagDrawer] = useState(false);
  const [showTripWatchDrawer, setShowTripWatchDrawer] = useState(false);
  const [routeManifest, setRouteManifest] = useState(null);
  const [dispatchParams, setDispatchParams] = useState({
    vehicle_type: "UHAUL",
    associate_name: "Risheet",
    warehouse_functional_stock: 15,
    custom_max_lifts: 30,
  });

  const [loading, setLoading] = useState(true);
  const [initialLoad, setInitialLoad] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");

  const [newTicket, setNewTicket] = useState({
    bike_name: "GRPH6B",
    mechanic_name: "Marcus",
    fix_type: "CHAIN",
    parts_replaced: "KMC Heavy Duty Chain",
    notes: "Tuned tension, road tested",
  });

  const fetchData = async () => {
    setLoading(true);
    const branchQuery =
      branchFilterRef.current === 0
        ? "all_branches=true"
        : `branch_id=${branchFilterRef.current}`;
    const getJson = (url) =>
      fetch(url, { signal: AbortSignal.timeout(40000) })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);

    const jobs = [
      getJson(`${API_BASE}/stations?${branchQuery}`).then((d) => {
        const list = Array.isArray(d) ? d : d?.stations;
        if (Array.isArray(list)) {
          setStations(list);
          setSelectedStation((prev) =>
            prev
              ? list.find(
                  (s) => (s.station_id || s.id) === (prev.station_id || prev.id)
                ) || prev
              : prev
          );
        }
      }),
      getJson(`${API_BASE}/vehicles`).then((d) => {
        const list = Array.isArray(d) ? d : d?.vehicles;
        if (Array.isArray(list)) {
          const sorted = list.sort((a, b) => {
            const dateA = new Date(a.updated_at || a.last_online || 0);
            const dateB = new Date(b.updated_at || b.last_online || 0);
            return dateB - dateA;
          });
          setVehicles(sorted);
          setSelectedVehicle((prev) =>
            prev ? sorted.find((v) => v.id === prev.id) || prev : prev
          );
        }
      }),
      getJson(`${API_BASE}/fleet/misplaced`).then((d) => {
        if (Array.isArray(d)) setMisplacedBikes(d);
      }),
      getJson(`${API_BASE}/maintenance/recent`).then((d) => {
        if (Array.isArray(d)) setMaintenanceTickets(d);
      }),
      getJson(`${API_BASE}/fleet/parity-audit`).then((d) => {
        if (d) setParityAudit(d);
      }),
      getJson(`${API_BASE}/fleet/rentable-summary`).then((d) => {
        if (d) setRentableSummary(d);
      }),
      getJson(`${API_BASE}/fleet/collect-events`).then((d) => {
        if (d) setCollectEvents(d.events || {});
      }),
      getJson(`${API_BASE}/fleet/low-battery-events`).then((d) => {
        if (d) setLowBatteryEvents(d.events || {});
      }),
      getJson(`${API_BASE}/audit/summary`).then((d) => {
        if (d) setAuditSummary(d);
      }),
      getJson(`${API_BASE}/fleet/flag-queue`).then((d) => {
        if (d) setFlagQueue(d);
      }),
      getJson(`${API_BASE}/fleet/trip-watch`).then((d) => {
        if (d) setTripWatch(d);
      }),
    ];

    await Promise.allSettled(jobs);
    setLoading(false);
    setInitialLoad(false);
  };

  useEffect(() => {
    fetch(`${API_BASE}/branches`)
      .then((r) => (r.ok ? r.json() : []))
      .then(setBranches)
      .catch(() => {});

    let eventSource;
    try {
      eventSource = new EventSource(`${API_BASE}/stream`);
      eventSource.onmessage = () => {
        fetchData();
      };
    } catch (e) {}
    const pollId = setInterval(() => {
      fetchData();
    }, 20000);
    return () => {
      clearInterval(pollId);
      if (eventSource) eventSource.close();
    };
  }, []);

  useEffect(() => {
    branchFilterRef.current = branchFilter;
    fetchData();
  }, [branchFilter]);

  const handleRegenerateTripWatch = async () => {
    try {
      const res = await fetch(`${API_BASE}/fleet/trip-watch/generate`, { method: "POST" });
      if (res.ok) setTripWatch(await res.json());
    } catch (e) {}
  };

  const handleAnnotateTripRow = async (rowId, payload) => {
    setTripWatch((prev) => {
      if (!prev) return prev;
      const patch = (rows) =>
        (rows || []).map((r) => (r.id === rowId ? { ...r, ...payload } : r));
      return {
        ...prev,
        needs_recovery: patch(prev.needs_recovery),
        no_action: patch(prev.no_action),
      };
    });
    try {
      await fetch(`${API_BASE}/fleet/trip-watch/rows/${rowId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch (e) {}
  };

  const handleRefreshPositions = async () => {
    try {
      await fetch(`${API_BASE}/fleet/flag-queue/refresh-positions`, { method: "POST" });
    } catch (e) {}
    await fetchData();
  };

  useEffect(() => {
    if (!showFlagDrawer) return;
    let cancelled = false;
    fetch(`${API_BASE}/fleet/flag-queue?refresh_events=true`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) setFlagQueue(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showFlagDrawer]);

  const selStationId = selectedStation?.station_id || selectedStation?.id;
  useEffect(() => {
    if (!selStationId) return;
    let cancelled = false;
    fetch(`${API_BASE}/stations/${selStationId}?refresh=true`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setSelectedStation((prev) =>
          prev && (prev.station_id || prev.id) === (d.station_id || d.id)
            ? { ...prev, ...d }
            : prev
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selStationId]);

  useEffect(() => {
    if (!selectedStation) return;
    const stId = selectedStation.station_id || selectedStation.id;
    if (stationDrawerTab === "logs" && stId) {
      setLoadingStationLogs(true);
      fetch(`${API_BASE}/stations/${stId}/logs`)
        .then((res) => (res.ok ? res.json() : { timeline: [] }))
        .then((data) => setStationLogs(data.timeline || []))
        .catch(() => setStationLogs([]))
        .finally(() => setLoadingStationLogs(false));
    }
  }, [selectedStation, stationDrawerTab]);

  const handleGenerateRoute = async () => {
    try {
      setLoading(true);
      const res = await fetch(`${API_BASE}/dispatch/optimize-route`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vehicle_type: dispatchParams.vehicle_type,
          associate_name: dispatchParams.associate_name,
          start_lat: 40.7525,
          start_lng: -73.9965,
          initial_warehouse_stock: Number(dispatchParams.warehouse_functional_stock),
          custom_max_lifts: Number(dispatchParams.custom_max_lifts || 30),
        }),
      });
      const data = await res.json();
      setRouteManifest(data);
    } catch (e) {
      console.error("Route error:", e);
    } finally {
      setLoading(false);
    }
  };

  const handleQuickStatusChange = async (e, bikeName, newStatus) => {
    if (e) e.stopPropagation();
    try {
      const res = await fetch(`${API_BASE}/bikes/${bikeName}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service_state_code: newStatus,
          mechanic_notes: "Direct Ground Truth Override",
        }),
      });
      if (res.ok) fetchData();
    } catch (err) {
      console.error("Status change error:", err);
    }
  };

  const handleSubmitTicket = async (e) => {
    e.preventDefault();
    try {
      const res = await fetch(`${API_BASE}/maintenance/tickets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newTicket),
      });
      if (res.ok) {
        fetchData();
        alert(`✔ Repair logged & pinned as Local Truth for Bike ${newTicket.bike_name}!`);
      }
    } catch (e) {}
  };

  const activeDiscrepancies = useMemo(() => {
    return vehicles.filter((v) => v.has_contradiction || v.is_admin_locked);
  }, [vehicles]);

  const filteredVehicles = vehicles.filter((v) => {
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      v.name?.toLowerCase().includes(q) ||
      String(v.id || "").includes(q) ||
      String(v.vin || "").toLowerCase().includes(q) ||
      String(v.station_id || "").includes(q);

    if (statusFilter === "ALL") return matchesSearch;
    if (statusFilter === "FUNCTIONAL")
      return matchesSearch && v.service_state_code === "FUNCTIONAL";
    if (statusFilter === "SERVICE_WORKSHOP")
      return matchesSearch && v.service_state_code === "SERVICE_WORKSHOP";
    if (statusFilter === "COLLECT")
      return matchesSearch && v.service_state_code === "COLLECT";
    if (statusFilter === "LOW_BATTERY")
      return matchesSearch && (v.battery_pct || 0) < 20;
    if (statusFilter === "PINNED")
      return matchesSearch && v.is_locally_pinned;
    return matchesSearch;
  });

  const totalRentable = vehicles.filter((v) => v.is_available === true).length;
  const totalDocks = stations.reduce((acc, s) => acc + (s?.total_docks || 0), 0);
  const totalOccupied = stations.reduce(
    (acc, s) => acc + (s?.ports?.filter((p) => p.state === "OCCUPIED").length || 0),
    0
  );
  const lowBattCount = vehicles.filter((v) => (v.battery_pct || 0) < 20).length;
  const pinnedCount = vehicles.filter((v) => v.is_locally_pinned).length;
  const functionalCount = vehicles.filter(
    (v) => v.service_state_code === "FUNCTIONAL"
  ).length;

  return (
    <div
      style={{
        height: "100vh",
        width: "100vw",
        backgroundColor: "#0A0D0F",
        color: "#FFFFFF",
        fontFamily:
          "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        margin: 0,
        padding: 0,
        position: "relative",
      }}
    >
      {initialLoad && (
        <div
          style={{
            position: "absolute",
            top: "76px",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 80,
            background: "rgba(15,23,42,0.95)",
            border: "1px solid #334155",
            color: "#E2E8F0",
            padding: "8px 18px",
            borderRadius: "999px",
            fontSize: "12px",
            fontWeight: 700,
            letterSpacing: "0.02em",
          }}
        >
          Syncing telemetry…
        </div>
      )}
      {/* HEADER */}
      <header
        style={{
          flexShrink: 0,
          height: "64px",
          borderBottom: "1px solid rgba(255,255,255,0.08)",
          backgroundColor: "#12161A",
          padding: "0 24px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          zIndex: 30,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          <div
            style={{
              width: "36px",
              height: "36px",
              borderRadius: "10px",
              backgroundColor: "rgba(212,255,0,0.1)",
              border: "1px solid rgba(212,255,0,0.3)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#D4FF00",
              fontWeight: "900",
              fontSize: "18px",
            }}
          >
            J
          </div>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <h1
                style={{
                  fontSize: "17px",
                  fontWeight: "800",
                  margin: 0,
                  letterSpacing: "-0.5px",
                }}
              >
                JOCO OS
              </h1>
              <span
                style={{
                  padding: "2px 7px",
                  fontSize: "9px",
                  fontWeight: "bold",
                  borderRadius: "999px",
                  backgroundColor: "#D4FF00",
                  color: "#000000",
                  textTransform: "uppercase",
                }}
              >
                LIVE RADAR
              </span>
            </div>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            backgroundColor: "#181D24",
            padding: "3px",
            borderRadius: "12px",
            border: "1px solid rgba(255,255,255,0.06)",
            gap: "4px",
          }}
        >
          <button
            onClick={() => setActiveTab("map")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: "bold",
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "map" ? "#D4FF00" : "transparent",
              color: activeTab === "map" ? "#000000" : "#8A96A3",
            }}
          >
            🗺️ Live Map
          </button>
          <button
            onClick={() => setActiveTab("stations")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: "bold",
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "stations" ? "#D4FF00" : "transparent",
              color: activeTab === "stations" ? "#000000" : "#8A96A3",
            }}
          >
            ⚡ Stations ({stations.length})
          </button>
          <button
            onClick={() => setActiveTab("fleet")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: "bold",
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "fleet" ? "#D4FF00" : "transparent",
              color: activeTab === "fleet" ? "#000000" : "#8A96A3",
            }}
          >
            🚲 Fleet ({vehicles.length})
          </button>
          <button
            onClick={() => setActiveTab("misplaced")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: "bold",
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "misplaced" ? "#D4FF00" : "transparent",
              color: activeTab === "misplaced" ? "#000000" : "#8A96A3",
            }}
          >
            📍 Admin Dock ({misplacedBikes.length})
          </button>
          <button
            onClick={() => setActiveTab("maintenance")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: "bold",
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "maintenance" ? "#D4FF00" : "transparent",
              color: activeTab === "maintenance" ? "#000000" : "#8A96A3",
            }}
          >
            🛠️ Repairs ({maintenanceTickets.length})
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <button
            onClick={() => setShowDiscrepancyDrawer(true)}
            style={{
              padding: "7px 12px",
              borderRadius: "10px",
              backgroundColor:
                activeDiscrepancies.length > 0
                  ? "rgba(245, 158, 11, 0.2)"
                  : "rgba(255,255,255,0.05)",
              border:
                activeDiscrepancies.length > 0
                  ? "1px solid #F59E0B"
                  : "1px solid rgba(255,255,255,0.1)",
              color: activeDiscrepancies.length > 0 ? "#F59E0B" : "#8A96A3",
              fontSize: "11px",
              fontWeight: "bold",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "6px",
            }}
          >
            ⚠️ {activeDiscrepancies.length} Alerts
          </button>

          <button
            onClick={() => {
              setShowRouteModal(true);
              handleGenerateRoute();
            }}
            style={{
              padding: "7px 14px",
              borderRadius: "10px",
              backgroundColor: "rgba(212,255,0,0.15)",
              border: "1px solid #D4FF00",
              color: "#D4FF00",
              cursor: "pointer",
              fontSize: "11px",
              fontWeight: "bold",
            }}
          >
            🚀 Dispatch Optimizer (30 Lifts)
          </button>

          <button
            onClick={fetchData}
            style={{
              padding: "7px 12px",
              borderRadius: "10px",
              backgroundColor: "#181D24",
              border: "1px solid rgba(255,255,255,0.1)",
              color: "#FFFFFF",
              cursor: "pointer",
              fontSize: "11px",
              fontWeight: "bold",
            }}
          >
            🔄 Refresh
          </button>
        </div>
      </header>

      {/* KPI STRIP */}
      <section
        style={{
          flexShrink: 0,
          backgroundColor: "#0E1114",
          borderBottom: "1px solid rgba(255,255,255,0.06)",
          padding: "10px 24px",
          display: "grid",
          gridTemplateColumns: "repeat(8, 1fr)",
          gap: "12px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 14px",
            borderRadius: "10px",
            backgroundColor: "#12161A",
            border: "1px solid rgba(255,255,255,0.04)",
          }}
        >
          <div>
            <span
              style={{
                fontSize: "9px",
                fontWeight: "bold",
                color: "#8A96A3",
                textTransform: "uppercase",
              }}
            >
              Rentable Units
            </span>
            <div style={{ fontSize: "17px", fontWeight: "900", color: "#FFFFFF" }}>
              {rentableSummary?.rentable ?? totalRentable} Units
            </div>
            {rentableSummary && rentableSummary.not_confirmed > 0 && (
              <button
                onClick={() => setShowUnconfirmedDrawer(true)}
                style={{
                  marginTop: "2px",
                  padding: 0,
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  fontSize: "9px",
                  color: "#F59E0B",
                  fontWeight: "bold",
                  textDecoration: "underline",
                  textAlign: "left",
                }}
              >
                {rentableSummary.not_confirmed} not confirmed at an occupied dock →
              </button>
            )}
          </div>
          <span
            style={{
              padding: "2px 7px",
              fontSize: "9px",
              fontWeight: "bold",
              borderRadius: "999px",
              backgroundColor: "rgba(0,255,102,0.1)",
              color: "#00FF66",
            }}
          >
            Rentable
          </span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 14px",
            borderRadius: "10px",
            backgroundColor: "#12161A",
            border: "1px solid rgba(255,255,255,0.04)",
          }}
        >
          <div>
            <span
              style={{
                fontSize: "9px",
                fontWeight: "bold",
                color: "#8A96A3",
                textTransform: "uppercase",
              }}
            >
              Hardware Docks
            </span>
            <div style={{ fontSize: "17px", fontWeight: "900", color: "#FFFFFF" }}>
              {totalOccupied} / {totalDocks}
            </div>
          </div>
          <span
            style={{
              padding: "2px 7px",
              fontSize: "9px",
              fontWeight: "bold",
              borderRadius: "999px",
              backgroundColor: "rgba(212,255,0,0.1)",
              color: "#D4FF00",
            }}
          >
            {Math.round((totalOccupied / (totalDocks || 1)) * 100)}%
          </span>
        </div>

        <button
          onClick={() => setShowLowBatteryDrawer(true)}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 14px",
            borderRadius: "10px",
            backgroundColor: "#12161A",
            border: "1px solid rgba(239,71,111,0.1)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <div>
            <span
              style={{
                fontSize: "9px",
                fontWeight: "bold",
                color: "#8A96A3",
                textTransform: "uppercase",
              }}
            >
              Dead Batteries (&lt;20%)
            </span>
            <div style={{ fontSize: "17px", fontWeight: "900", color: "#EF476F" }}>
              {lowBattCount} Units
            </div>
            <div style={{ fontSize: "9px", color: "#F59E0B", fontWeight: "bold", marginTop: "2px" }}>
              overview &amp; locations →
            </div>
          </div>
          <span
            style={{
              padding: "2px 7px",
              fontSize: "9px",
              fontWeight: "bold",
              borderRadius: "999px",
              backgroundColor: "rgba(239,71,111,0.15)",
              color: "#EF476F",
            }}
          >
            Collect
          </span>
        </button>

        <button
          onClick={() => setShowCollectsDrawer(true)}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 14px",
            borderRadius: "10px",
            backgroundColor: "#12161A",
            border: "1px solid rgba(239,71,111,0.25)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <div>
            <span
              style={{
                fontSize: "9px",
                fontWeight: "bold",
                color: "#8A96A3",
                textTransform: "uppercase",
              }}
            >
              Collects
            </span>
            <div style={{ fontSize: "17px", fontWeight: "900", color: "#EF476F" }}>
              {collectVehicles.length} Units
            </div>
            <div style={{ fontSize: "9px", color: "#F59E0B", fontWeight: "bold", marginTop: "2px" }}>
              flagged stolen/lost · triage →
            </div>
          </div>
          <span
            style={{
              padding: "2px 7px",
              fontSize: "9px",
              fontWeight: "bold",
              borderRadius: "999px",
              backgroundColor: "rgba(239,71,111,0.15)",
              color: "#EF476F",
            }}
          >
            Retrieve
          </span>
        </button>

        <button
          onClick={() => setShowFlagDrawer(true)}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 14px",
            borderRadius: "10px",
            backgroundColor: "#12161A",
            border: "1px solid rgba(245,158,11,0.25)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <div>
            <span
              style={{
                fontSize: "9px",
                fontWeight: "bold",
                color: "#8A96A3",
                textTransform: "uppercase",
              }}
            >
              Flagged by Support
            </span>
            <div style={{ fontSize: "17px", fontWeight: "900", color: "#F59E0B" }}>
              {flagQueue?.summary?.total ?? flaggedVehicles.length} Units
            </div>
            <div style={{ fontSize: "9px", color: "#F59E0B", fontWeight: "bold", marginTop: "2px" }}>
              collect · inspect · admin dock →
            </div>
          </div>
          <span
            style={{
              padding: "2px 7px",
              fontSize: "9px",
              fontWeight: "bold",
              borderRadius: "999px",
              backgroundColor: "rgba(245,158,11,0.15)",
              color: "#F59E0B",
            }}
          >
            {flagQueue?.summary?.fresh ? `${flagQueue.summary.fresh} new` : "Queue"}
          </span>
        </button>

        <button
          onClick={() => setShowTripWatchDrawer(true)}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 14px",
            borderRadius: "10px",
            backgroundColor: "#12161A",
            border: "1px solid rgba(56,189,248,0.25)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <div>
            <span
              style={{
                fontSize: "9px",
                fontWeight: "bold",
                color: "#8A96A3",
                textTransform: "uppercase",
              }}
            >
              6H Trip Report
            </span>
            <div style={{ fontSize: "17px", fontWeight: "900", color: "#38BDF8" }}>
              {tripWatch?.report?.needs_recovery ?? "—"} Recover
            </div>
            <div style={{ fontSize: "9px", color: "#38BDF8", fontWeight: "bold", marginTop: "2px" }}>
              {tripWatch?.report?.total_trips ?? "—"} trips over 6h →
            </div>
          </div>
          <span
            style={{
              padding: "2px 7px",
              fontSize: "9px",
              fontWeight: "bold",
              borderRadius: "999px",
              backgroundColor: "rgba(56,189,248,0.15)",
              color: "#38BDF8",
            }}
          >
            Watch
          </span>
        </button>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 14px",
            borderRadius: "10px",
            backgroundColor: "#12161A",
            border: "1px solid rgba(255,255,255,0.04)",
          }}
        >
          <div>
            <span
              style={{
                fontSize: "9px",
                fontWeight: "bold",
                color: "#8A96A3",
                textTransform: "uppercase",
              }}
            >
              Mechanic Pins
            </span>
            <div style={{ fontSize: "17px", fontWeight: "900", color: "#38BDF8" }}>
              {pinnedCount} Units
            </div>
          </div>
          <span
            style={{
              padding: "2px 7px",
              fontSize: "9px",
              fontWeight: "bold",
              borderRadius: "999px",
              backgroundColor: "rgba(56,189,248,0.1)",
              color: "#38BDF8",
            }}
          >
            Shielded
          </span>
        </div>

        <button
          onClick={() => setShowAuditDrawer(true)}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 14px",
            borderRadius: "10px",
            backgroundColor: "#12161A",
            border: "1px solid rgba(0,255,102,0.15)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <div>
            <span
              style={{
                fontSize: "9px",
                fontWeight: "bold",
                color: "#8A96A3",
                textTransform: "uppercase",
              }}
            >
              Data Integrity
            </span>
            <div style={{ fontSize: "17px", fontWeight: "900", color: "#00FF66" }}>
              {auditSummary?.has_run ? `${auditSummary.match_pct}%` : "—"}
            </div>
            {auditSummary?.has_run && (
              <div style={{ fontSize: "9px", color: "#F59E0B", fontWeight: "bold", marginTop: "2px" }}>
                {auditSummary.drift} drift · {auditSummary.stale} stale →
              </div>
            )}
          </div>
          <span
            style={{
              padding: "2px 7px",
              fontSize: "9px",
              fontWeight: "bold",
              borderRadius: "999px",
              backgroundColor: "rgba(0,255,102,0.15)",
              color: "#00FF66",
            }}
          >
            Verified
          </span>
        </button>
      </section>

      {/* MAIN WORKSPACE */}
      <main
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          position: "relative",
        }}
      >
        {activeTab === "map" && (
          <div style={{ width: "100%", height: "100%", position: "relative" }}>
            <LiveFleetMap
              stations={stations}
              vehicles={vehicles}
              flagVehicles={flagVehicles}
              collectEvents={collectEvents}
              selectedStationId={selectedStation?.station_id || selectedStation?.id}
              onSelectStation={(s) => setSelectedStation(s)}
              onSelectVehicle={(v) => setSelectedVehicle(v)}
              onRefreshPositions={handleRefreshPositions}
            />
          </div>
        )}

        {activeTab === "stations" && (
          <div
            style={{
              flex: 1,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "16px",
              padding: "18px 24px",
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "12px",
                backgroundColor: "#12161A",
                padding: "10px 16px",
                borderRadius: "14px",
                border: "1px solid rgba(255,255,255,0.06)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span style={{ fontSize: "10px", color: "#8A96A3", fontWeight: "bold", textTransform: "uppercase" }}>
                  City
                </span>
                <select
                  value={branchFilter}
                  onChange={(e) => setBranchFilter(Number(e.target.value))}
                  style={{
                    backgroundColor: "#181D24",
                    color: "#FFFFFF",
                    border: "1px solid rgba(255,255,255,0.1)",
                    borderRadius: "8px",
                    padding: "6px 10px",
                    fontSize: "12px",
                    outline: "none",
                    cursor: "pointer",
                  }}
                >
                  {branches.map((b) => (
                    <option key={b.branch_id} value={b.branch_id}>
                      {b.branch_name} ({b.occupied_docks}/{b.total_docks})
                    </option>
                  ))}
                  <option value={0}>All cities</option>
                </select>
              </div>
              <span style={{ fontSize: "11px", color: "#8A96A3" }}>
                {stations.length} stations · {totalOccupied}/{totalDocks} docks occupied
              </span>
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
                gap: "16px",
              }}
            >
              {stations.map((s) => {
                const occPorts =
                  s?.ports?.filter((p) => p.state === "OCCUPIED").length ||
                  s?.hardware_snapshot?.occupied_ports_count ||
                  0;
                const maxDocks = s?.total_docks || s?.ports?.length || 1;
                const occPct = Math.round((occPorts / maxDocks) * 100);
                const rentableCount =
                  s?.business_snapshot?.effective_rentable_count ??
                  s?.ports?.filter((p) => p.is_rentable).length ??
                  occPorts;

                return (
                  <div
                    key={s.station_id || s.id}
                    onClick={() => setSelectedStation(s)}
                    style={{
                      cursor: "pointer",
                      borderRadius: "18px",
                      background:
                        "linear-gradient(180deg, #181D24 0%, #12161A 100%)",
                      padding: "18px",
                      border: "1px solid rgba(255,255,255,0.06)",
                      boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                      }}
                    >
                      <div>
                        <span
                          style={{
                            fontSize: "10px",
                            fontWeight: "bold",
                            color: "#8A96A3",
                          }}
                        >
                          ID: #{s.station_id || s.id}
                        </span>
                        <h3
                          style={{
                            fontSize: "14px",
                            fontWeight: "bold",
                            color: "#FFFFFF",
                            margin: "2px 0 0 0",
                          }}
                        >
                          {s.name}
                        </h3>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "4px" }}>
                        {branchFilter === 0 && s.branch_name && (
                          <span
                            style={{
                              padding: "2px 8px",
                              fontSize: "9px",
                              fontWeight: "bold",
                              borderRadius: "999px",
                              backgroundColor: "rgba(157,78,221,0.15)",
                              color: "#C084FC",
                            }}
                          >
                            {s.branch_name}
                          </span>
                        )}
                        <span
                          style={{
                            padding: "2px 8px",
                            fontSize: "9px",
                            fontWeight: "bold",
                            borderRadius: "999px",
                            backgroundColor: "rgba(0,229,255,0.1)",
                            color: "#00E5FF",
                          }}
                        >
                          Hardware Live
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        margin: "16px 0",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <div>
                        <span
                          style={{
                            fontSize: "11px",
                            color: "#8A96A3",
                            display: "block",
                          }}
                        >
                          Rentable Units
                        </span>
                        <span
                          style={{
                            fontSize: "28px",
                            fontWeight: "900",
                            color: "#FFFFFF",
                          }}
                        >
                          {rentableCount}
                        </span>
                        <span
                          style={{
                            fontSize: "11px",
                            color: "#8A96A3",
                            marginLeft: "4px",
                          }}
                        >
                          / {maxDocks}
                        </span>
                      </div>

                      <div
                        style={{
                          position: "relative",
                          width: "50px",
                          height: "50px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <svg
                          style={{
                            width: "100%",
                            height: "100%",
                            transform: "rotate(-90deg)",
                          }}
                          viewBox="0 0 36 36"
                        >
                          <path
                            strokeWidth="3.5"
                            stroke="#20262E"
                            fill="none"
                            d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                          />
                          <path
                            strokeDasharray={`${occPct}, 100`}
                            strokeWidth="3.5"
                            strokeLinecap="round"
                            stroke="#D4FF00"
                            fill="none"
                            d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                          />
                        </svg>
                        <span
                          style={{
                            position: "absolute",
                            fontSize: "10px",
                            fontWeight: "900",
                            color: "#FFFFFF",
                          }}
                        >
                          {occPct}%
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        paddingTop: "10px",
                        borderTop: "1px solid rgba(255,255,255,0.06)",
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: "11px",
                        color: "#8A96A3",
                      }}
                    >
                      <span>Occupied: {occPorts} Docks</span>
                      <span style={{ color: "#D4FF00", fontWeight: "bold" }}>
                        View Ports ({s?.ports?.length || s?.total_docks || 0}) →
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === "fleet" && (
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              gap: "12px",
              padding: "18px 24px",
            }}
          >
            <div
              style={{
                flexShrink: 0,
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "12px",
                backgroundColor: "#12161A",
                padding: "12px 18px",
                borderRadius: "16px",
                border: "1px solid rgba(255,255,255,0.06)",
              }}
            >
              <input
                type="text"
                placeholder="🔍 Search Bike Code, ID (#1024), Station..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: "300px",
                  backgroundColor: "#181D24",
                  border: "1px solid rgba(255,255,255,0.1)",
                  borderRadius: "10px",
                  padding: "8px 12px",
                  color: "#FFFFFF",
                  fontSize: "12px",
                  outline: "none",
                }}
              />

              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                {[
                  { id: "ALL", label: `All (${vehicles.length})` },
                  { id: "LOW_BATTERY", label: `⚠️ Low Batt (${lowBattCount})` },
                  { id: "PINNED", label: `🛡️ Pinned Local (${pinnedCount})` },
                  { id: "FUNCTIONAL", label: `🟢 Functional (${functionalCount})` },
                  { id: "SERVICE_WORKSHOP", label: "🔷 Workshop" },
                  { id: "COLLECT", label: "🔴 Collect" },
                ].map((chip) => (
                  <button
                    key={chip.id}
                    onClick={() => setStatusFilter(chip.id)}
                    style={{
                      padding: "5px 12px",
                      borderRadius: "999px",
                      fontSize: "11px",
                      fontWeight: "bold",
                      cursor: "pointer",
                      border:
                        statusFilter === chip.id
                          ? "1px solid #D4FF00"
                          : "1px solid rgba(255,255,255,0.08)",
                      backgroundColor:
                        statusFilter === chip.id
                          ? "rgba(212,255,0,0.1)"
                          : "#181D24",
                      color: statusFilter === chip.id ? "#D4FF00" : "#8A96A3",
                    }}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>

            <div
              style={{
                flex: 1,
                backgroundColor: "#12161A",
                borderRadius: "18px",
                border: "1px solid rgba(255,255,255,0.06)",
                overflow: "hidden",
                display: "flex",
                flexDirection: "column",
              }}
            >
              <div style={{ flex: 1, overflowY: "auto" }}>
                <table
                  style={{
                    width: "100%",
                    borderCollapse: "collapse",
                    textAlign: "left",
                    fontSize: "12px",
                  }}
                >
                  <thead
                    style={{
                      backgroundColor: "#181D24",
                      color: "#8A96A3",
                      textTransform: "uppercase",
                      fontSize: "10px",
                      letterSpacing: "1px",
                      position: "sticky",
                      top: 0,
                      zIndex: 10,
                    }}
                  >
                    <tr>
                      <th style={{ padding: "12px 16px" }}>Bike Code</th>
                      <th style={{ padding: "12px 16px" }}>
                        Operational Truth (JOCO)
                      </th>
                      <th style={{ padding: "12px 16px" }}>
                        Legacy Cloud Status
                      </th>
                      <th style={{ padding: "12px 16px" }}>Rentability</th>
                      <th style={{ padding: "12px 16px" }}>Dock Status</th>
                      <th style={{ padding: "12px 16px" }}>Battery</th>
                      <th style={{ padding: "12px 16px", textAlign: "right" }}>
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredVehicles.map((v) => {
                      const batt = v.battery_pct || 0;
                      const battColor =
                        batt < 20
                          ? "#EF476F"
                          : batt < 50
                          ? "#FFD166"
                          : "#00FF66";

                      return (
                        <tr
                          key={v.id}
                          onClick={() => setSelectedVehicle(v)}
                          style={{
                            borderTop: "1px solid rgba(255,255,255,0.04)",
                            cursor: "pointer",
                          }}
                        >
                          <td
                            style={{
                              padding: "12px 16px",
                              fontWeight: "bold",
                              color: "#FFFFFF",
                            }}
                          >
                            <span
                              style={{
                                display: "inline-block",
                                width: "7px",
                                height: "7px",
                                borderRadius: "50%",
                                backgroundColor: battColor,
                                marginRight: "8px",
                              }}
                            ></span>
                            {v.name}
                            <span
                              style={{
                                fontSize: "10px",
                                color: "#64748B",
                                marginLeft: "6px",
                              }}
                            >
                              #{v.id}
                            </span>
                          </td>

                          <td style={{ padding: "12px 16px" }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "6px",
                              }}
                            >
                              <span
                                style={{
                                  padding: "2px 8px",
                                  borderRadius: "6px",
                                  fontSize: "10px",
                                  fontWeight: "bold",
                                  backgroundColor:
                                    v.service_state_code === "FUNCTIONAL"
                                      ? "rgba(0,255,102,0.15)"
                                      : "rgba(239,71,111,0.15)",
                                  color:
                                    v.service_state_code === "FUNCTIONAL"
                                      ? "#00FF66"
                                      : "#EF476F",
                                }}
                              >
                                {v.service_state_code}
                              </span>
                              {v.is_locally_pinned && (
                                <span
                                  style={{
                                    padding: "2px 6px",
                                    borderRadius: "4px",
                                    fontSize: "9px",
                                    fontWeight: "bold",
                                    backgroundColor: "rgba(56,189,248,0.2)",
                                    color: "#38BDF8",
                                    border: "1px solid #38BDF8",
                                  }}
                                >
                                  🛡️ Pinned Local
                                </span>
                              )}
                            </div>
                          </td>

                          <td
                            style={{
                              padding: "12px 16px",
                              color: "#8A96A3",
                              fontSize: "11px",
                            }}
                          >
                            {v.legacy_service_state_code || "FUNCTIONAL"}
                          </td>

                          {/* 🔥 FIXED RENTABILITY COLUMN – STRICT BOOLEAN CHECK */}
                          <td style={{ padding: "12px 16px" }}>
                            <span
                              style={{
                                padding: "2px 7px",
                                borderRadius: "6px",
                                fontSize: "10px",
                                fontWeight: "bold",
                                backgroundColor:
                                  v.is_available === true
                                    ? "rgba(0,255,102,0.15)"
                                    : "rgba(239,71,111,0.15)",
                                color:
                                  v.is_available === true ? "#00FF66" : "#EF476F",
                              }}
                            >
                              {v.is_available === true ? "● Available" : "● Unavailable"}
                            </span>
                          </td>

                          <td
                            style={{
                              padding: "12px 16px",
                              color: "#8A96A3",
                            }}
                          >
                            {v.dock_status}
                          </td>

                          <td style={{ padding: "12px 16px" }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "8px",
                              }}
                            >
                              <div
                                style={{
                                  width: "45px",
                                  height: "6px",
                                  borderRadius: "999px",
                                  backgroundColor: "#181D24",
                                  border: "1px solid rgba(255,255,255,0.08)",
                                  overflow: "hidden",
                                }}
                              >
                                <div
                                  style={{
                                    width: `${batt}%`,
                                    height: "100%",
                                    backgroundColor: battColor,
                                  }}
                                ></div>
                              </div>
                              <span
                                style={{
                                  fontWeight: "bold",
                                  color: battColor,
                                }}
                              >
                                {batt}%
                              </span>
                            </div>
                          </td>

                          <td
                            style={{
                              padding: "12px 16px",
                              textAlign: "right",
                            }}
                          >
                            <select
                              value={v.service_state_code}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) =>
                                handleQuickStatusChange(
                                  e,
                                  v.name,
                                  e.target.value
                                )
                              }
                              style={{
                                padding: "3px 6px",
                                borderRadius: "6px",
                                backgroundColor: "#181D24",
                                border: "1px solid rgba(255,255,255,0.1)",
                                color: "#FFFFFF",
                                fontSize: "10px",
                                outline: "none",
                                cursor: "pointer",
                              }}
                            >
                              <option value="FUNCTIONAL">Functional</option>
                              <option value="SERVICE_WORKSHOP">Workshop</option>
                              <option value="SERVICE_ON_SITE">On-Site</option>
                              <option value="COLLECT">Collect</option>
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {activeTab === "misplaced" && (
          <div
            style={{
              flex: 1,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "16px",
              padding: "18px 24px",
            }}
          >
            <h2
              style={{
                fontSize: "16px",
                fontWeight: "bold",
                margin: 0,
                color: "#EF476F",
              }}
            >
              📍 Admin-Docked Bikes ({misplacedBikes.length})
            </h2>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
                gap: "16px",
              }}
            >
              {misplacedBikes.map((m) => (
                <div
                  key={m.bike_name}
                  style={{
                    borderRadius: "18px",
                    backgroundColor: "#12161A",
                    padding: "18px",
                    border: "1px solid rgba(239,71,111,0.2)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <span
                      style={{
                        fontSize: "16px",
                        fontWeight: "900",
                        color: "#FFFFFF",
                      }}
                    >
                      {m.bike_name}
                    </span>
                    <span
                      style={{
                        padding: "2px 8px",
                        fontSize: "9px",
                        fontWeight: "bold",
                        borderRadius: "999px",
                        backgroundColor: "rgba(239,71,111,0.1)",
                        color: "#EF476F",
                      }}
                    >
                      {m.legacy_dock_status || m.classification}
                    </span>
                  </div>
                  <div style={{ fontSize: "12px", color: "#8A96A3" }}>
                    <span>Address: </span>
                    <strong style={{ color: "#FFFFFF" }}>
                      {m.address || "—"}
                    </strong>
                  </div>
                  <div style={{ display: "flex", gap: "16px", fontSize: "12px", color: "#8A96A3" }}>
                    <span>
                      Battery:{" "}
                      <strong style={{ color: (m.battery_pct || 0) < 20 ? "#EF476F" : "#22C55E" }}>
                        {m.battery_pct}%
                      </strong>
                    </span>
                    <span>
                      {m.is_online === false ? "Offline" : "Online"}
                      {m.last_online
                        ? ` · ${new Date(m.last_online).toLocaleString()}`
                        : ""}
                    </span>
                  </div>
                  <div style={{ fontSize: "12px", color: "#8A96A3" }}>
                    <span>Nearest Station: </span>
                    <strong style={{ color: "#FFFFFF" }}>
                      {m.nearest_station_name || "Unknown"}
                    </strong>
                    <span> · </span>
                    <strong style={{ color: "#D4FF00" }}>
                      {Math.round(m.distance_to_station_meters || 0)} m
                    </strong>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === "maintenance" && (
          <div
            style={{
              flex: 1,
              display: "flex",
              gap: "20px",
              overflow: "hidden",
              padding: "18px 24px",
            }}
          >
            <div
              style={{
                width: "320px",
                backgroundColor: "#12161A",
                padding: "18px",
                borderRadius: "18px",
                border: "1px solid rgba(255,255,255,0.06)",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
                overflowY: "auto",
              }}
            >
              <h3
                style={{
                  fontSize: "14px",
                  fontWeight: "bold",
                  margin: 0,
                  color: "#D4FF00",
                }}
              >
                🛠️ Log & Pin Mechanical Repair
              </h3>
              <form
                onSubmit={handleSubmitTicket}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div>
                  <label
                    style={{
                      fontSize: "10px",
                      color: "#8A96A3",
                      display: "block",
                    }}
                  >
                    Bike Code
                  </label>
                  <input
                    type="text"
                    value={newTicket.bike_name}
                    onChange={(e) =>
                      setNewTicket({ ...newTicket, bike_name: e.target.value })
                    }
                    style={{
                      width: "100%",
                      padding: "7px",
                      borderRadius: "8px",
                      backgroundColor: "#181D24",
                      border: "1px solid rgba(255,255,255,0.1)",
                      color: "#FFFFFF",
                      fontSize: "12px",
                      boxSizing: "border-box",
                    }}
                    required
                  />
                </div>
                <div>
                  <label
                    style={{
                      fontSize: "10px",
                      color: "#8A96A3",
                      display: "block",
                    }}
                  >
                    Mechanic Name
                  </label>
                  <input
                    type="text"
                    value={newTicket.mechanic_name}
                    onChange={(e) =>
                      setNewTicket({ ...newTicket, mechanic_name: e.target.value })
                    }
                    style={{
                      width: "100%",
                      padding: "7px",
                      borderRadius: "8px",
                      backgroundColor: "#181D24",
                      border: "1px solid rgba(255,255,255,0.1)",
                      color: "#FFFFFF",
                      fontSize: "12px",
                      boxSizing: "border-box",
                    }}
                    required
                  />
                </div>
                <div>
                  <label
                    style={{
                      fontSize: "10px",
                      color: "#8A96A3",
                      display: "block",
                    }}
                  >
                    Fix Type
                  </label>
                  <select
                    value={newTicket.fix_type}
                    onChange={(e) =>
                      setNewTicket({ ...newTicket, fix_type: e.target.value })
                    }
                    style={{
                      width: "100%",
                      padding: "7px",
                      borderRadius: "8px",
                      backgroundColor: "#181D24",
                      border: "1px solid rgba(255,255,255,0.1)",
                      color: "#FFFFFF",
                      fontSize: "12px",
                      boxSizing: "border-box",
                    }}
                  >
                    <option value="CHAIN">Chain Replacement</option>
                    <option value="BRAKES">Brake Adjustment/Pad</option>
                    <option value="BATTERY_SWAP">Battery Swapped</option>
                    <option value="TIRE_FLAT">Tire Puncture Repair</option>
                    <option value="SOS_CLEARED">SOS Reset & Testing</option>
                  </select>
                </div>
                <div>
                  <label
                    style={{
                      fontSize: "10px",
                      color: "#8A96A3",
                      display: "block",
                    }}
                  >
                    Parts Replaced
                  </label>
                  <input
                    type="text"
                    value={newTicket.parts_replaced}
                    onChange={(e) =>
                      setNewTicket({ ...newTicket, parts_replaced: e.target.value })
                    }
                    style={{
                      width: "100%",
                      padding: "7px",
                      borderRadius: "8px",
                      backgroundColor: "#181D24",
                      border: "1px solid rgba(255,255,255,0.1)",
                      color: "#FFFFFF",
                      fontSize: "12px",
                      boxSizing: "border-box",
                    }}
                  />
                </div>
                <button
                  type="submit"
                  style={{
                    marginTop: "10px",
                    padding: "10px",
                    borderRadius: "10px",
                    backgroundColor: "#D4FF00",
                    color: "#000000",
                    fontWeight: "bold",
                    fontSize: "12px",
                    border: "none",
                    cursor: "pointer",
                  }}
                >
                  Save & Pin Ground Truth
                </button>
              </form>
            </div>

            <div
              style={{
                flex: 1,
                backgroundColor: "#12161A",
                borderRadius: "18px",
                border: "1px solid rgba(255,255,255,0.06)",
                overflowY: "auto",
                padding: "18px",
              }}
            >
              <h3
                style={{
                  fontSize: "14px",
                  fontWeight: "bold",
                  margin: "0 0 14px 0",
                }}
              >
                Recent Field Work Orders
              </h3>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                {maintenanceTickets.map((t) => (
                  <div
                    key={t.id}
                    style={{
                      padding: "12px",
                      borderRadius: "12px",
                      backgroundColor: "#181D24",
                      border: "1px solid rgba(255,255,255,0.04)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <div>
                      <span
                        style={{
                          fontWeight: "bold",
                          color: "#FFFFFF",
                        }}
                      >
                        Bike #{t.bike_name}
                      </span>
                      <span
                        style={{
                          fontSize: "11px",
                          color: "#8A96A3",
                          display: "block",
                        }}
                      >
                        {t.fix_type} • {t.parts_replaced || "Tuned"}
                      </span>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <span
                        style={{
                          fontSize: "11px",
                          color: "#D4FF00",
                          fontWeight: "bold",
                        }}
                      >
                        Mechanic: {t.mechanic_name}
                      </span>
                      <span
                        style={{
                          fontSize: "10px",
                          color: "#8A96A3",
                          display: "block",
                        }}
                      >
                        {new Date(t.created_at).toLocaleTimeString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* MODALS & DRAWERS */}
      <RouteModal
        isOpen={showRouteModal}
        onClose={() => setShowRouteModal(false)}
        routeManifest={routeManifest}
        dispatchParams={dispatchParams}
        setDispatchParams={setDispatchParams}
        onRecalculate={handleGenerateRoute}
        loading={loading}
      />

      <DiscrepancyDrawer
        isOpen={showDiscrepancyDrawer}
        onClose={() => setShowDiscrepancyDrawer(false)}
        discrepancies={activeDiscrepancies}
        onSelectStation={(stId) => {
          const st = stations.find(
            (s) => (s.station_id || s.id) === stId
          );
          if (st) setSelectedStation(st);
        }}
        onResolveDiscrepancy={(bikeName, action) =>
          handleQuickStatusChange(null, bikeName, "FUNCTIONAL")
        }
      />

      <UnconfirmedRentableDrawer
        isOpen={showUnconfirmedDrawer}
        onClose={() => setShowUnconfirmedDrawer(false)}
        summary={rentableSummary}
        onSelectBike={(bikeId) => {
          const v = vehicles.find((x) => x.id === bikeId);
          if (v) setSelectedVehicle(v);
          setShowUnconfirmedDrawer(false);
        }}
      />

      <CollectsDrawer
        isOpen={showCollectsDrawer}
        onClose={() => setShowCollectsDrawer(false)}
        collects={collectVehicles}
        events={collectEvents}
        stations={stations}
        onSelectBike={(bikeId) => {
          const v = vehicles.find((x) => x.id === bikeId);
          if (v) setSelectedVehicle(v);
          setShowCollectsDrawer(false);
        }}
      />

      <LowBatteryDrawer
        isOpen={showLowBatteryDrawer}
        onClose={() => setShowLowBatteryDrawer(false)}
        bikes={lowBattVehicles}
        events={lowBatteryEvents}
        stations={stations}
        onSelectBike={(bikeId) => {
          const v = vehicles.find((x) => x.id === bikeId);
          if (v) setSelectedVehicle(v);
          setShowLowBatteryDrawer(false);
        }}
      />

      <AuditDrawer
        isOpen={showAuditDrawer}
        onClose={() => setShowAuditDrawer(false)}
        summary={auditSummary}
        onSelectBike={(bikeId) => {
          const v = vehicles.find((x) => x.id === bikeId);
          if (v) setSelectedVehicle(v);
          setShowAuditDrawer(false);
        }}
      />

      <FlagQueueDrawer
        isOpen={showFlagDrawer}
        onClose={() => setShowFlagDrawer(false)}
        queue={flagQueue}
        stations={stations}
        onSelectBike={(bikeId) => {
          const v = vehicles.find((x) => x.id === bikeId);
          if (v) setSelectedVehicle(v);
          setShowFlagDrawer(false);
        }}
      />

      <TripWatchDrawer
        isOpen={showTripWatchDrawer}
        onClose={() => setShowTripWatchDrawer(false)}
        tripWatch={tripWatch}
        onRegenerate={handleRegenerateTripWatch}
        onAnnotate={handleAnnotateTripRow}
        onSelectBike={(bikeId) => {
          const v = vehicles.find((x) => x.id === bikeId);
          if (v) setSelectedVehicle(v);
          setShowTripWatchDrawer(false);
        }}
      />

      <AssetTelemetryDrawer
        selectedBike={selectedVehicle}
        onClose={() => setSelectedVehicle(null)}
      />

      {/* STATION DRAWER */}
      {selectedStation && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            display: "flex",
            justifyContent: "flex-end",
            backgroundColor: "rgba(0,0,0,0.75)",
            backdropFilter: "blur(6px)",
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "480px",
              backgroundColor: "#12161A",
              borderLeft: "1px solid rgba(255,255,255,0.1)",
              padding: "24px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              overflowY: "auto",
            }}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "16px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  borderBottom: "1px solid rgba(255,255,255,0.1)",
                  paddingBottom: "14px",
                }}
              >
                <div>
                  <span
                    style={{
                      fontSize: "10px",
                      fontWeight: "bold",
                      color: "#D4FF00",
                      textTransform: "uppercase",
                    }}
                  >
                    Station Telemetry & Operations
                  </span>
                  <h3
                    style={{
                      fontSize: "17px",
                      fontWeight: "bold",
                      color: "#FFFFFF",
                      margin: "3px 0 0 0",
                    }}
                  >
                    {selectedStation.name}
                  </h3>
                  <p
                    style={{
                      fontSize: "11px",
                      color: "#8A96A3",
                      margin: "3px 0 0 0",
                    }}
                  >
                    {selectedStation.address || "New York, NY"}
                  </p>
                </div>
                <button
                  onClick={() => setSelectedStation(null)}
                  style={{
                    background: "#181D24",
                    border: "1px solid rgba(255,255,255,0.1)",
                    color: "#FFFFFF",
                    borderRadius: "8px",
                    padding: "5px 9px",
                    cursor: "pointer",
                  }}
                >
                  ✕
                </button>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: "10px",
                }}
              >
                <div
                  style={{
                    padding: "12px",
                    borderRadius: "12px",
                    backgroundColor: "#181D24",
                    border: "1px solid rgba(255,255,255,0.05)",
                  }}
                >
                  <span
                    style={{
                      fontSize: "9px",
                      fontWeight: "bold",
                      color: "#8A96A3",
                      textTransform: "uppercase",
                    }}
                  >
                    Rentable Units
                  </span>
                  <p
                    style={{
                      fontSize: "20px",
                      fontWeight: "900",
                      color: "#00FF66",
                      margin: "2px 0 0 0",
                    }}
                  >
                    {selectedStation.business_snapshot
                      ?.effective_rentable_count ??
                      selectedStation.ports?.filter((p) => p.is_rentable)
                        .length ??
                      0}
                    <span
                      style={{
                        fontSize: "12px",
                        color: "#8A96A3",
                        marginLeft: "4px",
                      }}
                    >
                      / {selectedStation.total_docks ||
                        selectedStation.ports?.length ||
                        21}
                    </span>
                  </p>
                </div>

                <div
                  style={{
                    padding: "12px",
                    borderRadius: "12px",
                    backgroundColor: "#181D24",
                    border: "1px solid rgba(255,255,255,0.05)",
                  }}
                >
                  <span
                    style={{
                      fontSize: "9px",
                      fontWeight: "bold",
                      color: "#8A96A3",
                      textTransform: "uppercase",
                    }}
                  >
                    Occupied Docks
                  </span>
                  <p
                    style={{
                      fontSize: "20px",
                      fontWeight: "900",
                      color: "#D4FF00",
                      margin: "2px 0 0 0",
                    }}
                  >
                    {selectedStation.ports?.filter(
                      (p) => p.state === "OCCUPIED"
                    ).length ||
                      selectedStation.hardware_snapshot
                        ?.occupied_ports_count ||
                      0}
                    <span
                      style={{
                        fontSize: "12px",
                        color: "#8A96A3",
                        marginLeft: "4px",
                      }}
                    >
                      Occupied
                    </span>
                  </p>
                </div>
              </div>

              <div
                style={{
                  display: "flex",
                  backgroundColor: "#181D24",
                  padding: "3px",
                  borderRadius: "10px",
                  border: "1px solid rgba(255,255,255,0.06)",
                  gap: "4px",
                }}
              >
                <button
                  onClick={() => setStationDrawerTab("ports")}
                  style={{
                    flex: 1,
                    padding: "6px",
                    borderRadius: "8px",
                    fontSize: "11px",
                    fontWeight: "bold",
                    border: "none",
                    cursor: "pointer",
                    backgroundColor:
                      stationDrawerTab === "ports" ? "#D4FF00" : "transparent",
                    color: stationDrawerTab === "ports" ? "#000" : "#8A96A3",
                  }}
                >
                  ⚡ Ports ({(selectedStation.ports || []).length})
                </button>
                <button
                  onClick={() => setStationDrawerTab("logs")}
                  style={{
                    flex: 1,
                    padding: "6px",
                    borderRadius: "8px",
                    fontSize: "11px",
                    fontWeight: "bold",
                    border: "none",
                    cursor: "pointer",
                    backgroundColor:
                      stationDrawerTab === "logs" ? "#D4FF00" : "transparent",
                    color: stationDrawerTab === "logs" ? "#000" : "#8A96A3",
                  }}
                >
                  📜 Activity Stream
                </button>
              </div>

              {stationDrawerTab === "ports" && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                  }}
                >
                  {(selectedStation.ports ||
                    selectedStation.hardware_snapshot?.ports ||
                    []).map((p) => {
                    const isOcc = p.state === "OCCUPIED";
                    const isRent = p.is_rentable;
                    const hasTelemetry = p.is_charging !== null && p.is_charging !== undefined;
                    const bikeBatt = p.bike_battery ?? p.port_battery_pct ?? 0;

                    let unrentableReason = null;
                    if (isOcc && !isRent) {
                      if (bikeBatt !== null && bikeBatt < 20) {
                        unrentableReason = `Dead Battery (${bikeBatt}%)`;
                      } else if (
                        p.bike_state &&
                        p.bike_state !== "FUNCTIONAL"
                      ) {
                        unrentableReason = `Tagged: ${p.bike_state}`;
                      } else {
                        unrentableReason = "Hardware Check Required";
                      }
                    }

                    return (
                      <div
                        key={p.id}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          padding: "10px 14px",
                          borderRadius: "10px",
                          backgroundColor: "#181D24",
                          border: isRent
                            ? "1px solid rgba(0,255,102,0.2)"
                            : isOcc
                            ? "1px solid rgba(239,71,111,0.2)"
                            : "1px solid rgba(255,255,255,0.04)",
                        }}
                      >
                        <div>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "8px",
                            }}
                          >
                            <span
                              style={{
                                fontFamily: "monospace",
                                fontSize: "12px",
                                fontWeight: "bold",
                                color: "#FFFFFF",
                              }}
                            >
                              {p.id}
                            </span>
                            <span
                              style={{
                                padding: "1px 6px",
                                borderRadius: "4px",
                                fontSize: "9px",
                                fontWeight: "bold",
                                backgroundColor: isOcc
                                  ? "rgba(212,255,0,0.15)"
                                  : "rgba(255,255,255,0.05)",
                                color: isOcc ? "#D4FF00" : "#8A96A3",
                              }}
                            >
                              {p.state}
                            </span>
                          </div>
                          {p.bike_name && (
                            <span
                              style={{
                                display: "block",
                                fontSize: "11px",
                                color: isRent ? "#00FF66" : "#EF476F",
                                marginTop: "3px",
                                fontWeight: "bold",
                              }}
                            >
                              Bike {p.bike_name} ({bikeBatt}%) •{" "}
                              {isRent
                                ? "✔ Rentable"
                                : `✖ ${unrentableReason || "Unrentable"}`}
                            </span>
                          )}
                          {isOcc && !p.bike_name && (
                            <span style={{ display: "block", fontSize: "10px", color: "#64748B", marginTop: "3px" }}>
                              Occupied — bike unknown to legacy telemetry
                            </span>
                          )}
                          {hasTelemetry && (
                            <span style={{ display: "block", fontSize: "10px", marginTop: "3px", fontWeight: "bold", color: p.is_charging ? "#00FF66" : "#8A96A3" }}>
                              {p.is_charging ? "⚡ Charging" : "Not charging"}
                              {p.iot_battery_pct != null ? ` · dock iot ${p.iot_battery_pct}%` : ""}
                            </span>
                          )}
                          {p.bike_state && (
                            <span style={{ display: "block", fontSize: "10px", marginTop: "2px", color: "#8A96A3" }}>
                              Service State • <strong style={{ color: "#CBD5E1" }}>{p.bike_state}</strong>
                            </span>
                          )}
                        </div>

                        <span
                          style={{
                            padding: "3px 8px",
                            borderRadius: "999px",
                            fontSize: "9px",
                            fontWeight: "bold",
                            backgroundColor: isRent
                              ? "rgba(0,255,102,0.15)"
                              : isOcc
                              ? "rgba(239,71,111,0.15)"
                              : "rgba(255,255,255,0.05)",
                            color: isRent
                              ? "#00FF66"
                              : isOcc
                              ? "#EF476F"
                              : "#8A96A3",
                          }}
                        >
                          {isRent
                            ? "Rentable"
                            : isOcc
                            ? "Broken/Dead"
                            : "Vacant"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {stationDrawerTab === "logs" && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  {loadingStationLogs ? (
                    <div
                      style={{
                        textAlign: "center",
                        padding: "30px",
                        color: "#8A96A3",
                        fontSize: "12px",
                      }}
                    >
                      Loading operational stream...
                    </div>
                  ) : stationLogs.length === 0 ? (
                    <div
                      style={{
                        textAlign: "center",
                        padding: "30px",
                        color: "#8A96A3",
                        fontSize: "12px",
                      }}
                    >
                      No recent audit logs for this station.
                    </div>
                  ) : (
                    stationLogs.map((log) => (
                      <div
                        key={log.id}
                        style={{
                          padding: "10px 14px",
                          borderRadius: "10px",
                          backgroundColor: "#181D24",
                          border: "1px solid rgba(255,255,255,0.05)",
                          display: "flex",
                          flexDirection: "column",
                          gap: "4px",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                          }}
                        >
                          <span
                            style={{
                              fontSize: "11px",
                              fontWeight: "bold",
                              color: log.badge_color || "#D4FF00",
                            }}
                          >
                            {log.title}
                          </span>
                          <span
                            style={{
                              fontSize: "10px",
                              color: "#64748B",
                              fontFamily: "monospace",
                            }}
                          >
                            {new Date(log.timestamp).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>
                        <p
                          style={{
                            fontSize: "11px",
                            color: "#E2E8F0",
                            margin: 0,
                            lineHeight: "1.4",
                          }}
                        >
                          {log.details}
                        </p>
                        <span
                          style={{
                            fontSize: "9px",
                            color: "#8A96A3",
                          }}
                        >
                          Source: {log.actor} ({log.actor_type})
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            <button
              onClick={() => setSelectedStation(null)}
              style={{
                width: "100%",
                marginTop: "16px",
                padding: "12px",
                borderRadius: "12px",
                backgroundColor: "#D4FF00",
                color: "#000000",
                fontWeight: "bold",
                fontSize: "12px",
                border: "none",
                cursor: "pointer",
              }}
            >
              Close Station Drawer
            </button>
          </div>
        </div>
      )}
    </div>
  );
}