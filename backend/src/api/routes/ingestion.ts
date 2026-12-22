import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { db } from '../../shared/db';
import { redis, STREAM_OBSERVATIONS } from '../../shared/redis';
import { BatchObservationRequestSchema, ObservationEvent } from '../../shared/types';
import { latLngToH3 } from '../../shared/h3';
import { log } from '../../shared/logger';
import { AuthenticatedRequest, issueVehicleToken, requireVehicleAuth } from '../middleware/auth';
import { rateLimitByVehicle } from '../middleware/rateLimit';
import { observationsIngestedCounter, ingestionLatencyHistogram } from '../metrics';

export const authRouter = Router();
export const ingestionRouter = Router();

const RegisterVehicleSchema = z.object({
  vehicleId: z.string().min(2).max(64),
  name: z.string().min(2).max(128).optional(),
  role: z.enum(['vehicle', 'dashboard']).optional().default('vehicle'),
});

/**
 * Issues a JWT token for a vehicle (auto-registers vehicle in dev/sim mode).
 * The token role gates both HTTP capabilities and WebSocket subscriptions.
 */
authRouter.post('/token', async (req: Request, res: Response): Promise<void> => {
  const parsed = RegisterVehicleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid vehicle registration payload', details: parsed.error.flatten() });
    return;
  }

  const { vehicleId, name, role } = parsed.data;
  try {
    await db.query(
      `INSERT INTO vehicles (id, name, last_seen_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (id) DO UPDATE SET last_seen_at = NOW()`,
      [vehicleId, name || `Vehicle ${vehicleId}`]
    );

    const token = issueVehicleToken(vehicleId, role);
    res.json({ vehicleId, token });
  } catch (err) {
    log('error', 'ingestion-api', 'Failed to issue vehicle token', { error: String(err), vehicleId });
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Batch observation ingestion endpoint.
 * Validates payload, deduplicates via Redis, computes H3 index, and pushes to Redis Streams.
 */
ingestionRouter.post(
  '/batch',
  requireVehicleAuth,
  rateLimitByVehicle(200, 60),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const start = Date.now();
    const traceId = (req.headers['x-trace-id'] as string) || uuidv4();
    const vehicleId = req.vehicleId!;

    const parsed = BatchObservationRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      observationsIngestedCounter.inc({ feature_type: 'unknown', result: 'invalid' });
      res.status(400).json({
        error: 'Validation failed',
        traceId,
        details: parsed.error.flatten(),
      });
      return;
    }

    const { observations } = parsed.data;
    const receivedAt = new Date().toISOString();

    let accepted = 0;
    let deduplicated = 0;

    try {
      // Check idempotency keys in Redis pipeline
      const dedupPipeline = redis.pipeline();
      for (const obs of observations) {
        dedupPipeline.set(`obs:dedup:${obs.observationId}`, '1', 'EX', 3600, 'NX');
      }
      const dedupResults = await dedupPipeline.exec();

      const streamPipeline = redis.pipeline();
      for (let i = 0; i < observations.length; i++) {
        const obs = observations[i];
        const wasSet = dedupResults?.[i]?.[1] === 'OK';

        if (!wasSet) {
          deduplicated++;
          observationsIngestedCounter.inc({ feature_type: obs.featureType, result: 'deduplicated' });
          continue;
        }

        const event: ObservationEvent = {
          ...obs,
          vehicleId,
          traceId,
          h3Index: latLngToH3(obs.lat, obs.lng),
          receivedAt,
        };

        streamPipeline.xadd(STREAM_OBSERVATIONS, '*', 'data', JSON.stringify(event));
        accepted++;
        observationsIngestedCounter.inc({ feature_type: obs.featureType, result: 'accepted' });
      }

      if (accepted > 0) {
        await streamPipeline.exec();
      }

      // Update vehicle last_seen_at asynchronously
      db.query('UPDATE vehicles SET last_seen_at = NOW() WHERE id = $1', [vehicleId]).catch(() => {});

      const elapsed = Date.now() - start;
      ingestionLatencyHistogram.observe(elapsed);

      log('info', 'ingestion-api', 'Processed observation batch', {
        traceId,
        vehicleId,
        accepted,
        deduplicated,
        elapsedMs: elapsed,
      });

      res.status(202).json({
        status: 'accepted',
        traceId,
        accepted,
        deduplicated,
      });
    } catch (err) {
      log('error', 'ingestion-api', 'Failed to ingest batch', { traceId, vehicleId, error: String(err) });
      res.status(500).json({ error: 'Failed to ingest observations', traceId });
    }
  }
);

