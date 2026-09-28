import math
import logging
from typing import List, Dict, Any, Optional
from pydantic import BaseModel
from sqlalchemy.future import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.models import Bike, Station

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
        max_lifts: int = 30,
        vehicle_capacity: int = 24,
        initial_warehouse_stock: int = 15
    ) -> Dict[str, Any]:
        
        # 1. Harvest In-Field Pickup Candidates (outside depots)
        bikes_res = await db.execute(select(Bike))
        all_bikes = bikes_res.scalars().all()

        pickup_targets = []
        for b in all_bikes:
            lat = b.last_lat
            lng = b.last_lng
            if not lat or not lng or b.is_in_rental:
                continue

            is_low_batt = (b.battery_pct or 0) < 20
            is_defective = b.service_state_code in ["COLLECT", "SERVICE_WORKSHOP", "SERVICE_EXTERNAL", "SERVICE_ON_SITE"]
            is_hold = (
                b.is_admin_locked
                or b.dock_status == "ADMIN_DOCKED"
                or (b.legacy_dock_status or "").upper() == "ADMIN_DOCKED"
            )

            # GEOFENCE CHECK: Include bikes only if NOT physically inside depot
            if (is_low_batt or is_defective or is_hold) and not cls.is_inside_depot(lat, lng):
                action = "INSPECT_ON_SITE" if (b.service_state_code == "SERVICE_ON_SITE" and not is_low_batt) else "COLLECT_TO_VAN"
                pickup_targets.append({
                    "bike_id": b.id,
                    "bike_name": b.name,
                    "lat": lat,
                    "lng": lng,
                    "battery": b.battery_pct or 0,
                    "reason": b.service_state_code if not is_low_batt else "LOW_BATTERY (<20%)",
                    "action": action,
                    "station_id": b.station_id
                })

        # 2. Identify High-Deficit Replenishment Stations
        stations_res = await db.execute(select(Station))
        stations = stations_res.scalars().all()
        dropoff_targets = []

        for s in stations:
            if not s.lat or not s.lng or (s.total_docks or 0) == 0:
                continue

            occupied = s.last_human_audit_count or (s.total_docks * 0.4)
            ideal_stock = math.floor(s.total_docks * 0.65)
            deficit = int(ideal_stock - occupied)

            if deficit >= 3:
                dropoff_targets.append({
                    "station_id": s.id,
                    "name": s.name,
                    "lat": s.lat,
                    "lng": s.lng,
                    "deficit": deficit,
                    "action": "DEPLOY_STOCK"
                })

        # 3. Greedy Nearest Neighbor TSP with Lift & Volume Constraints
        current_lat = start_lat
        current_lng = start_lng
        current_van_cargo = min(initial_warehouse_stock, vehicle_capacity)
        total_lifts = 0

        manifest = []
        unvisited_pickups = list(pickup_targets)
        unvisited_drops = list(dropoff_targets)

        while (len(unvisited_pickups) > 0 or len(unvisited_drops) > 0) and total_lifts < max_lifts:
            can_pickup = (current_van_cargo < vehicle_capacity) and len(unvisited_pickups) > 0
            can_drop = (current_van_cargo > 0) and len(unvisited_drops) > 0

            next_stop = None
            next_type = None
            min_dist = float("inf")

            if can_pickup:
                for p in unvisited_pickups:
                    d = cls._haversine(current_lat, current_lng, p["lat"], p["lng"])
                    if d < min_dist:
                        min_dist = d
                        next_stop = p
                        next_type = "PICKUP"

            if can_drop and (not next_stop or min_dist > 1.8 or current_van_cargo >= (vehicle_capacity - 2)):
                for dr in unvisited_drops:
                    d = cls._haversine(current_lat, current_lng, dr["lat"], dr["lng"])
                    if d < min_dist:
                        min_dist = d
                        next_stop = dr
                        next_type = "DROPOFF"

            if not next_stop:
                break

            if next_type == "PICKUP":
                unvisited_pickups.remove(next_stop)
                current_lat = next_stop["lat"]
                current_lng = next_stop["lng"]

                if next_stop["action"] == "COLLECT_TO_VAN":
                    current_van_cargo += 1
                    total_lifts += 1

                manifest.append({
                    "step": len(manifest) + 1,
                    "type": next_stop["action"],
                    "target": f"Bike {next_stop['bike_name']}",
                    "bike_name": next_stop["bike_name"],
                    "details": f"{next_stop['reason']} • Battery: {next_stop['battery']}%",
                    "lat": current_lat,
                    "lng": current_lng,
                    "van_cargo": f"{current_van_cargo}/{vehicle_capacity}",
                    "total_lifts": total_lifts
                })
            else:
                unvisited_drops.remove(next_stop)
                current_lat = next_stop["lat"]
                current_lng = next_stop["lng"]

                drop_count = min(current_van_cargo, next_stop["deficit"], 5)
                current_van_cargo -= drop_count
                total_lifts += drop_count

                manifest.append({
                    "step": len(manifest) + 1,
                    "type": "DEPLOY_STOCK",
                    "target": f"Station #{next_stop['station_id']}: {next_stop['name']}",
                    "station_id": next_stop["station_id"],
                    "station_name": next_stop["name"],
                    "deploy_count": drop_count,
                    "deficit": next_stop["deficit"],
                    "details": f"Deploy {drop_count} rentable bikes (Deficit: {next_stop['deficit']})",
                    "lat": current_lat,
                    "lng": current_lng,
                    "van_cargo": f"{current_van_cargo}/{vehicle_capacity}",
                    "total_lifts": total_lifts
                })

        return {
            "associate_name": associate_name,
            "vehicle_type": vehicle_type,
            "total_stops": len(manifest),
            "total_lifts": total_lifts,
            "max_lift_ceiling": max_lifts,
            "final_van_cargo": current_van_cargo,
            "manifest": manifest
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