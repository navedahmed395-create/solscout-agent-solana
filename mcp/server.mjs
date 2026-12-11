#!/usr/bin/env node
// SolScout MCP server: zero-dependency stdio JSON-RPC 2.0 Model Context Protocol server.
// Run: node mcp/server.mjs   (newline-delimited JSON-RPC on stdin/stdout, logs on stderr)
// Optional env: COINGECKO_API_KEY + COINGECKO_API_TIER=demo|pro, SOLANA_RPC_URL.
import { createInterface } from 'node:readline';
import { createClient } from '../web/core/http.mjs';
import { makeCtx, TOOLS, toolByName, toolSchemas } from '../web/core/tools.mjs';

export const SERVER_INFO = { name: 'solscout-agent', title: 'SolScout Agent: Solana long-tail research & guardrail tools (CoinGecko data)', version: '1.0.0' };
export const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const log = (...a) => process.stderr.write('[solscout-mcp] ' + a.join(' ') + '\n');

export function createHandler(ctx) {
  const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
  const err = (id, code, message, data) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
  return async function handle(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(msg?.id ?? null, -32600, 'Invalid Request');
    const { id, method, params = {} } = msg; const isNote = id === undefined;
    if (isNote) return null; // notifications (notifications/initialized, cancelled...) get no response
    switch (method) {
      case 'initialize': {
        const v = SUPPORTED.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED[0];
        return ok(id, { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO,
          instructions: 'Read-only Solana research tools on live CoinGecko on-chain data. Typical chain: search_solana_pools -> inspect_token_safety -> get_pool_ohlcv_regime -> evaluate_agent_policy. Use scan_solana_anomalies for autonomous discovery. Every number comes from a cited upstream call listed in "sources".' });
      }
      case 'ping': return ok(id, {});
      case 'tools/list': return ok(id, { tools: toolSchemas() });
      case 'tools/call': {
        const tool = toolByName(params.name);
        if (!tool) return err(id, -32602, 'Unknown tool: ' + params.name);
        const args = params.arguments || {};
        const allowed = Object.keys(tool.inputSchema.properties || {});
        const extra = Object.keys(args).filter((k) => !allowed.includes(k));
        const missing = (tool.inputSchema.required || []).filter((k) => args[k] == null);
        if (extra.length || missing.length) return err(id, -32602, 'Invalid arguments', { unexpected: extra, missing });
        try { const out = await tool.run(ctx, args); return ok(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false }); }
        catch (e) {
          if (e.code === -32602) return err(id, -32602, e.message);
          return ok(id, { content: [{ type: 'text', text: 'Tool error (no data fabricated): ' + e.message }], isError: true });
        }
      }
      default: return err(id, -32601, 'Method not found: ' + method);
    }
  };
}

export function serve({ input = process.stdin, output = process.stdout, ctx } = {}) {
  ctx = ctx || makeCtx({ client: createClient({ onEvent: (e) => e.state === 'retry' && log(e.src, e.note) }), apiKey: process.env.COINGECKO_API_KEY || '', tier: process.env.COINGECKO_API_TIER || '', rpcUrl: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com' });
  const handle = createHandler(ctx);
  const rl = createInterface({ input, crlfDelay: Infinity });
  const send = (o) => o && output.write(JSON.stringify(o) + '\n');
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg; try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (Array.isArray(msg)) { Promise.all(msg.map(handle)).then((rs) => { const r = rs.filter(Boolean); if (r.length) send(r); }); return; }
    handle(msg).then(send, (e) => send({ jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: e.message } }));
  });
  log('ready (' + TOOLS.length + ' tools, data mode: ' + ctx.ep.mode + ')');
  return rl;
}
import { fileURLToPath } from 'node:url';
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) serve();
