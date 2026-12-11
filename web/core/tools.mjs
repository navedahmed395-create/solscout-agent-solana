// The 5 SolScout tools. Shared verbatim by the stdio MCP server (mcp/server.mjs) and the web workbench.
// Every tool returns { ...structured result, sources: [upstream calls with origin/latency] }.
import { endpoints, normPools, normInfo, normCandles, normTokensMulti, parseMintAccount, tradeable, isMint } from './gecko.mjs';
import { scoreAnomalies, roundTripCostPct, regime } from './metrics.mjs';
import { mergePolicy, validatePolicy, evaluatePolicy } from './policy.mjs';

// ctx = { client: createClient(), ep: endpoints(), rpcUrl, rpcUrls? }
export function makeCtx({ client, apiKey = '', tier = '', rpcUrl = 'https://api.mainnet-beta.solana.com' }) { return { client, ep: endpoints({ apiKey, tier }), rpcUrl }; }

function tracker(ctx) {
  const sources = [];
  const rec = (src, r, label) => { sources.push({ upstream: src === 'gt' ? (ctx.ep.mode === 'keyless' ? 'GeckoTerminal (CoinGecko on-chain)' : 'CoinGecko on-chain API') : src === 'cg' ? 'CoinGecko API' : 'Solana RPC', call: label, url: src === 'rpc' ? 'solana-rpc:' + label : r.url, origin: r.origin, latencyMs: r.ms, fetchedAt: new Date(r.at).toISOString() }); return r.data; };
  return {
    sources,
    gt: async (url, ttl, label) => rec('gt', await ctx.client.get('gt', url, { ttl, init: { headers: ctx.ep.headers } }), label),
    cg: async (url, ttl, label) => rec('cg', await ctx.client.get('cg', url, { ttl, init: { headers: ctx.ep.headers } }), label),
    rpc: async (method, params, ttl = 60000) => rec('rpc', await ctx.client.get('rpc', ctx.rpcUrl, { ttl, key: 'rpc:' + method + JSON.stringify(params), init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) } }), method),
  };
}
const bad = (m) => { const e = new Error(m); e.code = -32602; throw e; };
const slim = (p) => p && ({ pool: p.pool, name: p.name, dex: p.dex, mint: p.mint, symbol: p.symbol, priceUsd: p.priceUsd, liquidityUsd: p.liquidityUsd, volume24hUsd: p.vol?.h24, change1hPct: p.chg?.h1, change24hPct: p.chg?.h24, trades24h: (p.tx?.h24?.buys ?? 0) + (p.tx?.h24?.sells ?? 0), createdAt: p.createdAt });

async function bestPoolFor(t, mint) {
  const pools = normPools(await t.gt(t.ep.tokenPools(mint), 120000, 'tokens/{mint}/pools')).filter((p) => p.mint === mint);
  return pools.sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0))[0] || null;
}

export function factsFrom(pool, info, aggPriceUsd, tradeSizeUsd) {
  const trades = pool ? (pool.tx?.h24?.buys ?? 0) + (pool.tx?.h24?.sells ?? 0) : null;
  return {
    mint: pool?.mint || info?.mint || null, symbol: pool?.symbol || info?.symbol || null, pool: pool?.pool || null,
    liquidityUsd: pool?.liquidityUsd ?? null, top10HolderPct: info?.top10Pct ?? null,
    mintAuthorityLive: info?.mintAuthorityLive ?? null, freezeAuthorityLive: info?.freezeAuthorityLive ?? null, honeypot: info?.honeypot ?? null,
    absChange24hPct: pool?.chg?.h24 == null ? null : Math.abs(pool.chg.h24),
    poolAgeHours: pool?.createdAt ? +((Date.now() - Date.parse(pool.createdAt)) / 3600000).toFixed(1) : null,
    roundTripCostPct: pool?.liquidityUsd ? roundTripCostPct(tradeSizeUsd, pool.liquidityUsd) : null,
    trades24h: trades, priceGapPct: pool?.priceUsd && aggPriceUsd ? +(Math.abs(pool.priceUsd / aggPriceUsd - 1) * 100).toFixed(3) : null,
  };
}

export const TOOLS = [
  {
    name: 'search_solana_pools', title: 'Search Solana pools',
    description: 'Find live Solana DEX pools for a token symbol, name or mint address via CoinGecko on-chain data. Returns pools sorted by liquidity and the best-matching mint.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Token symbol/name (e.g. "BONK") or Solana mint address' }, limit: { type: 'integer', minimum: 1, maximum: 20, default: 8 } }, required: ['query'], additionalProperties: false },
    async run(ctx, { query, limit = 8 }) {
      if (!query || !String(query).trim()) bad('query is required');
      const t = { ...tracker(ctx), ep: ctx.ep }; const q = String(query).trim();
      const raw = isMint(q) ? await t.gt(ctx.ep.tokenPools(q), 120000, 'tokens/{mint}/pools') : await t.gt(ctx.ep.search(q), 300000, 'search/pools');
      let pools = normPools(raw);
      if (isMint(q)) pools = pools.filter((p) => p.mint === q || p.quoteMint === q).map((p) => (p.mint === q ? p : p));
      pools = pools.filter(tradeable).sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0));
      // Pick the mint with the most real 24h trading among exact-symbol matches (fake clones often have deep but idle pools).
      const lc = q.toLowerCase().replace(/^\$/, '');
      const cands = pools.filter((p) => String(p.symbol).toLowerCase() === lc); const pool0 = cands.length ? cands : pools;
      const vol = new Map(); for (const p of pool0) vol.set(p.mint, (vol.get(p.mint) || 0) + (p.vol?.h24 || 0));
      const topMint = [...vol.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      const best = isMint(q) ? pools.find((p) => p.mint === q) : pools.find((p) => p.mint === topMint);
      return { query: q, matched: best ? { mint: best.mint, symbol: best.symbol, tokenName: best.tokenName, bestPool: best.pool, bestPoolUrl: ctx.ep.poolPage(best.pool) } : null,
        poolCount: pools.length, pools: pools.slice(0, Math.min(20, limit)).map(slim), sources: t.sources };
    },
  },
  {
    name: 'inspect_token_safety', title: 'Inspect token safety',
    description: 'Security & holder check for a Solana SPL token: CoinGecko token info (mint/freeze authority, top-10 holder share, honeypot flag, GT score), cross-verified against the live on-chain mint account from Solana RPC, plus the CoinGecko aggregate price.',
    inputSchema: { type: 'object', properties: { mint: { type: 'string', description: 'Solana token mint address' }, verifyOnChain: { type: 'boolean', default: true }, priceCheck: { type: 'boolean', default: true } }, required: ['mint'], additionalProperties: false },
    async run(ctx, { mint, verifyOnChain = true, priceCheck = true }) {
      if (!isMint(mint)) bad('mint must be a base58 Solana address');
      const t = tracker(ctx);
      const info = normInfo(await t.gt(ctx.ep.tokenInfo(mint), 1800000, 'tokens/{mint}/info'));
      let onchain = null, price = null;
      if (verifyOnChain) {
        try { onchain = parseMintAccount(await t.rpc('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }])); }
        catch (e) { onchain = { error: e.message }; }
        if (onchain?.isMint && info) onchain.agreesWithCoinGecko = (info.mintAuthorityLive == null || info.mintAuthorityLive === !!onchain.mintAuthority) && (info.freezeAuthorityLive == null || info.freezeAuthorityLive === !!onchain.freezeAuthority);
      }
      if (priceCheck) {
        try { const j = await t.cg(ctx.ep.cgTokenPrice(mint), 120000, 'simple/token_price/solana'); const k = Object.keys(j || {}).find((x) => x.toLowerCase() === mint.toLowerCase()); price = k ? { usd: j[k].usd ?? null, change24hPct: j[k].usd_24h_change ?? null, lastUpdatedAt: j[k].last_updated_at ? new Date(j[k].last_updated_at * 1000).toISOString() : null } : { usd: null, note: 'not tracked by CoinGecko aggregate price' }; }
        catch (e) { price = { usd: null, note: 'CoinGecko price unavailable: ' + e.message }; }
      }
      const mintLive = onchain?.isMint ? !!onchain.mintAuthority : info?.mintAuthorityLive ?? null;
      const freezeLive = onchain?.isMint ? !!onchain.freezeAuthority : info?.freezeAuthorityLive ?? null;
      const flags = [];
      if (mintLive) flags.push({ level: 'high', flag: 'MINT_AUTHORITY_LIVE', detail: 'Supply can still be inflated.' });
      if (freezeLive) flags.push({ level: 'high', flag: 'FREEZE_AUTHORITY_LIVE', detail: 'Holder accounts can be frozen.' });
      if (info?.honeypot) flags.push({ level: 'high', flag: 'HONEYPOT', detail: 'CoinGecko flags this token as a honeypot.' });
      if (info?.top10Pct > 50) flags.push({ level: 'high', flag: 'CONCENTRATED', detail: 'Top-10 wallets hold ' + info.top10Pct.toFixed(1) + '%.' });
      else if (info?.top10Pct > 30) flags.push({ level: 'medium', flag: 'TOP_HEAVY', detail: 'Top-10 wallets hold ' + info.top10Pct.toFixed(1) + '%.' });
      if (onchain?.program === 'Token-2022' && onchain.extensions?.length) flags.push({ level: 'medium', flag: 'TOKEN_2022_EXTENSIONS', detail: onchain.extensions.join(', ') });
      if (onchain?.isMint && onchain.agreesWithCoinGecko === false) flags.push({ level: 'medium', flag: 'SOURCE_MISMATCH', detail: 'On-chain authorities differ from CoinGecko token info.' });
      return { mint, token: info ? { symbol: info.symbol, name: info.name, coingeckoId: info.coingeckoId, categories: info.categories } : null,
        coingecko: info && { mintAuthorityLive: info.mintAuthorityLive, freezeAuthorityLive: info.freezeAuthorityLive, honeypot: info.honeypot, holders: info.holders, top10HolderPct: info.top10Pct, gtScore: info.gtScore, gtVerified: info.gtVerified, developerHoldingPct: info.developerHoldingPct, holdersUpdated: info.holdersUpdated },
        onchain, aggregatePrice: price, effective: { mintAuthorityLive: mintLive, freezeAuthorityLive: freezeLive }, flags, riskLevel: flags.some((f) => f.level === 'high') ? 'high' : flags.length ? 'medium' : 'low', sources: t.sources };
    },
  },
  {
    name: 'get_pool_ohlcv_regime', title: 'Pool OHLCV regime',
    description: 'Pull real OHLCV candles for a Solana pool from CoinGecko on-chain data and classify the market regime (uptrend / downtrend / range / high-volatility chop) with daily volatility, ATR, max drawdown, distance from high and 7d/30d returns.',
    inputSchema: { type: 'object', properties: { pool: { type: 'string', description: 'Solana pool address' }, timeframe: { type: 'string', enum: ['day', '4h', 'hour'], default: 'day' }, limit: { type: 'integer', minimum: 20, maximum: 1000, default: 90 } }, required: ['pool'], additionalProperties: false },
    async run(ctx, { pool, timeframe = 'day', limit = 90 }) {
      if (!isMint(pool)) bad('pool must be a base58 Solana address');
      if (!['day', '4h', 'hour'].includes(timeframe)) bad('timeframe must be day, 4h or hour');
      const t = tracker(ctx);
      const tf = timeframe === '4h' ? ['hour', 4] : [timeframe, 1];
      const c = normCandles(await t.gt(ctx.ep.ohlcv(pool, tf[0], tf[1], Math.min(1000, Math.max(20, limit))), 900000, 'pools/{pool}/ohlcv/' + timeframe));
      const r = regime(c);
      return { pool, timeframe, poolUrl: ctx.ep.poolPage(pool), regime: r, lastCandles: c.slice(-5).map((x) => ({ t: new Date(x.t).toISOString(), o: x.o, h: x.h, l: x.l, c: x.c, volumeUsd: +x.v.toFixed(2) })), sources: t.sources };
    },
  },
  {
    name: 'scan_solana_anomalies', title: 'Scan Solana anomalies',
    description: 'Autonomously scan live Solana trending + new + top-volume pools from CoinGecko on-chain data, score each against the universe with robust z-scores (volume/liquidity turnover, last-hour acceleration, one-sided flow, 1h move) and return the most unusual tokens with reasons.',
    inputSchema: { type: 'object', properties: { universe: { type: 'array', items: { type: 'string', enum: ['trending', 'new', 'top_volume'] }, default: ['trending', 'new', 'top_volume'] }, minLiquidityUsd: { type: 'number', default: 15000 }, limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 } }, additionalProperties: false },
    async run(ctx, { universe = ['trending', 'new', 'top_volume'], minLiquidityUsd = 15000, limit = 5 }) {
      const t = tracker(ctx); const all = [];
      const map = { trending: [ctx.ep.trending, 'trending_pools'], new: [ctx.ep.newPools, 'new_pools'], top_volume: [ctx.ep.topVolume, 'pools?sort=h24_volume_usd_desc'] };
      for (const u of universe) { if (!map[u]) bad('unknown universe ' + u); for (const p of normPools(await t.gt(map[u][0](), 120000, map[u][1]))) all.push({ ...p, from: u }); }
      const byMint = new Map(); for (const p of all.filter(tradeable)) { const o = byMint.get(p.mint); if (!o || (p.liquidityUsd || 0) > (o.liquidityUsd || 0)) byMint.set(p.mint, p); }
      const scored = scoreAnomalies([...byMint.values()], { minLiquidityUsd });
      return { scannedPools: all.length, uniqueTokens: byMint.size, eligible: scored.length, minLiquidityUsd,
        flagged: scored.slice(0, limit).map((s) => ({ ...slim(s), from: s.from, score: s.score, z: s.z, features: s.features, reasons: s.reasons, poolUrl: ctx.ep.poolPage(s.pool) })),
        universe: scored.slice(0, 20).map((s) => ({ mint: s.mint, symbol: s.symbol, pool: s.pool, score: s.score })), sources: t.sources };
    },
  },
  {
    name: 'evaluate_agent_policy', title: 'Evaluate pre-trade policy',
    description: 'Pre-trade guardrail for autonomous agents: evaluates Solana tokens against a machine-readable policy (min liquidity, max top-10 holder %, mint/freeze authority revoked, honeypot, max 24h move, min pool age, max round-trip cost at trade size, min trades, max gap vs CoinGecko aggregated price) and returns ALLOW / CAUTION / BLOCK with an audit log. Pass mints, or universe="trending" to batch the live trending set.',
    inputSchema: { type: 'object', properties: { mints: { type: 'array', items: { type: 'string' }, maxItems: 10 }, universe: { type: 'string', enum: ['trending', 'new'] }, limit: { type: 'integer', minimum: 1, maximum: 10, default: 6 }, policy: { type: 'object', description: 'Partial policy merged over the default (see DEFAULT_POLICY)' } }, additionalProperties: false },
    async run(ctx, { mints, universe, limit = 6, policy }) {
      const pol = mergePolicy(policy); const errs = validatePolicy(pol); if (errs.length) bad('invalid policy: ' + errs.join('; '));
      if (!mints?.length && !universe) bad('pass mints or universe');
      if (mints && !mints.every(isMint)) bad('every mint must be a base58 Solana address');
      const t = { ...tracker(ctx), ep: ctx.ep }; let targets = [];
      if (mints?.length) { for (const m of mints.slice(0, 10)) targets.push({ mint: m, pool: await bestPoolFor(t, m) }); }
      else {
        const src = universe === 'new' ? [ctx.ep.newPools, 'new_pools'] : [ctx.ep.trending, 'trending_pools'];
        const seen = new Set();
        for (const p of normPools(await t.gt(src[0](), 120000, src[1])).filter(tradeable)) { if (seen.has(p.mint)) continue; seen.add(p.mint); targets.push({ mint: p.mint, pool: p }); if (targets.length >= limit) break; }
      }
      const agg = normTokensMulti(await t.gt(ctx.ep.tokensMulti(targets.map((x) => x.mint)), 120000, 'tokens/multi'));
      const results = [];
      for (const x of targets) {
        let info = null; try { info = normInfo(await t.gt(ctx.ep.tokenInfo(x.mint), 1800000, 'tokens/{mint}/info')); } catch {}
        // Prefer the live on-chain mint account for authorities (source of truth), fall back to CoinGecko token info.
        try { const oc = parseMintAccount(await t.rpc('getAccountInfo', [x.mint, { encoding: 'jsonParsed', commitment: 'confirmed' }])); if (oc.isMint) info = { ...(info || { mint: x.mint }), mintAuthorityLive: !!oc.mintAuthority, freezeAuthorityLive: !!oc.freezeAuthority, authoritySource: 'solana-rpc' }; } catch {}
        const facts = factsFrom(x.pool, info, agg[x.mint]?.priceUsd, pol.tradeSizeUsd);
        results.push({ mint: x.mint, symbol: facts.symbol, pool: x.pool?.pool || null, ...evaluatePolicy(facts, pol), facts });
      }
      const count = (d) => results.filter((r) => r.decision === d).length;
      return { policy: pol, evaluatedAt: new Date().toISOString(), summary: { ALLOW: count('ALLOW'), CAUTION: count('CAUTION'), BLOCK: count('BLOCK') }, results, sources: t.sources };
    },
  },
];
export const toolByName = (n) => TOOLS.find((x) => x.name === n);
export const toolSchemas = () => TOOLS.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema }));
