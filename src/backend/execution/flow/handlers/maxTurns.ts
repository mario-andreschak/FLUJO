import { roundLimit } from '@/shared/types/model/model';

/**
 * The tool-round limit of a Process-node model call: the step's own limit,
 * else its model's, else none (`undefined`). There is no system default.
 *
 * @param nodeOverride Per-Process-node limit (ProcessNodeProperties.maxTurns).
 * @param modelSetting Bound model's limit (Model.maxTurns).
 */
export function resolveEffectiveMaxTurns(nodeOverride?: number, modelSetting?: number): number | undefined {
  return roundLimit(nodeOverride) ?? roundLimit(modelSetting);
}
