import { PoolClient } from 'pg';
import { getH3PubSubChannel, redis } from '../shared/redis';
import { MapFeature, MapUpdateEvent } from '../shared/types';

export function rowToMapFeature(row: Record<string, unknown>): MapFeature {
  return {
    id: row.id as string,
    featureType: row.feature_type as MapFeature['featureType'],
    category: row.category as MapFeature['category'],
    status: row.status as MapFeature['status'],
    lat: Number(row.lat),
    lng: Number(row.lng),
    h3Index: row.h3_index as string,
    confidenceScore: Number(row.confidence_score),
    positiveCount: Number(row.positive_count),
    negativeCount: Number(row.negative_count),
    supportingVehicles: (row.supporting_vehicles as string[]) || [],
    negativeVehicles: (row.negative_vehicles as string[]) || [],
    metadata: (row.metadata as Record<string, unknown>) || {},
    version: Number(row.version),
    lastObservedAt: new Date(row.last_observed_at as string).toISOString(),
    expiresAt: row.expires_at ? new Date(row.expires_at as string).toISOString() : null,
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
}

export async function publishMapUpdate(
  eventType: MapUpdateEvent['eventType'],
  feature: MapFeature,
  traceId: string
): Promise<void> {
  const updateEvent: MapUpdateEvent = {
    eventType,
    feature,
    traceId,
    publishedAt: new Date().toISOString(),
  };

  const payload = JSON.stringify(updateEvent);
  await redis.del(`map:tile:${feature.h3Index}`);
  await redis.publish(getH3PubSubChannel(feature.h3Index), payload);
  await redis.publish(getH3PubSubChannel('all'), payload);
}

export async function insertHistory(
  client: PoolClient,
  params: {
    featureId: string;
    version: number;
    previousStatus: string | null;
    newStatus: string;
    previousMetadata: Record<string, unknown> | null;
    newMetadata: Record<string, unknown>;
    observationIds: string[];
    changeReason: string;
    traceId: string;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO map_feature_history (
      feature_id, version, previous_status, new_status,
      previous_metadata, new_metadata, supporting_observation_ids,
      change_reason, trace_id
    ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9)`,
    [
      params.featureId,
      params.version,
      params.previousStatus,
      params.newStatus,
      params.previousMetadata ? JSON.stringify(params.previousMetadata) : null,
      JSON.stringify(params.newMetadata),
      JSON.stringify(params.observationIds),
      params.changeReason,
      params.traceId,
    ]
  );
}

