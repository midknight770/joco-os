import asyncio
from datetime import datetime
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from sqlalchemy.orm import declarative_base
from sqlalchemy import Column, Integer, String, Boolean, DateTime, Float, Text, ForeignKey, JSON

DATABASE_URL = "sqlite+aiosqlite:///./joco_fleet.db"
engine = create_async_engine(DATABASE_URL, echo=False)
Base = declarative_base()

class Station(Base):
    __tablename__ = "stations"
    id = Column(Integer, primary_key=True)
    name = Column(String(255), nullable=False)
    state = Column(String(50), default="Operational")
    address = Column(Text, nullable=True)
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)
    total_docks = Column(Integer, default=0)
    last_human_audit_count = Column(Integer, default=0)
    last_human_audit_ext = Column(Integer, default=0)
    last_human_audit_at = Column(DateTime, nullable=True)
    last_audit_photo_url = Column(Text, nullable=True)
    active_route_id = Column(String(100), nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow)

class StationPort(Base):
    __tablename__ = "station_ports"
    id = Column(String(50), primary_key=True)
    station_id = Column(Integer, ForeignKey("stations.id"), nullable=False)
    state = Column(String(20), default="VACANT")
    bike_id = Column(Integer, nullable=True)
    last_updated = Column(DateTime, default=datetime.utcnow)

class Bike(Base):
    __tablename__ = "bikes"
    id = Column(Integer, primary_key=True)
    name = Column(String(50), unique=True, nullable=False)
    vin = Column(String(100), nullable=True)
    iot_imei = Column(String(50), nullable=True)
    category_id = Column(Integer, default=67)
    is_available = Column(Boolean, default=False)
    service_state_id = Column(Integer, default=3)
    service_state_code = Column(String(50), default="FUNCTIONAL")
    dock_status = Column(String(20), default="UNDOCKED")
    station_id = Column(Integer, ForeignKey("stations.id"), nullable=True)
    in_custody_of = Column(String(100), nullable=True)
    is_online = Column(Boolean, default=True)
    last_online = Column(DateTime, nullable=True)
    battery_pct = Column(Integer, default=0)
    odometer_km = Column(Float, default=0.0)
    last_lat = Column(Float, nullable=True)
    last_lng = Column(Float, nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow)

class RawFieldLog(Base):
    __tablename__ = "raw_field_logs"
    id = Column(Integer, primary_key=True, autoincrement=True)
    slack_msg_id = Column(String(100), unique=True, nullable=False)
    route_thread_id = Column(String(100), nullable=False)
    associate_name = Column(String(100), nullable=False)
    station_id = Column(Integer, ForeignKey("stations.id"), nullable=False)
    raw_text = Column(Text, nullable=False)
    parsed_payload = Column(JSON, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)

async def init_and_seed_db():
    print("🔧 Re-syncing database schema & fresh ports...")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    
    AsyncSessionLocal = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    async with AsyncSessionLocal() as session:
        # Seed Stations
        s1 = Station(id=133, name="Icon Pkg: W 71 St, Broadway & West E.", state="Operational", address="West 71st Street, New York, NY 10023", lat=40.7781, lng=-73.9821, total_docks=20)
        s2 = Station(id=298, name="Icon Pkg: E 102 St, 1st Ave & 2nd Ave", state="Operational", address="315 East 102nd Street, New York, NY 10029", lat=40.7876, lng=-73.9442, total_docks=15)
        s3 = Station(id=21400, name="JOCO: E 131 St, Park Ave & Lexington Ave", state="Operational", address="1945 park ave, New York, NY 10037", lat=40.8089, lng=-73.9378, total_docks=10)
        session.add_all([s1, s2, s3])

        # Seed 6 Occupied Ports & 1 Vacant Port for Station 133
        ports = [
            StationPort(id="JC24060969", station_id=133, state="OCCUPIED", bike_id=3250),
            StationPort(id="JC24060931", station_id=133, state="OCCUPIED", bike_id=None),
            StationPort(id="JC24060287", station_id=133, state="VACANT", bike_id=None),
            StationPort(id="JC24060974", station_id=133, state="OCCUPIED", bike_id=None),
            StationPort(id="JC24060930", station_id=133, state="OCCUPIED", bike_id=None),
            StationPort(id="JC24060290", station_id=133, state="OCCUPIED", bike_id=None),
            StationPort(id="JC24060939", station_id=133, state="OCCUPIED", bike_id=None),
        ]
        session.add_all(ports)

        # Seed Sample Bikes
        b1 = Bike(id=3250, name="SR99RC", vin="B0AAU2526S0724", iot_imei="866703060875384", service_state_id=3, service_state_code="FUNCTIONAL", dock_status="DOCKED", station_id=133, battery_pct=24, last_lat=40.7781, last_lng=-73.9821)
        b2 = Bike(id=3324, name="RTEY6W", vin="B0AAU2526S0725", iot_imei="866703060875385", service_state_id=3, service_state_code="FUNCTIONAL", dock_status="UNDOCKED", station_id=298, battery_pct=55, last_lat=40.7876, last_lng=-73.9442)
        b3 = Bike(id=3325, name="6Q3FMS", vin="B0AAU2526S0726", iot_imei="866703060875386", service_state_id=3, service_state_code="FUNCTIONAL", dock_status="UNDOCKED", station_id=21400, battery_pct=53, last_lat=40.8089, last_lng=-73.9378)
        session.add_all([b1, b2, b3])

        await session.commit()
    print("✅ Database refreshed with Van Custody column & fresh ports!")

if __name__ == "__main__":
    asyncio.run(init_and_seed_db())