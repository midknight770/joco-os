# app/services/route_text.py
"""Turn a dispatch manifest into the field team's Slack 'route' format.

The field channel uses a compact, human format:

    Route: @Risheet Senapathy
    U-Haul (empty)

    • Exchange collects
    • W14 SOS (1)
    • E27 SOS (2)
    • E30 check
    • W29&11 SOS (1)
    • TEEWXB
    • TG9A58

Station short labels (W29, E27, W29&11) are derived from the legacy station
name; supervisors can edit the text before sending.
"""
import re

_DIR_STREET = re.compile(r"\b([WE])\s?(\d{1,3})\s*(?:st|nd|rd|th)\b", re.IGNORECASE)
_AVE = re.compile(r"\b(\d{1,2})\s*(?:st|nd|rd|th)?\s*(?:ave|avenue)\b", re.IGNORECASE)
_BROADWAY = re.compile(r"\bbroadway\b", re.IGNORECASE)
_STATION_NUM = re.compile(r"Station\s*#(\d+)", re.IGNORECASE)

VEHICLE_LABELS = {
    "TRUCK": "Box truck",
    "UHAUL": "U-Haul",
    "VAN": "Van",
}


def derive_station_label(name: str, station_id: int = None) -> str:
    """Best-effort 'W29&11' style label from a legacy station name."""
    if not name:
        return f"St#{station_id}" if station_id else "Station"
    street = _DIR_STREET.search(name)
    avenue = _AVE.search(name)
    if street:
        label = f"{street.group(1).upper()}{street.group(2)}"
        if avenue:
            label = f"{label}&{avenue.group(1)}"
        return label
    if avenue:
        return f"Ave{avenue.group(1)}"
    if _BROADWAY.search(name):
        return "Bway"
    m = _STATION_NUM.search(name)
    if m:
        return f"St#{m.group(1)}"
    if station_id:
        return f"St#{station_id}"
    return name[:10]


def _bike_code(target: str) -> str:
    """'Bike 9AVR36' -> '9AVR36'."""
    if not target:
        return "?"
    return target.replace("Bike ", "").strip()


def format_slack_route(
    result: dict,
    associate: str = None,
    vehicle_type: str = None,
    initial_stock: int = None,
) -> str:
    """Render the manifest in the field team's Slack route format."""
    assoc = associate or result.get("associate_name") or "associate"
    vtype = vehicle_type or result.get("vehicle_type") or "UHAUL"
    vehicle = VEHICLE_LABELS.get(str(vtype).upper(), str(vtype))
    if initial_stock is not None:
        vehicle += " (empty)" if int(initial_stock) == 0 else f" ({initial_stock} on board)"
    mode_labels = {
        "collect": "collections only",
        "deploy": "deployments only",
        "both": "collections + deployments",
    }
    mode_label = mode_labels.get(result.get("mode"))
    if mode_label:
        vehicle += f" · {mode_label}"

    lines = [f"Route: @{assoc}", vehicle, ""]

    manifest = result.get("manifest", []) or []
    kind_by_leg = {}
    for step in manifest:
        leg = step.get("leg")
        if leg is None:
            continue
        if step.get("type") in ("COLLECT_TO_VAN", "INSPECT_ON_SITE"):
            kind_by_leg[leg] = "collections"
        elif step.get("type") == "DEPLOY_STOCK":
            kind_by_leg.setdefault(leg, "deployments")

    current_leg = None
    for step in manifest:
        leg = step.get("leg")
        if leg is not None and leg != current_leg:
            current_leg = leg
            kind = kind_by_leg.get(leg, "route")
            lines.append(f"LEG {leg} — {kind}")

        stype = step.get("type")
        if stype == "WAREHOUSE":
            action = step.get("warehouse_action")
            count = step.get("deposit_count") or step.get("load_count") or 0
            if action == "DEPOSIT":
                lines.append(f"↩ warehouse — drop {count}")
            else:
                pool_left = result.get("warehouse_stock_remaining")
                lines.append(f"⤴ warehouse — load {count} (stock left {pool_left})")
        elif stype == "DEPLOY_STOCK":
            label = derive_station_label(
                step.get("station_name") or step.get("target") or "",
                step.get("station_id"),
            )
            count = step.get("deploy_count")
            lines.append(f"• {label} SOS ({count if count is not None else '?'})")
        elif stype == "INSPECT_ON_SITE":
            lines.append(f"• {_bike_code(step.get('bike_name') or step.get('target'))} check")
        else:  # COLLECT_TO_VAN
            lines.append(f"• {_bike_code(step.get('bike_name') or step.get('target'))}")

    if len(lines) == 3:
        lines.append("(no stops — nothing to collect or deploy)")
    return "\n".join(lines)
