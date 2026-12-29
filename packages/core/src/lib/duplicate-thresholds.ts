import { env } from './env.js';
import { embeddingFamilyOf } from './search-fusion.js';

export interface DuplicateThresholds {
  memory: number;
  memoryIdentical: number;
  knowledge: number;
}

// Cosines compare only inside one model, so each family has its own, measured on forge-dev's rows: duplicate-thresholds.test.ts holds each measurement.
const THRESHOLDS: Record<ReturnType<typeof embeddingFamilyOf>, DuplicateThresholds> = {
  hosted: { memory: 0.85, memoryIdentical: 0.95, knowledge: 0.85 },
  e5: { memory: 0.89, memoryIdentical: 0.97, knowledge: 0.945 },
  'bge-m3': { memory: 0.75, memoryIdentical: 0.95, knowledge: 0.9 },
};

export function duplicateThresholdsFor(model: string): DuplicateThresholds {
  return THRESHOLDS[embeddingFamilyOf(model)];
}

export const duplicateThresholds = (): DuplicateThresholds =>
  duplicateThresholdsFor(env.EMBEDDINGS_MODEL);
