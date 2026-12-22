import { config } from '../shared/config';
import { FeatureCategory, FeatureStatus } from '../shared/types';

export interface ConsensusInput {
  category: FeatureCategory;
  currentStatus: FeatureStatus | null;
  positiveWeight: number;
  negativeWeight: number;
  distinctPositiveVehicles: number;
  negativeCount: number;
}

export interface ConsensusResult {
  confidenceScore: number;
  nextStatus: FeatureStatus;
}

/**
 * Computes bounded confidence score [0, 1] and next state transition
 * based on positive/negative evidence and distinct vehicle quorum.
 */
export function evaluateConsensus(input: ConsensusInput): ConsensusResult {
  const {
    category,
    currentStatus,
    positiveWeight,
    negativeWeight,
    distinctPositiveVehicles,
    negativeCount,
  } = input;

  const quorum =
    category === 'TEMPORARY' ? config.minVehiclesTemporary : config.minVehiclesPermanent;

  // Smooth confidence curve: approaches 1.0 as positiveWeight grows, penalized by negativeWeight
  const rawScore = positiveWeight / (positiveWeight + negativeWeight + 0.5);
  const confidenceScore = Math.max(0, Math.min(1, Number(rawScore.toFixed(4))));

  if (negativeCount >= 2 && confidenceScore < 0.45) {
    return {
      confidenceScore,
      nextStatus: currentStatus === 'CONFIRMED' ? 'CLEARED' : 'REJECTED',
    };
  }

  if (distinctPositiveVehicles >= quorum && confidenceScore >= config.confirmThreshold) {
    return {
      confidenceScore,
      nextStatus: 'CONFIRMED',
    };
  }

  return {
    confidenceScore,
    nextStatus: currentStatus === 'CONFIRMED' ? 'CONFIRMED' : 'CANDIDATE',
  };
}

