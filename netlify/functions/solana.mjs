// Read-only Solana RPC relay for the web workbench (public RPC rejects many browser-origin calls).
// Forwards ONLY getAccountInfo for a single base58 address. No keys, no signing, no write methods.
const UPSTREAMS = ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com'];
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let b; try { b = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  if (b?.method !== 'getAccountInfo' || !Array.isArray(b.params) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(b.params[0]))) return json({ error: 'only getAccountInfo(address) is allowed' }, 400);
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [b.params[0], { encoding: 'jsonParsed', commitment: 'confirmed' }] });
  let last = 'unavailable';
  for (const u of UPSTREAMS) {
    try { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body }); const d = await r.json(); if (r.ok && !d.error) return json(d); last = d.error?.message || 'HTTP ' + r.status; } catch (e) { last = e.message; }
  }
  return json({ error: last }, 502);
};
export const config = { path: '/api/solana' };
