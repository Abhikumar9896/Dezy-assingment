import { config } from '../shared/config';
import { db } from '../shared/db';
import { log } from '../shared/logger';
import {
  CONSUMER_GROUP,
  redis,
  STREAM_OBSERVATIONS,
  STREAM_OBSERVATIONS_DLQ,
} from '../shared/redis';
import {
  getFeatureCategory,
  MapFeature,
  MapUpdateEvent,
  ObservationEvent,
} from '../shared/types';
import { evaluateConsensus } from './consensus';
import { insertHistory, publishMapUpdate, rowToMapFeature } from './repository';

const CONSUMER_NAME = `worker-${process.pid}`;

/** Max delivery attempts before a message is considered poison and moved to the DLQ. */
const MAX_PROCESSING_ATTEMPTS = 3;
const ATTEMPT_TTL_SECONDS = 600;

async function ensureConsumerGroup(): Promise<void> {
  try {
    await redis.xgroup('CREATE', STREAM_OBSERVATIONS, CONSUMER_GROUP, '0', 'MKSTREAM');
    log('info', 'worker', `Created consumer group ${CONSUMER_GROUP}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('BUSYGROUP')) {
      throw err;
    }
  }
}

export async function processObservation(obs: ObservationEvent): Promise<void> {
  const client = await db.connect();
  let published: { eventType: MapUpdateEvent['eventType']; feature: MapFeature } | null = null;
  let committed = false;

  try {
    await client.query('BEGIN');

    // 1. Fetch vehicle reputation
    const vehicleRes = await client.query(
      'SELECT reputation_score FROM vehicles WHERE id = $1',
      [obs.vehicleId]
    );
    const reputation = vehicleRes.rows[0]?.reputation_score ?? 1.0;

    // 2. Store raw observation (idempotent)
    await client.query(
      `INSERT INTO observations (
        observation_id, vehicle_id, trace_id, feature_type, evidence_type,
        geom, h3_index, sensor_confidence, metadata, observed_at, received_at, processed_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography,
        $8, $9, $10::jsonb, $11, $12, NOW()
      ) ON CONFLICT (observation_id) DO NOTHING`,
      [
        obs.observationId,
        obs.vehicleId,
        obs.traceId,
        obs.featureType,
        obs.evidenceType,
        obs.lng,
        obs.lat,
        obs.h3Index,
        obs.sensorConfidence,
        JSON.stringify(obs.metadata),
        obs.observedAt,
        obs.receivedAt,
      ]
    );

    // 3. Find nearest matching active feature within MATCH_RADIUS_METERS
    const matchRes = await client.query(
      `SELECT *,
        ST_Y(geom::geometry) AS lat,
        ST_X(geom::geometry) AS lng
       FROM map_features
       WHERE feature_type = $1
         AND status IN ('CANDIDATE', 'CONFIRMED')
         AND ST_DWithin(
           geom,
           ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
           $4
         )
       ORDER BY ST_Distance(geom, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) ASC
       LIMIT 1
       FOR UPDATE`,
      [obs.featureType, obs.lng, obs.lat, config.matchRadiusMeters]
    );

    const category = getFeatureCategory(obs.featureType);
    const expiresAt =
      category === 'TEMPORARY'
        ? new Date(Date.now() + config.temporaryTtlSeconds * 1000).toISOString()
        : null;

    if (matchRes.rows.length === 0) {
      // Only create a new candidate if evidence is POSITIVE
      if (obs.evidenceType === 'POSITIVE') {
        const consensus = evaluateConsensus({
          category,
          currentStatus: null,
          positiveWeight: obs.sensorConfidence * reputation,
          negativeWeight: 0,
          distinctPositiveVehicles: 1,
          negativeCount: 0,
        });

        const insertRes = await client.query(
          `INSERT INTO map_features (
            feature_type, category, status, geom, h3_index,
            confidence_score, positive_count, negative_count,
            supporting_vehicles, negative_vehicles, metadata, version, last_observed_at, expires_at
          ) VALUES (
            $1, $2, $3,
            ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography,
            $6, $7, 1, 0, $8::jsonb, '[]'::jsonb, $9::jsonb, 1, $10, $11
          )
          RETURNING *, ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng`,
          [
            obs.featureType,
            category,
            consensus.nextStatus,
            obs.lng,
            obs.lat,
            obs.h3Index,
            consensus.confidenceScore,
            JSON.stringify([obs.vehicleId]),
            JSON.stringify(obs.metadata),
            obs.observedAt,
            expiresAt,
          ]
        );

        const feature = rowToMapFeature(insertRes.rows[0]);
        await insertHistory(client, {
          featureId: feature.id,
          version: 1,
          previousStatus: null,
          newStatus: feature.status,
          previousMetadata: null,
          newMetadata: feature.metadata,
          observationIds: [obs.observationId],
          changeReason: 'Initial observation created candidate feature',
          traceId: obs.traceId,
        });

        published = { eventType: 'FEATURE_CREATED', feature };
      }
    } else {
      const existing = rowToMapFeature(matchRes.rows[0]);

      // Handle delayed/out-of-order observations: ignore state mutation if older than 60s before lastObservedAt
      const obsTime = new Date(obs.observedAt).getTime();
      const lastTime = new Date(existing.lastObservedAt).getTime();
      if (obsTime < lastTime - 60_000) {
        log('warn', 'worker', 'Delayed observation recorded for audit only', {
          traceId: obs.traceId,
          observationIds: [obs.observationId],
          featureId: existing.id,
        });
        await client.query('COMMIT');
        committed = true;
        return;
      }

      // Corroborate by DISTINCT vehicles on both sides so a single vehicle
      // cannot confirm a feature (positive spam) nor clear one (negative spam).
      const vehicles = new Set<string>(existing.supportingVehicles);
      const negativeVehicles = new Set<string>(existing.negativeVehicles);

      if (obs.evidenceType === 'POSITIVE') {
        vehicles.add(obs.vehicleId);
      } else {
        negativeVehicles.add(obs.vehicleId);
      }

      const positiveCount = vehicles.size;
      const negativeCount = negativeVehicles.size;

      const consensus = evaluateConsensus({
        category,
        currentStatus: existing.status,
        positiveWeight: positiveCount * 0.85,
        negativeWeight: negativeCount * 0.9,
        distinctPositiveVehicles: positiveCount,
        negativeCount,
      });

      const mergedMetadata = { ...existing.metadata, ...obs.metadata };
      const statusChanged = existing.status !== consensus.nextStatus;
      const metadataChanged =
        JSON.stringify(existing.metadata) !== JSON.stringify(mergedMetadata);
      // Audit rows are written only on meaningful state changes (status or
      // metadata), not for every corroborating count update — keeps the
      // history table bounded while preserving full transition auditability.
      const meaningfulChange = statusChanged || metadataChanged;
      const nextVersion = meaningfulChange ? existing.version + 1 : existing.version;
      const nextLastObserved = obsTime > lastTime ? obs.observedAt : existing.lastObservedAt;

      const updateRes = await client.query(
        `UPDATE map_features
         SET status = $1,
             confidence_score = $2,
             positive_count = $3,
             negative_count = $4,
             supporting_vehicles = $5::jsonb,
             negative_vehicles = $6::jsonb,
             metadata = $7::jsonb,
             version = $8,
             last_observed_at = $9,
             expires_at = COALESCE($10, expires_at),
             updated_at = NOW()
         WHERE id = $11
         RETURNING *, ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng`,
        [
          consensus.nextStatus,
          consensus.confidenceScore,
          positiveCount,
          negativeCount,
          JSON.stringify(Array.from(vehicles)),
          JSON.stringify(Array.from(negativeVehicles)),
          JSON.stringify(mergedMetadata),
          nextVersion,
          nextLastObserved,
          obs.evidenceType === 'POSITIVE' ? expiresAt : null,
          existing.id,
        ]
      );

      const updated = rowToMapFeature(updateRes.rows[0]);

      if (meaningfulChange) {
        await insertHistory(client, {
          featureId: updated.id,
          version: nextVersion,
          previousStatus: existing.status,
          newStatus: updated.status,
          previousMetadata: existing.metadata,
          newMetadata: updated.metadata,
          observationIds: [obs.observationId],
          changeReason: statusChanged
            ? `Status transitioned from ${existing.status} to ${updated.status} (${obs.evidenceType} evidence)`
            : `Metadata updated from ${obs.evidenceType} evidence`,
          traceId: obs.traceId,
        });
      }

      let eventType: MapUpdateEvent['eventType'] = 'FEATURE_UPDATED';
      if (statusChanged && updated.status === 'CONFIRMED') {
        eventType = 'FEATURE_CONFIRMED';
        // Reward supporting vehicles' reputation
        await client.query(
          `UPDATE vehicles SET reputation_score = LEAST(1.5, reputation_score + 0.02) WHERE id = ANY($1::text[])`,
          [updated.supportingVehicles]
        );
      }
      if (statusChanged && (updated.status === 'CLEARED' || updated.status === 'REJECTED')) {
        eventType = 'FEATURE_CLEARED';
        if (updated.status === 'REJECTED') {
          await client.query(
            `UPDATE vehicles SET reputation_score = GREATEST(0.2, reputation_score - 0.05) WHERE id = ANY($1::text[])`,
            [updated.supportingVehicles]
          );
        }
      }

      published = { eventType, feature: updated };
    }

    await client.query('COMMIT');
    committed = true;
  } catch (err) {
    if (!committed) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Connection may already be broken; the original error is what matters.
      }
    }
    throw err;
  } finally {
    client.release();
  }

  // Publish only after the transaction is durable. A publish failure must NOT
  // rethrow — the message would be reprocessed and double-count evidence.
  if (published) {
    try {
      await publishMapUpdate(published.eventType, published.feature, obs.traceId);
    } catch (err) {
      log('error', 'worker', 'Map update publish failed (state already committed)', {
        traceId: obs.traceId,
        featureId: published.feature.id,
        error: String(err),
      });
    }
    log('info', 'worker', `Processed observation -> ${published.eventType}`, {
      traceId: obs.traceId,
      featureId: published.feature.id,
      status: published.feature.status,
      confidence: published.feature.confidenceScore,
    });
  }
}

export async function expireTemporaryFeatures(): Promise<void> {
  const client = await db.connect();
  const expired: Array<{ feature: MapFeature; previousStatus: string }> = [];
  try {
    await client.query('BEGIN');
    // Capture the previous status inside the same statement so the audit trail
    // records the real transition (CANDIDATE -> EXPIRED or CONFIRMED -> EXPIRED).
    const expiredRes = await client.query(
      `WITH due AS (
         SELECT id, status AS previous_status
         FROM map_features
         WHERE category = 'TEMPORARY'
           AND status IN ('CANDIDATE', 'CONFIRMED')
           AND expires_at IS NOT NULL
           AND expires_at < NOW()
       )
       UPDATE map_features f
       SET status = 'EXPIRED',
           version = f.version + 1,
           updated_at = NOW()
       FROM due
       WHERE f.id = due.id
         AND f.status IN ('CANDIDATE', 'CONFIRMED')
       RETURNING f.*, due.previous_status AS previous_status,
                 ST_Y(f.geom::geometry) AS lat, ST_X(f.geom::geometry) AS lng`
    );

    for (const row of expiredRes.rows) {
      expired.push({
        feature: rowToMapFeature(row),
        previousStatus: row.previous_status as string,
      });
    }

    for (const { feature, previousStatus } of expired) {
      await insertHistory(client, {
        featureId: feature.id,
        version: feature.version,
        previousStatus,
        newStatus: 'EXPIRED',
        previousMetadata: feature.metadata,
        newMetadata: feature.metadata,
        observationIds: [],
        changeReason: 'Temporary feature TTL expired without re-observation',
        traceId: 'ttl-decay-worker',
      });
    }

    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failures; logged below.
    }
    log('error', 'worker', 'Failed in TTL expiry worker', { error: String(err) });
    return;
  } finally {
    client.release();
  }

  // Fan out only after the transaction committed so clients never observe an
  // event for a change that later rolled back.
  for (const { feature } of expired) {
    try {
      await publishMapUpdate('FEATURE_EXPIRED', feature, 'ttl-decay-worker');
    } catch (err) {
      log('error', 'worker', 'Failed to publish FEATURE_EXPIRED', {
        featureId: feature.id,
        error: String(err),
      });
    }
  }
  if (expired.length > 0) {
    log('info', 'worker', `Expired ${expired.length} temporary map features`);
  }
}

/**
 * Handles a failed message delivery: transient errors stay pending so
 * XAUTOCLAIM retries them with a natural ~30s backoff (up to
 * MAX_PROCESSING_ATTEMPTS); unrecoverable errors (e.g. FK violation for an
 * unknown vehicle) go straight to the DLQ so the stream never blocks.
 */
async function handleFailedMessage(
  messageId: string,
  data: string,
  err: unknown
): Promise<void> {
  try {
    const pgCode = (err as { code?: string })?.code;
    const unrecoverable = pgCode === '23503'; // foreign key violation

    const attemptKey = `obs:attempt:${messageId}`;
    const attempts = await redis.incr(attemptKey);
    await redis.expire(attemptKey, ATTEMPT_TTL_SECONDS);

    if (!unrecoverable && attempts < MAX_PROCESSING_ATTEMPTS) {
      log('warn', 'worker', 'Processing failed; message left pending for retry', {
        messageId,
        attempt: attempts,
        maxAttempts: MAX_PROCESSING_ATTEMPTS,
        error: String(err),
      });
      return;
    }

    await redis.xadd(
      STREAM_OBSERVATIONS_DLQ,
      '*',
      'originalId',
      messageId,
      'data',
      data,
      'error',
      String(err)
    );
    await redis.xack(STREAM_OBSERVATIONS, CONSUMER_GROUP, messageId);
    await redis.del(attemptKey);
    log('error', 'worker', 'Moved failed observation to DLQ', {
      messageId,
      attempts,
      unrecoverable,
      error: String(err),
    });
  } catch (handleErr) {
    // Redis unavailable: leave the message pending; it will be retried later.
    log('error', 'worker', 'Failed to record processing failure', {
      messageId,
      error: String(handleErr),
    });
  }
}

async function reclaimPendingMessages(): Promise<void> {
  try {
    const res = await redis.xautoclaim(
      STREAM_OBSERVATIONS,
      CONSUMER_GROUP,
      CONSUMER_NAME,
      30_000,
      '0-0',
      'COUNT',
      10
    ) as [string, [string, string[]][], string[]];

    const claimed = res?.[1] || [];
    for (const [messageId, fields] of claimed) {
      const dataIndex = fields.indexOf('data');
      if (dataIndex === -1 || !fields[dataIndex + 1]) {
        await redis.xack(STREAM_OBSERVATIONS, CONSUMER_GROUP, messageId);
        continue;
      }
      try {
        const event = JSON.parse(fields[dataIndex + 1]) as ObservationEvent;
        await processObservation(event);
        await redis.xack(STREAM_OBSERVATIONS, CONSUMER_GROUP, messageId);
        await redis.del(`obs:attempt:${messageId}`);
        log('info', 'worker', 'Reclaimed and processed pending observation', { messageId, traceId: event.traceId });
      } catch (err) {
        await handleFailedMessage(messageId, fields[dataIndex + 1], err);
      }
    }
  } catch (err) {
    log('error', 'worker', 'Failed to reclaim pending messages', { error: String(err) });
  }
}

async function runWorker(): Promise<void> {
  await ensureConsumerGroup();
  await reclaimPendingMessages();
  log('info', 'worker', `Correlation & Consensus Worker started as ${CONSUMER_NAME}`);

  // Run TTL decay every 15 seconds & pending recovery every 30 seconds
  setInterval(() => {
    expireTemporaryFeatures().catch(() => {});
  }, 15_000);
  setInterval(() => {
    reclaimPendingMessages().catch(() => {});
  }, 30_000);

  while (true) {
    try {
      const streams = await redis.xreadgroup(
        'GROUP',
        CONSUMER_GROUP,
        CONSUMER_NAME,
        'COUNT',
        20,
        'BLOCK',
        2000,
        'STREAMS',
        STREAM_OBSERVATIONS,
        '>'
      ) as [string, [string, string[]][]][] | null;

      if (!streams) continue;

      for (const [, messages] of streams) {
        for (const [messageId, fields] of messages) {
          const dataIndex = fields.indexOf('data');
          if (dataIndex === -1 || !fields[dataIndex + 1]) {
            await redis.xack(STREAM_OBSERVATIONS, CONSUMER_GROUP, messageId);
            continue;
          }

          try {
            const event = JSON.parse(fields[dataIndex + 1]) as ObservationEvent;
            await processObservation(event);
            await redis.xack(STREAM_OBSERVATIONS, CONSUMER_GROUP, messageId);
            await redis.del(`obs:attempt:${messageId}`);
          } catch (err) {
            // One bad message must not stall the rest of the batch.
            await handleFailedMessage(messageId, fields[dataIndex + 1], err);
          }
        }
      }
    } catch (err) {
      log('error', 'worker', 'Error in stream consumer loop', { error: String(err) });
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

if (require.main === module) {
  runWorker().catch((err) => {
    log('error', 'worker', 'Fatal worker error', { error: String(err) });
    process.exit(1);
  });
}
