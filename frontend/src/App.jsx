import React, { useState, useEffect, useMemo, useRef } from "react";
import RouteModal from "./components/RouteModal.jsx";
import AppSidebar from "./components/AppSidebar.jsx";
import CommandPalette from "./components/CommandPalette.jsx";
import { rowActivation } from "./utils/a11y.js";
import LiveFleetMap from "./components/LiveFleetMap.jsx";
import DiscrepancyDrawer from "./components/DiscrepancyDrawer.jsx";
import AssetTelemetryDrawer from "./components/AssetTelemetryDrawer.jsx";
import UnconfirmedRentableDrawer from "./components/UnconfirmedRentableDrawer.jsx";
import CollectsDrawer from "./components/CollectsDrawer.jsx";
import LowBatteryDrawer from "./components/LowBatteryDrawer.jsx";
import LiveRentalsDrawer from "./components/LiveRentalsDrawer.jsx";
import VirtualList from "./components/VirtualList.jsx";
import DevOptionsDrawer from "./components/DevOptionsDrawer.jsx";
import AuditDrawer from "./components/AuditDrawer.jsx";
import FlagQueueDrawer from "./components/FlagQueueDrawer.jsx";
import TripWatchDrawer from "./components/TripWatchDrawer.jsx";
import UserDrawer from "./components/UserDrawer.jsx";
import OpsIntel from "./components/OpsIntel.jsx";
import StatusRail from "./components/StatusRail.jsx";
import DocksDrawer from "./components/DocksDrawer.jsx";
import ServiceExternalDrawer from "./components/ServiceExternalDrawer.jsx";
import {
  Activity,
  Bike,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  Map as MapIcon,
  MapPin,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Rocket,
  SlidersHorizontal,
  TriangleAlert,
  Users as UsersIcon,
  X,
  Zap,
} from "lucide-react";
import { formatWhen } from "./utils/geo.js";

const API_BASE = "/api/v1";
const USERS_PAGE = 50;

const ADMIN_DOCK_COLS = "86px 124px 148px 72px 76px 158px 88px 1fr 84px";

const SERVICE_STATE_COLORS = {
  FUNCTIONAL: "var(--jo-success-bright)",
  COLLECT: "var(--jo-danger-bright)",
  INSPECT: "var(--jo-info-bright)",
  SERVICE_ON_SITE: "var(--jo-warning)",
  SERVICE_EXTERNAL: "var(--jo-purple)",
  SERVICE_WORKSHOP: "var(--jo-purple)",
  WAITING_FOR_PARTS: "var(--jo-muted)",
  WAITING_FOR_ASSESSMENT: "var(--jo-muted)",
  LOST: "var(--jo-danger-bright)",
  RETIRED: "var(--jo-faint)",
  DEFLEETED: "var(--jo-faint)",
};

const RENTAL_STATUS = {
  ACTIVE: { label: "Active", color: "var(--jo-success-bright)" },
  RESERVED: { label: "Reserved", color: "var(--jo-info-bright)" },
  COMPLETED: { label: "Completed", color: "var(--jo-subtle)" },
  RESERVATION_EXPIRED: { label: "Reservation expired", color: "var(--jo-warning)" },
  RESERVATION_CANCELLED: { label: "Reservation cancelled", color: "var(--jo-danger-bright)" },
  CANCELLED: { label: "Cancelled", color: "var(--jo-danger-bright)" },
  FAILED: { label: "Failed", color: "var(--jo-danger-bright)" },
};

const rentalStatusMeta = (status) =>
  RENTAL_STATUS[(status || "").toUpperCase()] || { label: status || "—", color: "var(--jo-muted)" };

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
  const rentalStatusFilterRef = useRef("all");
  const kpiRowRef = useRef(null);
  const [kpiScroll, setKpiScroll] = useState({ overflowing: false, atEnd: false });
  const [vehicles, setVehicles] = useState([]);
  const [flagQueue, setFlagQueue] = useState(null);
  const [tripWatch, setTripWatch] = useState(null);
  const [misplacedBikes, setMisplacedBikes] = useState([]);
  const [rentalsFeed, setRentalsFeed] = useState(null);
  const [rentalStatusFilter, setRentalStatusFilter] = useState("all");
  const [legacyCounts, setLegacyCounts] = useState(null);
  const [loadingLegacyCounts, setLoadingLegacyCounts] = useState(false);  const [adminDockFilter, setAdminDockFilter] = useState("all");
  const [expandedAdminDock, setExpandedAdminDock] = useState(null);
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
      vehicles
        .map((v) => {
          const local = (v.service_state_code || "").toUpperCase();
          const legacy = (v.legacy_service_state_code || "").toUpperCase();
          const flag = ["COLLECT", "LOST", "INSPECT"].find(
            (s) => local === s || legacy === s
          );
          return flag ? { ...v, flag_type: flag } : null;
        })
        .filter(Boolean),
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
  const [showLiveRentalsDrawer, setShowLiveRentalsDrawer] = useState(false);
  const [showDevOptions, setShowDevOptions] = useState(false);
  const [lowBatteryEvents, setLowBatteryEvents] = useState({});
  const [showAuditDrawer, setShowAuditDrawer] = useState(false);
  const [auditSummary, setAuditSummary] = useState(null);
  const [showFlagDrawer, setShowFlagDrawer] = useState(false);
  const [showTripWatchDrawer, setShowTripWatchDrawer] = useState(false);
  const [routeManifest, setRouteManifest] = useState(null);
  const [dispatchParams, setDispatchParams] = useState({
    vehicle_type: "UHAUL",
    associate_name: "Risheet",
    mode: "collect",
    warehouse_stock: 0,
    max_legs: 4,
  });

  const [loading, setLoading] = useState(true);
  const [initialLoad, setInitialLoad] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");

  const [usersFeed, setUsersFeed] = useState(null);
  const [usersTotal, setUsersTotal] = useState(null);
  const [selectedUser, setSelectedUser] = useState(null);
  const [railOpen, setRailOpen] = useState(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [showDocksDrawer, setShowDocksDrawer] = useState(false);
  const [showServiceExternalDrawer, setShowServiceExternalDrawer] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [userStatusFilter, setUserStatusFilter] = useState("all");
  const [usersLoadingMore, setUsersLoadingMore] = useState(false);
  const [usersError, setUsersError] = useState(null);
  const [hardSyncing, setHardSyncing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      const params = new URLSearchParams();
      if (userSearch.trim()) params.set("search", userSearch.trim());
      if (userStatusFilter !== "all") params.set("status_filter", userStatusFilter);
      params.set("limit", String(USERS_PAGE));
      params.set("offset", "0");
      fetch(`${API_BASE}/users?` + params.toString(), {
        signal: AbortSignal.timeout(30000),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (cancelled) return;
          if (d) {
            setUsersFeed(d);
            setUsersError(null);
          } else {
            setUsersError("Could not load users from the backend.");
          }
        })
        .catch(() => {
          if (!cancelled) setUsersError("Could not load users from the backend.");
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [userSearch, userStatusFilter]);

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
      getJson(`${API_BASE}/rentals/feed?limit=2000${rentalStatusFilterRef.current && rentalStatusFilterRef.current !== "all" ? `&status=${rentalStatusFilterRef.current}` : ""}`).then((d) => {
        if (d) setRentalsFeed(d);
      }),
      getJson(`${API_BASE}/users/count`).then((d) => {
        if (d) setUsersTotal(d.synced_total ?? d.total);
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

  useEffect(() => {
    rentalStatusFilterRef.current = rentalStatusFilter;
    const s = rentalStatusFilter && rentalStatusFilter !== "all" ? `&status=${rentalStatusFilter}` : "";
    fetch(`${API_BASE}/rentals/feed?limit=2000${s}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setRentalsFeed(d); })
      .catch(() => {});
  }, [rentalStatusFilter]);

  useEffect(() => {
    const el = kpiRowRef.current;
    if (!el) return;
    const update = () => {
      const overflowing = el.scrollWidth - el.clientWidth > 4;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
      setKpiScroll((prev) =>
        prev.overflowing === overflowing && prev.atEnd === atEnd
          ? prev
          : { overflowing, atEnd }
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);

  const scrollKpi = () => {
    const el = kpiRowRef.current;
    if (!el) return;
    if (kpiScroll.atEnd) el.scrollTo({ left: 0, behavior: "smooth" });
    else el.scrollBy({ left: el.clientWidth * 0.85, behavior: "smooth" });
  };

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

  const handleHardSync = async () => {
    if (hardSyncing) return;
    setHardSyncing(true);
    try {
      const res = await fetch(`${API_BASE}/admin/full-sync`, { method: "POST" });
      if (!res.ok) {
        setHardSyncing(false);
        return;
      }
      // Full sync runs in the background (minutes). Poll until it reports
      // done, then rebuild the cockpit from the freshly-synced local data.
      for (let i = 0; i < 200; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        let status = null;
        try {
          const s = await fetch(`${API_BASE}/admin/full-sync/status`);
          status = s.ok ? await s.json() : null;
        } catch (e) {}
        if (status && !status.running) break;
      }
    } catch (e) {}
    await fetchData();
    setHardSyncing(false);
  };

  const loadMoreUsers = async () => {
    if (!usersFeed || usersLoadingMore) return;
    setUsersLoadingMore(true);
    try {
      const params = new URLSearchParams();
      if (userSearch.trim()) params.set("search", userSearch.trim());
      if (userStatusFilter !== "all") params.set("status_filter", userStatusFilter);
      params.set("limit", String(USERS_PAGE));
      params.set("offset", String(usersFeed.items.length));
      const r = await fetch(`${API_BASE}/users?` + params.toString(), {
        signal: AbortSignal.timeout(30000),
      });
      const d = r.ok ? await r.json() : null;
      if (d) {
        setUsersFeed((prev) => ({
          ...d,
          items: [...(prev?.items || []), ...(d.items || [])],
        }));
        setUsersError(null);
      } else {
        setUsersError("Could not load more users.");
      }
    } catch (e) {
      setUsersError("Could not load more users.");
    }
    setUsersLoadingMore(false);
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
          mode: dispatchParams.mode || "collect",
          warehouse_stock: Number(dispatchParams.warehouse_stock || 0),
          max_legs: Number(dispatchParams.max_legs || 4),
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
    if (statusFilter === "OUT_OF_SYNC")
      return matchesSearch && v.sync_state === "OUT_OF_SYNC";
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
  const outOfSyncCount = vehicles.filter((v) => v.sync_state === "OUT_OF_SYNC").length;
  const functionalCount = vehicles.filter(
    (v) => v.service_state_code === "FUNCTIONAL"
  ).length;

  useEffect(() => {
    function onGlobalKey(event) {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (key === "b" || key === "\\") {
        event.preventDefault();
        setSidebarCollapsed((collapsed) => !collapsed);
      }
    }
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, []);

  const loadLegacyCounts = async () => {
    setLoadingLegacyCounts(true);
    try {
      const res = await fetch(`${API_BASE}/legacy/counts?refresh=true`);
      if (res.ok) setLegacyCounts(await res.json());
    } catch {
      setLegacyCounts(null);
    } finally {
      setLoadingLegacyCounts(false);
    }
  };

  const navItems = [
    { key: "map", Icon: MapIcon, label: "Live Map", count: null },
    { key: "stations", Icon: Zap, label: "Stations", count: stations.length },
    { key: "fleet", Icon: Bike, label: "Fleet", count: legacyCounts?.vehicles?.value ?? vehicles.length },
    { key: "rentals", Icon: Activity, label: "Rentals", count: legacyCounts?.active_rentals?.value ?? rentalsFeed?.active_count },
    { key: "misplaced", Icon: MapPin, label: "Admin Dock", count: misplacedBikes.length },
    { key: "users", Icon: UsersIcon, label: "Users", count: usersTotal ?? usersFeed?.synced_total },
    { key: "intel", Icon: Brain, label: "Ops Intel", count: null },
  ];
  const activeNav = navItems.find((n) => n.key === activeTab) || navItems[0];

  const paletteItems = [
    ...navItems.map((n) => ({
      id: `view:${n.key}`,
      label: `Go to ${n.label}`,
      keywords: n.label,
      Icon: n.Icon,
      run: () => setActiveTab(n.key),
    })),
    { id: "action:route", label: "Generate dispatch route…", keywords: "optimizer manifest van", Icon: Rocket, run: () => { setShowRouteModal(true); handleGenerateRoute(); } },
    { id: "action:sync", label: "Run full telemetry sync", keywords: "refresh legacy hard", Icon: RefreshCw, run: () => handleHardSync() },
    { id: "action:panel", label: "Toggle telemetry panel", keywords: "rail inspector", Icon: PanelRight, run: () => setRailOpen((o) => !o) },
    { id: "action:sidebar", label: "Toggle sidebar", keywords: "nav source list collapse", Icon: PanelLeft, run: () => setSidebarCollapsed((c) => !c) },
    { id: "action:legacy-counts", label: "Reconcile totals with legacy", keywords: "count active rentals vehicles authoritative", Icon: RefreshCw, run: () => loadLegacyCounts() },
    { id: "action:discrepancies", label: "Open discrepancies", keywords: "contradiction safety", Icon: TriangleAlert, run: () => setShowDiscrepancyDrawer(true) },
    { id: "action:flags", label: "Open flag queue", keywords: "collect inspect support", Icon: TriangleAlert, run: () => setShowFlagDrawer(true) },
    { id: "action:battery", label: "Open low-battery overview", keywords: "dead collect", Icon: Zap, run: () => setShowLowBatteryDrawer(true) },
    { id: "action:devoptions", label: "Developer options", keywords: "settings performance sync cadence warm cache retention toggles", Icon: SlidersHorizontal, run: () => setShowDevOptions(true) },
  ];

  return (
    <div
      style={{
        height: "100vh",
        width: "100vw",
        backgroundColor: "#100f0f",
        color: "#FFFFFF",
        fontFamily: "var(--jo-font-sans)",
        display: "flex",
        flexDirection: "row",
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
      {!sidebarCollapsed && (
        <AppSidebar
          items={navItems}
          activeTab={activeTab}
          onSelect={setActiveTab}
          collapsed={false}
          onToggle={() => setSidebarCollapsed(true)}
        />
      )}

      <div className="jo-shell">
      {/* TOOLBAR */}
      <header className="jo-toolbar">
        <div className="jo-toolbar-lead">
          <button
            className="jo-action"
            aria-label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
            aria-pressed={!sidebarCollapsed}
            title={sidebarCollapsed ? "Show sidebar (⌘B)" : "Hide sidebar (⌘B)"}
            onClick={() => setSidebarCollapsed((c) => !c)}
          >
            <PanelLeft size={15} strokeWidth={1.75} />
          </button>
          <div className="jo-toolbar-title">
            <span className="jo-toolbar-eyebrow">JOCO OS</span>
            <h1 className="jo-toolbar-heading">{activeNav.label}</h1>
          </div>
        </div>
        <div className="jo-toolbar-actions">
          <button
            className="jo-action"
            data-danger={activeDiscrepancies.length > 0}
            aria-label={`Discrepancies and safety holds (${activeDiscrepancies.length})`}
            title="Discrepancies / safety holds"
            onClick={() => setShowDiscrepancyDrawer(true)}
          >
            <TriangleAlert size={14} strokeWidth={1.75} />
            {activeDiscrepancies.length}
          </button>
          <button
            className="jo-action"
            aria-label="Generate dispatch route"
            title="Dispatch optimizer"
            onClick={() => {
              setShowRouteModal(true);
              handleGenerateRoute();
            }}
          >
            <Rocket size={14} strokeWidth={1.75} />
            Route
          </button>
          <button
            className="jo-action"
            data-active={hardSyncing}
            aria-label={hardSyncing ? "Full telemetry sync in progress" : "Full telemetry sync from legacy"}
            title={hardSyncing ? "Full telemetry sync in progress…" : "Hard refresh — full telemetry sync from legacy"}
            onClick={handleHardSync}
            disabled={hardSyncing}
            style={{ cursor: hardSyncing ? "wait" : "pointer" }}
          >
            <RefreshCw size={14} strokeWidth={1.75} className={hardSyncing ? "jo-spin" : undefined} />
            {hardSyncing && <span>Syncing…</span>}
          </button>
          <button
            className="jo-action"
            data-active={railOpen}
            aria-label={railOpen ? "Hide telemetry panel" : "Show telemetry panel"}
            aria-pressed={railOpen}
            title="Toggle telemetry panel"
            onClick={() => setRailOpen((o) => !o)}
          >
            <PanelRight size={14} strokeWidth={1.75} />
          </button>
          <button
            className="jo-action"
            aria-label="Open developer options"
            title="Developer options"
            onClick={() => setShowDevOptions(true)}
          >
            <SlidersHorizontal size={14} strokeWidth={1.75} />
          </button>
          <button
            className="jo-action"
            aria-label="Open command palette"
            title="Command palette (⌘K)"
            onClick={() => setPaletteOpen(true)}
          >
            <span className="jo-kbd">⌘K</span>
          </button>
        </div>
      </header>

      {/* KPI STRIP */}
      <section className="jo-kpi">
        <div className="jo-kpi-row" ref={kpiRowRef}>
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
            label: "Live Rentals",
            value: (legacyCounts?.active_rentals?.value ?? rentalsFeed?.active_count ?? 0).toLocaleString() + " Units",
            sub: legacyCounts
              ? "legacy " + legacyCounts.active_rentals.value.toLocaleString() + " · mirror " + legacyCounts.active_rentals.mirror.toLocaleString()
              : "view all live rentals →",
            subColor: "var(--jo-info-bright)",
            onClick: () => setShowLiveRentalsDrawer(true),
            badge: legacyCounts ? "Authoritative" : "Live",
            badgeColor: "var(--jo-info-bright)",
          },
          {
            label: "Hardware Docks",
            value: totalOccupied + " / " + totalDocks,
            sub: Math.round((totalOccupied / (totalDocks || 1)) * 100) + "% occupied · dock telemetry →",
            subColor: "var(--jo-primary)",
            onClick: () => setShowDocksDrawer(true),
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
            label: "Retrieve / verify",
            value: collectVehicles.length + " Units",
            sub: "collect · lost · inspect →",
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
            sub: functionalCount + " functional · service external →",
            subColor: "var(--jo-purple)",
            onClick: () => setShowServiceExternalDrawer(true),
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
            className="jo-stat"
            data-clickable={t.onClick ? "true" : "false"}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "3px",
              alignItems: "flex-start",
              textAlign: "left",
              padding: "9px 12px",
              borderRadius: "12px",
              cursor: t.onClick ? "pointer" : "default",
              font: "inherit",
              color: "inherit",
              minWidth: 0,
              flex: "1 0 150px",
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
        </div>
        {kpiScroll.overflowing && (
          <button
            className="jo-kpi-nav"
            aria-label={kpiScroll.atEnd ? "Show first metrics" : "Show more metrics"}
            title={kpiScroll.atEnd ? "Show first metrics" : "Show more metrics"}
            onClick={scrollKpi}
          >
            {kpiScroll.atEnd ? <ChevronLeft size={16} strokeWidth={2} /> : <ChevronRight size={16} strokeWidth={2} />}
          </button>
        )}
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

                const portList = Array.isArray(s?.ports) ? s.ports : [];
                const batteryOf = (p) =>
                  typeof p?.bike_battery === "number"
                    ? p.bike_battery
                    : typeof p?.port_battery_pct === "number"
                    ? p.port_battery_pct
                    : typeof p?.iot_battery_pct === "number"
                    ? p.iot_battery_pct
                    : null;
                const batteries = portList.map(batteryOf).filter((v) => v != null);
                const avgBattery = batteries.length
                  ? Math.round(batteries.reduce((a, b) => a + b, 0) / batteries.length)
                  : null;
                const charging = portList.filter((p) => p?.is_charging).length;
                const lowBatt = batteries.filter((b) => b < 20).length;
                const bands = [0, 0, 0, 0, 0];
                batteries.forEach((b) => {
                  bands[Math.min(4, Math.max(0, Math.floor(b / 20)))] += 1;
                });
                const freshness = (() => {
                  const reporting = portList.filter(
                    (p) =>
                      p?.telemetry_updated_at ||
                      p?.port_battery_pct != null ||
                      p?.iot_battery_pct != null ||
                      p?.bike_battery != null ||
                      p?.vehicle_name ||
                      p?.bike_name
                  );
                  if (!reporting.length) return { label: "No telemetry", color: "#6f6e69" };
                  const ts = reporting
                    .map((p) => p?.telemetry_updated_at)
                    .filter(Boolean)
                    .sort()
                    .pop();
                  if (!ts) return { label: "Hardware Live", color: "#879a39" };
                  const hours = (Date.now() - new Date(ts).getTime()) / 3600000;
                  if (hours <= 24) return { label: "Hardware Live", color: "#879a39" };
                  if (hours <= 168) return { label: "Telemetry stale", color: "#da702c" };
                  return { label: "No telemetry", color: "#6f6e69" };
                })();

                return (
                  <div
                    key={s.station_id || s.id}
                    onClick={() => setSelectedStation(s)}
                    className="jo-station-card"
                    style={{
                      cursor: "pointer",
                      display: "flex",
                      flexDirection: "column",
                      minHeight: "196px",
                      borderRadius: "14px",
                      background:
                        "linear-gradient(180deg, #242322 0%, #1b1a19 100%)",
                      padding: "16px",
                      border: "1px solid rgba(206, 205, 195,0.07)",
                      boxShadow: "0 6px 20px rgba(0,0,0,0.35)",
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
                            fontSize: "9px",
                            fontWeight: 700,
                            letterSpacing: "0.1em",
                            textTransform: "uppercase",
                            color: "#6f6e69",
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          Station {s.station_id || s.id}
                        </span>
                        <h3
                          style={{
                            fontSize: "15.5px",
                            fontWeight: 650,
                            color: "#f2f0e5",
                            margin: "4px 0 0 0",
                            lineHeight: 1.25,
                            letterSpacing: "-0.01em",
                            display: "-webkit-box",
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: "vertical",
                            overflow: "hidden",
                          }}
                        >
                          {s.name}
                        </h3>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "5px", flexShrink: 0 }}>
                        {branchFilter === 0 && s.branch_name && (
                          <span
                            style={{
                              padding: "2px 8px",
                              fontSize: "9px",
                              fontWeight: 700,
                              letterSpacing: "0.02em",
                              borderRadius: "999px",
                              backgroundColor: "rgba(157,78,221,0.14)",
                              border: "1px solid rgba(157,78,221,0.28)",
                              color: "#C084FC",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {s.branch_name}
                          </span>
                        )}
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            padding: "3px 9px",
                            fontSize: "9.5px",
                            fontWeight: 700,
                            borderRadius: "999px",
                            backgroundColor: `color-mix(in srgb, ${freshness.color} 12%, transparent)`,
                            border: `1px solid color-mix(in srgb, ${freshness.color} 30%, transparent)`,
                            color: freshness.color,
                            whiteSpace: "nowrap",
                          }}
                        >
                          <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: freshness.color, boxShadow: `0 0 0 3px color-mix(in srgb, ${freshness.color} 18%, transparent)` }} />
                          {freshness.label}
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        margin: "16px 0 12px",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "12px",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: "9.5px",
                            fontWeight: 700,
                            letterSpacing: "0.09em",
                            textTransform: "uppercase",
                            color: "#8b8679",
                            display: "block",
                          }}
                        >
                          Rentable
                        </span>
                        <div style={{ display: "flex", alignItems: "baseline", gap: "5px", marginTop: "2px" }}>
                          <span
                            style={{
                              fontSize: "34px",
                              fontWeight: 700,
                              color: "#FFFFFF",
                              lineHeight: 1,
                              fontVariantNumeric: "tabular-nums",
                            }}
                          >
                            {rentableCount}
                          </span>
                          <span style={{ fontSize: "12px", fontWeight: 600, color: "#8b8679" }}>
                            / {maxDocks}
                          </span>
                        </div>
                        <div style={{ fontSize: "10px", color: "#6f6e69", marginTop: "5px" }}>
                          {occPorts} of {maxDocks} docks occupied
                        </div>
                      </div>

                      <div
                        style={{
                          position: "relative",
                          width: "58px",
                          height: "58px",
                          flexShrink: 0,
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
                            strokeWidth="3.2"
                            stroke="#2f2d2b"
                            fill="none"
                            d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                          />
                          {occPct > 0 && (
                            <path
                              strokeDasharray={`${occPct}, 100`}
                              strokeWidth="3.2"
                              strokeLinecap="round"
                              stroke="#edb449"
                              fill="none"
                              d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                            />
                          )}
                        </svg>
                        <span
                          style={{
                            position: "absolute",
                            fontSize: "12px",
                            fontWeight: 700,
                            color: "#FFFFFF",
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          {occPct}%
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                        gap: "8px",
                        marginBottom: batteries.length > 0 ? "10px" : "12px",
                      }}
                    >
                      {[
                        {
                          label: "Avg battery",
                          value: avgBattery != null ? `${avgBattery}%` : "—",
                          color:
                            avgBattery == null
                              ? "#6f6e69"
                              : avgBattery < 20
                              ? "#d14d41"
                              : avgBattery < 40
                              ? "#da702c"
                              : "#879a39",
                        },
                        {
                          label: "Charging",
                          value: charging,
                          color: charging > 0 ? "#edb449" : "#8b8679",
                        },
                        {
                          label: "Low <20%",
                          value: lowBatt,
                          color: lowBatt > 0 ? "#d14d41" : "#879a39",
                        },
                      ].map((m) => (
                        <div
                          key={m.label}
                          style={{
                            background: "rgba(206,205,195,0.03)",
                            border: "1px solid rgba(206,205,195,0.06)",
                            borderRadius: "10px",
                            padding: "7px 9px",
                            minWidth: 0,
                          }}
                        >
                          <div
                            style={{
                              fontSize: "8.5px",
                              fontWeight: 700,
                              letterSpacing: "0.07em",
                              textTransform: "uppercase",
                              color: "#7d7869",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            {m.label}
                          </div>
                          <div
                            style={{
                              fontSize: "15px",
                              fontWeight: 700,
                              color: m.color,
                              fontVariantNumeric: "tabular-nums",
                              marginTop: "2px",
                            }}
                          >
                            {m.value}
                          </div>
                        </div>
                      ))}
                    </div>

                    {batteries.length > 0 && (
                      <div style={{ marginBottom: "12px" }}>
                        <div style={{ display: "flex", height: "6px", borderRadius: "999px", overflow: "hidden", background: "#2f2d2b" }}>
                          {bands.map((n, i) =>
                            n > 0 ? (
                              <span
                                key={i}
                                title={`${["0–20", "20–40", "40–60", "60–80", "80–100"][i]}% · ${n} bike${n > 1 ? "s" : ""}`}
                                style={{
                                  flex: n,
                                  background: ["#d14d41", "#da702c", "#edb449", "#879a39", "#3aa99f"][i],
                                  opacity: 0.92,
                                }}
                              />
                            ) : null
                          )}
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "9px", color: "#6f6e69", marginTop: "4px" }}>
                          <span>Battery spread</span>
                          <span>
                            {batteries.length} bike{batteries.length > 1 ? "s" : ""}
                          </span>
                        </div>
                      </div>
                    )}

                    <div
                      style={{
                        marginTop: "auto",
                        paddingTop: "12px",
                        borderTop: "1px solid rgba(206, 205, 195,0.07)",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "8px",
                      }}
                    >
                      <span style={{ fontSize: "10.5px", color: "#8b8679", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {s?.ports?.length || s?.total_docks || 0} ports
                      </span>
                      <span style={{ fontSize: "10.5px", fontWeight: 700, color: "#edb449", whiteSpace: "nowrap" }}>
                        View ports →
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
                aria-label="Search bikes by code, ID, or station"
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
                  { id: "OUT_OF_SYNC", label: `🔌 Out of sync (${outOfSyncCount})` },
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
              <div style={{ flex: 1, overflow: "auto" }}>
                <table
                  style={{
                    width: "100%",
                    minWidth: "900px",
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
                            {v.sync_state === "OUT_OF_SYNC" && (
                              <span
                                className="jo-badge"
                                title={v.sync_state_reason || "Local record differs from legacy"}
                                style={{ marginLeft: "8px", color: "var(--jo-warning)", background: "rgba(218,112,44,0.14)" }}
                              >
                                Out of sync
                              </span>
                            )}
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
              minHeight: 0,
              overflow: "hidden",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              padding: "18px 24px",
              fontFamily: "var(--jo-font-mono)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <h2
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "8px",
                  fontSize: "16px",
                  fontWeight: 600,
                  margin: 0,
                  color: "var(--jo-fg-strong)",
                  fontFamily: "var(--jo-font-mono)",
                }}
              >
                <RefreshCw size={15} strokeWidth={1.75} style={{ color: "var(--jo-subtle)" }} />
                Active Rentals ({(legacyCounts?.active_rentals?.value ?? rentalsFeed?.active_count ?? 0).toLocaleString()} live)
              </h2>
              <button
                className="jo-action"
                onClick={loadLegacyCounts}
                disabled={loadingLegacyCounts}
                aria-label="Reconcile active rentals with legacy"
                title="Pull the authoritative active-rental total from legacy"
              >
                <RefreshCw size={13} strokeWidth={1.75} className={loadingLegacyCounts ? "jo-spin" : undefined} />
                {legacyCounts ? "Refresh" : "From legacy"}
              </button>
              {legacyCounts?.active_rentals && (
                <span style={{ fontSize: "10px", color: "var(--jo-subtle)" }}>
                  legacy {legacyCounts.active_rentals.value.toLocaleString()} · mirror {legacyCounts.active_rentals.mirror.toLocaleString()}
                </span>
              )}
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
                <option value="ACTIVE">Active</option>
                <option value="RESERVED">Reserved</option>
                <option value="COMPLETED">Completed</option>
                <option value="RESERVATION_EXPIRED">Reservation expired</option>
                <option value="RESERVATION_CANCELLED">Reservation cancelled</option>
                <option value="FAILED">Failed</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
              <span style={{ fontSize: "11px", color: "#9b9587", marginLeft: "auto" }}>
                {visibleRentalItems.length.toLocaleString()} rentals · live (SSE + 20s poll)
              </span>
            </div>

            <div
              className="jo-rental-head"
              style={{ gridTemplateColumns: "80px 84px 1.1fr 1.6fr 1fr 0.7fr 64px" }}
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
              <VirtualList
                items={visibleRentalItems}
                itemKey={(r) => r.id}
                estimateSize={58}
                style={{ flex: 1 }}
                renderRow={(r) => {
                  const isActive = r.status === "ACTIVE";
                  return (
                    <div
                      className="jo-rental-row"
                      data-active={isActive}
                      style={{ gridTemplateColumns: "80px 84px 1.1fr 1.6fr 1fr 0.7fr 64px" }}
                    >
                      <span className="jo-rental-meta" style={{ fontSize: "11px" }}>#{r.id}</span>
                      <span className="jo-rental-status" data-active={isActive}>
                        <span className="jo-dot" data-active={isActive} />
                        <span style={{ color: rentalStatusMeta(r.status).color }}>{rentalStatusMeta(r.status).label}</span>
                      </span>
                      <span
                        className="jo-rental-vehicle"
                        onClick={() => {
                          const v = vehicles.find((x) => x.id === r.bike_id);
                          if (v) setSelectedVehicle(v);
                        }}
                        title={r.bike_name ? "Open telemetry" : undefined}
                        style={{ cursor: r.bike_name ? "pointer" : "default" }}
                      >
                        {r.bike_name || "—"} <span className="jo-rental-meta">#{r.bike_id}</span>
                      </span>
                      <span className="jo-rental-customer">
                        <span className="jo-rental-line">
                          <span className="jo-rental-name">{r.customer_name || "—"}</span>
                          <span className="jo-rental-meta">#{r.customer_id}</span>
                        </span>
                        {r.customer_email && <span className="jo-rental-email">{r.customer_email}</span>}
                      </span>
                      <span className="jo-rental-time">{formatWhen(r.started_at)}</span>
                      <span className="jo-rental-time">{r.ended_at ? formatWhen(r.ended_at) : "—"}</span>
                      <span className="jo-rental-duration" data-active={isActive}>{fmtDur(r.duration_minutes_live)}</span>
                    </div>
                  );
                }}
              />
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
              gap: "12px",
              padding: "16px 20px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
              <MapPin size={16} strokeWidth={1.75} color="var(--jo-danger-bright)" />
              <h2 className="jo-heading" style={{ fontSize: "15px", margin: 0 }}>Admin-Docked Bikes</h2>
              <span className="jo-mono" style={{ fontSize: "12px", color: "var(--jo-subtle)" }}>
                {(adminDockFilter === "all" ? misplacedBikes.length : misplacedOnlyCount)}
              </span>
              <div style={{ display: "flex", gap: "6px", marginLeft: "auto" }}>
                <button
                  className="jo-chip"
                  data-active={adminDockFilter === "all"}
                  onClick={() => setAdminDockFilter("all")}
                >
                  All admin docked <span style={{ color: "var(--jo-faint)" }}>{misplacedBikes.length}</span>
                </button>
                <button
                  className="jo-chip"
                  data-active={adminDockFilter === "misplaced"}
                  onClick={() => setAdminDockFilter("misplaced")}
                >
                  No station <span style={{ color: "var(--jo-faint)" }}>{misplacedOnlyCount}</span>
                </button>
              </div>
            </div>

            <div className="jo-panel" style={{ overflow: "hidden" }}>
              <div
                className="jo-thead"
                style={{
                  gridTemplateColumns: ADMIN_DOCK_COLS,
                  padding: "9px 12px",
                  background: "var(--jo-surface-2)",
                }}
              >
                <span>Bike</span>
                <span>Dock status</span>
                <span>Service state</span>
                <span>Battery</span>
                <span>Lock</span>
                <span>Last seen</span>
                <span>Odometer</span>
                <span>Nearest station</span>
                <span />
              </div>

              {(adminDockFilter === "all" ? misplacedBikes : misplacedBikes.filter((m) => m.misplaced)).map((m) => {
                const batt = m.battery_pct ?? 0;
                const open = expandedAdminDock === m.bike_name;
                const sc = SERVICE_STATE_COLORS[m.service_state_code] || "var(--jo-muted)";
                return (
                  <div key={m.bike_name}>
                    <div
                      className="jo-row"
                      {...rowActivation(() => setExpandedAdminDock(open ? null : m.bike_name))}
                      style={{
                        gridTemplateColumns: ADMIN_DOCK_COLS,
                        border: "none",
                        borderTop: "1px solid var(--jo-border)",
                        borderRadius: 0,
                        background: open ? "var(--jo-surface-2)" : "transparent",
                        cursor: "pointer",
                      }}
                    >
                      <span className="jo-mono" style={{ color: "var(--jo-fg-strong)", fontSize: "12px" }}>
                        {m.bike_name}
                      </span>
                      <span style={{ justifySelf: "start" }}>
                        <span
                          className="jo-badge"
                          style={
                            m.misplaced
                              ? { color: "var(--jo-warning)", background: "rgba(218, 112, 44, 0.14)" }
                              : undefined
                          }
                        >
                          {m.misplaced ? "No station" : "Admin docked"}
                        </span>
                      </span>
                      <span style={{ justifySelf: "start" }}>
                        <span className="jo-badge" style={{ color: sc }}>{m.service_state_code || "—"}</span>
                      </span>
                      <span
                        className="jo-mono"
                        style={{ fontSize: "11px", color: batt < 20 ? "var(--jo-danger-bright)" : "var(--jo-muted)" }}
                      >
                        {batt}%
                      </span>
                      <span style={{ fontSize: "11px", color: "var(--jo-subtle)" }}>
                        {m.lock_state === "UNLOCKED" ? "Unlocked" : "Locked"}
                      </span>
                      <span style={{ fontSize: "11px", color: "var(--jo-subtle)", whiteSpace: "nowrap" }}>
                        {m.is_online === false ? "Offline" : "Online"}
                        {m.last_online ? ` · ${formatWhen(m.last_online)}` : ""}
                      </span>
                      <span className="jo-mono" style={{ fontSize: "11px", color: "var(--jo-muted)" }}>
                        {Math.round(m.odometer_km || 0)} km
                      </span>
                      <span
                        style={{
                          fontSize: "11px",
                          color: "var(--jo-muted)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {(m.station_id ? `Station #${m.station_id}` : m.nearest_station_name) || "Unknown"}{" "}
                        <span style={{ color: "var(--jo-primary)" }}>
                          {Math.round(m.distance_to_station_meters || 0)}m
                        </span>
                      </span>
                      <button
                        className="jo-btn jo-btn-ghost"
                        style={{ padding: "3px 8px", fontSize: "10px", justifySelf: "end" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          const v = vehicles.find((x) => x.id === m.bike_id);
                          if (v) setSelectedVehicle(v);
                        }}
                      >
                        Telemetry
                      </button>
                    </div>
                    {open && (
                      <div style={{ padding: "4px 16px 12px", background: "var(--jo-surface-2)", borderTop: "1px solid var(--jo-border)" }}>
                        {[
                          ["Address", m.address || "—"],
                          ["Battery", `${batt}%`],
                          ["Service state", m.service_state_code || "—"],
                          ["Immovilizer", m.lock_state === "UNLOCKED" ? "Unlocked" : "Locked"],
                          ["Last online", m.last_online ? formatWhen(m.last_online) : "—"],
                          ["Odometer", `${Math.round(m.odometer_km || 0)} km`],
                          ["Nearest station", (m.station_id ? `Station #${m.station_id}` : m.nearest_station_name) || "Unknown"],
                          ["Distance to station", `${Math.round(m.distance_to_station_meters || 0)} m`],
                          ["Classification", m.classification || "—"],
                        ].map(([k, v]) => (
                          <div className="jo-kv" key={k}>
                            <span className="jo-k">{k}</span>
                            <span className="jo-v">{v}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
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
              fontFamily: "var(--jo-font-mono)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <h2 style={{ display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "16px", fontWeight: 600, margin: 0, color: "var(--jo-fg-strong)", fontFamily: "var(--jo-font-mono)" }}>
                <UsersIcon size={15} strokeWidth={1.75} style={{ color: "var(--jo-subtle)" }} />
                Users
              </h2>
              <span style={{ fontSize: "11px", color: "#9b9587" }}>
                {usersFeed
                  ? usersFeed.total.toLocaleString() + " matching · " + usersFeed.synced_total.toLocaleString() + " synced locally"
                  : "loading…"}
              </span>
              <input
                value={userSearch}
                aria-label="Search users by name, email, phone or ID"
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

            <div style={{ overflowX: "auto" }}>
              <div style={{ minWidth: "840px", display: "flex", flexDirection: "column", gap: "8px" }}>
                <div
                  className="jo-rental-head"
                  style={{ gridTemplateColumns: "52px minmax(0,1fr) minmax(0,1.1fr) 106px 90px 120px 50px 108px 108px" }}
                >
                  <span>ID</span>
                  <span>Name</span>
                  <span>Email</span>
                  <span>Phone</span>
                  <span>Status</span>
                  <span>Verification</span>
                  <span style={{ textAlign: "center" }}>Rentals</span>
                  <span>Last rental</span>
                  <span>Registered</span>
                </div>

                {!usersFeed || usersFeed.items.length === 0 ? (
                  <div style={{ textAlign: "center", padding: "40px", color: "var(--jo-subtle)", fontSize: "12px" }}>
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
                      color: ok ? "var(--jo-success-bright)" : "var(--jo-faint)",
                    });
                    return (
                      <div
                        key={u.id}
                        className="jo-rental-row"
                        data-suspended={suspended}
                        onClick={() => setSelectedUser(u)}
                        style={{
                          gridTemplateColumns: "52px minmax(0,1fr) minmax(0,1.1fr) 106px 90px 120px 50px 108px 108px",
                          cursor: "pointer",
                        }}
                      >
                        <span className="jo-rental-meta" style={{ fontSize: "11px" }}>#{u.id}</span>
                        <span title={u.name || undefined} style={{ minWidth: 0, fontSize: "12px", fontWeight: 700, color: "var(--jo-fg-strong)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {u.name || "—"}
                          {u.partner_name && (
                            <span style={{ marginLeft: "6px", fontSize: "9px", color: "var(--jo-purple)" }}>
                              {u.partner_name}
                            </span>
                          )}
                        </span>
                        <span title={u.email || undefined} style={{ minWidth: 0, fontSize: "11px", color: "var(--jo-fg)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {u.email || "—"}
                        </span>
                        <span className="jo-rental-time">{u.phone || "—"}</span>
                        <span style={{ fontSize: "11px" }}>
                          <span style={{ color: suspended ? "var(--jo-danger-bright)" : "var(--jo-success-bright)", fontWeight: 700 }}>
                            ● {suspended ? "Suspended" : "Active"}
                          </span>
                          {u.outstanding_debt > 0 && (
                            <div style={{ fontSize: "9px", color: "var(--jo-warning)" }}>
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
                        <span className="jo-rental-duration" style={{ textAlign: "center" }}>{u.rentals_count || 0}</span>
                        <span className="jo-rental-time">
                          {u.last_rental_at ? formatWhen(u.last_rental_at) : "—"}
                        </span>
                        <span className="jo-rental-time">
                          {u.registered_at ? formatWhen(u.registered_at) : "—"}
                          {u.last_login && (
                            <div style={{ fontSize: "9px", color: "var(--jo-faint)" }}>
                              login {formatWhen(u.last_login)}
                            </div>
                          )}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {usersFeed && usersFeed.total > usersFeed.items.length && (
              <button
                onClick={loadMoreUsers}
                disabled={usersLoadingMore}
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
                  cursor: usersLoadingMore ? "wait" : "pointer",
                  opacity: usersLoadingMore ? 0.6 : 1,
                }}
              >
                {usersLoadingMore
                  ? "Loading…"
                  : `Load more (${usersFeed.items.length} of ${usersFeed.total.toLocaleString()})`}
              </button>
            )}
            {usersError && (
              <div style={{ alignSelf: "center", color: "#d14d41", fontSize: "11px" }}>
                {usersError}
              </div>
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
      </div>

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

      <LiveRentalsDrawer
        isOpen={showLiveRentalsDrawer}
        onClose={() => setShowLiveRentalsDrawer(false)}
        onSelectBike={(bikeId) => {
          const v = vehicles.find((x) => x.id === bikeId);
          if (v) setSelectedVehicle(v);
          setShowLiveRentalsDrawer(false);
        }}
        onOpenRentalsTab={() => {
          setShowLiveRentalsDrawer(false);
          setActiveTab("rentals");
        }}
      />

      <DevOptionsDrawer
        isOpen={showDevOptions}
        onClose={() => setShowDevOptions(false)}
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

      <DocksDrawer
        isOpen={showDocksDrawer}
        onClose={() => setShowDocksDrawer(false)}
        onSelectStation={(stationId) => {
          const st = stations.find((s) => (s.station_id || s.id) === stationId);
          if (st) setSelectedStation(st);
          setShowDocksDrawer(false);
        }}
      />

      <ServiceExternalDrawer
        isOpen={showServiceExternalDrawer}
        onClose={() => setShowServiceExternalDrawer(false)}
        bikes={vehicles}
        onSelectBike={(bikeId) => {
          const v = vehicles.find((x) => x.id === bikeId);
          if (v) setSelectedVehicle(v);
          setShowServiceExternalDrawer(false);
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
          className="jo-glass-veil"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            display: "flex",
            justifyContent: "flex-end",
          }}
        >
          <div
            className="jo-sheet"
            style={{
              width: "100%",
              maxWidth: "480px",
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
                  aria-label="Close station details"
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
                                ? <><Check size={11} strokeWidth={2} /> Rentable</>
                                : <><X size={11} strokeWidth={2} /> {unrentableReason || "Unrentable"}</>}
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

      {paletteOpen && (
        <CommandPalette
          items={paletteItems}
          onClose={() => setPaletteOpen(false)}
          onRun={(item) => {
            item.run();
            setPaletteOpen(false);
          }}
        />
      )}
    </div>
  );
}