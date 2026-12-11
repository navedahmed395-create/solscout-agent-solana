// Live end-to-end smoke test: runs the due-diligence mission against real CoinGecko + Solana data.
import { createClient } from '../web/core/http.mjs';
import { makeCtx } from '../web/core/tools.mjs';
import { MISSIONS } from '../web/core/agent.mjs';
const ctx = makeCtx({ client: createClient({ onEvent: (e) => e.state === 'retry' && console.error(e.src, e.note) }) });
const kind = process.argv[2] || 'diligence';
const memo = await MISSIONS[kind](ctx, (e) => { if (e.type === 'call') console.log('#' + e.step, e.tool, JSON.stringify(e.args)); if (e.type === 'result') console.log('  ok', e.ms + 'ms', e.output.sources.map((s) => s.call + ':' + s.origin).join(', ')); if (e.type === 'reason') console.log('  →', e.lines.join(' | ')); }, { query: process.argv[3] || 'BONK' });
console.log(JSON.stringify({ title: memo.title, decision: memo.decision, text: memo.text, figures: memo.items[0]?.figures?.map((f) => f.label + '=' + f.value) }, null, 1));
