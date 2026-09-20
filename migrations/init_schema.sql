CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. STATIONS TABLE
CREATE TABLE IF NOT EXISTS stations (
    id INT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    state VARCHAR(50) DEFAULT 'Operational',
    address TEXT,
    lat DECIMAL(9,6) NULL,
    lng DECIMAL(9,6) NULL,
    total_docks INT NOT NULL DEFAULT 0,
    
    -- Level 1: Human Audited Operational Overrides
    last_human_audit_count INT DEFAULT 0,
    last_human_audit_ext INT DEFAULT 0,
    last_human_audit_at TIMESTAMP NULL,
    last_audit_photo_url TEXT NULL,
    active_route_id VARCHAR(100) NULL,
    
    updated_at TIMESTAMP DEFAULT NOW()
);

-- 2. STATION PORTS TABLE (Level 2 Hardware State)
CREATE TABLE IF NOT EXISTS station_ports (
    id VARCHAR(50) PRIMARY KEY,
    station_id INT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
    state VARCHAR(20) NOT NULL DEFAULT 'VACANT',
    bike_id INT NULL,
    last_updated TIMESTAMP DEFAULT NOW()
);

-- 3. BIKES / VEHICLES TABLE (Level 3 Telemetry State)
CREATE TABLE IF NOT EXISTS bikes (
    id INT PRIMARY KEY,
    name VARCHAR(50) UNIQUE NOT NULL,
    vin VARCHAR(100) NULL,
    iot_imei VARCHAR(50) NULL,
    category_id INT DEFAULT 67,
    
    -- Status & State
    is_available BOOLEAN DEFAULT FALSE,
    service_state_id INT NOT NULL DEFAULT 3,
    service_state_code VARCHAR(50) DEFAULT 'FUNCTIONAL',
    dock_status VARCHAR(20) DEFAULT 'UNDOCKED',
    
    -- Station Linkage
    station_id INT NULL REFERENCES stations(id),
    
    -- Telemetry
    is_online BOOLEAN DEFAULT TRUE,
    last_online TIMESTAMP NULL,
    battery_pct INT DEFAULT 0,
    odometer_km DECIMAL(8,2) DEFAULT 0.0,
    last_lat DECIMAL(9,6) NULL,
    last_lng DECIMAL(9,6) NULL,
    
    updated_at TIMESTAMP DEFAULT NOW()
);

-- 4. RAW FIELD AUDIT & IDEMPOTENCY LOGS
CREATE TABLE IF NOT EXISTS raw_field_logs (
    id SERIAL PRIMARY KEY,
    slack_msg_id VARCHAR(100) UNIQUE NOT NULL,
    route_thread_id VARCHAR(100) NOT NULL,
    associate_name VARCHAR(100) NOT NULL,
    station_id INT NOT NULL REFERENCES stations(id),
    raw_text TEXT NOT NULL,
    parsed_payload JSONB NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
);

-- Seed Verified Core Data (From live screenshots)
INSERT INTO stations (id, name, state, address, lat, lng, total_docks) VALUES
(133, 'Icon Pkg: W 71 St, Broadway & West E.', 'Operational', 'West 71st Street, New York, NY 10023', 40.778100, -73.982100, 20),
(298, 'Icon Pkg: E 102 St, 1st Ave & 2nd Ave', 'Operational', '315 East 102nd Street, New York, NY 10029', 40.787600, -73.944200, 15),
(21400, 'JOCO: E 131 St, Park Ave & Lexington Ave', 'Operational', '1945 park ave, New York, NY 10037', 40.808900, -73.937800, 10)
ON CONFLICT (id) DO NOTHING;

-- Seed Ports for Station 133
INSERT INTO station_ports (id, station_id, state, bike_id) VALUES
('JC24060969', 133, 'OCCUPIED', 3250),
('JC24060931', 133, 'OCCUPIED', NULL),
('JC24060287', 133, 'VACANT', NULL),
('JC24060974', 133, 'OCCUPIED', NULL),
('JC24060930', 133, 'OCCUPIED', NULL),
('JC24060290', 133, 'OCCUPIED', NULL),
('JC24060939', 133, 'OCCUPIED', NULL)
ON CONFLICT (id) DO NOTHING;

-- Seed Sample Bikes
INSERT INTO bikes (id, name, vin, iot_imei, service_state_id, service_state_code, dock_status, station_id, battery_pct, last_lat, last_lng) VALUES
(3250, 'SR99RC', 'B0AAU2526S0724', '866703060875384', 3, 'FUNCTIONAL', 'DOCKED', 133, 24, 40.778100, -73.982100),
(3324, 'RTEY6W', 'B0AAU2526S0725', '866703060875385', 3, 'FUNCTIONAL', 'UNDOCKED', 298, 55, 40.787600, -73.944200),
(3325, '6Q3FMS', 'B0AAU2526S0726', '866703060875386', 3, 'FUNCTIONAL', 'UNDOCKED', 21400, 53, 40.808900, -73.937800)
ON CONFLICT (id) DO NOTHING;
