import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { v4 as uuidv4 } from 'uuid';
import WebSocket from 'ws';
import { createApp } from '../api/server';
import { attachWebSocketServer } from '../api/ws';
import { db } from '../shared/db';
import { redis } from '../shared/redis';
import { latLngToH3 } from '../shared/h3';
import { expireTemporaryFeatures, processObservation } from '../worker/processor';

let server: http.Server;
let wss: ReturnType<typeof attachWebSocketServer>;
let baseUrl: string;
let wsBase: string;

const TEST_LAT = 28.7501;
const TEST_LNG = 77.3401;
const PROC_LAT = 28.7601;
const PROC_LNG = 77.3501;
const SPAM_LAT = 28.7701;
const SPAM_LNG = 77.3601;
const TTL_LAT = 28.7801;
const TTL_LNG = 77.3701;
const DELAY_LAT = 28.7901;
const DELAY_LNG = 77.3801;
const VEH_1 = 'test-e2e-veh-1';
const VEH_2 = 'test-e2e-veh-2';

const ALL_SPOTS: Array<[number, number]> = [
  [TEST_LNG, TEST_LAT],
  [PROC_LNG, PROC_LAT],
  [SPAM_LNG, SPAM_LAT],
  [TTL_LNG, TTL_LAT],
  [DELAY_LNG, DELAY_LAT],
];

async function submitObs(params: {
  vehicleId: string;
  lat: number;
  lng: number;
  featureType: string;
  evidenceType: 'POSITIVE' | 'NEGATIVE';
  observedAt?: string;
  metadata?: Record<string, unknown>;
}): Promise<string> {
  const observationId = uuidv4();
  await processObservation({
    observationId,
    vehicleId: params.vehicleId,
    traceId: `e2e-${observationId.slice(0, 8)}`,
    featureType: params.featureType as 'ROAD_CLOSURE',
    evidenceType: params.evidenceType,
    lat: params.lat,
    lng: params.lng,
    h3Index: latLngToH3(params.lat, params.lng),
    sensorConfidence: 0.9,
    observedAt: params.observedAt || new Date().toISOString(),
    receivedAt: new Date().toISOString(),
    metadata: params.metadata || {},
  });
  return observationId;
}

async function getFeatureAt(lat: number, lng: number, featureType?: string) {
  const res = await db.query(
    `SELECT id, status, version, supporting_vehicles, negative_vehicles, negative_count, positive_count
     FROM map_features
     WHERE ST_DWithin(geom, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, 30)
       ${featureType ? 'AND feature_type = $3' : ''}
     ORDER BY created_at DESC
     LIMIT 1`,
    featureType ? [lng, lat, featureType] : [lng, lat]
  );
  return res.rows[0];
}

describe('End-to-End Crowdsourced Mapping Pipeline', () => {
  beforeAll(async () => {
    const app = createApp();
    server = http.createServer(app);
    wss = attachWebSocketServer(server);
    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://localhost:${addr.port}`;
        wsBase = `ws://localhost:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    for (const [lng, lat] of ALL_SPOTS) {
      await db.query(
        `DELETE FROM map_features WHERE ST_DWithin(geom, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, 100)`,
        [lng, lat]
      );
    }
    await db.query(`DELETE FROM observations WHERE vehicle_id IN ($1, $2)`, [VEH_1, VEH_2]);
    await db.query(`DELETE FROM vehicles WHERE id IN ($1, $2)`, [VEH_1, VEH_2]);
    wss.close();
    server.close();
    await db.end();
    await redis.quit();
  });

  it('rejects unauthenticated observation ingestion with 401', async () => {
    const res = await fetch(`${baseUrl}/api/v1/observations/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ observations: [] }),
    });
    expect(res.status).toBe(401);
  });

  it('authenticates, deduplicates, correlates, confirms, audits, and clears a road closure', async () => {
    // 1. Authenticate both test vehicles
    const [t1Res, t2Res] = await Promise.all([
      fetch(`${baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleId: VEH_1 }),
      }),
      fetch(`${baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleId: VEH_2 }),
      }),
    ]);
    const { token: token1 } = (await t1Res.json()) as { token: string };
    const { token: token2 } = (await t2Res.json()) as { token: string };
    expect(token1).toBeTruthy();
    expect(token2).toBeTruthy();

    // 2. Vehicle 1 submits a batch with a duplicate observationId inside
    const obsId1 = uuidv4();
    const now = new Date().toISOString();
    const batchRes = await fetch(`${baseUrl}/api/v1/observations/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token1}`,
      },
      body: JSON.stringify({
        observations: [
          {
            observationId: obsId1,
            featureType: 'ROAD_CLOSURE',
            evidenceType: 'POSITIVE',
            lat: TEST_LAT,
            lng: TEST_LNG,
            sensorConfidence: 0.9,
            observedAt: now,
            metadata: { test: true },
          },
          {
            observationId: obsId1, // duplicate
            featureType: 'ROAD_CLOSURE',
            evidenceType: 'POSITIVE',
            lat: TEST_LAT,
            lng: TEST_LNG,
            sensorConfidence: 0.9,
            observedAt: now,
            metadata: { test: true },
          },
        ],
      }),
    });

    expect(batchRes.status).toBe(202);
    const batchBody = (await batchRes.json()) as { accepted: number; deduplicated: number };
    expect(batchBody.accepted).toBe(1);
    expect(batchBody.deduplicated).toBe(1);

    // 3. Process Vehicle 1 observation -> CANDIDATE (isolated coordinates so live worker doesn't race)
    await submitObs({
      vehicleId: VEH_1,
      lat: PROC_LAT,
      lng: PROC_LNG,
      featureType: 'ROAD_CLOSURE',
      evidenceType: 'POSITIVE',
      metadata: { test: true },
    });

    // 4. Process Vehicle 2 observation -> CONFIRMED
    await submitObs({
      vehicleId: VEH_2,
      lat: PROC_LAT + 0.00004,
      lng: PROC_LNG + 0.00004,
      featureType: 'ROAD_CLOSURE',
      evidenceType: 'POSITIVE',
      observedAt: new Date(Date.now() + 1000).toISOString(),
      metadata: { test: true },
    });

    // 5. Query region API and verify CONFIRMED feature exists
    const regionRes = await fetch(
      `${baseUrl}/api/v1/map/region?minLat=28.759&minLng=77.349&maxLat=28.761&maxLng=77.351&status=CONFIRMED`
    );
    expect(regionRes.status).toBe(200);
    const regionData = (await regionRes.json()) as { features: Array<{ id: string; status: string; version: number }> };
    expect(regionData.features.length).toBeGreaterThanOrEqual(1);
    const feature = regionData.features[0];
    expect(feature.status).toBe('CONFIRMED');
    expect(feature.version).toBe(2);

    // 6. Query feature history API and verify audit trail
    const histRes = await fetch(`${baseUrl}/api/v1/map/features/${feature.id}/history`);
    expect(histRes.status).toBe(200);
    const histData = (await histRes.json()) as { history: Array<{ version: number; newStatus: string }> };
    expect(histData.history).toHaveLength(2);
    expect(histData.history[0].newStatus).toBe('CANDIDATE');
    expect(histData.history[1].newStatus).toBe('CONFIRMED');

    // 7. Submit NEGATIVE observations from TWO DISTINCT vehicles -> CLEARED
    //    (negative evidence counts distinct vehicles, not raw observation count)
    const negativeVehicles = [VEH_1, VEH_2];
    for (let i = 0; i < negativeVehicles.length; i++) {
      await submitObs({
        vehicleId: negativeVehicles[i],
        lat: PROC_LAT,
        lng: PROC_LNG,
        featureType: 'ROAD_CLOSURE',
        evidenceType: 'NEGATIVE',
        observedAt: new Date(Date.now() + 5000 + i * 1000).toISOString(),
      });
    }

    const clearedHistRes = await fetch(`${baseUrl}/api/v1/map/features/${feature.id}/history`);
    const clearedHistData = (await clearedHistRes.json()) as {
      feature: { status: string };
      history: Array<{ newStatus: string }>;
    };
    expect(clearedHistData.feature.status).toBe('CLEARED');
  });

  it('blocks a single vehicle from clearing a feature with repeated negative spam', async () => {
    // VEH_1 creates a candidate
    await submitObs({
      vehicleId: VEH_1,
      lat: SPAM_LAT,
      lng: SPAM_LNG,
      featureType: 'POTHOLE',
      evidenceType: 'POSITIVE',
    });
    const created = await getFeatureAt(SPAM_LAT, SPAM_LNG, 'POTHOLE');
    expect(created.status).toBe('CANDIDATE');

    // VEH_1 alone sends two NEGATIVE observations with fresh observationIds —
    // must NOT reject the feature (distinct negative vehicles = 1)
    await submitObs({
      vehicleId: VEH_1,
      lat: SPAM_LAT,
      lng: SPAM_LNG,
      featureType: 'POTHOLE',
      evidenceType: 'NEGATIVE',
    });
    await submitObs({
      vehicleId: VEH_1,
      lat: SPAM_LAT,
      lng: SPAM_LNG,
      featureType: 'POTHOLE',
      evidenceType: 'NEGATIVE',
    });

    const afterSpam = await getFeatureAt(SPAM_LAT, SPAM_LNG, 'POTHOLE');
    expect(afterSpam.status).toBe('CANDIDATE');
    expect(Number(afterSpam.negative_count)).toBe(1); // only 1 DISTINCT negative vehicle counted

    // A SECOND distinct vehicle reporting negative -> REJECTED
    await submitObs({
      vehicleId: VEH_2,
      lat: SPAM_LAT,
      lng: SPAM_LNG,
      featureType: 'POTHOLE',
      evidenceType: 'NEGATIVE',
    });
    const afterSecond = await getFeatureAt(SPAM_LAT, SPAM_LNG, 'POTHOLE');
    expect(afterSecond.status).toBe('REJECTED');
  });

  it('records the REAL previous status when a temporary feature expires', async () => {
    await submitObs({
      vehicleId: VEH_1,
      lat: TTL_LAT,
      lng: TTL_LNG,
      featureType: 'CONSTRUCTION',
      evidenceType: 'POSITIVE',
    });
    const feature = await getFeatureAt(TTL_LAT, TTL_LNG, 'CONSTRUCTION');
    expect(feature.status).toBe('CANDIDATE'); // not yet confirmed -> previous status must be CANDIDATE

    // Force the TTL into the past, then run the expiry sweep
    await db.query(`UPDATE map_features SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1`, [feature.id]);
    await expireTemporaryFeatures();

    const histRes = await fetch(`${baseUrl}/api/v1/map/features/${feature.id}/history`);
    const histData = (await histRes.json()) as {
      feature: { status: string };
      history: Array<{ previousStatus: string | null; newStatus: string; changeReason: string }>;
    };
    expect(histData.feature.status).toBe('EXPIRED');
    const last = histData.history[histData.history.length - 1];
    expect(last.newStatus).toBe('EXPIRED');
    expect(last.previousStatus).toBe('CANDIDATE'); // audit must reflect the real transition
    expect(last.changeReason).toContain('TTL expired');
  });

  it('stores delayed/out-of-order observations for audit without regressing map state', async () => {
    await submitObs({
      vehicleId: VEH_1,
      lat: DELAY_LAT,
      lng: DELAY_LNG,
      featureType: 'ROAD_CLOSURE',
      evidenceType: 'POSITIVE',
    });
    const before = await getFeatureAt(DELAY_LAT, DELAY_LNG, 'ROAD_CLOSURE');
    expect(Number(before.version)).toBe(1);

    // Observation older than the 60s grace window
    const delayedId = await submitObs({
      vehicleId: VEH_2,
      lat: DELAY_LAT,
      lng: DELAY_LNG,
      featureType: 'ROAD_CLOSURE',
      evidenceType: 'POSITIVE',
      observedAt: new Date(Date.now() - 120_000).toISOString(),
    });

    const after = await getFeatureAt(DELAY_LAT, DELAY_LNG, 'ROAD_CLOSURE');
    expect(Number(after.version)).toBe(1); // state did not regress or bump
    expect((after.supporting_vehicles as string[]).length).toBe(1); // VEH_2 not added

    // ...but the observation itself is retained for auditability
    const obsRow = await db.query(`SELECT observation_id FROM observations WHERE observation_id = $1`, [delayedId]);
    expect(obsRow.rows).toHaveLength(1);
  });

  it('paginates region queries and validates limit bounds', async () => {
    const badRes = await fetch(
      `${baseUrl}/api/v1/map/region?minLat=28.60&minLng=77.19&maxLat=28.66&maxLng=77.24&limit=0`
    );
    expect(badRes.status).toBe(400);

    const pageRes = await fetch(
      `${baseUrl}/api/v1/map/region?minLat=28.60&minLng=77.19&maxLat=28.66&maxLng=77.24&status=ALL&limit=1`
    );
    expect(pageRes.status).toBe(200);
    const page = (await pageRes.json()) as { count: number; limit: number; offset: number; features: unknown[] };
    expect(page.limit).toBe(1);
    expect(page.offset).toBe(0);
    expect(page.features.length).toBeLessThanOrEqual(1);
  });

  it('rejects WebSocket connections without a valid JWT', async () => {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsBase}/ws`);
      const timer = setTimeout(() => reject(new Error('expected handshake rejection')), 3000);
      ws.on('unexpected-response', (_req, res) => {
        clearTimeout(timer);
        expect(res.statusCode).toBe(401);
        resolve();
      });
      ws.on('open', () => {
        clearTimeout(timer);
        reject(new Error('connection without token must not be accepted'));
      });
      ws.on('error', () => {
        // expected for rejected handshake
      });
    });
  });

  it('accepts WebSocket connections with a dashboard JWT and delivers map updates', async () => {
    const authRes = await fetch(`${baseUrl}/api/v1/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vehicleId: 'test-e2e-dashboard', role: 'dashboard' }),
    });
    const { token } = (await authRes.json()) as { token: string };

    const ws = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(token)}`);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('dashboard WS did not open')), 3000);
      ws.on('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    // Trigger a map update and expect it to arrive over the authenticated socket
    const received = new Promise<MapUpdateLike>((resolve) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as MapUpdateLike;
        if (msg.eventType && msg.feature?.featureType === 'ROAD_CLOSURE') resolve(msg);
      });
    });

    await submitObs({
      vehicleId: VEH_1,
      lat: DELAY_LAT,
      lng: DELAY_LNG,
      featureType: 'ROAD_CLOSURE',
      evidenceType: 'POSITIVE',
      observedAt: new Date().toISOString(),
    });

    const msg = await Promise.race([
      received,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no map update received over WS')), 5000)),
    ]);
    expect(msg.eventType).toBeTruthy();
    ws.close();
  });
});

interface MapUpdateLike {
  eventType?: string;
  feature?: { featureType?: string };
}
