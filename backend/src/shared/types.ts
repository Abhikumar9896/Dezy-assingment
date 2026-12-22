import { z } from 'zod';

export const FeatureTypeEnum = z.enum([
  'ROAD_CLOSURE',
  'POTHOLE',
  'CONSTRUCTION',
  'OBSTACLE',
  'SPEED_LIMIT',
  'LANE_MARKING',
  'ROAD_GEOMETRY',
]);

export type FeatureType = z.infer<typeof FeatureTypeEnum>;

export const EvidenceTypeEnum = z.enum(['POSITIVE', 'NEGATIVE']);
export type EvidenceType = z.infer<typeof EvidenceTypeEnum>;

export type FeatureCategory = 'TEMPORARY' | 'PERMANENT';
export type FeatureStatus = 'CANDIDATE' | 'CONFIRMED' | 'CLEARED' | 'EXPIRED' | 'REJECTED';

export const TEMPORARY_FEATURES = new Set<FeatureType>([
  'ROAD_CLOSURE',
  'POTHOLE',
  'CONSTRUCTION',
  'OBSTACLE',
]);

export function getFeatureCategory(featureType: FeatureType): FeatureCategory {
  return TEMPORARY_FEATURES.has(featureType) ? 'TEMPORARY' : 'PERMANENT';
}

export const ObservationInputSchema = z.object({
  observationId: z.string().uuid(),
  featureType: FeatureTypeEnum,
  evidenceType: EvidenceTypeEnum.default('POSITIVE'),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  sensorConfidence: z.number().min(0).max(1).default(0.8),
  observedAt: z.string().datetime(),
  metadata: z.record(z.unknown()).default({}),
});

export const BatchObservationRequestSchema = z.object({
  observations: z.array(ObservationInputSchema).min(1).max(100),
});

export type ObservationInput = z.infer<typeof ObservationInputSchema>;

export interface ObservationEvent extends ObservationInput {
  vehicleId: string;
  traceId: string;
  h3Index: string;
  receivedAt: string;
}

export interface MapFeature {
  id: string;
  featureType: FeatureType;
  category: FeatureCategory;
  status: FeatureStatus;
  lat: number;
  lng: number;
  h3Index: string;
  confidenceScore: number;
  positiveCount: number;
  negativeCount: number;
  supportingVehicles: string[];
  negativeVehicles: string[];
  metadata: Record<string, unknown>;
  version: number;
  lastObservedAt: string;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MapUpdateEvent {
  eventType: 'FEATURE_CREATED' | 'FEATURE_UPDATED' | 'FEATURE_CONFIRMED' | 'FEATURE_CLEARED' | 'FEATURE_EXPIRED';
  feature: MapFeature;
  traceId: string;
  publishedAt: string;
}

