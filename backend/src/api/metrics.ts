import client from 'prom-client';

export const register = new client.Registry();
client.collectDefaultMetrics({ register });

export const observationsIngestedCounter = new client.Counter({
  name: 'observations_ingested_total',
  help: 'Total number of vehicle observations received by ingestion gateway',
  labelNames: ['feature_type', 'result'] as const,
  registers: [register],
});

export const ingestionLatencyHistogram = new client.Histogram({
  name: 'ingestion_latency_ms',
  help: 'Latency of observation batch ingestion in milliseconds',
  buckets: [5, 10, 25, 50, 100, 250, 500],
  registers: [register],
});

