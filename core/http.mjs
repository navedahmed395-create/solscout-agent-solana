// Isomorphic rate-limited data client (browser + Node MCP server).
// - sliding-window limiter per upstream (GeckoTerminal ~26 req/min, CoinGecko keyless ~8/min, Solana RPC)
// - TTL cache (memory + optional Storage) with stale fallback, in-flight de-duplication
// - exponential back-off on 429/5xx/network errors honouring Retry-After, shared cool-down per upstream
// It never invents data: a failed call with no cached copy throws.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Window {
  constructor(max, perMs, now = () => Date.now()) { this.max = max; this.perMs = perMs; this.now = now; this.hits = []; this.q = Promise.resolve(); this.coolUntil = 0; }
  delay() {
    const n = this.now(); this.hits = this.hits.filter((t) => n - t < this.perMs);
    const cool = Math.max(0, this.coolUntil - n);
    const win = this.hits.length < this.max ? 0 : this.perMs - (n - this.hits[0]) + 5;
    return Math.max(cool, win);
  }
  acquire() { const p = this.q.then(async () => { let d; while ((d = this.delay()) > 0) await sleep(d); this.hits.push(this.now()); }); this.q = p.catch(() => {}); return p; }
  cool(ms) { this.coolUntil = Math.max(this.coolUntil, this.now() + ms); }
}

export function backoff(attempt, retryAfter) {
  const base = Math.min(32000, 2500 * 2 ** attempt);
  const ra = Number(retryAfter) * 1000;
  return Number.isFinite(ra) && ra > 0 ? Math.max(ra, 1000) : base;
}

export function createClient(opts = {}) {
  const { fetchImpl = (...a) => fetch(...a), storage = null, prefix = 'solscout/v1/', onEvent = () => {}, maxAttempts = 5 } = opts;
  const limits = { gt: new Window(22, 60000), cg: new Window(8, 60000), rpc: new Window(8, 10000), llm: new Window(10, 60000), ...(opts.limits || {}) };
  const mem = new Map(); const inflight = new Map();
  const status = {}; for (const k of Object.keys(limits)) status[k] = { state: 'idle', note: '', at: 0 };
  const mark = (src, state, note = '', at) => { status[src] = { state, note, at: at || status[src]?.at || 0 }; onEvent({ src, ...status[src] }); };
  const load = (k) => { if (mem.has(k)) return mem.get(k); if (!storage) return null; try { const v = JSON.parse(storage.getItem(prefix + k)); if (v) mem.set(k, v); return v; } catch { return null; } };
  const save = (k, v) => { mem.set(k, v); if (!storage) return; const s = JSON.stringify(v); for (let i = 0; i < 3; i++) { try { storage.setItem(prefix + k, s); return; } catch { trim(); } } };
  const trim = () => { const ks = []; for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(prefix + 'c:')) { let at = 0; try { at = JSON.parse(storage.getItem(k)).at; } catch {} ks.push([k, at]); } } ks.sort((a, b) => a[1] - b[1]).slice(0, Math.max(1, ks.length >> 2)).forEach(([k]) => storage.removeItem(k)); };

  async function live(src, url, init) {
    let last = 'unknown error';
    for (let a = 0; a < maxAttempts; a++) {
      await limits[src].acquire();
      mark(src, 'loading', a ? 'retry ' + a : 'fetching');
      let res;
      try { res = await fetchImpl(url, init); }
      catch (e) { const ms = backoff(a); limits[src].cool(ms); last = 'network/CORS error (often a 429 without CORS headers)'; mark(src, 'retry', 'blocked or throttled, retry in ' + Math.round(ms / 1000) + 's'); await sleep(ms); continue; }
      if (res.ok) return { data: await res.json(), status: res.status, attempts: a + 1 };
      if (res.status === 429 || res.status >= 500) {
        const ms = backoff(a, res.headers.get('retry-after')); limits[src].cool(ms); last = 'HTTP ' + res.status;
        mark(src, 'retry', (res.status === 429 ? 'rate limited (429)' : 'HTTP ' + res.status) + ', retry in ' + Math.round(ms / 1000) + 's'); await sleep(ms); continue;
      }
      const e = new Error('HTTP ' + res.status + ' from ' + url.split('?')[0]); e.status = res.status; throw e;
    }
    throw new Error('gave up after ' + maxAttempts + ' attempts: ' + last);
  }

  // get(src, url, {ttl, init}) -> { data, origin: 'live'|'cache'|'stale', at, ms, url, attempts }
  function get(src, url, { ttl = 60000, init, key } = {}) {
    const k = 'c:' + (key || url + (init?.body || ''));
    const hit = load(k); const t0 = Date.now();
    if (hit && t0 - hit.at < ttl) { mark(src, 'cached', '', hit.at); return Promise.resolve({ data: hit.data, origin: 'cache', at: hit.at, ms: 0, url, attempts: 0 }); }
    if (inflight.has(k)) return inflight.get(k);
    const p = live(src, url, init).then((r) => { const at = Date.now(); save(k, { at, data: r.data }); mark(src, 'live', '', at); return { data: r.data, origin: 'live', at, ms: at - t0, url, attempts: r.attempts }; })
      .catch((e) => { if (hit && e.status !== 400 && e.status !== 404) { mark(src, 'stale', 'served saved copy', hit.at); return { data: hit.data, origin: 'stale', at: hit.at, ms: Date.now() - t0, url, attempts: maxAttempts }; } mark(src, 'error', e.message); throw e; })
      .finally(() => inflight.delete(k));
    inflight.set(k, p); return p;
  }
  return { get, status, limits };
}
