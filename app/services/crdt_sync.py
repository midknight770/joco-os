from datetime import datetime
from typing import List, Dict, Any, Optional
from pydantic import BaseModel, Field
from sqlalchemy import select
from app.database import AsyncSessionLocal
from app.models import Bike, Station, RawFieldLog

class OfflineEventPayload(BaseModel):
    event_id: str = Field(description="Unique UUID generated on mobile device")
    device_id: str = Field(description="Driver device identifier e.g. DEV-RISHEET-01")
    sequence_id: int = Field(description="Monotonically increasing sequence number per device")
    client_timestamp: datetime = Field(description="Timestamp when action occurred offline")
    event_type: str = Field(description="DOCK_BIKE | UNDOCK_BIKE | STATUS_CHANGE | AUDIT_STATION")
    station_id: Optional[int] = None
    bike_name: Optional[str] = None
    target_state: Optional[str] = None
    metadata_payload: Dict[str, Any] = Field(default_factory=dict)

class BatchOfflineSyncRequest(BaseModel):
    associate_name: str
    events: List[OfflineEventPayload]

class BatchSyncResult(BaseModel):
    total_received: int
    applied_count: int
    deduplicated_count: int
    out_of_order_reconciled: int
    reconciled_at: datetime = Field(default_factory=datetime.utcnow)

class OfflineCRDTReconciler:
    @classmethod
    def _strip_tz(cls, dt: Optional[datetime]) -> Optional[datetime]:
        """Ensures all datetime comparisons are offset-naive UTC."""
        if dt is None:
            return None
        return dt.replace(tzinfo=None) if dt.tzinfo else dt

    @classmethod
    async def process_offline_batch(cls, batch: BatchOfflineSyncRequest, broadcast_callback=None) -> BatchSyncResult:
        if not batch.events:
            return BatchSyncResult(total_received=0, applied_count=0, deduplicated_count=0, out_of_order_reconciled=0)

        sorted_events = sorted(batch.events, key=lambda e: (e.sequence_id, cls._strip_tz(e.client_timestamp)))

        applied = 0
        deduped = 0
        reconciled_ooo = 0

        async with AsyncSessionLocal() as session:
            for ev in sorted_events:
                dup_check = await session.execute(
                    select(RawFieldLog).where(RawFieldLog.slack_msg_id == ev.event_id)
                )
                if dup_check.scalar_one_or_none():
                    deduped += 1
                    continue

                client_ts = cls._strip_tz(ev.client_timestamp)

                if ev.event_type == "STATUS_CHANGE" and ev.bike_name and ev.target_state:
                    b_res = await session.execute(select(Bike).where(Bike.name == ev.bike_name))
                    bike = b_res.scalar_one_or_none()
                    if bike:
                        bike_ts = cls._strip_tz(bike.updated_at)
                        if not bike_ts or client_ts >= bike_ts:
                            bike.service_state_code = ev.target_state.upper()
                            bike.updated_at = client_ts
                            applied += 1
                        else:
                            reconciled_ooo += 1

                elif ev.event_type == "DOCK_BIKE" and ev.bike_name and ev.station_id:
                    b_res = await session.execute(select(Bike).where(Bike.name == ev.bike_name))
                    bike = b_res.scalar_one_or_none()
                    if bike:
                        bike.station_id = ev.station_id
                        bike.dock_status = "DOCKED"
                        bike.in_custody_of = None
                        bike.updated_at = client_ts
                        applied += 1

                elif ev.event_type == "UNDOCK_BIKE" and ev.bike_name:
                    b_res = await session.execute(select(Bike).where(Bike.name == ev.bike_name))
                    bike = b_res.scalar_one_or_none()
                    if bike:
                        bike.station_id = None
                        bike.dock_status = "IN_VAN"
                        bike.in_custody_of = batch.associate_name
                        bike.updated_at = client_ts
                        applied += 1

                log_entry = RawFieldLog(
                    slack_msg_id=ev.event_id,
                    route_thread_id=f"offline_stream_{ev.device_id}",
                    associate_name=batch.associate_name,
                    station_id=ev.station_id or 133,
                    raw_text=f"[OFFLINE SEQ #{ev.sequence_id}] {ev.event_type} on {ev.bike_name}",
                    parsed_payload=ev.model_dump(mode="json")
                )
                session.add(log_entry)

            await session.commit()

        return BatchSyncResult(
            total_received=len(batch.events),
            applied_count=applied,
            deduplicated_count=deduped,
            out_of_order_reconciled=reconciled_ooo
        )