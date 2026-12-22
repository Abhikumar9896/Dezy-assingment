-- Enable PostGIS and UUID extensions
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Registered Fleet Vehicles
CREATE TABLE IF NOT EXISTS vehicles (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    reputation_score DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Raw Validated Observations (Audit & Correlation Evidence)
CREATE TABLE IF NOT EXISTS observations (
    observation_id UUID PRIMARY KEY,
    vehicle_id VARCHAR(64) NOT NULL REFERENCES vehicles(id),
    trace_id VARCHAR(64) NOT NULL,
    feature_type VARCHAR(32) NOT NULL,
    evidence_type VARCHAR(16) NOT NULL DEFAULT 'POSITIVE', -- POSITIVE | NEGATIVE
    geom GEOGRAPHY(Point, 4326) NOT NULL,
    h3_index VARCHAR(20) NOT NULL,
    sensor_confidence DOUBLE PRECISION NOT NULL DEFAULT 0.8,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    observed_at TIMESTAMPTZ NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_observations_geom ON observations USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_observations_h3 ON observations (h3_index);
CREATE INDEX IF NOT EXISTS idx_observations_observed_at ON observations (observed_at DESC);

-- 3. Latest Trusted Map State
CREATE TABLE IF NOT EXISTS map_features (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    feature_type VARCHAR(32) NOT NULL,
    category VARCHAR(16) NOT NULL, -- TEMPORARY | PERMANENT
    status VARCHAR(16) NOT NULL,   -- CANDIDATE | CONFIRMED | CLEARED | EXPIRED | REJECTED
    geom GEOGRAPHY(Geometry, 4326) NOT NULL,
    h3_index VARCHAR(20) NOT NULL,
    confidence_score DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    positive_count INT NOT NULL DEFAULT 0,          -- distinct vehicles with POSITIVE evidence
    negative_count INT NOT NULL DEFAULT 0,          -- distinct vehicles with NEGATIVE evidence
    supporting_vehicles JSONB NOT NULL DEFAULT '[]'::jsonb,  -- distinct positive vehicles
    negative_vehicles JSONB NOT NULL DEFAULT '[]'::jsonb,    -- distinct negative vehicles (anti-spam)
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    version INT NOT NULL DEFAULT 1,
    last_observed_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_map_features_geom ON map_features USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_map_features_h3_status ON map_features (h3_index, status);
CREATE INDEX IF NOT EXISTS idx_map_features_expires_at ON map_features (expires_at) WHERE expires_at IS NOT NULL;

-- 4. Append-Only Historical Versions & Audit Log
CREATE TABLE IF NOT EXISTS map_feature_history (
    id BIGSERIAL PRIMARY KEY,
    feature_id UUID NOT NULL REFERENCES map_features(id) ON DELETE CASCADE,
    version INT NOT NULL,
    previous_status VARCHAR(16),
    new_status VARCHAR(16) NOT NULL,
    previous_metadata JSONB,
    new_metadata JSONB NOT NULL,
    supporting_observation_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    change_reason TEXT NOT NULL,
    trace_id VARCHAR(64) NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_feature_history_feature_id ON map_feature_history (feature_id, version DESC);

-- Idempotent migrations (safe to re-run on existing databases)
ALTER TABLE map_features ADD COLUMN IF NOT EXISTS negative_vehicles JSONB NOT NULL DEFAULT '[]'::jsonb;

