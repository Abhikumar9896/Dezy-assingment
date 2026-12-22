import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export const config = {
  port: parseInt(process.env.PORT || '4000', 10),
  databaseUrl: process.env.DATABASE_URL || 'postgres://mapuser:mappassword@localhost:5433/digital_map',
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  jwtSecret: process.env.JWT_SECRET || 'dezy-super-secret-dev-key-change-in-prod',
  h3Resolution: parseInt(process.env.H3_RESOLUTION || '9', 10),
  matchRadiusMeters: parseFloat(process.env.MATCH_RADIUS_METERS || '25'),
  confirmThreshold: parseFloat(process.env.CONFIRM_THRESHOLD || '0.75'),
  minVehiclesTemporary: parseInt(process.env.MIN_VEHICLES_TEMPORARY || '2', 10),
  minVehiclesPermanent: parseInt(process.env.MIN_VEHICLES_PERMANENT || '3', 10),
  temporaryTtlSeconds: parseInt(process.env.TEMPORARY_TTL_SECONDS || '120', 10),
};

