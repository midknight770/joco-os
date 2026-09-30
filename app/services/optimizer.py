import math
import logging
from typing import List, Dict, Any, Optional
from pydantic import BaseModel
from sqlalchemy.future import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.models import Bike, Station
from app.constants import (
    BROKEN_SERVICE_STATES,
    DEFAULT_MAX_LEGS,
    DEFAULT_VEHICLE_CAPACITY,
    LOW_BATTERY_PCT,
    DockStatus,
    ServiceState,
)

logger = logging.getLogger("joco.optimizer")


# --- BACKWARD-COMPATIBLE SCHEMAS FOR app/main.py ---
class StationDemandNode(BaseModel):
    station_id: int
    name: str
    deficit: int
    action: str = "DEPLOY_STOCK"
    lat: Optional[float] = None
    lng: Optional[float] = None

    class Config:
        arbitrary_types_allowed = True


class OptimizedRouteManifest(BaseModel):
    associate_name: str
    vehicle_type: str
    total_stops: int
    total_lifts: int
    max_lift_ceiling: int
    final_van_cargo: int
    manifest: List[Dict[str, Any]]

    class Config:
        arbitrary_types_allowed = True


# --- CAPACITATED VEHICLE ROUTING OPTIMIZER ---
class ShiftDispatchOptimizer:
    """
    Capacitated Vehicle Routing Problem (CVRP) Dispatch Engine.
    
    Governing Constraints:
    - Geofence-Aware Workshop Target Inclusion (excludes ONLY bikes inside depots)
    - Ergonomic 30-Lift Ceiling per Shift
    - Coordinated Pickup (Harvesting) & Drop-Off (Deficit Replenishment) Routing
    - Manhattan Dock-Snap Spatial Clustering
    """

    DEPOT_GEOFENCES = [
        {"name": "Manhattan Depot", "lat_min": 40.7510, "lat_max": 40.7545, "lng_min": -73.9995, "lng_max": -73.9940},
        {"name": "Brooklyn Depot",  "lat_min": 40.6770, "lat_max": 40.6820, "lng_min": -73.9640, "lng_max": -73.9570}
    ]

    DEPOT_MIDTOWN = {"lat": 40.7525, "lng": -73.9965}

    @classmethod
    def is_inside_depot(cls, lat: Optional[float], lng: Optional[float]) -> bool:
        if not lat or not lng:
            return False
        return any(
            d["lat_min"] <= lat <= d["lat_max"] and d["lng_min"] <= lng <= d["lng_max"]
            for d in cls.DEPOT_GEOFENCES
        )

    @classmethod
    async def generate_shift_manifest(
        cls,
        db: AsyncSession,
        associate_name: str = "Field Associate",
        vehicle_type: str = "UHAUL",
        start_lat: float = 40.7525,
        start_lng: float = -73.9965,
        mode: str = "collect",
        warehouse_stock: int = 0,
        vehicle_capacity: int = DEFAULT_VEHICLE_CAPACITY,
        max_legs: int = DEFAULT_MAX_LEGS,
        initial_warehouse_stock: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Leg-based dispatch plan.

        The van is a hard-capacity bucket. A leg runs until the van is full
        (collections) or empty (deployments), then the associate returns to the
        warehouse so the next leg can start. No lift ceiling: the number of legs
        (and therefore the shift size) is controlled by ``max_legs``.
        """
        mode = (mode or "collect").lower()
        if mode not in ("collect", "both", "deploy"):
            mode = "collect"
        cap = max(1, int(vehicle_capacity))
        stock_requested = int(warehouse_stock if warehouse_stock is not None else 0)
        if initial_warehouse_stock is not None and warehouse_stock in (None, 0):
            stock_requested = int(initial_warehouse_stock)
        pool = max(0, stock_requested)
        max_legs = max(1, int(max_legs))

        # 1. Harvest in-field pickup candidates (outside depots)
        all_bikes = (await db.execute(select(Bike))).scalars().all()
        pickups = []
        for b in all_bikes:
            lat, lng = b.last_lat, b.last_lng
            if not lat or not lng or b.is_in_rental:
                continue
            is_low_batt = (b.battery_pct or 0) < LOW_BATTERY_PCT
            is_defective = b.service_state_code in BROKEN_SERVICE_STATES
            is_hold = (
                b.is_admin_locked
                or b.dock_status == DockStatus.ADMIN_DOCKED.value
                or (b.legacy_dock_status or "").upper() == DockStatus.ADMIN_DOCKED.value
            )
            if (is_low_batt or is_defective or is_hold) and not cls.is_inside_depot(lat, lng):
                action = "INSPECT_ON_SITE" if (b.service_state_code == ServiceState.SERVICE_ON_SITE.value and not is_low_batt) else "COLLECT_TO_VAN"
                pickups.append({
                    "bike_id": b.id,
                    "bike_name": b.name,
                    "lat": lat,
                    "lng": lng,
                    "battery": b.battery_pct or 0,
                    "reason": b.service_state_code if not is_low_batt else "LOW_BATTERY (<20%)",
                    "action": action,
                })

        # 2. Deficit stations (deploy targets)
        stations = (await db.execute(select(Station))).scalars().all()
        dropoffs = []
        for s in stations:
            if not s.lat or not s.lng or (s.total_docks or 0) == 0:
                continue
            occupied = s.last_human_audit_count or (s.total_docks * 0.4)
            ideal_stock = math.floor(s.total_docks * 0.65)
            deficit = int(ideal_stock - occupied)
            if deficit >= 3:
                dropoffs.append({
                    "station_id": s.id, "name": s.name, "lat": s.lat, "lng": s.lng,
                    "deficit": deficit, "action": "DEPLOY_STOCK",
                })

        manifest: List[Dict[str, Any]] = []
        legs: List[Dict[str, Any]] = []
        cur_lat, cur_lng = start_lat, start_lng
        lifts = 0
        deposited = 0
        loaded_total = 0
        leg_no = 0

        def add_step(kind, target, details, cargo_after, extra=None):
            manifest.append({
                "step": len(manifest) + 1,
                "leg": leg_no,
                "type": kind,
                "target": target,
                "details": details,
                "lat": cur_lat,
                "lng": cur_lng,
                "van_cargo": f"{cargo_after}/{cap}",
                "cargo_after": cargo_after,
                "capacity": cap,
                "total_lifts": lifts,
                **(extra or {}),
            })

        def nearest(targets):
            best, best_d = None, float("inf")
            for t in targets:
                d = cls._haversine(cur_lat, cur_lng, t["lat"], t["lng"])
                if d < best_d:
                    best, best_d = t, d
            return best

        def collect_bike(t, cargo):
            nonlocal cur_lat, cur_lng, lifts
            cur_lat, cur_lng = t["lat"], t["lng"]
            if t["action"] == "COLLECT_TO_VAN":
                cargo += 1
                lifts += 1
            add_step(t["action"], f"Bike {t['bike_name']}",
                     f"{t['reason']} • Battery: {t['battery']}%", cargo,
                     {"bike_name": t["bike_name"], "bike_id": t["bike_id"]})
            return cargo

        # nearest-first collection within a leg
        def run_collect_leg_nearest():
            cargo = 0
            while pickups and cargo < cap:
                t = nearest(pickups)
                pickups.remove(t)
                cargo = collect_bike(t, cargo)
            return cargo

        def run_deploy_leg(load):
            nonlocal cur_lat, cur_lng, lifts
            cargo = load
            while cargo > 0 and dropoffs:
                t = nearest(dropoffs)
                deliver = min(cargo, t["deficit"])
                if deliver <= 0:
                    dropoffs.remove(t)
                    continue
                cur_lat, cur_lng = t["lat"], t["lng"]
                t["deficit"] -= deliver
                lifts += deliver
                add_step("DEPLOY_STOCK", f"Station #{t['station_id']}: {t['name']}",
                         f"Deploy {deliver} rentable bikes (Deficit left: {max(0, t['deficit'])})",
                         cargo - deliver,
                         {"station_id": t["station_id"], "station_name": t["name"],
                          "deploy_count": deliver, "deficit": max(0, t["deficit"])})
                cargo -= deliver
                if t["deficit"] <= 0:
                    dropoffs.remove(t)
            return cargo

        plan = {"collect": ["COLLECT"], "deploy": ["DEPLOY"], "both": ["COLLECT", "DEPLOY"]}[mode]
        plan_i = 0
        guard = max_legs * len(plan) + 4
        while guard > 0 and leg_no < max_legs:
            guard -= 1
            if not pickups and not (dropoffs and pool > 0):
                break
            kind = plan[plan_i % len(plan)]
            plan_i += 1

            if kind == "COLLECT":
                if not pickups:
                    continue
                leg_no += 1
                cur_lat, cur_lng = start_lat, start_lng
                cargo = run_collect_leg_nearest()
                if cargo > 0:
                    cur_lat, cur_lng = start_lat, start_lng
                    deposited += cargo
                    add_step("WAREHOUSE", "Return to warehouse",
                             f"Drop {cargo} collected bikes — van emptied for the next leg", 0,
                             {"warehouse_action": "DEPOSIT", "deposit_count": cargo})
                    legs.append({"leg": leg_no, "kind": "COLLECT", "loaded": 0, "deposited": cargo})
            else:
                if not dropoffs or pool <= 0:
                    continue
                leg_no += 1
                cur_lat, cur_lng = start_lat, start_lng
                load = min(cap, pool)
                pool -= load
                loaded_total += load
                add_step("WAREHOUSE", "Load at warehouse",
                         f"Load {load} rentable bikes (warehouse stock left: {pool})", load,
                         {"warehouse_action": "LOAD", "load_count": load})
                cargo = run_deploy_leg(load)
                legs.append({"leg": leg_no, "kind": "DEPLOY", "loaded": load, "deposited": 0})
                if cargo > 0:
                    cur_lat, cur_lng = start_lat, start_lng
                    add_step("WAREHOUSE", "Return to warehouse",
                             f"Return {cargo} undeployed bikes to the warehouse", 0,
                             {"warehouse_action": "DEPOSIT", "deposit_count": cargo, "note": "undeployed"})

        return {
            "associate_name": associate_name,
            "vehicle_type": vehicle_type,
            "mode": mode,
            "capacity": cap,
            "warehouse_stock_requested": stock_requested,
            "warehouse_stock_remaining": pool,
            "stock_clamped": bool(stock_requested > cap),
            "total_stops": len(manifest),
            "total_lifts": lifts,
            "deposited_total": deposited,
            "loaded_total": loaded_total,
            "legs": legs,
            "manifest": manifest,
            "remaining_pickups": len(pickups),
            "remaining_dropoffs": len(dropoffs),
            "truncated": bool(pickups or (dropoffs and pool > 0)),
            "max_legs": max_legs,
        }

    @staticmethod
    def _haversine(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
        R = 6371.0
        dlat = math.radians(lat2 - lat1)
        dlon = math.radians(lon2 - lon1)
        a = math.sin(dlat / 2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2)**2
        return R * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


# Alias for backward compatibility with app/main.py
FleetRebalanceOptimizer = ShiftDispatchOptimizer