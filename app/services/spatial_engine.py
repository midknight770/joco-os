import math
from datetime import datetime
from typing import List, Dict, Any, Optional
from pydantic import BaseModel, Field

class SpatialPoint(BaseModel):
    lat: float
    lng: float
    timestamp: datetime = Field(default_factory=datetime.utcnow)

class StationGeofence(BaseModel):
    station_id: int
    name: str
    lat: float
    lng: float
    radius_meters: float = 35.0

class SpatialClassification(BaseModel):
    bike_name: str
    coordinates: Dict[str, float]
    classification: str # 'IN_STATION' | 'PROXIMITY_DUMPED' | 'IN_TRANSIT' | 'MISPLACED'
    nearest_station_id: Optional[int] = None
    nearest_station_name: Optional[str] = None
    distance_to_station_meters: float
    is_jitter_anomaly: bool = False

class SpatialIntelligenceEngine:
    EARTH_RADIUS_METERS: float = 6371000.0

    @classmethod
    def calculate_distance_meters(cls, lat1: float, lng1: float, lat2: float, lng2: float) -> float:
        dlat = math.radians(lat2 - lat1)
        dlng = math.radians(lng2 - lng1)
        a = math.sin(dlat / 2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2)**2
        c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
        return round(cls.EARTH_RADIUS_METERS * c, 1)

    @classmethod
    def is_jitter_jump(
        cls, 
        prev_lat: Optional[float], 
        prev_lng: Optional[float], 
        prev_time: Optional[datetime],
        curr_lat: float, 
        curr_lng: float, 
        curr_time: datetime,
        max_speed_kmh: float = 50.0
    ) -> bool:
        if not prev_lat or not prev_lng or not prev_time:
            return False

        dist_m = cls.calculate_distance_meters(prev_lat, prev_lng, curr_lat, curr_lng)
        dt_seconds = (curr_time - prev_time).total_seconds()
        
        if dt_seconds <= 0:
            return False

        speed_kmh = (dist_m / dt_seconds) * 3.6
        return speed_kmh > max_speed_kmh

    @classmethod
    def classify_bike_position(
        cls,
        bike_name: str,
        dock_status: str,
        lat: Optional[float],
        lng: Optional[float],
        stations: List[StationGeofence]
    ) -> SpatialClassification:
        if not lat or not lng:
            return SpatialClassification(
                bike_name=bike_name,
                coordinates={"lat": 0.0, "lng": 0.0},
                classification="UNKNOWN_NO_GPS",
                distance_to_station_meters=99999.0
            )

        nearest_station: Optional[StationGeofence] = None
        min_dist = float('inf')

        for st in stations:
            dist = cls.calculate_distance_meters(lat, lng, st.lat, st.lng)
            if dist < min_dist:
                min_dist = dist
                nearest_station = st

        radius = nearest_station.radius_meters if nearest_station else 35.0
        if dock_status == "DOCKED" and min_dist <= radius:
            classification = "IN_STATION"
        elif dock_status == "IN_VAN":
            classification = "IN_TRANSIT"
        elif min_dist <= radius:
            classification = "PROXIMITY_DUMPED"
        else:
            classification = "MISPLACED"

        return SpatialClassification(
            bike_name=bike_name,
            coordinates={"lat": lat, "lng": lng},
            classification=classification,
            nearest_station_id=nearest_station.station_id if nearest_station else None,
            nearest_station_name=nearest_station.name if nearest_station else None,
            distance_to_station_meters=min_dist
        )
