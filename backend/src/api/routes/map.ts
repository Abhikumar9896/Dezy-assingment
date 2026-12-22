import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../../shared/db';
import { redis } from '../../shared/redis';
import { log } from '../../shared/logger';

export const mapRouter = Router();

const RegionQuerySchema = z.object({
  minLat: z.coerce.number().min(-90).max(90),
  minLng: z.coerce.number().min(-180).max(180),
  maxLat: z.coerce.number().min(-90).max(90),
  maxLng: z.coerce.number().min(-180).max(180),
  status: z.string().optional().default('CONFIRMED'),
  featureType: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional().default(500),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

/**
 * Retrieve map features within a geographic bounding box.
 * Supports limit/offset pagination so large regions are never silently truncated.
 */
mapRouter.get('/region', async (req: Request, res: Response): Promise<void> => {
  const parsed = RegionQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid bounding box parameters', details: parsed.error.flatten() });
    return;
  }

  const { minLat, minLng, maxLat, maxLng, status, featureType, limit, offset } = parsed.data;
  const statuses = status === 'ALL' ? ['CANDIDATE', 'CONFIRMED', 'CLEARED', 'EXPIRED', 'REJECTED'] : status.split(',');

  try {
    const params: unknown[] = [minLng, minLat, maxLng, maxLat, statuses, limit, offset];
    let typeFilter = '';
    if (featureType) {
      params.push(featureType);
      typeFilter = `AND feature_type = $${params.length}`;
    }

    const result = await db.query(
      `SELECT id, feature_type AS "featureType", category, status,
              ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng,
              h3_index AS "h3Index", confidence_score AS "confidenceScore",
              positive_count AS "positiveCount", negative_count AS "negativeCount",
              supporting_vehicles AS "supportingVehicles", metadata, version,
              last_observed_at AS "lastObservedAt", expires_at AS "expiresAt",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM map_features
       WHERE status = ANY($5::text[])
         AND ST_Intersects(geom, ST_MakeEnvelope($1, $2, $3, $4, 4326)::geography)
         ${typeFilter}
       ORDER BY updated_at DESC
       LIMIT $6 OFFSET $7`,
      params
    );

    res.json({ count: result.rows.length, limit, offset, features: result.rows });
  } catch (err) {
    log('error', 'map-api', 'Region query failed', { error: String(err) });
    res.status(500).json({ error: 'Failed to query map region' });
  }
});

/**
 * Retrieve active map features for a specific H3 cell (Redis-cached).
 */
mapRouter.get('/h3/:h3Index', async (req: Request, res: Response): Promise<void> => {
  const { h3Index } = req.params;
  const cacheKey = `map:tile:${h3Index}`;

  try {
    const cached = await redis.get(cacheKey);
    if (cached) {
      res.json({ source: 'cache', ...JSON.parse(cached) });
      return;
    }

    const result = await db.query(
      `SELECT id, feature_type AS "featureType", category, status,
              ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng,
              h3_index AS "h3Index", confidence_score AS "confidenceScore",
              positive_count AS "positiveCount", negative_count AS "negativeCount",
              supporting_vehicles AS "supportingVehicles", metadata, version,
              last_observed_at AS "lastObservedAt", expires_at AS "expiresAt",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM map_features
       WHERE h3_index = $1 AND status IN ('CANDIDATE', 'CONFIRMED')
       ORDER BY updated_at DESC`,
      [h3Index]
    );

    const payload = { h3Index, count: result.rows.length, features: result.rows };
    await redis.set(cacheKey, JSON.stringify(payload), 'EX', 60);

    res.json({ source: 'postgres', ...payload });
  } catch (err) {
    log('error', 'map-api', 'H3 tile query failed', { error: String(err), h3Index });
    res.status(500).json({ error: 'Failed to query H3 tile' });
  }
});

/**
 * Retrieve historical versions and full audit trail for a map feature.
 */
mapRouter.get('/features/:id/history', async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;

  try {
    const featureRes = await db.query(
      `SELECT id, feature_type AS "featureType", category, status,
              ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng,
              h3_index AS "h3Index", confidence_score AS "confidenceScore",
              version, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM map_features WHERE id = $1`,
      [id]
    );

    if (featureRes.rows.length === 0) {
      res.status(404).json({ error: 'Map feature not found' });
      return;
    }

    const historyRes = await db.query(
      `SELECT id, version, previous_status AS "previousStatus", new_status AS "newStatus",
              previous_metadata AS "previousMetadata", new_metadata AS "newMetadata",
              supporting_observation_ids AS "supportingObservationIds",
              change_reason AS "changeReason", trace_id AS "traceId",
              changed_at AS "changedAt"
       FROM map_feature_history
       WHERE feature_id = $1
       ORDER BY version ASC`,
      [id]
    );

    res.json({
      feature: featureRes.rows[0],
      history: historyRes.rows,
    });
  } catch (err) {
    log('error', 'map-api', 'Feature history query failed', { error: String(err), featureId: id });
    res.status(500).json({ error: 'Failed to query feature history' });
  }
});

/**
 * Route corridor query: returns active hazards within bufferMeters of a planned LineString route.
 */
const CorridorSchema = z.object({
  coordinates: z.array(z.tuple([z.number(), z.number()])).min(2).max(500), // [lng, lat]
  bufferMeters: z.number().min(5).max(500).default(50),
});

mapRouter.post('/route-corridor', async (req: Request, res: Response): Promise<void> => {
  const parsed = CorridorSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid route corridor payload', details: parsed.error.flatten() });
    return;
  }

  const { coordinates, bufferMeters } = parsed.data;
  const lineWkt = `LINESTRING(${coordinates.map(([lng, lat]) => `${lng} ${lat}`).join(', ')})`;

  try {
    const result = await db.query(
      `SELECT id, feature_type AS "featureType", category, status,
              ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng,
              h3_index AS "h3Index", confidence_score AS "confidenceScore",
              version, updated_at AS "updatedAt"
       FROM map_features
       WHERE status = 'CONFIRMED'
         AND ST_DWithin(geom, ST_GeogFromText($1), $2)
       ORDER BY updated_at DESC`,
      [lineWkt, bufferMeters]
    );

    res.json({ count: result.rows.length, hazards: result.rows });
  } catch (err) {
    log('error', 'map-api', 'Route corridor query failed', { error: String(err) });
    res.status(500).json({ error: 'Failed to query route corridor' });
  }
});

/**
 * Platform summary metrics for dashboard/observability.
 */
mapRouter.get('/stats', async (_req: Request, res: Response): Promise<void> => {
  try {
    const [vehicles, observations, features] = await Promise.all([
      db.query('SELECT COUNT(*)::int AS total FROM vehicles'),
      db.query('SELECT COUNT(*)::int AS total FROM observations'),
      db.query('SELECT status, COUNT(*)::int AS count FROM map_features GROUP BY status'),
    ]);

    res.json({
      vehicles: vehicles.rows[0].total,
      observations: observations.rows[0].total,
      featuresByStatus: features.rows,
    });
  } catch (err) {
    log('error', 'map-api', 'Stats query failed', { error: String(err) });
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

