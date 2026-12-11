import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHandler } from '../mcp/server.mjs';
import { makeCtx } from '../web/core/tools.mjs';
import { createClient, Window } from '../web/core/http.mjs';

// Offline stub upstream for protocol tests ONLY (the product itself always calls live APIs).
const stub = async (url) => ({ ok: true, status: 200, json: async () => (url.includes('/info') ? { data: { attributes: { address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'T', mint_authority: 'no', freeze_authority: 'no', holders: { distribution_percentage: { top_10: '12' } } } } } : url.includes('mainnet') ? { result: { value: null } } : { data: [] }) });
const h = createHandler(makeCtx({ client: createClient({ fetchImpl: stub, limits: { gt: new Window(1e3, 1e3), rpc: new Window(1e3, 1e3), cg: new Window(1e3, 1e3) } }) }));

test('initialize negotiates protocol and advertises tools', async () => { const r = await h({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }); assert.equal(r.result.protocolVersion, '2025-06-18'); assert.ok(r.result.capabilities.tools); assert.equal(r.result.serverInfo.name, 'solscout-agent'); });
test('unknown protocol version falls back to latest supported', async () => assert.equal((await h({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).result.protocolVersion, '2025-06-18'));
test('tools/list returns the 5 tools with JSON schemas', async () => { const t = (await h({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).result.tools; assert.deepEqual(t.map((x) => x.name).sort(), ['evaluate_agent_policy', 'get_pool_ohlcv_regime', 'inspect_token_safety', 'scan_solana_anomalies', 'search_solana_pools']); t.forEach((x) => assert.equal(x.inputSchema.type, 'object')); });
test('notifications get no response; ping works', async () => { assert.equal(await h({ jsonrpc: '2.0', method: 'notifications/initialized' }), null); assert.deepEqual((await h({ jsonrpc: '2.0', id: 4, method: 'ping' })).result, {}); });
test('errors: method not found, invalid request, invalid params, unknown tool', async () => {
  assert.equal((await h({ jsonrpc: '2.0', id: 5, method: 'nope' })).error.code, -32601);
  assert.equal((await h({ id: 6, method: 'x' })).error.code, -32600);
  assert.equal((await h({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'inspect_token_safety', arguments: {} } })).error.code, -32602);
  assert.equal((await h({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'inspect_token_safety', arguments: { mint: 'not-a-mint' } } })).error.code, -32602);
  assert.equal((await h({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'zzz' } })).error.code, -32602);
});
test('tools/call returns text + structuredContent with sources', async () => {
  const r = (await h({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'inspect_token_safety', arguments: { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', priceCheck: false } } })).result;
  assert.equal(r.isError, false); assert.equal(r.content[0].type, 'text'); assert.equal(r.structuredContent.coingecko.top10HolderPct, 12); assert.ok(r.structuredContent.sources.length >= 1);
});
test('stdio transport: newline-delimited JSON-RPC over a real child process', async () => {
  const p = spawn(process.execPath, [new URL('../mcp/server.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = []; let buf = '';
  const got = new Promise((res) => p.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); lines.push(...parts.filter(Boolean).map(JSON.parse)); if (lines.length >= 3) res(); }));
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\n');
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  p.stdin.write('{bad json\n');
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  await got; p.kill();
  assert.equal(lines.find((l) => l.id === 1).result.protocolVersion, '2025-03-26');
  assert.equal(lines.find((l) => l.error?.code === -32700).id, null);
  assert.equal(lines.find((l) => l.id === 2).result.tools.length, 5);
});
