import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../../shared/config';

export interface AuthenticatedRequest extends Request {
  vehicleId?: string;
}

export function issueVehicleToken(vehicleId: string, role: 'vehicle' | 'dashboard' = 'vehicle'): string {
  return jwt.sign({ sub: vehicleId, role }, config.jwtSecret, {
    expiresIn: '24h',
  });
}

export function requireVehicleAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid Authorization header' });
    return;
  }

  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, config.jwtSecret) as { sub?: string };
    if (!payload.sub) {
      res.status(401).json({ error: 'Invalid token subject' });
      return;
    }
    req.vehicleId = payload.sub;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

