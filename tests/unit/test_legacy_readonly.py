"""The legacy Jocofleet API is strictly read-only.

The one shared client must reject any non-GET method before it touches the
network, so no code path can ever write back to legacy.
"""
import pytest

from app.services.legacy_syncer import request_with_auth_retry


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE", "post", "delete"])
async def test_legacy_client_rejects_non_get_methods(method):
    with pytest.raises(ValueError):
        await request_with_auth_retry(method, "https://api.jocofleet.com/api/anything")
