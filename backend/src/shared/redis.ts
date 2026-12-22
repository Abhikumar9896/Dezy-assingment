import Redis from 'ioredis';
import { config } from './config';

export const STREAM_OBSERVATIONS = 'stream:raw-observations';
export const STREAM_OBSERVATIONS_DLQ = 'stream:observations-dlq';
export const CONSUMER_GROUP = 'correlation-engine';
export const PUBSUB_MAP_UPDATES_PREFIX = 'pubsub:map-updates:';

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: null,
});

export function createRedisSubscriber(): Redis {
  return new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
  });
}

export function getH3PubSubChannel(h3Index: string): string {
  return `${PUBSUB_MAP_UPDATES_PREFIX}${h3Index}`;
}

