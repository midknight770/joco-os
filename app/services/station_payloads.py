# app/services/station_payloads.py
"""Station/bike payload builders shared by the station, docks and fleet
endpoints (extracted from app.main)."""
from typing import List

from app.models import Bike, Station
from app.services.reconciler import build_station_bff_response


def build_bike_index(stations, all_bikes):
    """Resolve bikes to stations using TWO sources, in priority order:
    1. Dock-side telemetry — `station_ports.vehicle_id` from /stations/{id}
       (authoritative: the dock itself reports which bike is in it).
    2. The bike's own claim — `bikes.port_id`.

    A bike is attributed to the station that owns its port, regardless of the
    port's reported state. The dock `state` feed lags the bike feed, so
    restricting to OCCUPIED ports silently dropped bikes that had just docked
    (or whose dock state hadn't caught up), undercounting the station's rentable
    count vs legacy. Deduped by port so a bike is counted once."""
    port_by_id = {}
    port_to_station = {}
    for station in stations:
        for port in station.ports:
            port_by_id[port.id] = port
            port_to_station[port.id] = station.id

    bike_by_id = {b.id: b for b in all_bikes}

    bikes_by_port = {}
    bikes_by_station = {}
    seen_ports = set()

    def _attribute(port, bike):
        if port.id in bikes_by_port:
            return
        bikes_by_port[port.id] = bike
        if port.id not in seen_ports:
            seen_ports.add(port.id)
            station_id = port_to_station.get(port.id)
            if station_id is not None:
                bikes_by_station.setdefault(station_id, []).append(bike)

    for station in stations:
        for port in station.ports:
            if port.vehicle_id and port.vehicle_id in bike_by_id:
                _attribute(port, bike_by_id[port.vehicle_id])

    for bike in all_bikes:
        if not bike.port_id:
            continue
        port = port_by_id.get(bike.port_id)
        if port is not None:
            _attribute(port, bike)

    return bikes_by_port, bikes_by_station


def build_station_payload(station: Station, bikes: List[Bike], bikes_by_port: dict) -> dict:
    """Single builder shared by the station list and station detail endpoints."""
    bff = build_station_bff_response(station, bikes)

    reconciled_ports = []
    for port in station.ports:
        p_data = {
            "id": port.id,
            "state": port.state,
            "bike_id": None,
            "bike_name": None,
            "bike_battery": None,
            "bike_state": None,
            "is_rentable": False,
            # Dock-side telemetry (from /stations/{id} vehicleLatestState)
            "vehicle_id": port.vehicle_id,
            "vehicle_name": port.vehicle_name,
            "port_battery_pct": port.battery_pct,
            "iot_battery_pct": port.iot_battery_pct,
            "is_charging": port.is_charging,
            "is_docked": port.is_docked,
            "last_docked_at": port.last_docked_at.isoformat() if port.last_docked_at else None,
            "telemetry_updated_at": port.telemetry_updated_at.isoformat() if port.telemetry_updated_at else None,
        }
        bike = bikes_by_port.get(port.id)
        if port.state == "OCCUPIED" and bike is not None:
            p_data["bike_id"] = bike.id
            p_data["bike_name"] = bike.name
            p_data["bike_battery"] = bike.battery_pct
            p_data["bike_state"] = bike.service_state_code
            p_data["is_rentable"] = bike.is_available
        elif bike is None and port.vehicle_name:
            # Telemetry knows the bike even when the bike row's own port claim
            # is stale — surface it so the drawer matches legacy.
            p_data["bike_name"] = port.vehicle_name
            p_data["bike_battery"] = port.battery_pct
        reconciled_ports.append(p_data)

    bff["ports"] = reconciled_ports
    bff["branch_id"] = station.branch_id
    bff["branch_name"] = station.branch_name
    return bff
