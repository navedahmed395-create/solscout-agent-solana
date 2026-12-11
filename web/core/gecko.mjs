// CoinGecko API + GeckoTerminal (CoinGecko on-chain) + Solana RPC endpoints, and normalisers.
// Keyless by default (public GeckoTerminal API). With a CoinGecko key the same on-chain paths go to
// /api/v3/onchain on api.coingecko.com (demo) or pro-api.coingecko.com (pro/analyst).
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
const QUOTES = new Set([SOL_MINT, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
export const isMint = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(s || '').trim());
const num = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const INC = 'include=base_token,quote_token,dex';

export function endpoints({ apiKey = '', tier = '' } = {}) {
  const pro = apiKey && tier === 'pro', demo = apiKey && !pro;
  const onchain = pro ? 'https://pro-api.coingecko.com/api/v3/onchain' : demo ? 'https://api.coingecko.com/api/v3/onchain' : 'https://api.geckoterminal.com/api/v2';
  const cg = pro ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
  const headers = { accept: 'application/json' };
  if (pro) headers['x-cg-pro-api-key'] = apiKey; else if (demo) headers['x-cg-demo-api-key'] = apiKey;
  const S = onchain + '/networks/solana';
  return {
    headers, mode: pro ? 'coingecko-pro' : demo ? 'coingecko-demo' : 'keyless',
    trending: () => S + '/trending_pools?' + INC + '&duration=24h&page=1',
    newPools: () => S + '/new_pools?' + INC + '&page=1',
    topVolume: () => S + '/pools?' + INC + '&sort=h24_volume_usd_desc&page=1',
    search: (q) => onchain + '/search/pools?query=' + encodeURIComponent(q) + '&network=solana&' + INC,
    tokenPools: (mint) => S + '/tokens/' + mint + '/pools?' + INC + '&page=1',
    tokenInfo: (mint) => S + '/tokens/' + mint + '/info',
    tokensMulti: (mints) => S + '/tokens/multi/' + mints.join(','),
    poolsMulti: (pools) => S + '/pools/multi/' + pools.join(',') + '?' + INC,
    ohlcv: (pool, tf, agg, limit) => S + '/pools/' + pool + '/ohlcv/' + tf + '?aggregate=' + agg + '&limit=' + limit + '&currency=usd&token=base',
    cgTokenPrice: (mint) => cg + '/simple/token_price/solana?contract_addresses=' + mint + '&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true',
    poolPage: (pool) => 'https://www.geckoterminal.com/solana/pools/' + pool,
  };
}

export function normPools(payload) {
  const inc = new Map((payload?.included || []).map((x) => [x.type + ':' + x.id, x.attributes]));
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list.map((p) => {
    const a = p.attributes || {}, rel = p.relationships || {};
    const bid = rel.base_token?.data?.id, qid = rel.quote_token?.data?.id, did = rel.dex?.data?.id;
    const b = inc.get('token:' + bid) || {}, q = inc.get('token:' + qid) || {};
    const pc = a.price_change_percentage || {}, tx = a.transactions || {}, v = a.volume_usd || {};
    return {
      pool: a.address, name: a.name, dex: inc.get('dex:' + did)?.name || did || '',
      mint: bid ? bid.replace(/^solana_/, '') : null, symbol: b.symbol || String(a.name || '').split(' / ')[0], tokenName: b.name || '',
      quoteMint: qid ? qid.replace(/^solana_/, '') : null, quoteSymbol: q.symbol || '',
      priceUsd: num(a.base_token_price_usd), liquidityUsd: num(a.reserve_in_usd), fdvUsd: num(a.fdv_usd), mcapUsd: num(a.market_cap_usd),
      vol: { m5: num(v.m5), h1: num(v.h1), h6: num(v.h6), h24: num(v.h24) },
      chg: { m5: num(pc.m5), h1: num(pc.h1), h6: num(pc.h6), h24: num(pc.h24) },
      tx: { h1: { buys: tx.h1?.buys ?? null, sells: tx.h1?.sells ?? null }, h24: { buys: tx.h24?.buys ?? null, sells: tx.h24?.sells ?? null, buyers: tx.h24?.buyers ?? null, sellers: tx.h24?.sellers ?? null } },
      createdAt: a.pool_created_at || null,
    };
  }).filter((x) => x.pool && x.mint);
}
export const tradeable = (p) => !QUOTES.has(p.mint) && p.priceUsd > 0;

export function normInfo(payload) {
  const a = payload?.data?.attributes; if (!a) return null;
  const yn = (v) => (v === 'yes' ? true : v === 'no' ? false : null);
  return {
    mint: a.address, symbol: a.symbol, name: a.name, coingeckoId: a.coingecko_coin_id || null,
    mintAuthorityLive: yn(a.mint_authority), freezeAuthorityLive: yn(a.freeze_authority), honeypot: yn(a.is_honeypot),
    holders: a.holders?.count ?? null, top10Pct: num(a.holders?.distribution_percentage?.top_10), holdersUpdated: a.holders?.last_updated || null,
    gtScore: num(a.gt_score), gtVerified: a.gt_verified ?? null, developerHoldingPct: num(a.developer_holding_percentage), categories: a.categories || [],
  };
}
export function normCandles(payload) {
  const l = payload?.data?.attributes?.ohlcv_list || [];
  return l.map(([t, o, h, lo, c, v]) => ({ t: t * 1000, o, h, l: lo, c, v })).filter((x) => x.c > 0).sort((a, b) => a.t - b.t);
}
export function normTokensMulti(payload) {
  const out = {}; for (const x of payload?.data || []) { const a = x.attributes; out[a.address] = { priceUsd: num(a.price_usd), totalReserveUsd: num(a.total_reserve_in_usd), vol24: num(a.volume_usd?.h24), coingeckoId: a.coingecko_coin_id || null }; }
  return out;
}
export function parseMintAccount(rpcJson) {
  const v = rpcJson?.result?.value; if (!v) return { exists: false };
  const info = v.data?.parsed?.info, prog = v.data?.program;
  if (!info || v.data?.parsed?.type !== 'mint') return { exists: true, isMint: false, owner: v.owner };
  return { exists: true, isMint: true, program: prog === 'spl-token-2022' ? 'Token-2022' : 'SPL Token', owner: v.owner, decimals: info.decimals, supply: info.supply,
    mintAuthority: info.mintAuthority || null, freezeAuthority: info.freezeAuthority || null, slot: rpcJson.result.context?.slot ?? null,
    extensions: Array.isArray(info.extensions) ? info.extensions.map((e) => e.extension) : [] };
}
