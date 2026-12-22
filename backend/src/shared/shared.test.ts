import { describe, it, expect } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import jwt from 'jsonwebtoken';
import { latLngToH3, getNeighborCells, bboxToH3Cells } from './h3';
import { BatchObservationRequestSchema, getFeatureCategory } from './types';
import { issueVehicleToken } from '../api/middleware/auth';
import { config } from './config';

describe('H3 Spatial Utilities', () => {
  it('converts lat/lng to a valid H3 cell and returns 7 k=1 neighbors', () => {
    const cell = latLngToH3(28.6315, 77.2167);
    expect(cell).toMatch(/^89/);
    const neighbors = getNeighborCells(cell, 1);
    expect(neighbors).toHaveLength(7);
    expect(neighbors).toContain(cell);
  });

  it('covers a bounding box with H3 cells', () => {
    const cells = bboxToH3Cells(28.62, 77.20, 28.64, 77.23);
    expect(cells.length).toBeGreaterThan(5);
  });
});

describe('Domain Types & Validation', () => {
  it('classifies temporary vs permanent features accurately', () => {
    expect(getFeatureCategory('ROAD_CLOSURE')).toBe('TEMPORARY');
    expect(getFeatureCategory('POTHOLE')).toBe('TEMPORARY');
    expect(getFeatureCategory('CONSTRUCTION')).toBe('TEMPORARY');
    expect(getFeatureCategory('OBSTACLE')).toBe('TEMPORARY');
    expect(getFeatureCategory('SPEED_LIMIT')).toBe('PERMANENT');
    expect(getFeatureCategory('LANE_MARKING')).toBe('PERMANENT');
    expect(getFeatureCategory('ROAD_GEOMETRY')).toBe('PERMANENT');
  });

  it('validates observation batches and rejects invalid coordinates', () => {
    const valid = BatchObservationRequestSchema.safeParse({
      observations: [
        {
          observationId: uuidv4(),
          featureType: 'POTHOLE',
          lat: 28.63,
          lng: 77.21,
          observedAt: new Date().toISOString(),
        },
      ],
    });
    expect(valid.success).toBe(true);

    const invalid = BatchObservationRequestSchema.safeParse({
      observations: [
        {
          observationId: 'not-a-uuid',
          featureType: 'POTHOLE',
          lat: 120,
          lng: 77.21,
          observedAt: new Date().toISOString(),
        },
      ],
    });
    expect(invalid.success).toBe(false);
  });

  it('issues and verifies vehicle JWT tokens', () => {
    const token = issueVehicleToken('test-veh-01');
    const decoded = jwt.verify(token, config.jwtSecret) as { sub: string; role: string };
    expect(decoded.sub).toBe('test-veh-01');
    expect(decoded.role).toBe('vehicle');
  });
});

