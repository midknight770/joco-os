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
import UserDrawer from "./components/UserDrawer.jsx";
import OpsIntel from "./components/OpsIntel.jsx";
import StatusRail from "./components/StatusRail.jsx";
import { formatWhen } from "./utils/geo.js";

const API_BASE = "/api/v1";

const adminDockFilterBtn = (active) => ({
  padding: "5px 10px",
  borderRadius: "8px",
  border: `1px solid ${active ? "#d14d41" : "rgba(206, 205, 195,0.1)"}`,
  backgroundColor: active ? "rgba(209, 77, 65,0.15)" : "transparent",
  color: active ? "#d14d41" : "#9b9587",
  fontSize: "11px",
  fontWeight: 700,
  cursor: "pointer",
});

const fmtDur = (mins) => {
  if (mins == null) return "—";
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return `${h}h ${m}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
};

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
  const [rentalsFeed, setRentalsFeed] = useState(null);
  const [rentalStatusFilter, setRentalStatusFilter] = useState("all");
  const [adminDockFilter, setAdminDockFilter] = useState("all");
  const misplacedOnlyCount = useMemo(
    () => misplacedBikes.filter((m) => m.misplaced).length,
    [misplacedBikes]
  );
  const visibleRentalItems = useMemo(() => {
    const items = rentalsFeed?.items || [];
    if (rentalStatusFilter === "all") return items;
    return items.filter((r) => r.status === rentalStatusFilter.toUpperCase());
  }, [rentalsFeed, rentalStatusFilter]);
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

  const [usersFeed, setUsersFeed] = useState(null);
  const [selectedUser, setSelectedUser] = useState(null);
  const [railOpen, setRailOpen] = useState(true);
  const [userSearch, setUserSearch] = useState("");
  const [userStatusFilter, setUserStatusFilter] = useState("all");
  const [userLimit, setUserLimit] = useState(50);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      const params = new URLSearchParams();
      if (userSearch.trim()) params.set("search", userSearch.trim());
      if (userStatusFilter !== "all") params.set("status_filter", userStatusFilter);
      params.set("limit", String(userLimit));
      fetch(`${API_BASE}/users?` + params.toString())
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!cancelled && d) setUsersFeed(d);
        })
        .catch(() => {});
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [userSearch, userStatusFilter, userLimit]);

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
      getJson(`${API_BASE}/rentals/feed?limit=50`).then((d) => {
        if (d) setRentalsFeed(d);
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
        backgroundColor: "#100f0f",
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
            background: "rgba(28, 27, 26,0.95)",
            border: "1px solid #334155",
            color: "#cecdc3",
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
          height: "56px",
          borderBottom: "1px solid var(--jo-border)",
          backgroundColor: "var(--jo-bg)",
          padding: "0 20px",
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
              backgroundColor: "rgba(237, 180, 73,0.1)",
              border: "1px solid rgba(237, 180, 73,0.3)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#edb449",
              fontWeight: 700,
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
                  fontWeight: 650,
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
                  fontWeight: 700,
                  borderRadius: "6px",
                  backgroundColor: "rgba(237, 180, 73,0.12)",
                  border: "1px solid rgba(237, 180, 73,0.28)",
                  color: "#edb449",
                  textTransform: "uppercase",
                  letterSpacing: "0.08em",
                }}
              >
                Live Radar
              </span>
            </div>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            backgroundColor: "#282726",
            padding: "3px",
            borderRadius: "12px",
            border: "1px solid rgba(206, 205, 195,0.06)",
            gap: "4px",
          }}
        >
          <button
            onClick={() => setActiveTab("map")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: 600,
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "map" ? "#edb449" : "transparent",
              color: activeTab === "map" ? "#000000" : "#9b9587",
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
              fontWeight: 600,
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "stations" ? "#edb449" : "transparent",
              color: activeTab === "stations" ? "#000000" : "#9b9587",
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
              fontWeight: 600,
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "fleet" ? "#edb449" : "transparent",
              color: activeTab === "fleet" ? "#000000" : "#9b9587",
            }}
          >
            🚲 Fleet ({vehicles.length})
          </button>
          <button
            onClick={() => setActiveTab("rentals")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: 600,
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "rentals" ? "#edb449" : "transparent",
              color: activeTab === "rentals" ? "#000000" : "#9b9587",
            }}
          >
            🔄 Rentals ({rentalsFeed?.active_count ?? 0} live)
          </button>
          <button
            onClick={() => setActiveTab("misplaced")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: 600,
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "misplaced" ? "#edb449" : "transparent",
              color: activeTab === "misplaced" ? "#000000" : "#9b9587",
            }}
          >
            📍 Admin Dock ({misplacedBikes.length})
          </button>
          <button
            onClick={() => setActiveTab("users")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: 600,
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "users" ? "#edb449" : "transparent",
              color: activeTab === "users" ? "#000000" : "#9b9587",
            }}
          >
            👥 Users ({usersFeed?.synced_total ?? 0})
          </button>
          <button
            onClick={() => setActiveTab("intel")}
            style={{
              padding: "7px 12px",
              borderRadius: "9px",
              fontSize: "11px",
              fontWeight: 600,
              cursor: "pointer",
              border: "none",
              backgroundColor: activeTab === "intel" ? "#edb449" : "transparent",
              color: activeTab === "intel" ? "#000000" : "#9b9587",
            }}
          >
            🧠 Ops Intel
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
                  ? "rgba(218, 112, 44, 0.2)"
                  : "rgba(206, 205, 195,0.05)",
              border:
                activeDiscrepancies.length > 0
                  ? "1px solid #da702c"
                  : "1px solid rgba(206, 205, 195,0.1)",
              color: activeDiscrepancies.length > 0 ? "#da702c" : "#9b9587",
              fontSize: "11px",
              fontWeight: 600,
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
              backgroundColor: "rgba(237, 180, 73,0.15)",
              border: "1px solid #edb449",
              color: "#edb449",
              cursor: "pointer",
              fontSize: "11px",
              fontWeight: 600,
            }}
          >
            🚀 Dispatch Optimizer (30 Lifts)
          </button>

          <button
            onClick={fetchData}
            style={{
              padding: "7px 12px",
              borderRadius: "10px",
              backgroundColor: "#282726",
              border: "1px solid rgba(206, 205, 195,0.1)",
              color: "#FFFFFF",
              cursor: "pointer",
              fontSize: "11px",
              fontWeight: 600,
            }}
          >
            🔄 Refresh
          </button>
          <button
            onClick={() => setRailOpen((o) => !o)}
            title="Toggle telemetry panel"
            style={{
              padding: "7px 12px",
              borderRadius: "10px",
              backgroundColor: railOpen ? "rgba(237, 180, 73,0.12)" : "#282726",
              border: railOpen ? "1px solid #edb449" : "1px solid rgba(206, 205, 195,0.1)",
              color: railOpen ? "#edb449" : "#FFFFFF",
              cursor: "pointer",
              fontSize: "11px",
              fontWeight: 600,
            }}
          >
            📊 Panel
          </button>
        </div>
      </header>

      {/* KPI STRIP */}
      <section
        style={{
          flexShrink: 0,
          backgroundColor: "var(--jo-bg)",
          borderBottom: "1px solid var(--jo-border)",
          padding: "10px 20px",
          display: "grid",
          gridTemplateColumns: "repeat(8, 1fr)",
          gap: "10px",
        }}
      >
        {[
          {
            label: "Rentable Units",
            value: (rentableSummary?.rentable ?? totalRentable) + " Units",
            sub: rentableSummary?.not_confirmed > 0 ? rentableSummary.not_confirmed + " not confirmed →" : null,
            subColor: "var(--jo-warning)",
            onClick: rentableSummary?.not_confirmed > 0 ? () => setShowUnconfirmedDrawer(true) : null,
            badge: "Rentable",
            badgeColor: "var(--jo-success-bright)",
          },
          {
            label: "Hardware Docks",
            value: totalOccupied + " / " + totalDocks,
            sub: Math.round((totalOccupied / (totalDocks || 1)) * 100) + "% occupied",
            onClick: null,
            badge: null,
          },
          {
            label: "Dead Batteries <20%",
            value: lowBattCount + " Units",
            sub: "overview & locations →",
            subColor: "var(--jo-warning)",
            onClick: () => setShowLowBatteryDrawer(true),
            badge: "Collect",
            badgeColor: "var(--jo-danger-bright)",
          },
          {
            label: "Collects",
            value: collectVehicles.length + " Units",
            sub: "stolen / lost triage →",
            subColor: "var(--jo-warning)",
            onClick: () => setShowCollectsDrawer(true),
            badge: "Retrieve",
            badgeColor: "var(--jo-danger-bright)",
          },
          {
            label: "Flagged by Support",
            value: (flagQueue?.summary?.total ?? flaggedVehicles.length) + " Units",
            sub: (flagQueue?.summary?.collect ?? 0) + " collect · " + (flagQueue?.summary?.inspect ?? 0) + " inspect · " + (flagQueue?.summary?.admin_dock ?? 0) + " dock →",
            subColor: "var(--jo-warning)",
            onClick: () => setShowFlagDrawer(true),
            badge: flagQueue?.summary?.fresh ? flagQueue.summary.fresh + " new" : "Queue",
            badgeColor: flagQueue?.summary?.fresh ? "var(--jo-magenta)" : null,
          },
          {
            label: "6H Trip Report",
            value: (tripWatch?.report?.needs_recovery ?? "—") + " Recover",
            sub: (tripWatch?.report?.total_trips ?? "—") + " trips over 6h →",
            subColor: "var(--jo-info-bright)",
            onClick: () => setShowTripWatchDrawer(true),
            badge: "Watch",
            badgeColor: "var(--jo-info-bright)",
          },
          {
            label: "Mechanic Pins",
            value: pinnedCount + " Units",
            sub: functionalCount + " functional",
            onClick: null,
            badge: "Shielded",
            badgeColor: "var(--jo-success-bright)",
          },
          {
            label: "Data Integrity",
            value: auditSummary?.has_run ? auditSummary.match_pct + "%" : "—",
            sub: auditSummary?.has_run ? auditSummary.drift + " drift · " + auditSummary.stale + " stale →" : "run audit →",
            subColor: "var(--jo-warning)",
            onClick: () => setShowAuditDrawer(true),
            badge: "Verified",
            badgeColor: "var(--jo-success-bright)",
          },
        ].map((t) => (
          <button
            key={t.label}
            onClick={t.onClick || undefined}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "3px",
              alignItems: "flex-start",
              textAlign: "left",
              padding: "9px 12px",
              borderRadius: "10px",
              background: "var(--jo-surface)",
              border: "1px solid var(--jo-border)",
              cursor: t.onClick ? "pointer" : "default",
              font: "inherit",
              color: "inherit",
              minWidth: 0,
            }}
          >
            <span className="jo-label">{t.label}</span>
            <span className="jo-value" style={{ fontSize: "16px" }}>{t.value}</span>
            {t.sub && (
              <span style={{ fontSize: "9px", color: t.subColor || "var(--jo-faint)" }}>{t.sub}</span>
            )}
            {t.badge && (
              <span
                className="jo-badge"
                style={{
                  marginTop: "2px",
                  color: t.badgeColor || "var(--jo-muted)",
                  background: "var(--jo-surface-2)",
                }}
              >
                {t.badge}
              </span>
            )}
          </button>
        ))}
      </section>

      {/* MAIN WORKSPACE */}
      <main
        style={{
          flex: 1,
          display: "flex",
          overflow: "hidden",
          position: "relative",
        }}
      >
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            position: "relative",
            minWidth: 0,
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
                backgroundColor: "#1c1b1a",
                padding: "10px 16px",
                borderRadius: "10px",
                border: "1px solid rgba(206, 205, 195,0.06)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span style={{ fontSize: "10px", color: "#9b9587", fontWeight: 600, textTransform: "uppercase" }}>
                  City
                </span>
                <select
                  value={branchFilter}
                  onChange={(e) => setBranchFilter(Number(e.target.value))}
                  style={{
                    backgroundColor: "#282726",
                    color: "#FFFFFF",
                    border: "1px solid rgba(206, 205, 195,0.1)",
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
              <span style={{ fontSize: "11px", color: "#9b9587" }}>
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
                      borderRadius: "12px",
                      background:
                        "linear-gradient(180deg, #282726 0%, #1c1b1a 100%)",
                      padding: "18px",
                      border: "1px solid rgba(206, 205, 195,0.06)",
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
                            fontWeight: 600,
                            color: "#9b9587",
                          }}
                        >
                          ID: #{s.station_id || s.id}
                        </span>
                        <h3
                          style={{
                            fontSize: "14px",
                            fontWeight: 600,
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
                              fontWeight: 600,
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
                            fontWeight: 600,
                            borderRadius: "999px",
                            backgroundColor: "rgba(58, 169, 159,0.1)",
                            color: "#3aa99f",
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
                            color: "#9b9587",
                            display: "block",
                          }}
                        >
                          Rentable Units
                        </span>
                        <span
                          style={{
                            fontSize: "28px",
                            fontWeight: 700,
                            color: "#FFFFFF",
                          }}
                        >
                          {rentableCount}
                        </span>
                        <span
                          style={{
                            fontSize: "11px",
                            color: "#9b9587",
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
                            stroke="#343331"
                            fill="none"
                            d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                          />
                          <path
                            strokeDasharray={`${occPct}, 100`}
                            strokeWidth="3.5"
                            strokeLinecap="round"
                            stroke="#edb449"
                            fill="none"
                            d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                          />
                        </svg>
                        <span
                          style={{
                            position: "absolute",
                            fontSize: "10px",
                            fontWeight: 700,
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
                        borderTop: "1px solid rgba(206, 205, 195,0.06)",
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: "11px",
                        color: "#9b9587",
                      }}
                    >
                      <span>Occupied: {occPorts} Docks</span>
                      <span style={{ color: "#edb449", fontWeight: 600 }}>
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
                backgroundColor: "#1c1b1a",
                padding: "12px 18px",
                borderRadius: "12px",
                border: "1px solid rgba(206, 205, 195,0.06)",
              }}
            >
              <input
                type="text"
                placeholder="🔍 Search Bike Code, ID (#1024), Station..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: "300px",
                  backgroundColor: "#282726",
                  border: "1px solid rgba(206, 205, 195,0.1)",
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
                      fontWeight: 600,
                      cursor: "pointer",
                      border:
                        statusFilter === chip.id
                          ? "1px solid #edb449"
                          : "1px solid rgba(206, 205, 195,0.08)",
                      backgroundColor:
                        statusFilter === chip.id
                          ? "rgba(237, 180, 73,0.1)"
                          : "#282726",
                      color: statusFilter === chip.id ? "#edb449" : "#9b9587",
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
                backgroundColor: "#1c1b1a",
                borderRadius: "12px",
                border: "1px solid rgba(206, 205, 195,0.06)",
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
                      backgroundColor: "#282726",
                      color: "#9b9587",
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
                          ? "#d14d41"
                          : batt < 50
                          ? "#FFD166"
                          : "#879a39";

                      return (
                        <tr
                          key={v.id}
                          onClick={() => setSelectedVehicle(v)}
                          style={{
                            borderTop: "1px solid rgba(206, 205, 195,0.04)",
                            cursor: "pointer",
                          }}
                        >
                          <td
                            style={{
                              padding: "12px 16px",
                              fontWeight: 600,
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
                                color: "#6f6e69",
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
                                  fontWeight: 600,
                                  backgroundColor:
                                    v.service_state_code === "FUNCTIONAL"
                                      ? "rgba(135, 154, 57,0.15)"
                                      : "rgba(209, 77, 65,0.15)",
                                  color:
                                    v.service_state_code === "FUNCTIONAL"
                                      ? "#879a39"
                                      : "#d14d41",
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
                                    fontWeight: 600,
                                    backgroundColor: "rgba(67, 133, 190,0.2)",
                                    color: "#4385be",
                                    border: "1px solid #4385be",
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
                              color: "#9b9587",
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
                                fontWeight: 600,
                                backgroundColor:
                                  v.is_available === true
                                    ? "rgba(135, 154, 57,0.15)"
                                    : "rgba(209, 77, 65,0.15)",
                                color:
                                  v.is_available === true ? "#879a39" : "#d14d41",
                              }}
                            >
                              {v.is_available === true ? "● Available" : "● Unavailable"}
                            </span>
                          </td>

                          <td
                            style={{
                              padding: "12px 16px",
                              color: "#9b9587",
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
                                  backgroundColor: "#282726",
                                  border: "1px solid rgba(206, 205, 195,0.08)",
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
                                  fontWeight: 600,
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
                                backgroundColor: "#282726",
                                border: "1px solid rgba(206, 205, 195,0.1)",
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

        {activeTab === "intel" && (
          <OpsIntel
            onSelectBike={(bikeId) => {
              const v = vehicles.find((x) => x.id === bikeId);
              if (v) setSelectedVehicle(v);
            }}
          />
        )}

        {activeTab === "rentals" && (
          <div
            style={{
              flex: 1,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
              padding: "18px 24px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <h2
                style={{
                  fontSize: "16px",
                  fontWeight: 600,
                  margin: 0,
                  color: "#4385be",
                }}
              >
                🔄 Active Rentals ({rentalsFeed?.active_count ?? 0} live)
              </h2>
              <select
                value={rentalStatusFilter}
                onChange={(e) => setRentalStatusFilter(e.target.value)}
                style={{
                  backgroundColor: "#282726",
                  color: "#cecdc3",
                  border: "1px solid rgba(206, 205, 195,0.1)",
                  borderRadius: "8px",
                  padding: "5px 8px",
                  fontSize: "11px",
                  outline: "none",
                  cursor: "pointer",
                }}
              >
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="completed">Completed</option>
              </select>
              <span style={{ fontSize: "11px", color: "#9b9587" }}>
                latest {visibleRentalItems.length} rentals · live (SSE + 20s poll)
              </span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "84px 84px 1.1fr 1.5fr 1fr 1fr 80px",
                gap: "8px",
                padding: "0 12px",
                fontSize: "9px",
                color: "#6f6e69",
                fontWeight: 600,
                textTransform: "uppercase",
              }}
            >
              <span>ID</span>
              <span>Status</span>
              <span>Vehicle</span>
              <span>Customer</span>
              <span>Started</span>
              <span>Ended</span>
              <span>Duration</span>
            </div>

            {visibleRentalItems.length === 0 ? (
              <div style={{ textAlign: "center", padding: "40px", color: "#9b9587", fontSize: "12px" }}>
                No rentals in this view.
              </div>
            ) : (
              visibleRentalItems.map((r) => {
                const isActive = r.status === "ACTIVE";
                return (
                  <div
                    key={r.id}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "84px 84px 1.1fr 1.5fr 1fr 1fr 80px",
                      gap: "8px",
                      alignItems: "center",
                      backgroundColor: "#1c1b1a",
                      padding: "10px 12px",
                      borderRadius: "12px",
                      border: isActive
                        ? "1px solid rgba(135, 154, 57,0.2)"
                        : "1px solid rgba(206, 205, 195,0.06)",
                    }}
                  >
                    <span style={{ fontFamily: "var(--jo-font-mono)", fontSize: "11px", color: "#9b9587" }}>
                      #{r.id}
                    </span>
                    <span
                      style={{
                        padding: "2px 8px",
                        borderRadius: "999px",
                        fontSize: "9px",
                        fontWeight: 600,
                        justifySelf: "start",
                        backgroundColor: isActive
                          ? "rgba(135, 154, 57,0.12)"
                          : "rgba(206, 205, 195,0.06)",
                        color: isActive ? "#879a39" : "#9b9587",
                      }}
                    >
                      {isActive ? "Active" : (r.status || "—").charAt(0) + (r.status || "—").slice(1).toLowerCase()}
                    </span>
                    <span
                      onClick={() => {
                        const v = vehicles.find((x) => x.id === r.bike_id);
                        if (v) setSelectedVehicle(v);
                      }}
                      style={{
                        fontSize: "12px",
                        fontWeight: 700,
                        color: "#FFFFFF",
                        cursor: r.bike_name ? "pointer" : "default",
                      }}
                    >
                      {r.bike_name || "—"}{" "}
                      <span style={{ color: "#6f6e69", fontWeight: 600, fontSize: "10px" }}>
                        #{r.bike_id}
                      </span>
                    </span>
                    <span style={{ fontSize: "11px", color: "#cecdc3" }}>
                      {r.customer_name || "—"}{" "}
                      <span style={{ color: "#6f6e69", fontSize: "10px" }}>#{r.customer_id}</span>
                      {r.customer_email && (
                        <div style={{ fontSize: "9px", color: "#6f6e69" }}>{r.customer_email}</div>
                      )}
                    </span>
                    <span style={{ fontSize: "10px", color: "#9b9587" }}>
                      {formatWhen(r.started_at)}
                    </span>
                    <span style={{ fontSize: "10px", color: "#9b9587" }}>
                      {r.ended_at ? formatWhen(r.ended_at) : "—"}
                    </span>
                    <span
                      style={{
                        fontSize: "11px",
                        fontWeight: 700,
                        color: isActive ? "#879a39" : "#cecdc3",
                      }}
                    >
                      {fmtDur(r.duration_minutes_live)}
                    </span>
                  </div>
                );
              })
            )}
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
            <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <h2
                style={{
                  fontSize: "16px",
                  fontWeight: 600,
                  margin: 0,
                  color: "#d14d41",
                }}
              >
                📍 Admin-Docked Bikes ({adminDockFilter === "all" ? misplacedBikes.length : misplacedOnlyCount})
              </h2>
              <div style={{ display: "flex", gap: "4px", backgroundColor: "#1c1b1a", borderRadius: "10px", padding: "3px" }}>
                <button
                  onClick={() => setAdminDockFilter("all")}
                  style={adminDockFilterBtn(adminDockFilter === "all")}
                >
                  All admin docked ({misplacedBikes.length})
                </button>
                <button
                  onClick={() => setAdminDockFilter("misplaced")}
                  style={adminDockFilterBtn(adminDockFilter === "misplaced")}
                >
                  No station ({misplacedOnlyCount})
                </button>
              </div>
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
                gap: "16px",
              }}
            >
              {(adminDockFilter === "all" ? misplacedBikes : misplacedBikes.filter((m) => m.misplaced)).map((m) => (
                <div
                  key={m.bike_name}
                  style={{
                    borderRadius: "12px",
                    backgroundColor: "#1c1b1a",
                    padding: "18px",
                    border: m.misplaced ? "1px solid rgba(209, 77, 65,0.35)" : "1px solid rgba(206, 205, 195,0.08)",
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
                        fontWeight: 700,
                        color: "#FFFFFF",
                      }}
                    >
                      {m.bike_name}
                    </span>
                    <div style={{ display: "flex", gap: "5px" }}>
                      {m.misplaced && (
                        <span
                          style={{
                            padding: "2px 8px",
                            fontSize: "9px",
                            fontWeight: 600,
                            borderRadius: "999px",
                            backgroundColor: "rgba(209, 77, 65,0.15)",
                            color: "#d14d41",
                          }}
                        >
                          No station
                        </span>
                      )}
                      <span
                        style={{
                          padding: "2px 8px",
                          fontSize: "9px",
                          fontWeight: 600,
                          borderRadius: "999px",
                          backgroundColor: "rgba(218, 112, 44,0.1)",
                          color: "#da702c",
                        }}
                      >
                        {m.legacy_dock_status || m.classification}
                      </span>
                    </div>
                  </div>
                  <div style={{ fontSize: "12px", color: "#9b9587" }}>
                    <span>Address: </span>
                    <strong style={{ color: "#FFFFFF" }}>
                      {m.address || "—"}
                    </strong>
                  </div>
                  <div style={{ display: "flex", gap: "16px", fontSize: "12px", color: "#9b9587", flexWrap: "wrap" }}>
                    <span>
                      Battery:{" "}
                      <strong style={{ color: (m.battery_pct || 0) < 20 ? "#d14d41" : "#879a39" }}>
                        {m.battery_pct}%
                      </strong>
                    </span>
                    <span>
                      State:{" "}
                      <strong style={{ color: "#cecdc3" }}>{m.service_state_code || "—"}</strong>
                    </span>
                    <span>
                      {m.lock_state === "UNLOCKED" ? "🔓 Unlocked" : "🔒 Locked"}
                    </span>
                    <span>
                      {m.is_online === false ? "Offline" : "Online"}
                      {m.last_online
                        ? ` · ${new Date(m.last_online).toLocaleString()}`
                        : ""}
                    </span>
                    {m.odometer_km != null && (
                      <span>
                        Odometer:{" "}
                        <strong style={{ color: "#cecdc3" }}>{Math.round(m.odometer_km)} km</strong>
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: "12px", color: "#9b9587" }}>
                    <span>Nearest Station: </span>
                    <strong style={{ color: "#FFFFFF" }}>
                      {m.station_id ? `Station #${m.station_id}` : (m.nearest_station_name || "Unknown")}
                    </strong>
                    <span> · </span>
                    <strong style={{ color: "#edb449" }}>
                      {Math.round(m.distance_to_station_meters || 0)} m
                    </strong>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === "users" && (
          <div
            style={{
              flex: 1,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
              padding: "18px 24px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <h2 style={{ fontSize: "16px", fontWeight: 600, margin: 0, color: "#4385be" }}>
                👥 Users
              </h2>
              <span style={{ fontSize: "11px", color: "#9b9587" }}>
                {usersFeed
                  ? usersFeed.total.toLocaleString() + " matching · " + usersFeed.synced_total.toLocaleString() + " synced locally"
                  : "loading…"}
              </span>
              <input
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="🔎 Search name, email, phone or ID"
                style={{
                  flex: 1,
                  minWidth: "220px",
                  background: "#1c1b1a",
                  border: "1px solid rgba(206, 205, 195,0.1)",
                  borderRadius: "10px",
                  padding: "8px 12px",
                  color: "#FFFFFF",
                  fontSize: "12px",
                  outline: "none",
                }}
              />
              <select
                value={userStatusFilter}
                onChange={(e) => setUserStatusFilter(e.target.value)}
                style={{
                  backgroundColor: "#282726",
                  color: "#cecdc3",
                  border: "1px solid rgba(206, 205, 195,0.1)",
                  borderRadius: "8px",
                  padding: "6px 8px",
                  fontSize: "11px",
                  outline: "none",
                  cursor: "pointer",
                }}
              >
                <option value="all">All statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="SUSPENDED">Suspended</option>
              </select>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "70px 1fr 1.2fr 110px 110px 160px 80px 110px 110px",
                gap: "8px",
                padding: "0 12px",
                fontSize: "9px",
                color: "#6f6e69",
                fontWeight: 600,
                textTransform: "uppercase",
              }}
            >
              <span>ID</span>
              <span>Name</span>
              <span>Email</span>
              <span>Phone</span>
              <span>Status</span>
              <span>Verification</span>
              <span>Rentals</span>
              <span>Last rental</span>
              <span>Registered</span>
            </div>

            {!usersFeed || usersFeed.items.length === 0 ? (
              <div style={{ textAlign: "center", padding: "40px", color: "#9b9587", fontSize: "12px" }}>
                No users match this search yet. The directory is still backfilling from legacy.
              </div>
            ) : (
              usersFeed.items.map((u) => {
                const suspended = (u.account_status || "").toUpperCase() === "SUSPENDED";
                const docsOk = (u.identity_verification_status || "").toUpperCase() === "SUCCESS";
                const badge = (ok) => ({
                  padding: "1px 6px",
                  borderRadius: "4px",
                  fontSize: "9px",
                  fontWeight: 600,
                  backgroundColor: ok ? "rgba(135, 154, 57,0.12)" : "rgba(206, 205, 195,0.05)",
                  color: ok ? "#879a39" : "#6f6e69",
                });
                return (
                  <div
                    key={u.id}
                    onClick={() => setSelectedUser(u)}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "70px 1fr 1.2fr 110px 110px 160px 80px 110px 110px",
                      gap: "8px",
                      alignItems: "center",
                      backgroundColor: "#1c1b1a",
                      padding: "9px 12px",
                      borderRadius: "12px",
                      cursor: "pointer",
                      border: suspended
                        ? "1px solid rgba(209, 77, 65,0.25)"
                        : "1px solid rgba(206, 205, 195,0.06)",
                    }}
                  >
                    <span style={{ fontFamily: "var(--jo-font-mono)", fontSize: "11px", color: "#9b9587" }}>
                      #{u.id}
                    </span>
                    <span style={{ fontSize: "12px", fontWeight: 700, color: "#FFFFFF" }}>
                      {u.name || "—"}
                      {u.partner_name && (
                        <span style={{ marginLeft: "6px", fontSize: "9px", color: "#C084FC" }}>
                          {u.partner_name}
                        </span>
                      )}
                    </span>
                    <span style={{ fontSize: "11px", color: "#cecdc3", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {u.email || "—"}
                    </span>
                    <span style={{ fontSize: "11px", color: "#cecdc3" }}>{u.phone || "—"}</span>
                    <span style={{ fontSize: "11px" }}>
                      <span style={{ color: suspended ? "#d14d41" : "#879a39", fontWeight: 700 }}>
                        {suspended ? "● Suspended" : "● Active"}
                      </span>
                      {u.outstanding_debt > 0 && (
                        <div style={{ fontSize: "9px", color: "#da702c" }}>
                          debt ${u.outstanding_debt.toFixed(2)}
                        </div>
                      )}
                    </span>
                    <span style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                      <span style={badge(docsOk)}>Docs</span>
                      <span style={badge(u.identity_verified)}>ID</span>
                      <span style={badge(u.phone_verified)}>Phone</span>
                      <span style={badge(u.email_verified)}>Email</span>
                    </span>
                    <span style={{ fontSize: "12px", fontWeight: 700, color: "#cecdc3" }}>
                      {u.rentals_count || 0}
                    </span>
                    <span style={{ fontSize: "10px", color: "#9b9587" }}>
                      {u.last_rental_at ? formatWhen(u.last_rental_at) : "—"}
                    </span>
                    <span style={{ fontSize: "10px", color: "#9b9587" }}>
                      {u.registered_at ? formatWhen(u.registered_at) : "—"}
                      {u.last_login && (
                        <div style={{ fontSize: "9px", color: "#6f6e69" }}>
                          login {formatWhen(u.last_login)}
                        </div>
                      )}
                    </span>
                  </div>
                );
              })
            )}

            {usersFeed && usersFeed.total > usersFeed.items.length && (
              <button
                onClick={() => setUserLimit((n) => n + 50)}
                style={{
                  alignSelf: "center",
                  marginTop: "6px",
                  padding: "8px 18px",
                  borderRadius: "10px",
                  backgroundColor: "#282726",
                  border: "1px solid rgba(206, 205, 195,0.12)",
                  color: "#cecdc3",
                  fontSize: "11px",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                Load more ({usersFeed.items.length} of {usersFeed.total.toLocaleString()})
              </button>
            )}
          </div>
        )}
        </div>

        {railOpen && (
          <StatusRail
            vehicles={vehicles}
            stations={stations}
            flagQueue={flagQueue}
            tripWatch={tripWatch}
            rentableSummary={rentableSummary}
            auditSummary={auditSummary}
            rentalsFeed={rentalsFeed}
            onOpenDrawer={(which) => {
              if (which === 'alerts') setShowDiscrepancyDrawer(true);
              else if (which === 'flags') setShowFlagDrawer(true);
              else if (which === 'collects') setShowCollectsDrawer(true);
              else if (which === 'battery') setShowLowBatteryDrawer(true);
              else if (which === 'tripwatch') setShowTripWatchDrawer(true);
              else if (which === 'audit') setShowAuditDrawer(true);
            }}
          />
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

      <UserDrawer
        user={selectedUser}
        onClose={() => setSelectedUser(null)}
        onSelectBike={(bikeId) => {
          const v = vehicles.find((x) => x.id === bikeId);
          if (v) setSelectedVehicle(v);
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
              backgroundColor: "#1c1b1a",
              borderLeft: "1px solid rgba(206, 205, 195,0.1)",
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
                  borderBottom: "1px solid rgba(206, 205, 195,0.1)",
                  paddingBottom: "14px",
                }}
              >
                <div>
                  <span
                    style={{
                      fontSize: "10px",
                      fontWeight: 600,
                      color: "#edb449",
                      textTransform: "uppercase",
                    }}
                  >
                    Station Telemetry & Operations
                  </span>
                  <h3
                    style={{
                      fontSize: "17px",
                      fontWeight: 600,
                      color: "#FFFFFF",
                      margin: "3px 0 0 0",
                    }}
                  >
                    {selectedStation.name}
                  </h3>
                  <p
                    style={{
                      fontSize: "11px",
                      color: "#9b9587",
                      margin: "3px 0 0 0",
                    }}
                  >
                    {selectedStation.address || "New York, NY"}
                  </p>
                </div>
                <button
                  onClick={() => setSelectedStation(null)}
                  style={{
                    background: "#282726",
                    border: "1px solid rgba(206, 205, 195,0.1)",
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
                    backgroundColor: "#282726",
                    border: "1px solid rgba(206, 205, 195,0.05)",
                  }}
                >
                  <span
                    style={{
                      fontSize: "9px",
                      fontWeight: 600,
                      color: "#9b9587",
                      textTransform: "uppercase",
                    }}
                  >
                    Rentable Units
                  </span>
                  <p
                    style={{
                      fontSize: "20px",
                      fontWeight: 700,
                      color: "#879a39",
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
                        color: "#9b9587",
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
                    backgroundColor: "#282726",
                    border: "1px solid rgba(206, 205, 195,0.05)",
                  }}
                >
                  <span
                    style={{
                      fontSize: "9px",
                      fontWeight: 600,
                      color: "#9b9587",
                      textTransform: "uppercase",
                    }}
                  >
                    Occupied Docks
                  </span>
                  <p
                    style={{
                      fontSize: "20px",
                      fontWeight: 700,
                      color: "#edb449",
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
                        color: "#9b9587",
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
                  backgroundColor: "#282726",
                  padding: "3px",
                  borderRadius: "10px",
                  border: "1px solid rgba(206, 205, 195,0.06)",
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
                    fontWeight: 600,
                    border: "none",
                    cursor: "pointer",
                    backgroundColor:
                      stationDrawerTab === "ports" ? "#edb449" : "transparent",
                    color: stationDrawerTab === "ports" ? "#000" : "#9b9587",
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
                    fontWeight: 600,
                    border: "none",
                    cursor: "pointer",
                    backgroundColor:
                      stationDrawerTab === "logs" ? "#edb449" : "transparent",
                    color: stationDrawerTab === "logs" ? "#000" : "#9b9587",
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
                          backgroundColor: "#282726",
                          border: isRent
                            ? "1px solid rgba(135, 154, 57,0.2)"
                            : isOcc
                            ? "1px solid rgba(209, 77, 65,0.2)"
                            : "1px solid rgba(206, 205, 195,0.04)",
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
                                fontFamily: "var(--jo-font-mono)",
                                fontSize: "12px",
                                fontWeight: 600,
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
                                fontWeight: 600,
                                backgroundColor: isOcc
                                  ? "rgba(237, 180, 73,0.15)"
                                  : "rgba(206, 205, 195,0.05)",
                                color: isOcc ? "#edb449" : "#9b9587",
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
                                color: isRent ? "#879a39" : "#d14d41",
                                marginTop: "3px",
                                fontWeight: 600,
                              }}
                            >
                              Bike {p.bike_name} ({bikeBatt}%) •{" "}
                              {isRent
                                ? "✔ Rentable"
                                : `✖ ${unrentableReason || "Unrentable"}`}
                            </span>
                          )}
                          {isOcc && !p.bike_name && (
                            <span style={{ display: "block", fontSize: "10px", color: "#6f6e69", marginTop: "3px" }}>
                              Occupied — bike unknown to legacy telemetry
                            </span>
                          )}
                          {hasTelemetry && (
                            <span style={{ display: "block", fontSize: "10px", marginTop: "3px", fontWeight: 600, color: p.is_charging ? "#879a39" : "#9b9587" }}>
                              {p.is_charging ? "⚡ Charging" : "Not charging"}
                              {p.iot_battery_pct != null ? ` · dock iot ${p.iot_battery_pct}%` : ""}
                            </span>
                          )}
                          {p.bike_state && (
                            <span style={{ display: "block", fontSize: "10px", marginTop: "2px", color: "#9b9587" }}>
                              Service State • <strong style={{ color: "#cecdc3" }}>{p.bike_state}</strong>
                            </span>
                          )}
                        </div>

                        <span
                          style={{
                            padding: "3px 8px",
                            borderRadius: "999px",
                            fontSize: "9px",
                            fontWeight: 600,
                            backgroundColor: isRent
                              ? "rgba(135, 154, 57,0.15)"
                              : isOcc
                              ? "rgba(209, 77, 65,0.15)"
                              : "rgba(206, 205, 195,0.05)",
                            color: isRent
                              ? "#879a39"
                              : isOcc
                              ? "#d14d41"
                              : "#9b9587",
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
                        color: "#9b9587",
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
                        color: "#9b9587",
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
                          backgroundColor: "#282726",
                          border: "1px solid rgba(206, 205, 195,0.05)",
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
                              fontWeight: 600,
                              color: log.badge_color || "#edb449",
                            }}
                          >
                            {log.title}
                          </span>
                          <span
                            style={{
                              fontSize: "10px",
                              color: "#6f6e69",
                              fontFamily: "var(--jo-font-mono)",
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
                            color: "#cecdc3",
                            margin: 0,
                            lineHeight: "1.4",
                          }}
                        >
                          {log.details}
                        </p>
                        <span
                          style={{
                            fontSize: "9px",
                            color: "#9b9587",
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
                backgroundColor: "#edb449",
                color: "#000000",
                fontWeight: 600,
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