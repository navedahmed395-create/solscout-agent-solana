import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePolicy, DEFAULT_POLICY, validatePolicy, mergePolicy } from '../web/core/policy.mjs';
import { robustZ, scoreAnomalies, roundTripCostPct, regime } from '../web/core/metrics.mjs';
import { normPools, normInfo, parseMintAccount, isMint, endpoints } from '../web/core/gecko.mjs';
import { backoff, Window, createClient } from '../web/core/http.mjs';
import { factsFrom } from '../web/core/tools.mjs';

const clean = { liquidityUsd: 2e6, top10HolderPct: 20, mintAuthorityLive: false, freezeAuthorityLive: false, honeypot: false, absChange24hPct: 5, poolAgeHours: 900, roundTripCostPct: 0.8, trades24h: 5000, priceGapPct: 0.5 };
test('policy ALLOWs a clean token', () => assert.equal(evaluatePolicy(clean).decision, 'ALLOW'));
test('policy BLOCKs live mint authority', () => { const r = evaluatePolicy({ ...clean, mintAuthorityLive: true }); assert.equal(r.decision, 'BLOCK'); assert.deepEqual(r.blockers, ['requireMintAuthorityRevoked']); });
test('policy CAUTION on soft rule and on missing data', () => { assert.equal(evaluatePolicy({ ...clean, absChange24hPct: 90 }).decision, 'CAUTION'); assert.equal(evaluatePolicy({ ...clean, top10HolderPct: null }).decision, 'CAUTION'); });
test('unknownOk rules are skipped when missing', () => { const r = evaluatePolicy({ ...clean, priceGapPct: null, honeypot: null }); assert.equal(r.decision, 'ALLOW'); assert.equal(r.checks.find((c) => c.rule === 'maxPriceGapPct').outcome, 'SKIPPED'); });
test('policy validation + merge', () => { assert.deepEqual(validatePolicy(DEFAULT_POLICY), []); assert.ok(validatePolicy({ tradeSizeUsd: 0, rules: { nope: { value: 1 } } }).length >= 2); assert.equal(mergePolicy({ rules: { minLiquidityUsd: { value: 1 } } }).rules.minLiquidityUsd.onFail, 'BLOCK'); });
test('robust z-scores flag the outlier', () => { const z = robustZ([1, 1.1, 0.9, 1, 10]); assert.ok(z[4] > 5 && Math.abs(z[0]) < 1); });
test('anomaly scoring ranks the hot pool first', () => {
  const mk = (i, v24, v1) => ({ pool: 'P' + i, mint: 'M' + i, liquidityUsd: 1e5, vol: { h24: v24, h1: v1 }, chg: { h1: 1 }, tx: { h1: { buys: 10, sells: 10 } } });
  const s = scoreAnomalies([mk(1, 1e5, 4e3), mk(2, 1.1e5, 4e3), mk(3, 9e4, 4e3), mk(4, 2e6, 6e5), mk(5, 1e5, 4e3)]);
  assert.equal(s[0].mint, 'M4'); assert.ok(s[0].reasons.length >= 1);
});
test('round-trip cost grows with size', () => { assert.ok(roundTripCostPct(1000, 1e6) < roundTripCostPct(100000, 1e6)); assert.equal(roundTripCostPct(1, 0), 100); });
test('regime classifies an uptrend and short history', () => {
  const up = Array.from({ length: 60 }, (_, i) => { const c = 1 + i * 0.02; return { t: i * 864e5, o: c, h: c * 1.01, l: c * 0.99, c, v: 1 }; });
  assert.equal(regime(up).label, 'uptrend'); assert.equal(regime(up.slice(0, 5)).label, 'insufficient-history');
});
test('normalisers parse GeckoTerminal + RPC shapes', () => {
  const pools = normPools({ data: [{ attributes: { address: 'Pool1', name: 'X / SOL', base_token_price_usd: '2', reserve_in_usd: '500', volume_usd: { h24: '10' }, price_change_percentage: { h24: '-3' }, transactions: { h24: { buys: 1, sells: 2 } } }, relationships: { base_token: { data: { id: 'solana_Mint1' } }, quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } }, dex: { data: { id: 'raydium' } } } }], included: [{ type: 'token', id: 'solana_Mint1', attributes: { symbol: 'X' } }] });
  assert.equal(pools[0].mint, 'Mint1'); assert.equal(pools[0].symbol, 'X'); assert.equal(pools[0].liquidityUsd, 500);
  const i = normInfo({ data: { attributes: { address: 'Mint1', mint_authority: 'no', freeze_authority: 'yes', is_honeypot: 'unknown', holders: { distribution_percentage: { top_10: '41.5' } } } } });
  assert.equal(i.mintAuthorityLive, false); assert.equal(i.freezeAuthorityLive, true); assert.equal(i.honeypot, null); assert.equal(i.top10Pct, 41.5);
  const m = parseMintAccount({ result: { context: { slot: 9 }, value: { owner: 'x', data: { program: 'spl-token-2022', parsed: { type: 'mint', info: { decimals: 6, supply: '1', mintAuthority: null, freezeAuthority: 'F' } } } } } });
  assert.equal(m.program, 'Token-2022'); assert.equal(m.freezeAuthority, 'F');
  assert.ok(isMint('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')); assert.ok(!isMint('bonk'));
  assert.equal(endpoints().mode, 'keyless'); assert.match(endpoints({ apiKey: 'k', tier: 'pro' }).trending(), /pro-api\.coingecko\.com\/api\/v3\/onchain/);
});
test('facts derive from pool + info', () => { const f = factsFrom({ mint: 'M', pool: 'P', liquidityUsd: 1e6, priceUsd: 1.02, chg: { h24: -12 }, tx: { h24: { buys: 3, sells: 4 } }, createdAt: new Date(Date.now() - 36e5).toISOString() }, { top10Pct: 10, mintAuthorityLive: false, freezeAuthorityLive: false, honeypot: null }, 1, 1000); assert.equal(f.absChange24hPct, 12); assert.equal(f.trades24h, 7); assert.equal(f.priceGapPct, 2); assert.ok(Math.abs(f.poolAgeHours - 1) < 0.1); });
test('backoff honours Retry-After', () => { assert.equal(backoff(0, '7'), 7000); assert.equal(backoff(1), 5000); });
test('client caches, retries 429 and serves stale on failure', async () => {
  let n = 0; const fetchImpl = async () => { n++; if (n === 1) return { ok: false, status: 429, headers: { get: () => '0.001' } }; if (n === 2) return { ok: true, status: 200, json: async () => ({ v: 1 }) }; throw new Error('down'); };
  const c = createClient({ fetchImpl, maxAttempts: 2, limits: { gt: new Window(100, 1000) } });
  const a = await c.get('gt', 'u', { ttl: 60000 }); assert.equal(a.origin, 'live'); assert.equal(a.attempts, 2);
  assert.equal((await c.get('gt', 'u', { ttl: 60000 })).origin, 'cache');
  const s = await c.get('gt', 'u', { ttl: 0 }); assert.equal(s.origin, 'stale');
});
