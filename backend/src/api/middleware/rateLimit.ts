import { Response, NextFunction } from 'express';
import { redis } from '../../shared/redis';
import { AuthenticatedRequest } from './auth';

/**
 * Atomic INCR + EXPIRE in a single Lua script so a crash between the two
 * commands can never leave a key without a TTL (which would lock a vehicle
 * out permanently).
 */
const INCR_WITH_TTL = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
`;

export function rateLimitByVehicle(maxRequests: number = 120, windowSeconds: number = 60) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const vehicleId = req.vehicleId || req.ip || 'anonymous';
    const key = `ratelimit:ingest:${vehicleId}`;

    try {
      const count = Number(
        await redis.eval(INCR_WITH_TTL, 1, key, String(windowSeconds))
      );
      if (count > maxRequests) {
        res.status(429).json({ error: 'Rate limit exceeded. Retry later.' });
        return;
      }
      next();
    } catch {
      // Fail open if Redis rate limit check errors temporarily
      next();
    }
  };
}
