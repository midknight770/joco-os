import httpx
import asyncio
from datetime import datetime
from typing import Optional, Dict, Any
from app.config import settings

class ReverseWriteBackAdapter:
    STATE_ID_MAP = {
        "FUNCTIONAL": 3,
        "SERVICE_EXTERNAL": 4,
        "SERVICE_ON_SITE": 5,
        "COLLECT": 6,
        "LOST_STOLEN": 7
    }

    @classmethod
    async def push_status_update_to_legacy(
        cls, 
        bike_internal_id: int, 
        target_state_code: str,
        note: Optional[str] = "Updated via JOCO OS Field Bridge"
    ) -> Dict[str, Any]:
        token = getattr(settings, "LEGACY_AUTH_TOKEN", None)
        base_url = getattr(settings, "LEGACY_API_BASE", "https://api.jocofleet.com/api")
        target_state_id = cls.STATE_ID_MAP.get(target_state_code.upper(), 3)

        payload = {
            "serviceStateId": target_state_id,
            "note": note,
            "updatedAt": datetime.utcnow().isoformat() + "Z"
        }

        if not token:
            print(f"📡 [Write-Back SIMULATED] Would PUT to {base_url}/vehicles/{bike_internal_id} with stateId {target_state_id}")
            return {
                "status": "simulated_success",
                "mode": "DRY_RUN",
                "target_id": bike_internal_id,
                "applied_state_id": target_state_id,
                "timestamp": datetime.utcnow().isoformat()
            }

        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json"
        }

        async with httpx.AsyncClient(timeout=8.0) as client:
            for attempt in range(3):
                try:
                    res = await client.put(f"{base_url}/vehicles/{bike_internal_id}", json=payload, headers=headers)
                    if res.status_code in [200, 204]:
                        return {"status": "synced_to_legacy", "bike_id": bike_internal_id}
                except Exception:
                    await asyncio.sleep(1.0 * (attempt + 1))

        return {"status": "writeback_error"}
