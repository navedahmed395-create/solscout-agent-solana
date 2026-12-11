// Pure analytics used by the tools. No network, no DOM. Unit-tested.
export const median = (a) => { const s = a.filter(Number.isFinite).slice().sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export function robustZ(values) {
  const m = median(values); const mad = median(values.map((v) => Math.abs(v - m)));
  const scale = mad > 0 ? 1.4826 * mad : (median(values.map((v) => Math.abs(v))) || 1) * 0.5 || 1;
  return values.map((v) => (Number.isFinite(v) ? (v - m) / scale : 0));
}
export function features(p) {
  const liq = p.liquidityUsd || 0, v24 = p.vol?.h24 || 0, v1 = p.vol?.h1 || 0;
  const b = p.tx?.h1?.buys ?? 0, s = p.tx?.h1?.sells ?? 0, B = p.tx?.h24?.buys ?? 0, S = p.tx?.h24?.sells ?? 0;
  return {
    turnover: liq > 0 ? v24 / liq : null,               // 24h volume / pool liquidity
    acceleration: v24 > 0 ? (v1 * 24) / v24 : null,     // last-hour pace vs 24h average (1 = steady)
    skew1h: b + s > 0 ? (b - s) / (b + s) : null,       // -1 all sells .. +1 all buys (last hour)
    skew24h: B + S > 0 ? (B - S) / (B + S) : null,
    move1h: p.chg?.h1 ?? null, move24h: p.chg?.h24 ?? null,
    ageHours: p.createdAt ? (Date.now() - Date.parse(p.createdAt)) / 3600000 : null,
  };
}
const FEATS = [
  ['turnover', (f) => Math.log10(Math.max(f.turnover ?? 0, 1e-3)), 'volume/liquidity turnover'],
  ['acceleration', (f) => f.acceleration ?? 1, 'last-hour volume acceleration'],
  ['skew1h', (f) => Math.abs(f.skew1h ?? 0), 'one-sided order flow (1h)'],
  ['move1h', (f) => Math.abs(f.move1h ?? 0), '1h price move'],
];
// Scores every pool against the scanned universe with robust (median/MAD) z-scores.
export function scoreAnomalies(pools, { minLiquidityUsd = 10000 } = {}) {
  const U = pools.filter((p) => (p.liquidityUsd || 0) >= minLiquidityUsd);
  const F = U.map(features);
  const Z = FEATS.map(([, fn]) => robustZ(F.map(fn)));
  return U.map((p, i) => {
    const z = Object.fromEntries(FEATS.map(([k], j) => [k, +Z[j][i].toFixed(2)]));
    const score = +FEATS.reduce((s, [k]) => s + Math.min(4, Math.max(0, z[k])), 0).toFixed(2);
    const reasons = FEATS.filter(([k]) => z[k] >= 1.5).map(([k, , label]) => ({ feature: k, label, z: z[k] }));
    return { ...p, features: roundObj(F[i]), z, score, reasons };
  }).sort((a, b) => b.score - a.score);
}
const roundObj = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v == null ? null : +(+v).toFixed(4)]));

// Constant-product estimate of buy-then-sell cost at a trade size (each side ~half of liquidity).
export function roundTripCostPct(usd, liquidityUsd, feePct = 0.3) {
  if (!(liquidityUsd > 0)) return 100;
  const R = liquidityUsd / 2, imp = usd / (R + usd), f = feePct / 100;
  return +((1 - ((1 - f) * (1 - imp)) ** 2) * 100).toFixed(3);
}

export function regime(candles) {
  const c = candles.map((x) => x.c);
  if (c.length < 10) return { candles: c.length, label: 'insufficient-history', note: 'Fewer than 10 candles: pool too new to classify.' };
  const rets = []; for (let i = 1; i < c.length; i++) rets.push(Math.log(c[i] / c[i - 1]));
  const tail = rets.slice(-30); const mu = tail.reduce((a, b) => a + b, 0) / tail.length;
  const vol = Math.sqrt(tail.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(1, tail.length - 1));
  let peak = -Infinity, mdd = 0; for (const x of c) { peak = Math.max(peak, x); mdd = Math.min(mdd, x / peak - 1); }
  const sma = (n) => (c.length >= n ? c.slice(-n).reduce((a, b) => a + b, 0) / n : null);
  const s20 = sma(20), s50 = sma(Math.min(50, c.length)), last = c[c.length - 1], hi = Math.max(...candles.map((x) => x.h));
  const ret = (n) => (c.length > n ? (last / c[c.length - 1 - n] - 1) * 100 : null);
  const atr = candles.slice(-14).reduce((a, x) => a + (x.h - x.l) / x.c, 0) / Math.min(14, candles.length) * 100;
  const volPct = vol * 100;
  let label;
  if (volPct > 15) label = 'high-volatility-chop';
  if (s20 && s50 && last > s20 && s20 > s50 && (ret(7) ?? 0) > 0) label = volPct > 15 ? 'volatile-uptrend' : 'uptrend';
  else if (s20 && s50 && last < s20 && s20 < s50 && (ret(7) ?? 0) < 0) label = volPct > 15 ? 'volatile-downtrend' : 'downtrend';
  else if (!label) label = 'range';
  const r = (v, d = 2) => (v == null ? null : +v.toFixed(d));
  return { candles: c.length, from: candles[0].t, to: candles[candles.length - 1].t, lastClose: last, label,
    dailyVolPct: r(volPct), atr14Pct: r(atr), maxDrawdownPct: r(mdd * 100), fromHighPct: r((last / hi - 1) * 100),
    ret7dPct: r(ret(7)), ret30dPct: r(ret(30)), sma20: s20, sma50: s50 };
}
