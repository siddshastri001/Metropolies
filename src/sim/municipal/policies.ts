import { POLICY_DEF_BY_ID } from './catalog';
import type { PolicyMods } from './catalog';

const MULTIPLICATIVE: (keyof PolicyMods)[] = [
  'powerPollutionMul', 'industrialPollutionMul', 'trafficPollutionMul', 'healthDemandMul', 'crimeMul', 'fireRiskMul',
  'tourismMul', 'trafficMul', 'noiseMul', 'waterDemandMul', 'powerDemandMul', 'transitRevenueMul', 'tollRevenueMul', 'carTaxMul',
];

/** Merge the modifiers of all enabled policies (multiplicative fields multiply, others add). */
export function mergePolicyMods(policies: Record<string, boolean> | undefined): Required<PolicyMods> {
  const out: Record<string, number> = {};
  const all: (keyof PolicyMods)[] = [
    'approval', 'happiness', 'recycling', 'healthQuality', 'educationQuality', 'literacyBoost', 'resDemand', 'comDemand', 'indDemand',
    'officeDemand', 'businessConfidence', 'landValue',
  ];
  for (const k of all) out[k] = 0;
  for (const k of MULTIPLICATIVE) out[k] = 1;
  if (policies) {
    for (const id of Object.keys(policies)) {
      if (!policies[id]) continue;
      const mods = POLICY_DEF_BY_ID[id]?.mods;
      if (!mods) continue;
      for (const k of Object.keys(mods) as (keyof PolicyMods)[]) {
        const v = mods[k] as number;
        if (MULTIPLICATIVE.includes(k)) out[k] *= v;
        else out[k] += v;
      }
    }
  }
  return out as Required<PolicyMods>;
}
