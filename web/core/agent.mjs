// Deterministic multi-step tool-calling agent runtime. No LLM needed: the planner is explicit code,
// every number in the memo comes from a tool output and carries an evidence pointer {step, path}.
import { toolByName } from './tools.mjs';
const usd = (v) => (v == null ? 'n/a' : '$' + (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : Math.abs(v) >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : v >= 1 ? v.toFixed(2) : v.toPrecision(3)));
const pc = (v, d = 1) => (v == null ? 'n/a' : (v > 0 ? '+' : '') + Number(v).toFixed(d) + '%');
export const fmt = { usd, pc };

export async function runTool(ctx, name, args) {
  const tool = toolByName(name); if (!tool) throw new Error('unknown tool ' + name);
  const t0 = Date.now(); const output = await tool.run(ctx, args);
  return { output, ms: Date.now() - t0 };
}

export function createRun(ctx, emit = () => {}) {
  let step = 0; const steps = [];
  const plan = (text) => emit({ type: 'plan', text });
  const call = async (tool, args, why) => {
    const n = ++step; emit({ type: 'call', step: n, tool, args, why });
    try { const r = await runTool(ctx, tool, args); steps.push({ step: n, tool, args, ...r }); emit({ type: 'result', step: n, tool, output: r.output, ms: r.ms }); return { n, out: r.output }; }
    catch (e) { emit({ type: 'error', step: n, tool, error: e.message }); throw e; }
  };
  const reason = (lines) => emit({ type: 'reason', lines });
  const verdict = (memo) => { emit({ type: 'verdict', memo }); return memo; };
  return { plan, call, reason, verdict, steps };
}
const ev = (step, path) => ({ step, path });

export const MISSIONS = {
  async hunt(ctx, emit, { minLiquidityUsd = 15000 } = {}) {
    const A = createRun(ctx, emit);
    A.plan('Goal: find the most unusual live Solana tokens right now and decide which deserve attention. Plan: (1) scan trending, new and top-volume pools and score anomalies vs the universe, (2) drill the top 3 flagged mints for safety (CoinGecko token info + on-chain mint account), (3) run the guardrail policy on them, (4) write a brief.');
    const s = await A.call('scan_solana_anomalies', { universe: ['trending', 'new', 'top_volume'], minLiquidityUsd, limit: 3 }, 'Build the live universe and rank anomalies.');
    const F = s.out.flagged;
    A.reason([s.out.scannedPools + ' pools scanned, ' + s.out.uniqueTokens + ' unique tokens, ' + s.out.eligible + ' above ' + usd(minLiquidityUsd) + ' liquidity.',
      ...F.map((f, i) => f.symbol + ': score ' + f.score + ' (' + (f.reasons.map((r) => r.label + ' z=' + r.z).join(', ') || 'mild outlier') + ').')]);
    if (!F.length) return A.verdict({ title: 'No anomalies above threshold', decision: 'NONE', items: [], text: 'Nothing unusual in the current universe.' });
    const safe = [];
    for (const f of F) safe.push(await A.call('inspect_token_safety', { mint: f.mint, priceCheck: false }, 'Drill into flagged ' + f.symbol + ': authorities, holders, honeypot.'));
    A.reason(safe.map((x, i) => F[i].symbol + ': risk ' + x.out.riskLevel + (x.out.flags.length ? ' (' + x.out.flags.map((g) => g.flag).join(', ') + ')' : '') + (x.out.onchain?.isMint ? '; on-chain mint account ' + (x.out.onchain.agreesWithCoinGecko === false ? 'DISAGREES with' : 'confirms') + ' CoinGecko.' : '.')));
    const pol = await A.call('evaluate_agent_policy', { mints: F.map((f) => f.mint) }, 'Apply the default pre-trade guardrail to the flagged set.');
    const items = F.map((f, i) => {
      const r = pol.out.results[i], sf = safe[i].out; const fi = 'flagged[' + i + ']';
      const action = r.decision === 'BLOCK' ? 'AVOID' : sf.riskLevel === 'high' ? 'AVOID' : r.decision === 'ALLOW' ? 'WATCH: tradeable within policy' : 'WATCH WITH CAUTION';
      return { symbol: f.symbol, mint: f.mint, decision: r.decision, action, poolUrl: f.poolUrl,
        figures: [
          { label: 'anomaly score', value: String(f.score), ev: ev(s.n, fi + '.score') },
          { label: 'turnover', value: f.features.turnover?.toFixed(1) + '× liquidity', ev: ev(s.n, fi + '.features.turnover') },
          { label: '24h volume', value: usd(f.volume24hUsd), ev: ev(s.n, fi + '.volume24hUsd') },
          { label: 'liquidity', value: usd(f.liquidityUsd), ev: ev(s.n, fi + '.liquidityUsd') },
          { label: '1h move', value: pc(f.change1hPct), ev: ev(s.n, fi + '.change1hPct') },
          { label: 'top-10 holders', value: sf.coingecko?.top10HolderPct == null ? 'n/a' : sf.coingecko.top10HolderPct.toFixed(1) + '%', ev: ev(safe[i].n, 'coingecko.top10HolderPct') },
          { label: 'mint authority', value: sf.effective.mintAuthorityLive == null ? 'unknown' : sf.effective.mintAuthorityLive ? 'LIVE' : 'revoked', ev: ev(safe[i].n, 'effective.mintAuthorityLive') },
          { label: 'policy', value: r.decision, ev: ev(pol.n, 'results[' + i + '].decision') },
        ],
        why: f.reasons.map((x) => x.label).join(', ') || 'relative outlier', blockers: r.blockers, cautions: r.cautions };
    });
    return A.verdict({ title: 'Agent Brief: ' + items.length + ' live Solana anomalies', decision: items.map((x) => x.symbol + ' ' + x.decision).join(' · '), items,
      text: 'Scanned ' + s.out.uniqueTokens + ' tokens; flagged ' + items.length + '. ' + items.map((x) => x.symbol + ' → ' + x.action).join('; ') + '.' });
  },

  async diligence(ctx, emit, { query, policy } = {}) {
    const A = createRun(ctx, emit);
    A.plan('Goal: due-diligence memo for "' + query + '". Plan: search_solana_pools → inspect_token_safety → get_pool_ohlcv_regime → evaluate_agent_policy, stopping early if no Solana pool exists.');
    const s = await A.call('search_solana_pools', { query, limit: 6 }, 'Resolve the token and its deepest Solana pool.');
    if (!s.out.matched) { A.reason(['No live Solana pool matched "' + query + '". Stopping: nothing to assess.']); return A.verdict({ title: 'No Solana pool found', decision: 'UNKNOWN', items: [], text: 'Try a mint address.' }); }
    const m = s.out.matched; const bi = s.out.pools.findIndex((p) => p.pool === m.bestPool);
    A.reason(['Resolved ' + m.symbol + ' → mint ' + m.mint.slice(0, 6) + '…; ' + s.out.poolCount + ' live pools; deepest is ' + s.out.pools[bi].dex + ' with ' + usd(s.out.pools[bi].liquidityUsd) + '.']);
    const sf = await A.call('inspect_token_safety', { mint: m.mint }, 'Check authorities (CoinGecko + on-chain), holders, honeypot, aggregate price.');
    A.reason(['Risk ' + sf.out.riskLevel + '. ' + (sf.out.flags.map((f) => f.flag + ': ' + f.detail).join(' ') || 'No safety flags raised.'), sf.out.onchain?.isMint ? 'Solana RPC mint account (' + sf.out.onchain.program + ', slot ' + sf.out.onchain.slot + ') ' + (sf.out.onchain.agreesWithCoinGecko === false ? 'disagrees with' : 'agrees with') + ' CoinGecko authority flags.' : 'On-chain verification unavailable.']);
    const g = await A.call('get_pool_ohlcv_regime', { pool: m.bestPool, timeframe: 'day', limit: 90 }, 'Classify price regime on real daily candles of the deepest pool.');
    const R = g.out.regime;
    A.reason([R.label === 'insufficient-history' ? R.note : 'Regime ' + R.label + ': daily vol ' + R.dailyVolPct + '%, max drawdown ' + R.maxDrawdownPct + '%, ' + R.fromHighPct + '% from the ' + R.candles + '-day high, 7d ' + pc(R.ret7dPct) + '.']);
    const p = await A.call('evaluate_agent_policy', { mints: [m.mint], ...(policy ? { policy } : {}) }, 'Would an autonomous agent be allowed to trade it?');
    const r = p.out.results[0];
    A.reason(['Policy ' + r.decision + (r.blockers.length ? ' — blockers: ' + r.blockers.join(', ') : '') + (r.cautions.length ? ' — cautions: ' + r.cautions.join(', ') : '') + '.']);
    const pi = 'pools[' + bi + ']';
    const figures = [
      { label: 'price', value: usd(s.out.pools[bi].priceUsd), ev: ev(s.n, pi + '.priceUsd') },
      { label: 'CoinGecko aggregate price', value: usd(sf.out.aggregatePrice?.usd), ev: ev(sf.n, 'aggregatePrice.usd') },
      { label: 'deepest pool liquidity', value: usd(s.out.pools[bi].liquidityUsd), ev: ev(s.n, pi + '.liquidityUsd') },
      { label: '24h volume', value: usd(s.out.pools[bi].volume24hUsd), ev: ev(s.n, pi + '.volume24hUsd') },
      { label: '24h change', value: pc(s.out.pools[bi].change24hPct), ev: ev(s.n, pi + '.change24hPct') },
      { label: 'top-10 holders', value: sf.out.coingecko?.top10HolderPct == null ? 'n/a' : sf.out.coingecko.top10HolderPct.toFixed(1) + '%', ev: ev(sf.n, 'coingecko.top10HolderPct') },
      { label: 'mint authority (on-chain)', value: sf.out.onchain?.isMint ? (sf.out.onchain.mintAuthority ? 'LIVE' : 'revoked') : 'n/a', ev: ev(sf.n, 'onchain.mintAuthority') },
      { label: 'freeze authority (on-chain)', value: sf.out.onchain?.isMint ? (sf.out.onchain.freezeAuthority ? 'LIVE' : 'revoked') : 'n/a', ev: ev(sf.n, 'onchain.freezeAuthority') },
      { label: 'regime', value: R.label, ev: ev(g.n, 'regime.label') },
      { label: 'daily volatility', value: R.dailyVolPct == null ? 'n/a' : R.dailyVolPct + '%', ev: ev(g.n, 'regime.dailyVolPct') },
      { label: 'max drawdown', value: R.maxDrawdownPct == null ? 'n/a' : R.maxDrawdownPct + '%', ev: ev(g.n, 'regime.maxDrawdownPct') },
      { label: 'round-trip cost @ ' + usd(p.out.policy.tradeSizeUsd), value: r.facts.roundTripCostPct == null ? 'n/a' : r.facts.roundTripCostPct + '%', ev: ev(p.n, 'results[0].facts.roundTripCostPct') },
    ];
    return A.verdict({ title: 'Agent Memo: ' + m.symbol, decision: r.decision, items: [{ symbol: m.symbol, mint: m.mint, decision: r.decision, poolUrl: m.bestPoolUrl, figures, blockers: r.blockers, cautions: r.cautions,
      action: r.decision === 'ALLOW' ? 'Within policy for a ' + usd(p.out.policy.tradeSizeUsd) + ' agent trade.' : r.decision === 'CAUTION' ? 'Trade only with human sign-off or reduced size.' : 'Agent must not trade this token under the current policy.' }],
      text: m.symbol + ' is ' + r.decision + ' under policy "' + p.out.policy.name + '"; regime ' + R.label + '; safety risk ' + sf.out.riskLevel + '.' });
  },

  async guard(ctx, emit, { policy, universe = 'trending', limit = 6 } = {}) {
    const A = createRun(ctx, emit);
    A.plan('Goal: batch pre-trade check of the live ' + universe + ' Solana set against your policy. Plan: evaluate_agent_policy(universe="' + universe + '", limit=' + limit + ') → audit log.');
    const p = await A.call('evaluate_agent_policy', { universe, limit, policy }, 'Pull live pools, CoinGecko aggregated prices and token info, then apply every rule.');
    A.reason([p.out.summary.ALLOW + ' ALLOW, ' + p.out.summary.CAUTION + ' CAUTION, ' + p.out.summary.BLOCK + ' BLOCK.', ...p.out.results.map((r) => r.symbol + ': ' + r.decision + (r.blockers.length ? ' (' + r.blockers.join(', ') + ')' : r.cautions.length ? ' (' + r.cautions.join(', ') + ')' : ''))]);
    return A.verdict({ title: 'Guardrail audit: ' + p.out.results.length + ' live tokens', decision: 'ALLOW ' + p.out.summary.ALLOW + ' · CAUTION ' + p.out.summary.CAUTION + ' · BLOCK ' + p.out.summary.BLOCK,
      items: p.out.results.map((r, i) => ({ symbol: r.symbol, mint: r.mint, decision: r.decision, blockers: r.blockers, cautions: r.cautions, figures: [
        { label: 'liquidity', value: usd(r.facts.liquidityUsd), ev: ev(p.n, 'results[' + i + '].facts.liquidityUsd') },
        { label: 'top-10', value: r.facts.top10HolderPct == null ? 'n/a' : r.facts.top10HolderPct.toFixed(1) + '%', ev: ev(p.n, 'results[' + i + '].facts.top10HolderPct') },
        { label: '24h move', value: r.facts.absChange24hPct == null ? 'n/a' : r.facts.absChange24hPct.toFixed(1) + '%', ev: ev(p.n, 'results[' + i + '].facts.absChange24hPct') },
        { label: 'round trip', value: r.facts.roundTripCostPct == null ? 'n/a' : r.facts.roundTripCostPct + '%', ev: ev(p.n, 'results[' + i + '].facts.roundTripCostPct') },
      ] })), audit: { policy: p.out.policy, evaluatedAt: p.out.evaluatedAt, results: p.out.results.map(({ mint, symbol, pool, decision, checks, facts }) => ({ mint, symbol, pool, decision, checks, facts })), sources: p.out.sources },
      text: 'Policy "' + p.out.policy.name + '" applied to ' + p.out.results.length + ' live tokens.' });
  },
};
