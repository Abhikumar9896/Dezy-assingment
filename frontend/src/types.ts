export interface MapFeature {
  id: string;
  featureType: string;
  category: string;
  status: string;
  lat: number;
  lng: number;
  h3Index: string;
  confidenceScore: number;
  positiveCount: number;
  negativeCount: number;
  supportingVehicles: string[];
  negativeVehicles?: string[];
  metadata?: Record<string, unknown>;
  version: number;
  updatedAt: string;
}

export interface HistoryEntry {
  id: number;
  version: number;
  previousStatus: string | null;
  newStatus: string;
  changeReason: string;
  traceId: string;
  changedAt: string;
}

export interface LiveEvent {
  id: string;
  time: string;
  eventType: string;
  featureType: string;
  status: string;
  confidence: number;
}

