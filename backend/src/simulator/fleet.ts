import { v4 as uuidv4 } from 'uuid';
import WebSocket from 'ws';
import { config } from '../shared/config';
import { log } from '../shared/logger';
import { ObservationInput } from '../shared/types';

const API_BASE = `http://localhost:${config.port}`;
const WS_BASE = `ws://localhost:${config.port}/ws`;

// City center (Connaught Place, New Delhi)
const CENTER_LAT = 28.6315;
const CENTER_LNG = 77.2167;

// Predefined hotspots so multiple vehicles naturally cross & corroborate features
const HOTSPOTS = [
  { lat: 28.6328, lng: 77.2195, featureType: 'ROAD_CLOSURE' as const, metadata: { reason: 'metro_work', lanesBlocked: 2 } },
  { lat: 28.6295, lng: 77.2140, featureType: 'POTHOLE' as const, metadata: { severity: 'high' } },
  { lat: 28.6340, lng: 77.2130, featureType: 'SPEED_LIMIT' as const, metadata: { speedLimitKmh: 40 } },
  { lat: 28.6285, lng: 77.2205, featureType: 'CONSTRUCTION' as const, metadata: { lane: 'left' } },
];

interface SimVehicle {
  id: string;
  token: string;
  lat: number;
  lng: number;
  dLat: number;
  dLng: number;
  ws: WebSocket;
  offlineBuffer: ObservationInput[];
  isOffline: boolean;
}

async function registerVehicle(vehicleId: string): Promise<string> {
  const res = await fetch(`${API_BASE}/api/v1/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vehicleId, name: `Fleet-${vehicleId}` }),
  });
  if (!res.ok) {
    throw new Error(`Auth failed for ${vehicleId}: ${res.status}`);
  }
  const data = (await res.json()) as { token: string };
  return data.token;
}

function createVehicle(index: number, token: string): SimVehicle {
  const id = `veh-${String(index + 1).padStart(3, '0')}`;
  const angle = (index / 12) * Math.PI * 2;
  const lat = CENTER_LAT + Math.sin(angle) * 0.004;
  const lng = CENTER_LNG + Math.cos(angle) * 0.004;

  const ws = new WebSocket(`${WS_BASE}?token=${encodeURIComponent(token)}`);
  ws.on('open', () => {
    ws.send(JSON.stringify({ type: 'SUBSCRIBE_LOCATION', lat, lng }));
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.eventType && msg.feature) {
        log('info', 'simulator', `Vehicle ${id} received live map update`, {
          eventType: msg.eventType,
          featureType: msg.feature.featureType,
          status: msg.feature.status,
          confidence: msg.feature.confidenceScore,
        });
      }
    } catch {
      // Ignore
    }
  });

  return {
    id,
    token,
    lat,
    lng,
    dLat: (Math.random() - 0.5) * 0.0008,
    dLng: (Math.random() - 0.5) * 0.0008,
    ws,
    offlineBuffer: [],
    isOffline: false,
  };
}

async function flushObservations(vehicle: SimVehicle): Promise<void> {
  if (vehicle.isOffline || vehicle.offlineBuffer.length === 0) return;

  const batch = vehicle.offlineBuffer.splice(0, 50);
  try {
    const res = await fetch(`${API_BASE}/api/v1/observations/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${vehicle.token}`,
      },
      body: JSON.stringify({ observations: batch }),
    });

    if (!res.ok) {
      // Re-queue on transient failure
      vehicle.offlineBuffer.unshift(...batch);
    }
  } catch {
    vehicle.offlineBuffer.unshift(...batch);
  }
}

function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = (lat2 - lat1) * 111_000;
  const dLng = (lng2 - lng1) * 111_000 * Math.cos((lat1 * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLng * dLng);
}

async function startSimulator(): Promise<void> {
  const fleetSize = 12;
  const vehicles: SimVehicle[] = [];

  for (let i = 0; i < fleetSize; i++) {
    const id = `veh-${String(i + 1).padStart(3, '0')}`;
    const token = await registerVehicle(id);
    vehicles.push(createVehicle(i, token));
  }

  log('info', 'simulator', `Started ${fleetSize} simulated vehicles`);

  // Inject one false positive + negative evidence conflict after 4 seconds
  setTimeout(() => {
    const noisyVehicle = vehicles[0];
    const falseLat = CENTER_LAT + 0.001;
    const falseLng = CENTER_LNG - 0.001;

    noisyVehicle.offlineBuffer.push({
      observationId: uuidv4(),
      featureType: 'OBSTACLE',
      evidenceType: 'POSITIVE',
      lat: falseLat,
      lng: falseLng,
      sensorConfidence: 0.6,
      observedAt: new Date().toISOString(),
      metadata: { note: 'noisy-sensor-glitch' },
    });

    // Two other vehicles pass by and report NEGATIVE evidence (clear road)
    setTimeout(() => {
      for (const v of [vehicles[1], vehicles[2]]) {
        v.offlineBuffer.push({
          observationId: uuidv4(),
          featureType: 'OBSTACLE',
          evidenceType: 'NEGATIVE',
          lat: falseLat,
          lng: falseLng,
          sensorConfidence: 0.9,
          observedAt: new Date().toISOString(),
          metadata: { note: 'road-clear-verified' },
        });
      }
    }, 2000);
  }, 4000);

  setInterval(async () => {
    for (const v of vehicles) {
      // Simulate occasional network drop & recovery (offline resilience)
      if (Math.random() < 0.08) {
        v.isOffline = !v.isOffline;
      }

      // Move vehicle within city bounds
      v.lat += v.dLat;
      v.lng += v.dLng;
      if (Math.abs(v.lat - CENTER_LAT) > 0.006) v.dLat *= -1;
      if (Math.abs(v.lng - CENTER_LNG) > 0.006) v.dLng *= -1;

      if (v.ws.readyState === WebSocket.OPEN) {
        v.ws.send(JSON.stringify({ type: 'VEHICLE_POSITION', vehicleId: v.id, lat: v.lat, lng: v.lng }));
        v.ws.send(JSON.stringify({ type: 'SUBSCRIBE_LOCATION', lat: v.lat, lng: v.lng }));
      }

      // Check if near any hotspot (or randomly emit near a hotspot to speed up demo)
      for (const spot of HOTSPOTS) {
        if (distanceMeters(v.lat, v.lng, spot.lat, spot.lng) < 250 || Math.random() < 0.12) {
          const obs: ObservationInput = {
            observationId: uuidv4(),
            featureType: spot.featureType,
            evidenceType: 'POSITIVE',
            lat: spot.lat + (Math.random() - 0.5) * 0.00008, // ~5-8m GPS jitter
            lng: spot.lng + (Math.random() - 0.5) * 0.00008,
            sensorConfidence: 0.8 + Math.random() * 0.18,
            observedAt: new Date().toISOString(),
            metadata: spot.metadata,
          };
          v.offlineBuffer.push(obs);

          // Occasionally push a duplicate observationId to test idempotency
          if (Math.random() < 0.05) {
            v.offlineBuffer.push(obs);
          }
          break;
        }
      }

      await flushObservations(v);
    }
  }, 2000);
}

if (require.main === module) {
  startSimulator().catch((err) => {
    log('error', 'simulator', 'Simulator failed', { error: String(err) });
    process.exit(1);
  });
}

