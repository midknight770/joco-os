# app/models.py
from sqlalchemy import Column, Integer, String, Boolean, Float, DateTime, ForeignKey, Text, Index
from sqlalchemy.orm import relationship
from datetime import datetime
from app.database import Base


class FleetEvent(Base):
    __tablename__ = "fleet_events"
    id = Column(Integer, primary_key=True, autoincrement=True)
    entity_type = Column(String(50), default="BIKE")
    entity_id = Column(String(100), nullable=False, index=True)
    source = Column(String(50), nullable=False)
    event_type = Column(String(50), nullable=False, index=True)
    payload = Column(Text, nullable=False)
    source_timestamp = Column(DateTime, nullable=False, index=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

    __table_args__ = (
        Index("ux_fleet_events_entity_ts_type", "entity_id", "source_timestamp", "event_type", unique=True),
    )


class Station(Base):
    __tablename__ = "stations"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(255), nullable=False)
    state = Column(String(50), default="Operational")
    address = Column(Text, nullable=True)
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)
    branch_id = Column(Integer, nullable=True, index=True)
    branch_name = Column(String(100), nullable=True)
    total_docks = Column(Integer, default=0)
    last_human_audit_count = Column(Integer, default=0)
    last_human_audit_ext = Column(Integer, default=0)
    last_human_audit_at = Column(DateTime, nullable=True)
    last_audit_photo_url = Column(Text, nullable=True)
    active_route_id = Column(String(100), nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    ports = relationship("StationPort", back_populates="station", cascade="all, delete-orphan")
    bikes = relationship("Bike", back_populates="station")


class StationPort(Base):
    __tablename__ = "station_ports"
    id = Column(String(50), primary_key=True)
    station_id = Column(Integer, ForeignKey("stations.id", ondelete="CASCADE"), nullable=False)
    state = Column(String(20), default="VACANT")
    is_faulty = Column(Boolean, default=False)
    bike_id = Column(Integer, nullable=True)
    # Per-dock vehicle telemetry from legacy /stations/{id} (vehicleLatestState)
    vehicle_id = Column(Integer, nullable=True, index=True)
    vehicle_name = Column(String(50), nullable=True)
    battery_pct = Column(Integer, nullable=True)
    iot_battery_pct = Column(Integer, nullable=True)
    is_charging = Column(Boolean, nullable=True)
    is_docked = Column(Boolean, nullable=True)
    last_docked_at = Column(DateTime, nullable=True)
    telemetry_updated_at = Column(DateTime, nullable=True)
    last_updated = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    station = relationship("Station", back_populates="ports")


class Bike(Base):
    __tablename__ = "bikes"

    # ============================================================
    # 1. IDENTITY
    # ============================================================
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(50), unique=True, nullable=False)
    vin = Column(String(100), nullable=True)
    iot_imei = Column(String(50), nullable=True)
    ble_key = Column(String(50), nullable=True)
    branch_name = Column(String(100), default="New York City")
    address = Column(Text, nullable=True)

    # ============================================================
    # 2. LOCAL GROUND TRUTH (JOCO Supreme Authority)
    # ============================================================
    service_state_code = Column(String(50), default="FUNCTIONAL")
    is_available = Column(Boolean, default=False)
    dock_status = Column(String(50), default="UNDOCKED")
    legacy_dock_status = Column(String(50), nullable=True)
    station_id = Column(Integer, ForeignKey("stations.id"), nullable=True)
    in_custody_of = Column(String(100), nullable=True)

    # ============================================================
    # 3. LOCAL PINNING SHIELD
    # ============================================================
    is_locally_pinned = Column(Boolean, default=False)
    local_override_source = Column(String(50), nullable=True)
    local_override_reason = Column(String(255), nullable=True)
    last_status_override_at = Column(DateTime, nullable=True)

    # ============================================================
    # 4. LEGACY SHADOW & CAUSAL ANCHOR
    # ============================================================
    legacy_service_state_code = Column(String(50), nullable=True)
    legacy_last_synced_at = Column(DateTime, nullable=True)
    last_trip_end_at = Column(DateTime, nullable=True)
    legacy_available = Column(Boolean, nullable=True)          # 🔥 NEW: legacy's own available flag

    # ============================================================
    # 5. PROTECTIVE SHIELDS & SAFETY HOLDS
    # ============================================================
    is_admin_locked = Column(Boolean, default=False)
    admin_lock_reason = Column(String(255), nullable=True)
    has_contradiction = Column(Boolean, default=False)
    contradiction_details = Column(String(255), nullable=True)

    # ============================================================
    # 6. HARDWARE TELEMETRY
    # ============================================================
    is_online = Column(Boolean, default=True)
    last_online = Column(DateTime, nullable=True)
    battery_pct = Column(Integer, default=0)
    estimated_range_km = Column(Float, default=0.0)
    odometer_km = Column(Float, default=0.0)
    lock_state = Column(String(20), default="LOCKED")
    hub_lock_state = Column(String(20), default="LOCKED")
    charging_state = Column(String(30), default="NOT_CHARGING")
    is_in_rental = Column(Boolean, default=False)

    # ============================================================
    # 7. EXTENDED IoT MODULE FIELDS
    # ============================================================
    ble_broadcast_name = Column(String(50), nullable=True)
    firmware_id = Column(Integer, nullable=True)
    iccid = Column(String(50), nullable=True)

    # ============================================================
    # 8. EXTENDED TELEMETRY FROM vehicleLatestState
    # ============================================================
    iot_battery_pct = Column(Integer, nullable=True)
    speed_kmh = Column(Float, default=0.0)
    port_id = Column(String(50), nullable=True)
    last_docked_at = Column(DateTime, nullable=True)
    last_locked_at = Column(DateTime, nullable=True)
    last_moved_at = Column(DateTime, nullable=True)
    is_battery_locked = Column(Boolean, default=True)

    # ============================================================
    # 9. RENTAL / CUSTOMER CONTEXT
    # ============================================================
    rental_state = Column(String(30), nullable=True)
    customer_id = Column(Integer, nullable=True)

    # ============================================================
    # 10. GEOSPATIAL
    # ============================================================
    last_lat = Column(Float, nullable=True)
    last_lng = Column(Float, nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # ============================================================
    # 11. LEGACY SYNC STATE (local record disagrees with legacy)
    # ============================================================
    sync_state = Column(String(20), default="IN_SYNC")
    sync_state_reason = Column(String(255), nullable=True)
    sync_state_at = Column(DateTime, nullable=True)

    station = relationship("Station", back_populates="bikes")


class MaintenanceTicket(Base):
    __tablename__ = "maintenance_tickets"
    id = Column(Integer, primary_key=True, autoincrement=True)
    bike_id = Column(Integer, ForeignKey("bikes.id"), nullable=False)
    bike_name = Column(String(50), nullable=False)
    mechanic_name = Column(String(100), nullable=False)
    fix_type = Column(String(100), nullable=False)
    parts_replaced = Column(Text, nullable=True)
    notes = Column(Text, nullable=True)
    status_before = Column(String(50), nullable=False)
    status_after = Column(String(50), nullable=False)
    resolved_on_site = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class RawFieldLog(Base):
    __tablename__ = "raw_field_logs"
    id = Column(Integer, primary_key=True, autoincrement=True)
    slack_msg_id = Column(String(100), unique=True, nullable=False)
    route_thread_id = Column(String(100), nullable=True)
    associate_name = Column(String(100), nullable=False)
    station_id = Column(Integer, ForeignKey("stations.id"), nullable=False)
    raw_text = Column(Text, nullable=False)
    parsed_payload = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class Customer(Base):
    __tablename__ = "customers"
    id = Column(Integer, primary_key=True)
    first_name = Column(String(100), nullable=True)
    last_name = Column(String(100), nullable=True)
    email = Column(String(255), nullable=True)
    phone = Column(String(40), nullable=True)
    # Support/ops telemetry (legacy /dashboard/customers)
    account_status = Column(String(30), nullable=True, index=True)
    suspension_reason = Column(String(255), nullable=True)
    suspension_code = Column(String(40), nullable=True)
    suspension_notes = Column(Text, nullable=True)
    email_verified = Column(Boolean, nullable=True)
    phone_verified = Column(Boolean, nullable=True)
    identity_verified = Column(Boolean, nullable=True)
    identity_verification_status = Column(String(40), nullable=True)
    home_branch_id = Column(Integer, nullable=True)
    partner_name = Column(String(100), nullable=True)
    outstanding_debt = Column(Float, nullable=True)
    date_of_birth = Column(DateTime, nullable=True)
    signed_terms = Column(Boolean, nullable=True)
    received_helmet_vest = Column(Boolean, nullable=True)
    registration_status = Column(String(40), nullable=True)
    email_updates = Column(Boolean, nullable=True)
    text_updates = Column(Boolean, nullable=True)
    commands_blocked = Column(Boolean, nullable=True)
    registered_at = Column(DateTime, nullable=True)
    first_rental_started_at = Column(DateTime, nullable=True)
    last_login = Column(DateTime, nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class Rental(Base):
    __tablename__ = "rentals"
    id = Column(Integer, primary_key=True)
    customer_id = Column(Integer, ForeignKey("customers.id"), nullable=True, index=True)
    bike_id = Column(Integer, ForeignKey("bikes.id"), nullable=True, index=True)
    customer_pass_id = Column(Integer, nullable=True)
    status = Column(String(20), nullable=True, index=True)
    started_at = Column(DateTime, nullable=True, index=True)
    ended_at = Column(DateTime, nullable=True)
    current_period_started_at = Column(DateTime, nullable=True)
    total_battery_changes = Column(Integer, default=0)
    late_fee_charged_at = Column(DateTime, nullable=True)
    last_auto_renewal_at = Column(DateTime, nullable=True)
    last_auto_renewal_pass_id = Column(Integer, nullable=True)
    duration_minutes = Column(Integer, nullable=True)
    start_lat = Column(Float, nullable=True)
    start_lng = Column(Float, nullable=True)
    end_lat = Column(Float, nullable=True)
    end_lng = Column(Float, nullable=True)
    start_station_id = Column(Integer, nullable=True, index=True)
    end_station_id = Column(Integer, nullable=True, index=True)
    start_station_type = Column(String(50), nullable=True)
    end_station_type = Column(String(50), nullable=True)
    start_mileage = Column(Integer, nullable=True)
    end_mileage = Column(Integer, nullable=True)
    distance_meters = Column(Integer, nullable=True)
    validation_failure_reason = Column(String(255), nullable=True)
    unlock_attempts = Column(Integer, default=0)
    end_confirmation_started_at = Column(DateTime, nullable=True)
    idempotency_key = Column(String(100), nullable=True)
    reservation_expires_at = Column(DateTime, nullable=True)
    reservation_extension_count = Column(Integer, default=0)
    branch_id = Column(Integer, nullable=True)
    imported_at = Column(DateTime, nullable=True)
    pass_name = Column(String(100), nullable=True)
    pass_type = Column(String(50), nullable=True)
    purchase_id = Column(Integer, nullable=True)
    pass_base_price = Column(Float, nullable=True)
    pass_tax_amount = Column(Float, nullable=True)
    pass_total_paid = Column(Float, nullable=True)
    pass_price_checked_at = Column(DateTime, nullable=True)
    overage_json = Column(Text, nullable=True)
    overage_total = Column(Float, nullable=True)
    start_station_address = Column(Text, nullable=True)
    end_station_address = Column(Text, nullable=True)
    legacy_created_at = Column(DateTime, nullable=True)
    legacy_updated_at = Column(DateTime, nullable=True, index=True)
    synced_at = Column(DateTime, default=datetime.utcnow)


class RentalTrack(Base):
    __tablename__ = "rental_tracks"
    rental_id = Column(Integer, ForeignKey("rentals.id", ondelete="CASCADE"), primary_key=True)
    polyline = Column(Text, nullable=True)
    captured_at = Column(DateTime, default=datetime.utcnow, index=True)
    expires_at = Column(DateTime, nullable=True, index=True)


class SyncState(Base):
    __tablename__ = "sync_state"
    key = Column(String(50), primary_key=True)
    value = Column(Text, nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class AuditRun(Base):
    __tablename__ = "audit_runs"
    id = Column(Integer, primary_key=True, autoincrement=True)
    scope = Column(String(30), default="ALL")
    started_at = Column(DateTime, default=datetime.utcnow, index=True)
    finished_at = Column(DateTime, nullable=True)
    entities_checked = Column(Integer, default=0)
    fields_checked = Column(Integer, default=0)
    matches = Column(Integer, default=0)
    intentional = Column(Integer, default=0)
    stale = Column(Integer, default=0)
    drift = Column(Integer, default=0)


class AuditFinding(Base):
    __tablename__ = "audit_findings"
    id = Column(Integer, primary_key=True, autoincrement=True)
    run_id = Column(Integer, ForeignKey("audit_runs.id"), nullable=True, index=True)
    entity_type = Column(String(20), nullable=False, index=True)
    entity_id = Column(String(60), nullable=False, index=True)
    entity_name = Column(String(100), nullable=True)
    field = Column(String(40), nullable=False)
    local_value = Column(Text, nullable=True)
    legacy_value = Column(Text, nullable=True)
    classification = Column(String(20), nullable=False, index=True)
    detail = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)


class VehicleDamage(Base):
    __tablename__ = "vehicle_damages"
    id = Column(Integer, primary_key=True)
    rental_id = Column(Integer, nullable=True)
    vehicle_id = Column(Integer, ForeignKey("bikes.id"), nullable=True, index=True)
    customer_id = Column(Integer, nullable=True, index=True)
    user_id = Column(Integer, nullable=True)
    damaged_parts_json = Column(Text, nullable=True)
    image_urls_json = Column(Text, nullable=True)
    notes = Column(Text, nullable=True)
    status = Column(String(30), nullable=True, index=True)
    severity = Column(String(30), nullable=True)
    dispatched_task_id = Column(Integer, nullable=True)
    reviewed_by_id = Column(Integer, nullable=True)
    reviewed_at = Column(DateTime, nullable=True)
    branch_id = Column(Integer, nullable=True)
    created_at = Column(DateTime, nullable=True)
    updated_at = Column(DateTime, nullable=True, index=True)
    synced_at = Column(DateTime, default=datetime.utcnow)


class TripReport(Base):
    """Locally-generated 6-hour recovery report (Trip Watch).

    Mirrors the WhatsApp 'NEW YORK - 6 HOUR REPORT': a snapshot of every active
    rental older than the threshold, bucketed NEED TO RECOVER vs NO ACTION.
    Generated from the local mirror only; legacy is never written.
    """
    __tablename__ = "trip_reports"
    id = Column(Integer, primary_key=True, autoincrement=True)
    generated_at = Column(DateTime, default=datetime.utcnow, index=True)
    trigger = Column(String(20), default="scheduled")
    total_trips = Column(Integer, default=0)
    needs_recovery = Column(Integer, default=0)
    no_action = Column(Integer, default=0)
    rows = relationship("TripReportRow", back_populates="report", cascade="all, delete-orphan")


class TripReportRow(Base):
    __tablename__ = "trip_report_rows"
    id = Column(Integer, primary_key=True, autoincrement=True)
    report_id = Column(Integer, ForeignKey("trip_reports.id", ondelete="CASCADE"), nullable=False, index=True)
    rental_id = Column(Integer, nullable=True, index=True)
    bike_id = Column(Integer, nullable=False, index=True)
    bike_name = Column(String(50), nullable=False)
    customer_email = Column(String(255), nullable=True)
    started_at = Column(DateTime, nullable=True)
    age_seconds = Column(Integer, nullable=True)
    bucket = Column(String(20), nullable=False, index=True)
    service_state_code = Column(String(50), nullable=True)
    battery_pct = Column(Integer, nullable=True)
    is_online = Column(Boolean, default=True)
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)
    address = Column(Text, nullable=True)
    call_outcome = Column(String(30), nullable=True)
    outcome_notes = Column(Text, nullable=True)
    report = relationship("TripReport", back_populates="rows")


class BikeInsight(Base):
    """Derived layer (Pillar 1/4): believed state + confidence + evidence,
    health score and anomalies. Recomputed by the insights engine; endpoints
    read snapshots instead of recomputing per request."""
    __tablename__ = "bike_insights"
    bike_id = Column(Integer, primary_key=True)
    bike_name = Column(String(50), nullable=False, index=True)
    believed_state = Column(String(30), nullable=False, index=True)
    confidence = Column(Float, default=0.0)
    health_score = Column(Float, default=100.0)
    anomaly_score = Column(Float, default=0.0)
    signals = Column(Text, nullable=True)     # JSON list of flags/evidence
    anomalies = Column(Text, nullable=True)   # JSON list of anomaly codes
    evidence = Column(Text, nullable=True)    # JSON list of {signal, value, age_minutes}
    flag_type = Column(String(20), nullable=True)
    is_in_rental = Column(Boolean, default=False)
    battery_pct = Column(Integer, nullable=True)
    is_online = Column(Boolean, nullable=True)
    service_state_code = Column(String(50), nullable=True)
    station_id = Column(Integer, nullable=True)
    last_lat = Column(Float, nullable=True)
    last_lng = Column(Float, nullable=True)
    address = Column(Text, nullable=True)
    prev_state = Column(String(30), nullable=True)
    state_changed_at = Column(DateTime, nullable=True)
    computed_at = Column(DateTime, default=datetime.utcnow, index=True)


class StationForecast(Base):
    """Derived layer (Pillar 3): demand curve + projected stock for each station."""
    __tablename__ = "station_forecasts"
    station_id = Column(Integer, primary_key=True)
    name = Column(String(255), nullable=True)
    total_docks = Column(Integer, default=0)
    occupied_now = Column(Integer, default=0)
    rentable_now = Column(Integer, default=0)
    forecast = Column(Text, nullable=True)         # JSON: [{hour, demand_out, demand_in, projected_rentable}]
    demand_curve = Column(Text, nullable=True)     # JSON: hour-of-week means
    stockout_at = Column(DateTime, nullable=True)
    overcapacity_at = Column(DateTime, nullable=True)
    already_low = Column(Boolean, default=False)
    history_rentals = Column(Integer, default=0)
    confidence = Column(Float, default=0.0)
    computed_at = Column(DateTime, default=datetime.utcnow, index=True)


class FlagSla(Base):
    """Derived layer (Pillar 2): aging + SLA for every open support flag."""
    __tablename__ = "flag_sla"
    bike_id = Column(Integer, primary_key=True)
    bike_name = Column(String(50), nullable=False)
    flag_type = Column(String(20), nullable=False, index=True)
    opened_at = Column(DateTime, nullable=True)
    age_minutes = Column(Integer, nullable=True)
    sla_minutes = Column(Integer, nullable=True)
    breached = Column(Boolean, default=False, index=True)
    critical = Column(Boolean, default=False)
    action_count = Column(Integer, default=0)
    last_action_at = Column(DateTime, nullable=True)
    service_state_code = Column(String(50), nullable=True)
    station_id = Column(Integer, nullable=True)
    computed_at = Column(DateTime, default=datetime.utcnow)