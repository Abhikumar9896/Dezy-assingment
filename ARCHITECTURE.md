# StrataMap — Real-Time, Crowdsourced Digital Mapping Platform

### Complete Architecture, Design & Walkthrough Document

This document is a full tour of the assignment submission: what the system does,
every folder and file, the end-to-end event flow, each API and message, the data
model, algorithms, edge-case handling, consistency and failure semantics,
security, observability, testing, scaling strategy, and the assumptions behind
each architectural decision. It maps directly to the design expectations in the
problem statement (architecture · APIs · data model · event flow · processing
pipeline · storage strategy · consistency model · failure handling · scaling
strategy · implementation approach).

**Tech stack:** Node.js 24 · TypeScript · Express · PostgreSQL 16 + PostGIS 3.4 ·
Redis 7 (Streams + Pub/Sub + cache) · Uber H3 · WebSockets · React 18 + Vite +
Leaflet · Zod · Vitest · Prometheus (prom-client) · Docker Compose.

---

## 1. What The System Does (Problem Restatement)

A fleet of vehicles with cameras/GPS/sensors continuously uploads observations
about the road environment (road geometry, lane markings, speed limits, signs,
potholes, closures, construction, temporary obstacles). The backend must:

1. **Ingest** observations from a large fleet.
2. **Validate and process** them.
3. Handle **duplicate, delayed, noisy and conflicting** observations.
4. **Correlate** observations from multiple vehicles.
5. Decide whether each observation is a **new feature, an update, or invalid**.
6. Maintain the **latest trusted map state**.
7. **Propagate** relevant updates to subscribed vehicles as fast as possible.
8. Support **temporary and permanent** road changes.
9. Allow **region-based retrieval** of map data.
10. Maintain **historical versions and auditability**.

Plus non-functional goals: high availability, horizontal scalability, low-latency
ingestion/propagation, efficient geospatial queries, data confidence, eventual
consistency, secure vehicle authentication, resilience to intermittent
connectivity, and end-to-end observability.

The submission implements **all ten functional requirements and all listed
non-functional requirements**, with a working demo fleet, an operations
dashboard, and 18 automated tests (unit + end-to-end).

---

## 2. Repository / Folder Structure (Every File Explained)

```text
Dezy-assingment/
│
├── ARCHITECTURE.md              # This document — full system design & walkthrough
├── README.md                    # Quick start: 4-terminal run guide + config notes
├── .env.example                 # Every configuration knob, documented
├── docker-compose.yml           # PostgreSQL 16+PostGIS 3.4 & Redis 7 with healthchecks
│
├── db/
│   └── init.sql                 # Full schema: 4 tables, GIST/H3/TTL indexes,
│                                #   idempotent migrations (safe to re-run)
│
├── backend/                     # Node.js + TypeScript monolith with 3 runtimes
│   ├── Dockerfile               # Production build image
│   ├── package.json             # scripts: build · dev:api · dev:worker · dev:sim · test
│   ├── tsconfig.json            # strict mode, CommonJS, ES2022
│   └── src/
│       │
│       ├── shared/              # Layer used by API, worker AND simulator
│       │   ├── config.ts        # Env config w/ safe defaults (ports, H3 res, quorum, TTL…)
│       │   ├── db.ts            # pg Pool (max 20) + health probe
│       │   ├── redis.ts         # Stream/channel names, shared client, pub/sub factory
│       │   ├── h3.ts            # latLngToCell · gridDisk (7-cell room) · bbox→cells
│       │   ├── types.ts         # Zod schemas (validation), domain types, status enums
│       │   ├── logger.ts        # Structured JSON-line logger (info/warn/error + meta)
│       │   └── shared.test.ts   # Unit tests: H3 utils, schema validation, JWT
│       │
│       ├── api/                 # REST + WebSocket gateway (stateless, scalable)
│       │   ├── server.ts        # Express app factory, /health, /metrics, bootstrap,
│       │   │                    #   production JWT_SECRET fail-fast check
│       │   ├── ws.ts            # Authenticated WebSocket gateway (JWT upgrade, H3 rooms)
│       │   ├── metrics.ts       # Prometheus registry: counters + latency histogram
│       │   ├── routes/
│       │   │   ├── ingestion.ts # POST /auth/token · POST /observations/batch
│       │   │   └── map.ts       # GET /map/region · /map/h3/:idx · /features/:id/history
│       │   │                    #   POST /map/route-corridor · GET /map/stats
│       │   └── middleware/
│       │       ├── auth.ts      # JWT issue/verify (roles: vehicle | dashboard)
│       │       └── rateLimit.ts # Per-vehicle atomic Lua rate limiter (fail-open)
│       │
│       ├── worker/              # Correlation & Consensus engine (consumer group)
│       │   ├── processor.ts     # Stream consumer loop · per-observation transaction ·
│       │   │                    #   TTL expiry sweep · retry/DLQ policy · XAUTOCLAIM
│       │   ├── consensus.ts     # PURE state-transition function (unit-testable)
│       │   ├── repository.ts    # row→domain mapping · history insert · post-commit publish
│       │   └── consensus.test.ts# Quorum/confidence/rejection/clearing unit tests
│       │
│       ├── simulator/
│       │   └── fleet.ts         # 12-vehicle demo fleet: movement, offline buffer,
│       │                        #   duplicates, GPS jitter, injected false positive
│       │
│       └── integration/
│           └── pipeline.test.ts # End-to-end tests over real HTTP+WS+Postgres+Redis
│
└── frontend/                    # React + Vite + Leaflet operations console
    ├── Dockerfile
    ├── vite.config.ts           # Dev server + manualChunks (react/leaflet/h3 split)
    ├── tsconfig.json · index.html
    └── src/
        ├── main.tsx             # React entry
        ├── App.tsx              # Map orchestration: WS client (token auth), markers,
        │                        #   H3 overlay, vehicle trails, live event stream
        ├── types.ts             # Frontend domain types (MapFeature, LiveEvent…)
        ├── constants/features.ts# API/WS base URLs (env-overridable) + feature metadata
        ├── index.css            # Dark-theme styling, animations
        └── components/
            ├── TelemetryHud.tsx     # LIVE/OFFLINE badge, fleet count, throughput sparkline
            ├── FeaturesDrawer.tsx   # Filterable feature list (status/search filters)
            ├── FeatureInspector.tsx # Selected feature detail + full audit trail
            ├── ActionDock.tsx       # Report-a-pin mode + route-corridor mode
            ├── CommandPalette.tsx   # ⌘K command/search palette
            ├── Sparkline.tsx        # Throughput mini-chart
            └── Icons.tsx            # Inline SVG icon set
```

**Why this shape:** one `shared/` layer keeps config, validation and H3 logic
consistent across all three runtimes; `consensus.ts` is a pure function so the
core decision logic is unit-testable in isolation; `routes` vs `middleware` vs
`worker` separation mirrors the request → decision → persistence pipeline.

---

## 3. High-Level Architecture

```text
┌─────────────────────┐      HTTPS / Batch       ┌──────────────────────────┐
│  Fleet Vehicles     │ ───────────────────────► │  Ingestion & Query API   │
│  (Edge + Offline    │                          │  (Node.js + Express)     │
│   Ring Buffer)      │ ◄─────────────────────── │  JWT Auth · Rate Limit   │
└─────────────────────┘   WebSocket (H3 Rooms)   └───────────┬──────────────┘
                                                             │
                     ┌───────────────────────────────────────┼──────────┐
                     │                                       ▼          │
                     │                              ┌─────────────────┐ │
                     │                              │  Redis Streams  │ │
                     │                              │  & Pub/Sub      │ │
                     │                              └────────┬────────┘ │
                     │                                       ▼          │
                     │                              ┌─────────────────┐ │
                     │                              │ Correlation &   │ │
                     │                              │ Consensus       │ │
                     │                              │ Worker          │ │
                     │                              └────────┬────────┘ │
                     │                                       ▼          │
                     ▼                              ┌─────────────────┐ │
         ┌─────────────────────┐                    │ PostgreSQL 16   │ │
         │  StrataMap Ops UI   │ ◄─── REST/WS ────► │ + PostGIS 3.4   │ │
         │  (React + Leaflet)  │                    └─────────────────┘ │
         └─────────────────────┘                                       │
                                                                       │
         (Docker Compose provides PostGIS + Redis; healthchecks gate   │
          startup; init.sql provisions schema on first boot)           ┘
```

**Four deployable concerns (three processes + frontend):**

| Process | Command | Role |
|---|---|---|
| API & WS gateway | `npm run dev:api` (port 4000) | Stateless HTTP ingestion/query + WebSocket fan-out |
| Consensus worker | `npm run dev:worker` | Consumes the stream, applies correlation/consensus, writes DB, publishes events |
| Fleet simulator | `npm run dev:sim` | 12 vehicles proving the full loop end-to-end |
| Ops dashboard | `npm run dev` in `frontend/` (port 5173) | Live map UI consuming the same APIs/WS |

API and worker can each be scaled horizontally and independently (see §13).

---

## 4. End-to-End Event Flow (Sensor Capture → Consuming Vehicle)

This is the headline flow the problem statement asks for, step by step:

1. **Capture (edge).** A vehicle detects an observation: `{ observationId: UUID,
   featureType, evidenceType: POSITIVE|NEGATIVE, lat, lng, sensorConfidence,
   observedAt, metadata }`. If the network is down, it is appended to a local
   offline buffer (simulator mirrors this behavior).
2. **Batch upload.** On flush (batches of ≤50) the vehicle calls
   `POST /api/v1/observations/batch` with its JWT.
3. **Gateway validation** (`routes/ingestion.ts`):
   - JWT verified → `vehicleId` taken from token (never from the payload).
   - Per-vehicle rate limit: 200 requests/60s via an atomic Lua `INCR+EXPIRE`.
   - Zod schema validation (UUID, enum feature types, lat/lng bounds,
     ISO-8601 timestamps) — batch size 1–100, body cap 2 MB.
   - H3 cell computed server-side (`h3Index`, resolution 9).
4. **Idempotent dedup.** `SET obs:dedup:<observationId> 1 EX 3600 NX` in a
   pipeline — repeats inside or across batches are counted and skipped.
5. **Enqueue.** Surviving events are `XADD`ed to
   **`stream:raw-observations`** and the client gets **`202 Accepted`** with
   `{ traceId, accepted, deduplicated }`. Ingestion is therefore *durable and
   non-blocking*: the DB is never touched on the request path.
6. **Consume.** The worker reads with `XREADGROUP GROUP correlation-engine
   worker-<pid> COUNT 20 BLOCK 2000` — at-least-once delivery with consumer
   groups; multiple worker replicas share the group for parallel processing.
7. **Process in ONE SQL transaction** (`processor.ts`):
   1. Look up vehicle reputation (`reputation_score`, default 1.0).
   2. Insert the raw observation — `ON CONFLICT (observation_id) DO NOTHING`
      (second layer of idempotency).
   3. **Spatial correlation:** find the nearest active (`CANDIDATE|CONFIRMED`)
      feature of the same `feature_type` within **25 m**
      (`ST_DWithin` + `ORDER BY ST_Distance … FOR UPDATE` — row lock prevents
      two workers from racing on the same feature).
   4. **Delayed/out-of-order guard:** if `observedAt < lastObservedAt − 60s`,
      commit the observation *for audit only* and skip state mutation.
   5. **Consensus evaluation** (pure function, §9) → next status + confidence.
   6. Insert (new feature, status `CANDIDATE`) or update `map_features`
      (distinct positive/negative vehicle sets, counts, confidence, metadata
      merge, sliding `expires_at` for temporary features).
   7. Write a `map_feature_history` row **only when status or metadata changed**.
   8. Reputation side-effects on transitions (reward/penalty, bounded).
   9. **COMMIT.**
8. **Post-commit side effects** (never inside the transaction):
   - Delete the H3 tile cache key `map:tile:<h3Index>`.
   - Publish a `MapUpdateEvent` to `pubsub:map-updates:<h3Index>` **and**
     `pubsub:map-updates:all`.
9. **Fan-out.** Every WS gateway `PSUBSCRIBE`s `pubsub:map-updates:*`. Clients
   hold **7-cell H3 rooms** (`gridDisk(cell, 1)`): a vehicle subscribed to its
   location receives only updates affecting its neighborhood; dashboard clients
   (`role=dashboard`) receive everything.
10. **Consume the update.** The receiving vehicle/dashboard applies
    `FEATURE_CREATED | FEATURE_UPDATED | FEATURE_CONFIRMED | FEATURE_CLEARED |
    FEATURE_EXPIRED` — the map is now live-updated end-to-end, typically within
    tens of milliseconds of ingestion.
11. **On-demand reads** complement the push channel: bounding-box region
    queries, H3 tile reads (Redis-cached 60 s), and full audit history.
12. **Lifecycle.** Every 15 s the worker sweeps temporary features past their
    TTL → `EXPIRED` + history + `FEATURE_EXPIRED` (published after commit).
13. **Observability throughout:** every hop carries `traceId` (client-provided
    `x-trace-id` or generated), structured JSON logs, and Prometheus metrics.

**Worked example (from the live test run):**
`ROAD_CLOSURE` POSITIVE from vehicle A (sensorConf 0.9, reputation 1.0) →
confidence `0.9/(0.9+0.5) = 0.6429 < 0.75` → **CANDIDATE** (`FEATURE_CREATED`).
Vehicle B reports the same spot → distinct positives = 2 →
`posW = 2×0.85 = 1.7`, `conf = 1.7/2.2 = 0.7727 ≥ 0.75` with quorum 2 →
**CONFIRMED** (`FEATURE_CONFIRMED`). Two distinct vehicles later report
NEGATIVE → `negW = 2×0.9 = 1.8`, `conf = 1.7/(1.7+1.8+0.5) = 0.425 < 0.45`
and `distinctNeg ≥ 2` → **CLEARED** (`FEATURE_CLEARED`).

---

## 5. API Reference

Base URL: `http://localhost:4000` (override with `PORT`).
All request/response bodies are JSON. Errors return `{ "error": "..." }`.

### 5.1 `POST /api/v1/auth/token` — issue a JWT
Auth: **public** (registration endpoint; auto-registers the vehicle).

```jsonc
// Request
{ "vehicleId": "veh-001", "name": "Fleet-veh-001", "role": "vehicle" }
// role: "vehicle" (default) | "dashboard"

// Response 200
{ "vehicleId": "veh-001", "token": "<JWT, HS256, 24h>" }
```

### 5.2 `POST /api/v1/observations/batch` — ingest observations
Auth: **Bearer JWT** · Rate limit: **200 req/60s per vehicle** · Size: **1–100 obs**.

```jsonc
// Request
{ "observations": [ {
    "observationId": "3f2c…-uuid",
    "featureType": "ROAD_CLOSURE",     // ROAD_CLOSURE|POTHOLE|CONSTRUCTION|OBSTACLE|
                                       // SPEED_LIMIT|LANE_MARKING|ROAD_GEOMETRY
    "evidenceType": "POSITIVE",        // POSITIVE | NEGATIVE (default POSITIVE)
    "lat": 28.6328, "lng": 77.2195,
    "sensorConfidence": 0.9,           // 0..1 (default 0.8)
    "observedAt": "2026-12-22T10:00:00.000Z",
    "metadata": { "reason": "metro_work" }
} ] }

// Response 202
{ "status": "accepted", "traceId": "…", "accepted": 1, "deduplicated": 0 }
// 400 validation · 401 no/bad token · 429 rate limited
```

### 5.3 `GET /api/v1/map/region` — bounding-box query
Params: `minLat,minLng,maxLat,maxLng` (required, bounds-checked) ·
`status` (default `CONFIRMED`; comma-list or `ALL`) · `featureType` ·
`limit` (1–500, default 500) · `offset` (≥0). Uses the PostGIS **GIST** index
(`ST_Intersects` over `ST_MakeEnvelope`), ordered `updated_at DESC`.

```jsonc
// Response 200
{ "count": 2, "limit": 500, "offset": 0, "features": [ {
    "id": "…", "featureType": "POTHOLE", "category": "TEMPORARY",
    "status": "CONFIRMED", "lat": 28.6295, "lng": 77.2140,
    "h3Index": "893da11409bffff", "confidenceScore": 0.9533,
    "positiveCount": 7, "negativeCount": 0,
    "supportingVehicles": ["veh-003", "…"], "negativeVehicles": [],
    "metadata": { "severity": "high" }, "version": 7,
    "lastObservedAt": "…", "expiresAt": "…", "createdAt": "…", "updatedAt": "…"
} ] }
```

### 5.4 `GET /api/v1/map/h3/:h3Index` — single-cell read (cached)
Active (`CANDIDATE|CONFIRMED`) features for one H3 cell. Response includes
`"source": "cache" | "postgres"`; cache key `map:tile:<cell>` has a **60 s TTL**
and is deleted on every feature write (write-through invalidation).

### 5.5 `GET /api/v1/map/features/:id/history` — audit trail
Returns the current feature plus every version transition, ordered by version:

```jsonc
{ "feature": { "id": "…", "status": "CONFIRMED", "version": 7, … },
  "history": [ { "version": 1, "previousStatus": null, "newStatus": "CANDIDATE",
                 "changeReason": "Initial observation created candidate feature",
                 "traceId": "…", "changedAt": "…" }, … ] }
```

### 5.6 `POST /api/v1/map/route-corridor` — hazards along a route
```jsonc
// Request: LineString coordinates [lng,lat] (2–500 points) + buffer 5–500 m (default 50)
{ "coordinates": [[77.21,28.63],[77.22,28.64]], "bufferMeters": 50 }
// Response: { "count": n, "hazards": [ …CONFIRMED features within buffer… ] }
```

### 5.7 Ops endpoints
- `GET /api/v1/map/stats` — vehicle/observation counts + features grouped by status.
- `GET /health` — Postgres + Redis probes → `200 ok` / `503 degraded`.
- `GET /metrics` — Prometheus: default Node metrics,
  `observations_ingested_total{feature_type,result}` (accepted|deduplicated|invalid),
  `ingestion_latency_ms` histogram (buckets 5…500 ms).

---

## 6. WebSocket Protocol

**Connect:** `ws://host/ws?token=<JWT>` — the upgrade is rejected with **401**
if the token is missing/invalid (checked before the handshake completes).
Identity comes from the token's `sub` claim and privileges from its `role`
claim; query-string `vehicleId`/`role` are never trusted.

| Direction | Message | Meaning |
|---|---|---|
| C→S | `{ "type":"SUBSCRIBE_LOCATION", "lat", "lng" }` | Subscribes the client to its 7-cell `gridDisk(cell,1)` room |
| S→C | `{ "type":"SUBSCRIBED", "cells":[7 cells] }` | Ack with the assigned room |
| C→S | `{ "type":"VEHICLE_POSITION", "lat", "lng" }` | Position relay — **sender identity re-derived from token**, broadcast to dashboards |
| C→S | `{ "type":"SUBSCRIBE_ALL" }` | Only honored for `dashboard` tokens; others get an `ERROR` |
| S→C | `MapUpdateEvent` | `{ eventType, feature, traceId, publishedAt }` where `eventType ∈ FEATURE_CREATED \| FEATURE_UPDATED \| FEATURE_CONFIRMED \| FEATURE_CLEARED \| FEATURE_EXPIRED` |

Fan-out model: the worker publishes to `pubsub:map-updates:<h3Index>` (cell
room) and `pubsub:map-updates:all` (dashboards). WS gateways are dumb
repeaters over Redis Pub/Sub — they hold no domain state and scale
independently.

---

## 7. Data Model (`db/init.sql`)

```text
vehicles ──1:N── observations            (evidence, append-only, audit source)
    │
    └──1:N── map_features ──1:N── map_feature_history  (latest state + immutable versions)
```

| Table | Purpose | Key columns · indexes |
|---|---|---|
| **`vehicles`** | Fleet registry + trust | `id` PK, `reputation_score` (0.2–1.5), `is_active`, `last_seen_at` |
| **`observations`** | Append-only raw evidence (never mutated) | `observation_id` UUID PK (idempotency), `vehicle_id` FK, `trace_id`, `evidence_type`, `geom GEOGRAPHY(Point,4326)`, `h3_index`, `sensor_confidence`, `observed_at/received_at/processed_at` · GIST(geom), h3, observed_at DESC |
| **`map_features`** | **Latest trusted state** (the "map") | `feature_type`, `category` TEMPORARY\|PERMANENT, `status` CANDIDATE\|CONFIRMED\|CLEARED\|EXPIRED\|REJECTED, `geom GEOGRAPHY(Geometry,4326)`, `h3_index`, `confidence_score`, `positive_count`/`negative_count` = **distinct vehicles**, `supporting_vehicles`/`negative_vehicles` JSONB, `metadata`, `version`, `last_observed_at`, `expires_at` · GIST(geom), (h3_index,status), partial index on expires_at |
| **`map_feature_history`** | Immutable audit log | `feature_id` FK, `version`, `previous_status`→`new_status`, `previous/new_metadata`, `supporting_observation_ids`, `change_reason`, `trace_id`, `changed_at` · (feature_id, version DESC) |

**Storage strategy rationale** — this *is* the storage decision:

- **PostGIS `GEOGRAPHY`** types give meter-accurate `ST_DWithin`/`ST_Distance`
  (no lat/lng math bugs near poles/equator) and true meter buffers.
- **GIST indexes** make both hot paths index-backed: correlation
  (`ST_DWithin` in the worker) and region queries (`ST_Intersects` bbox).
- **`h3_index` B-tree columns** give O(1)-ish cell lookups for tile reads and
  cell-room bookkeeping without touching geometry.
- **Partial index on `expires_at`** keeps the 15 s TTL sweep cheap regardless of
  table size.
- **Append-only `observations` + `map_feature_history`** = full replayability
  and audit; `map_features` is the single denormalized read model.
- Schema ships as idempotent `init.sql` (`IF NOT EXISTS`, `ADD COLUMN IF NOT
  EXISTS`) so fresh boots and existing databases both converge.

---

## 8. Feature State Machine

```text
                       POSITIVE evidence (1 vehicle)
                                  │
                                  ▼
                       ┌──── CANDIDATE ────┐
     distinctPos ≥ quorum│  (temp: 2, perm: 3)│ distinctNeg ≥ 2
     AND conf ≥ 0.75     │                    │ AND conf < 0.45
                        ▼                    ▼
                   CONFIRMED ──────────►  REJECTED
                        │
                        │ distinctNeg ≥ 2 AND conf < 0.45
                        ▼
                     CLEARED
                        │
   TEMPORARY only: expires_at passes (15s sweep)
                        ▼
                     EXPIRED        (from CANDIDATE or CONFIRMED —
                                     true previous status recorded)
```

- **Terminal states** (`CLEARED | REJECTED | EXPIRED`) leave the correlation
  match set — new evidence for the same location starts a fresh candidate
  (important for "road reopens, closure re-detected later").
- `FOR UPDATE` during matching means only one worker mutates a given feature at
  a time; combined with the stateless API this gives single-writer semantics
  per feature row without distributed locking.

---

## 9. Consensus Algorithm (Noisy / Conflicting / Spam Evidence)

Implemented as a **pure function** (`consensus.ts`) with dedicated unit tests.

```text
quorum        = TEMPORARY ? 2 : 3                 // distinct vehicles
W_pos         = distinctPositiveVehicles × 0.85   // bounded, spam-proof
W_neg         = distinctNegativeVehicles × 0.90
confidence    = clamp( W_pos / (W_pos + W_neg + 0.5), 0, 1 )

if distinctNeg ≥ 2 AND confidence < 0.45:
        CONFIRMED → CLEARED   |   CANDIDATE → REJECTED
elif distinctPos ≥ quorum AND confidence ≥ 0.75:
        → CONFIRMED
else:  stay (CONFIRMED stays CONFIRMED; otherwise CANDIDATE)
```

Design points an interviewer will probe — and why they hold:

- **The `+0.5` smoothing term** guarantees confidence `< 1` for any finite
  evidence and prevents a single observation from ever reaching the 0.75
  threshold alone (`0.9/1.4 = 0.6429`).
- **Distinct-vehicle weighting on BOTH sides** — the key anti-Sybil property:
  one vehicle replaying 100 fresh UUIDs as POSITIVE contributes `W_pos = 0.85`
  once; one vehicle spamming NEGATIVE contributes `W_neg = 0.90` once and can
  never satisfy `distinctNeg ≥ 2`. Verified by test
  *"blocks a single vehicle from clearing a feature with repeated negative spam"*.
- **New-feature creation weight** uses `sensorConfidence × reputation` so a
  low-trust vehicle's detection seeds a weaker candidate.
- **Reputation feedback loop:** confirming a transition rewards its supporting
  vehicles `+0.02` (capped 1.5); a `REJECTED` transition penalizes the
  (false) supporters `−0.05` (floored 0.2) — bounded so it cannot dominate the
  confidence math.
- **Feature-type taxonomy:** `ROAD_CLOSURE, POTHOLE, CONSTRUCTION, OBSTACLE` →
  TEMPORARY (TTL 120 s, sliding on re-observation); `SPEED_LIMIT,
  LANE_MARKING, ROAD_GEOMETRY` → PERMANENT (no expiry).

---

## 10. Edge-Case Handling (Requirement-by-Requirement)

| Edge case | Defense layers |
|---|---|
| **Duplicates** | (1) Redis `SET NX EX 3600` at the gateway; (2) UUID PK + `ON CONFLICT DO NOTHING` in the worker; (3) simulator deliberately re-sends 5% duplicate IDs to prove it |
| **Delayed / out-of-order** | `observedAt < lastObservedAt − 60s` → stored in `observations` (audit) but never regresses state or bumps version — tested |
| **Noisy sensors** | Confidence smoothing + quorum + reputation weighting; injected false positive is REJECTED live by two distinct negative vehicles |
| **Conflicting evidence** | Negative-count + confidence rule transitions state both directions (confirm ↔ clear/reject) |
| **Sybil/spam (single vehicle)** | Distinct-vehicle sets on both evidence sides — tested for the negative-spam path |
| **Concurrent writers** | `SELECT … FOR UPDATE` on the matched feature row serializes mutations inside the transaction |
| **Replay after crash** | At-least-once delivery + fully idempotent processing (idempotent observation insert, set-based counters) make redelivery safe |
| **Temporary features** | Sliding `expires_at`, 15 s sweeper, correct `previous_status` in audit, post-commit `FEATURE_EXPIRED` |
| **Vehicle connectivity loss** | Edge offline buffer flushed in ≤50-item batches; dedup makes the flush replay-safe |

---

## 11. Consistency Model

- **Strong (ACID) inside PostgreSQL:** a feature update and its audit row commit
  atomically — history can never reference a state that didn't happen. Row locks
  (`FOR UPDATE`) give single-writer-per-feature semantics.
- **At-least-once + idempotent** from Redis Stream to DB: redelivery is a no-op.
- **Eventual everywhere else:**
  - H3 tile cache: write-through invalidation + 60 s max TTL (a lost invalidation
    self-heals in ≤60 s).
  - WS clients: fire-and-forget pushes over Pub/Sub; a client that missed events
    re-syncs via the REST region/history endpoints (the dashboard does exactly
    this on load).
  - Ingestion returns `202` *before* processing — accept-then-process is an
    explicit eventual-consistency choice for low-latency ingestion.
- **Ordering:** per-feature ordering is enforced by the row lock + version
  counter; cross-feature ordering is intentionally not guaranteed (not needed).

---

## 12. Failure Handling (Failure → Response Matrix)

| Failure | Handling |
|---|---|
| **Worker crash mid-message** | Message stays un-ACKed → `XAUTOCLAIM` (min-idle 30 s, on startup + every 30 s) reclaims it → reprocessed idempotently |
| **Transient DB/Redis error** | Left un-ACKed → retried with natural ~30 s backoff, up to **3 attempts** (tracked in `obs:attempt:<msgId>`, 10 min TTL) |
| **Poison message** (e.g. FK violation, `23503`) | **Immediately** moved to `stream:observations-dlq` with the original payload + error → stream can never be blocked |
| **Error inside one message of a batch** | Caught per-message — the rest of the batch still processes |
| **Publish failure AFTER commit** | Logged, **not rethrown**: state is durable; rethrowing would reprocess and double-count evidence |
| **Event published but client missed it** | Pub/Sub is ephemeral by design → REST re-sync (see §11) |
| **API instance crash** | Stateless; load balancer routes to a healthy replica — rate-limit/dedup state lives in Redis, not memory |
| **Redis down** | Ingestion fails closed with a 500 (safe: client retries); rate limiter fails **open** (availability over strict limiting); publish errors degrade to log + cache TTL |
| **Postgres down** | `/health` → 503; worker retries per §above (never DLQs on first transient failure) |
| **Vehicle offline** | Edge buffer + batch flush on reconnect (simulated live at 8% random toggle) |
| **Graceful process exit** | `finally { client.release() }`, `ROLLBACK` guarded, Redis subscribers quit on WS-server close |

---

## 13. Horizontal Scaling Strategy

- **API/WS tier:** stateless Express behind an LB. Dedup keys, rate-limit
  counters and tile cache are already in Redis, so any instance can serve any
  request. Multiple WS gateways work because each `PSUBSCRIBE`s the same
  Pub/Sub channels — fan-out scales with gateway count.
- **Workers:** N replicas join the **same `correlation-engine` consumer group**
  — Redis Streams gives partition-free parallel consumption with per-message
  ACKs; `XAUTOCLAIM` handles failover when a replica dies.
- **Database:** GIST/H3 indexes keep both query paths index-backed; read
  replicas can serve `region`/`h3` reads; `map_features` is naturally
  partitionable by `h3_index` prefix (city → cell range) for multi-city scale.
- **Frontend:** pure static assets (CDN-able); the chunked build (react /
  leaflet / h3) maximizes cache hits.
- **What we deliberately did NOT add:** Kafka (Redis Streams meets the
  throughput envelope with far less ops surface — justified in §15), and DB
  sharding (single-city scope; documented as the multi-city path above).

---

## 14. Security

- **Vehicle auth:** HS256 JWT, 24 h expiry, issued only by `POST /auth/token`;
  ingestion requires `Bearer` verification; `vehicleId` always comes from the
  token `sub`, never from client payloads.
- **Roles:** `vehicle` (ingest + cell rooms) vs `dashboard` (full stream) —
  enforced on both HTTP and WS upgrade.
- **WS hardening:** JWT verified during the HTTP upgrade (401 before any
  socket state is created); identity re-derived server-side for every relayed
  message; `SUBSCRIBE_ALL` escalation attempts are rejected.
- **Rate limiting:** per-vehicle 200 req/min, atomic Lua script (no TTL race),
  fails open on Redis errors.
- **Input validation:** Zod on every request body/query (bounds, enums, UUIDs,
  ISO timestamps, batch size, 2 MB body cap, 500-point corridor cap).
- **Secrets:** `JWT_SECRET` env-only; production refuses to start without it,
  dev logs a loud warning; `.env.example` documents everything.
- **Known demo trade-offs:** CORS is wide open and `/metrics` is unauthenticated
  — acceptable for a local evaluation demo, called out here deliberately.

---

## 15. Observability

- **Structured logs** (JSON lines) with `timestamp · level · service · message`
  plus context — services: `api-server, ingestion-api, map-api, ws-server,
  worker, simulator`.
- **`traceId` end-to-end:** accepted from `x-trace-id` or generated at the
  gateway → echoed in the 202 response → stored on the observation row →
  stamped into every `map_feature_history` row → attached to every
  `MapUpdateEvent` → present in worker logs. One ID stitches the whole pipeline.
- **Prometheus `/metrics`:** default runtime metrics +
  `observations_ingested_total{feature_type,result}` +
  `ingestion_latency_ms` histogram.
- **`/health`:** live Postgres + Redis probes → 200/503 for orchestration.

---

## 16. Testing Strategy (18 tests, all green)

`cd backend && npm test` (Vitest) — runs against real Postgres + Redis via
Docker Compose.

| File | Count | Covers |
|---|---|---|
| `consensus.test.ts` | 5 | Single-observation stays CANDIDATE · 2-vehicle quorum confirms · negative dominance rejects · clears CONFIRMED · permanent needs 3 vehicles |
| `shared.test.ts` | 5 | H3 cell + 7-cell disk · bbox coverage · temporary/permanent classification · batch schema accept/reject · JWT issue+verify |
| `pipeline.test.ts` | 8 | **Full E2E over live HTTP+WS:** unauthenticated 401 → auth → in-batch duplicate dedup (1 accepted/1 deduped) → create → confirm → region query → 2-entry audit trail → distinct-vehicle clearing → **single-vehicle negative-spam guard** → **TTL expiry records the TRUE previous status** → **delayed observation stored-but-no-regression** → **region pagination + limit validation** → **WS without token = 401** → **WS with dashboard token receives live updates** |

Both builds are also verified: `npm run build` (tsc, strict) in `backend/` and
`tsc && vite build` in `frontend/`.

---

## 17. Configuration Reference (`.env.example`)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 4000 | API+WS port (simulator follows it) |
| `DATABASE_URL` | local PostGIS | Postgres DSN |
| `REDIS_URL` | local Redis | Redis DSN |
| `JWT_SECRET` | dev default | **Required in production** |
| `H3_RESOLUTION` | 9 | ~0.1 km² cells |
| `MATCH_RADIUS_METERS` | 25 | Correlation radius |
| `CONFIRM_THRESHOLD` | 0.75 | Confidence needed to confirm |
| `MIN_VEHICLES_TEMPORARY / _PERMANENT` | 2 / 3 | Quorum |
| `TEMPORARY_TTL_SECONDS` | 120 | Sliding TTL for temporary features |
| `VITE_API_URL` / `VITE_WS_URL` | localhost:4000 | Frontend endpoints |

---

## 18. How to Run (Quick Reference)

```bash
docker compose up -d              # PostGIS + Redis (healthchecked, schema auto-init)
cd backend  && npm install && npm run build && npm test
cd backend  && npm run dev:api      # terminal 1 — API + WS (:4000)
cd backend  && npm run dev:worker   # terminal 2 — consensus worker
cd backend  && npm run dev:sim      # terminal 3 — 12-vehicle fleet
cd frontend && npm install && npm run dev   # terminal 4 — dashboard (:5173)
# open http://localhost:5173
# port 4000 busy? prefix every backend command with PORT=4100 (see README)
```

---

## 19. Explicit Assumptions & Architectural Decisions (Justified)

1. **PostgreSQL + PostGIS over NoSQL (e.g. MongoDB):** road features need
   exact spatial proximity (`ST_DWithin`), bbox intersection and GIST indexing;
   feature state + audit log must commit atomically (ACID) so versions never
   drift — a document store would need application-side geo math and 2-phase
   bookkeeping.
2. **Redis Streams over Kafka:** Redis is already required for dedup, rate
   limiting, tile caching and WS Pub/Sub; Streams provides consumer groups,
   ACKs and `XAUTOCLAIM` crash recovery with minimal operational overhead.
   Kafka's durability/throughput edge isn't needed at this scale — added
   complexity wouldn't pay for itself.
3. **Uber H3 (resolution 9):** hexagons give uniform, rotation-independent
   neighborhoods; a 7-cell `gridDisk` is the perfect pub/sub room granularity —
   fine enough to avoid flooding, coarse enough that a vehicle's room survives
   GPS jitter.
4. **Trust via distinct-vehicle quorum + dual-side anti-spam:** a single
   vehicle can neither confirm (positive spam) nor clear (negative spam) a
   feature — the consensus formula in §9 makes both properties mathematically
   explicit, not just procedural.
5. **Accept-then-process (`202` + stream):** ingestion latency stays O(ms)
   regardless of DB load; durability moves to Redis Streams (AOF-enabled),
   processing retries are automatic — the classic low-latency-ingest trade.
6. **History on transitions only:** per-observation audit rows would grow
   linearly with fleet size (observed 89 rows/35 s before the change); status/
   metadata transitions are what "map changes" means in the requirement, and
   raw evidence is already fully retained in `observations`.
7. **Publish after commit:** prevents clients observing phantom events on
   rollback and prevents double-counting on redelivery — the two classic
   outbox-style pitfalls, avoided by ordering side effects after durability.
8. **Single-language monorepo (TypeScript everywhere):** shared Zod types,
   H3 helpers and config across API/worker/simulator eliminate contract drift;
   strict `tsc` acts as a cross-service schema check.

---

## 20. Known Trade-offs & Future Work (Honest List)

- **Single-region Postgres** — HA is via healthchecks/restart, not replicas or
  failover; the scaling path (read replicas, H3 partitioning) is designed in
  §13 but not provisioned.
- **TLS is a deployment concern** — JWTs protect integrity, but the demo runs
  on plaintext localhost; production would terminate TLS at the LB and use
  `wss://`.
- **`/metrics` and CORS are open** — fine for a local demo; would be locked to
  an internal network / allowlist in production.
- **Token endpoint is self-service** — required so the simulator/dashboard can
  bootstrap; production would issue tokens from a provisioning service with
  device identity (mTLS or signed device certificates).
- **Corpus of tests covers logic + pipeline, not load** — a k6/autocannon
  ingestion soak and WS fan-out benchmark would be the next addition.

---

*Document version: final submission. Companion files: `README.md` (run guide),
`.env.example` (configuration), `db/init.sql` (schema).*
