// Machine-readable pre-trade guardrail policy for autonomous agents. Pure + unit-tested.
export const DEFAULT_POLICY = {
  schema: 'solscout.policy/v1', name: 'conservative-long-tail', tradeSizeUsd: 1000, unknownData: 'CAUTION',
  rules: {
    minLiquidityUsd: { value: 50000, onFail: 'BLOCK' },
    maxTop10HolderPct: { value: 40, onFail: 'BLOCK' },
    requireMintAuthorityRevoked: { value: true, onFail: 'BLOCK' },
    requireFreezeAuthorityRevoked: { value: true, onFail: 'BLOCK' },
    blockHoneypot: { value: true, onFail: 'BLOCK' },
    maxAbsChange24hPct: { value: 40, onFail: 'CAUTION' },
    minPoolAgeHours: { value: 72, onFail: 'CAUTION' },
    maxRoundTripCostPct: { value: 3, onFail: 'CAUTION' },
    minTrades24h: { value: 200, onFail: 'CAUTION' },
    maxPriceGapPct: { value: 5, onFail: 'CAUTION' },
  },
};
export const RULES = {
  minLiquidityUsd: { fact: 'liquidityUsd', test: (a, v) => a >= v, unit: 'USD', doc: 'Best pool liquidity must be at least this many USD.' },
  maxTop10HolderPct: { fact: 'top10HolderPct', test: (a, v) => a <= v, unit: '%', doc: 'Top-10 wallets may hold at most this % of supply.' },
  requireMintAuthorityRevoked: { fact: 'mintAuthorityLive', test: (a, v) => !v || a === false, unit: 'bool', doc: 'Nobody may be able to mint more supply.' },
  requireFreezeAuthorityRevoked: { fact: 'freezeAuthorityLive', test: (a, v) => !v || a === false, unit: 'bool', doc: 'Nobody may be able to freeze holder accounts.' },
  blockHoneypot: { fact: 'honeypot', test: (a, v) => !v || a === false, unit: 'bool', doc: 'Block tokens flagged as honeypots.', unknownOk: true },
  maxAbsChange24hPct: { fact: 'absChange24hPct', test: (a, v) => a <= v, unit: '%', doc: 'Absolute 24h price change must be at most this %.' },
  minPoolAgeHours: { fact: 'poolAgeHours', test: (a, v) => a >= v, unit: 'h', doc: 'Best pool must be at least this old.' },
  maxRoundTripCostPct: { fact: 'roundTripCostPct', test: (a, v) => a <= v, unit: '%', doc: 'Estimated buy+sell cost at trade size must be at most this %.' },
  minTrades24h: { fact: 'trades24h', test: (a, v) => a >= v, unit: 'trades', doc: 'Best pool needs at least this many trades in 24h.' },
  maxPriceGapPct: { fact: 'priceGapPct', test: (a, v) => a <= v, unit: '%', doc: 'Pool price vs CoinGecko aggregated token price gap must be at most this %.', unknownOk: true },
};
const LEVEL = { ALLOW: 0, CAUTION: 1, BLOCK: 2 };

export function validatePolicy(p) {
  const errs = [];
  if (!p || typeof p !== 'object') return ['policy must be an object'];
  if (!(p.tradeSizeUsd > 0)) errs.push('tradeSizeUsd must be > 0');
  if (p.unknownData && !(p.unknownData in LEVEL)) errs.push('unknownData must be ALLOW, CAUTION or BLOCK');
  for (const [k, r] of Object.entries(p.rules || {})) {
    if (!RULES[k]) errs.push('unknown rule ' + k);
    else if (!r || !('value' in r)) errs.push(k + ' needs a value');
    else if (r.onFail && !(r.onFail in LEVEL)) errs.push(k + '.onFail must be ALLOW, CAUTION or BLOCK');
    else if (RULES[k].unit !== 'bool' && !Number.isFinite(Number(r.value))) errs.push(k + '.value must be a number');
  }
  return errs;
}
export function mergePolicy(p) {
  const out = JSON.parse(JSON.stringify(DEFAULT_POLICY));
  if (!p) return out;
  for (const k of ['name', 'tradeSizeUsd', 'unknownData']) if (p[k] != null) out[k] = p[k];
  for (const [k, r] of Object.entries(p.rules || {})) out.rules[k] = { ...(out.rules[k] || {}), ...r };
  return out;
}

export function evaluatePolicy(facts, policy = DEFAULT_POLICY) {
  const checks = []; let level = 0;
  for (const [k, r] of Object.entries(policy.rules)) {
    const def = RULES[k]; if (!def) continue;
    const actual = facts[def.fact];
    if (actual == null) {
      const sev = def.unknownOk ? 'ALLOW' : policy.unknownData || 'CAUTION';
      checks.push({ rule: k, threshold: r.value, actual: null, pass: null, outcome: sev === 'ALLOW' ? 'SKIPPED' : sev, note: 'data unavailable: ' + def.fact });
      level = Math.max(level, LEVEL[sev]); continue;
    }
    const pass = !!def.test(actual, r.value);
    const outcome = pass ? 'PASS' : r.onFail || 'BLOCK';
    if (!pass) level = Math.max(level, LEVEL[outcome] ?? 2);
    checks.push({ rule: k, threshold: r.value, actual, pass, outcome, note: def.doc });
  }
  const decision = Object.keys(LEVEL).find((d) => LEVEL[d] === level);
  return { decision, blockers: checks.filter((c) => c.outcome === 'BLOCK').map((c) => c.rule), cautions: checks.filter((c) => c.outcome === 'CAUTION').map((c) => c.rule), checks };
}
