from pydantic import BaseModel, Field
from typing import Optional, List, Dict, Any

# 1. Used by app/services/parser.py
class FieldReportAST(BaseModel):
    station_id: int
    station_name_raw: str
    functional_deployed: int = 0
    service_external: int = 0
    sos_cleared: int = 0
    collected: int = 0
    station_cleaned: bool = False
    photo_url: Optional[str] = None
    confidence_score: float = 1.0

# 2. Used by app/main.py (Slack Ingress)
class SlackEventPayload(BaseModel):
    client_msg_id: str
    route_thread_id: str
    user_name: str
    text: str
    photo_url: Optional[str] = None

# 3. Used by BFF Station Endpoints
class StationBFFResponse(BaseModel, extra="allow"):
    id: int
    name: str
    total_docks: int
    business_snapshot: Dict[str, Any]

# 4. Used by Fleet Operations Endpoints
class BikeStatusUpdateRequest(BaseModel):
    service_state_code: str
    mechanic_notes: Optional[str] = None

class BikeDockActionRequest(BaseModel):
    bike_name: str
    station_id: int
    port_id: Optional[str] = None

# 5. Used by Maintenance Work Orders
class MaintenanceTicketCreate(BaseModel):
    bike_name: str
    mechanic_name: str
    fix_type: str
    parts_replaced: Optional[str] = None
    notes: Optional[str] = None
    set_status_to: str = "FUNCTIONAL"

class MaintenanceTicketResponse(BaseModel, extra="allow"):
    id: int
    bike_id: int
    bike_name: str
    mechanic_name: str
    fix_type: str
    status_before: str
    status_after: str
    created_at: Any

    class Config:
        from_attributes = True