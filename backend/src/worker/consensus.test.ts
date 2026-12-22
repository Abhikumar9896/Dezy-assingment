import { describe, it, expect } from 'vitest';
import { evaluateConsensus } from './consensus';

describe('evaluateConsensus', () => {
  it('keeps single temporary observation as CANDIDATE', () => {
    const res = evaluateConsensus({
      category: 'TEMPORARY',
      currentStatus: null,
      positiveWeight: 0.85,
      negativeWeight: 0,
      distinctPositiveVehicles: 1,
      negativeCount: 0,
    });
    expect(res.nextStatus).toBe('CANDIDATE');
    expect(res.confidenceScore).toBeLessThan(0.75);
  });

  it('confirms temporary feature when 2 distinct vehicles corroborate', () => {
    const res = evaluateConsensus({
      category: 'TEMPORARY',
      currentStatus: 'CANDIDATE',
      positiveWeight: 1.7,
      negativeWeight: 0,
      distinctPositiveVehicles: 2,
      negativeCount: 0,
    });
    expect(res.nextStatus).toBe('CONFIRMED');
    expect(res.confidenceScore).toBeGreaterThanOrEqual(0.75);
  });

  it('rejects candidate feature when negative evidence dominates', () => {
    const res = evaluateConsensus({
      category: 'TEMPORARY',
      currentStatus: 'CANDIDATE',
      positiveWeight: 0.6,
      negativeWeight: 1.8,
      distinctPositiveVehicles: 1,
      negativeCount: 2,
    });
    expect(res.nextStatus).toBe('REJECTED');
  });

  it('clears confirmed feature when negative evidence dominates', () => {
    const res = evaluateConsensus({
      category: 'TEMPORARY',
      currentStatus: 'CONFIRMED',
      positiveWeight: 0.8,
      negativeWeight: 2.5,
      distinctPositiveVehicles: 2,
      negativeCount: 3,
    });
    expect(res.nextStatus).toBe('CLEARED');
  });

  it('requires at least 3 vehicles for permanent features', () => {
    const twoVehicles = evaluateConsensus({
      category: 'PERMANENT',
      currentStatus: 'CANDIDATE',
      positiveWeight: 1.7,
      negativeWeight: 0,
      distinctPositiveVehicles: 2,
      negativeCount: 0,
    });
    expect(twoVehicles.nextStatus).toBe('CANDIDATE');

    const threeVehicles = evaluateConsensus({
      category: 'PERMANENT',
      currentStatus: 'CANDIDATE',
      positiveWeight: 2.55,
      negativeWeight: 0,
      distinctPositiveVehicles: 3,
      negativeCount: 0,
    });
    expect(threeVehicles.nextStatus).toBe('CONFIRMED');
  });
});

