"""Canonical domain enums, state sets and thresholds.

These literals were previously retyped across the syncer, reconciler, optimizer,
routers and analytics layers, which made it easy for the definitions to drift.
Import from here instead of re-typing a raw string or magic number.
"""
from enum import Enum


class ServiceState(str, Enum):
    FUNCTIONAL = "FUNCTIONAL"
    COLLECT = "COLLECT"
    SERVICE_WORKSHOP = "SERVICE_WORKSHOP"
    SERVICE_EXTERNAL = "SERVICE_EXTERNAL"
    SERVICE_ON_SITE = "SERVICE_ON_SITE"
    INSPECT = "INSPECT"
    LOST = "LOST"


class DockStatus(str, Enum):
    DOCKED = "DOCKED"
    DOCKED_UNASSIGNED = "DOCKED_UNASSIGNED"
    UNDOCKED = "UNDOCKED"
    ADMIN_DOCKED = "ADMIN_DOCKED"
    IN_VAN = "IN_VAN"


FUNCTIONAL = ServiceState.FUNCTIONAL.value

BROKEN_SERVICE_STATES = frozenset({
    ServiceState.COLLECT.value,
    ServiceState.SERVICE_WORKSHOP.value,
    ServiceState.SERVICE_EXTERNAL.value,
    ServiceState.SERVICE_ON_SITE.value,
})

ATTENTION_SERVICE_STATES = frozenset({
    ServiceState.COLLECT.value,
    ServiceState.SERVICE_ON_SITE.value,
    ServiceState.INSPECT.value,
})

RETRIEVE_SERVICE_STATES = frozenset({
    ServiceState.COLLECT.value,
    ServiceState.INSPECT.value,
    ServiceState.LOST.value,
})

FLAGGED_SERVICE_STATES = frozenset(
    BROKEN_SERVICE_STATES | ATTENTION_SERVICE_STATES
)

RENTABLE_DOCK_STATES = frozenset({
    DockStatus.DOCKED.value,
    DockStatus.DOCKED_UNASSIGNED.value,
})

FLAG_LABELS = {
    ServiceState.COLLECT.value: "Collect",
    ServiceState.SERVICE_ON_SITE.value: "Service On Site",
    ServiceState.INSPECT.value: "Inspect",
    "ADMIN_DOCK": "Admin Dock",
}

LOW_BATTERY_PCT = 20
MIN_RENTABLE_BATTERY_PCT = 20
ESTIMATED_RANGE_KM_PER_PCT = 0.55

DEFAULT_VEHICLE_CAPACITY = 24
DEFAULT_MAX_LEGS = 4
LIFT_CEILING = 30
