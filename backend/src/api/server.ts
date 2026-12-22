import express from 'express';
import cors from 'cors';
import http from 'http';
import { config } from '../shared/config';
import { checkDbHealth } from '../shared/db';
import { redis } from '../shared/redis';
import { log } from '../shared/logger';
import { authRouter, ingestionRouter } from './routes/ingestion';
import { mapRouter } from './routes/map';
import { register } from './metrics';
import { attachWebSocketServer } from './ws';

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/health', async (_req, res) => {
    const dbOk = await checkDbHealth();
    let redisOk = false;
    try {
      redisOk = (await redis.ping()) === 'PONG';
    } catch {
      redisOk = false;
    }

    const healthy = dbOk && redisOk;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      postgres: dbOk ? 'up' : 'down',
      redis: redisOk ? 'up' : 'down',
    });
  });

  app.get('/metrics', async (_req, res) => {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  });

  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/observations', ingestionRouter);
  app.use('/api/v1/map', mapRouter);

  return app;
}

if (require.main === module) {
  // Fail fast on an insecure JWT secret in production; warn loudly in dev.
  if (!process.env.JWT_SECRET) {
    if (process.env.NODE_ENV === 'production') {
      log('error', 'api-server', 'JWT_SECRET must be set in production. Refusing to start.');
      process.exit(1);
    }
    log('warn', 'api-server', 'JWT_SECRET not set — using the insecure development default. Set JWT_SECRET before deploying.');
  }

  const app = createApp();
  const server = http.createServer(app);
  attachWebSocketServer(server);

  server.listen(config.port, () => {
    log('info', 'api-server', `API & WebSocket server listening on port ${config.port}`);
  });
}
