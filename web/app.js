import { createClient } from './core/http.mjs';
import { makeCtx, TOOLS, toolSchemas, toolByName } from './core/tools.mjs';
import { MISSIONS, runTool } from './core/agent.mjs';
import { endpoints, normPools, tradeable, isMint } from './core/gecko.mjs';
import { DEFAULT_POLICY, RULES, validatePolicy } from './core/policy.mjs';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAMES = { gt: 'GeckoTerminal', cg: 'CoinGecko', rpc: 'Solana RPC' };
const pillState = {};
function renderPills(e) { if (e && NAMES[e.src]) pillState[e.src] = e; $('#pills').innerHTML = Object.keys(NAMES).map((k) => { const s = pillState[k] || { state: 'idle' }; const ago = s.at ? ' · ' + Math.max(0, Math.round((Date.now() - s.at) / 1000)) + 's' : ''; return '<span class="pill ' + s.state + '" title="' + esc(s.note || '') + '">' + NAMES[k] + ' ' + s.state + (s.state === 'live' || s.state === 'cached' ? ago : '') + '</span>'; }).join(''); }
renderPills(); setInterval(() => renderPills(), 5000);
const client = createClient({ storage: localStorage, onEvent: renderPills });
const ctx = makeCtx({ client, rpcUrl: location.hostname.endsWith('github.io') ? 'https://solana-rpc.publicnode.com' : '/api/solana' });
const toast = (t) => { const d = $('#toast'); d.textContent = t; d.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => d.classList.remove('on'), 2200); };
const download = (name, obj) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };

// ---------- JSON tree with addressable paths (evidence targets) ----------
function tree(v, path = '', key = null) {
  const k = key == null ? '' : '<span class="k">' + esc(key) + '</span>: ';
  if (v && typeof v === 'object') {
    const arr = Array.isArray(v); const ents = arr ? v.map((x, i) => [i, x]) : Object.entries(v);
    if (!ents.length) return '<div class="jl" data-p="' + esc(path) + '">' + k + (arr ? '[]' : '{}') + '</div>';
    return '<div class="jo" data-p="' + esc(path) + '">' + k + (arr ? '[' : '{') + '<div class="kids">' + ents.map(([kk, x]) => tree(x, arr ? path + '[' + kk + ']' : (path ? path + '.' : '') + kk, arr ? kk : kk)).join('') + '</div>' + (arr ? ']' : '}') + '</div>';
  }
  const cls = typeof v === 'string' ? 's' : typeof v === 'number' ? 'nm' : 'b';
  return '<div class="jl" data-p="' + esc(path) + '">' + k + '<span class="' + cls + '">' + esc(typeof v === 'string' ? '"' + v + '"' : String(v)) + '</span></div>';
}

// ---------- trace renderer ----------
function traceView(out) {
  out.innerHTML = '<div class="stats" id="st"></div><div class="trace"></div>';
  const tr = $('.trace', out); const st = { steps: 0, calls: 0, live: 0, cache: 0, t0: performance.now() };
  const stats = () => { $('#st', out).innerHTML = '<span>steps ' + st.steps + '</span><span>upstream calls ' + st.calls + '</span><span>live ' + st.live + '</span><span>cached ' + st.cache + '</span><span>' + ((performance.now() - st.t0) / 1000).toFixed(1) + 's</span>'; };
  stats();
  return { st, emit(e) {
    if (e.type === 'plan') tr.insertAdjacentHTML('beforeend', '<div class="ev-plan"><b>PLAN</b>' + esc(e.text) + '</div>');
    if (e.type === 'call') { st.steps++; tr.insertAdjacentHTML('beforeend', '<article class="step" id="' + out.id + '-s' + e.step + '"><header><span class="n">#' + e.step + '</span><span class="tool">' + esc(e.tool) + '</span><span class="badge spin">calling…</span></header><div class="why">' + esc(e.why || '') + '</div><div class="args">args ' + esc(JSON.stringify(e.args)) + '</div></article>'); }
    if (e.type === 'result' || e.type === 'error') {
      const el = $('#' + out.id + '-s' + e.step); $('.spin', el)?.remove();
      if (e.type === 'error') { el.insertAdjacentHTML('beforeend', '<div class="err">Tool failed, nothing invented: ' + esc(e.error) + '</div>'); return; }
      const srcs = e.output.sources || []; st.calls += srcs.length; st.live += srcs.filter((s) => s.origin === 'live').length; st.cache += srcs.filter((s) => s.origin !== 'live').length;
      $('header', el).insertAdjacentHTML('beforeend', '<span class="ms">' + e.ms + ' ms</span>');
      el.insertAdjacentHTML('beforeend', '<ul class="srcs">' + srcs.map((s) => '<li><span class="badge ' + s.origin + '">' + s.origin + '</span><span>' + esc(s.call) + ' ' + s.latencyMs + 'ms</span>' + (s.url.startsWith('http') ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.url.replace(/^https:\/\//, '')) + '</a>' : '<span>' + esc(s.upstream) + '</span>') + '</li>').join('') + '</ul>' +
        '<details class="payload"><summary>Live JSON payload (tool output)</summary><div class="json">' + tree(e.output) + '</div></details>');
      stats();
    }
    if (e.type === 'reason') tr.insertAdjacentHTML('beforeend', '<div class="ev-reason"><b>REASONING</b><ul>' + e.lines.map((l) => '<li>' + esc(l) + '</li>').join('') + '</ul></div>');
  } };
}
function showEvidence(out, step, path) {
  const el = $('#' + out.id + '-s' + step); if (!el) return;
  const d = $('details', el); d.open = true;
  out.querySelectorAll('.hl').forEach((x) => x.classList.remove('hl'));
  const t = [...el.querySelectorAll('[data-p]')].find((x) => x.dataset.p === path);
  (t || el).classList.add('hl'); (t || el).scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function verdictView(out, memo, steps) {
  const html = '<section class="verdict"><header><h3>' + esc(memo.title) + '</h3><span class="dec ' + esc(memo.decision.split(' ')[0]) + '">' + esc(memo.decision) + '</span></header><p class="vtxt">' + esc(memo.text) + '</p>' +
    memo.items.map((it) => '<div class="item"><div class="ih"><span class="sym">' + esc(it.symbol) + '</span><span class="dec ' + it.decision + '">' + it.decision + '</span>' + (it.action ? '<span class="act">' + esc(it.action) + '</span>' : '') + (it.poolUrl ? '<a class="tiny" href="' + esc(it.poolUrl) + '" target="_blank" rel="noopener">pool ↗</a>' : '') + '</div>' +
      '<div class="figs">' + it.figures.map((f) => '<a href="#" class="fig" data-s="' + f.ev.step + '" data-p="' + esc(f.ev.path) + '">' + esc(f.label) + ' <b>' + esc(f.value) + '</b><sup>#' + f.ev.step + '</sup></a>').join('') + '</div>' +
      ((it.blockers?.length || it.cautions?.length) ? '<div class="rl">' + (it.blockers.length ? 'blockers: ' + esc(it.blockers.join(', ')) + ' ' : '') + (it.cautions.length ? 'cautions: ' + esc(it.cautions.join(', ')) : '') + '</div>' : '') + '</div>').join('') +
    '<div class="vact"><button class="ghost" data-a="json">⬇ Memo + trace JSON</button>' + (memo.audit ? '<button class="ghost" data-a="audit">⬇ Audit log JSON</button>' : '') + '<button class="ghost" data-a="llm">✎ Write prose (LLM, optional)</button></div><div class="proseBox"></div></section>';
  $('.trace', out).insertAdjacentHTML('beforeend', html);
  if (memo.audit) {
    const rules = Object.keys(memo.audit.policy.rules);
    const tbl = '<h3>Audit log: every rule, every token</h3><div class="tablewrap"><table class="audit"><thead><tr><th>token</th><th>decision</th>' + rules.map((r) => '<th>' + esc(r) + '</th>').join('') + '</tr></thead><tbody>' +
      memo.audit.results.map((r) => '<tr><td>' + esc(r.symbol) + '</td><td class="' + r.decision + '">' + r.decision + '</td>' + rules.map((k) => { const c = r.checks.find((x) => x.rule === k); return c ? '<td class="' + c.outcome + '" title="threshold ' + esc(c.threshold) + '">' + esc(c.actual == null ? 'n/a' : typeof c.actual === 'number' ? +c.actual.toFixed(2) : c.actual) + ' ' + (c.outcome === 'PASS' ? '✓' : c.outcome) + '</td>' : '<td></td>'; }).join('') + '</tr>').join('') + '</tbody></table></div>';
    $('.trace', out).insertAdjacentHTML('beforeend', tbl);
  }
  const v = out.querySelector('.verdict:last-of-type');
  v.addEventListener('click', async (ev) => {
    const f = ev.target.closest('.fig'); if (f) { ev.preventDefault(); return showEvidence(out, f.dataset.s, f.dataset.p); }
    const a = ev.target.closest('button')?.dataset.a;
    if (a === 'json') download('solscout-memo.json', { memo, trace: steps.map(({ step, tool, args, ms, output }) => ({ step, tool, args, ms, output })) });
    if (a === 'audit') download('solscout-audit-log.json', memo.audit);
    if (a === 'llm') prose(v, memo, steps);
  });
}
async function prose(v, memo, steps) {
  const s = llm(); const box = $('.proseBox', v);
  if (!s.key) { $('#settings').showModal(); return; }
  box.innerHTML = '<div class="prose">Writing…</div>';
  try {
    const body = { model: s.model || 'gpt-4o-mini', temperature: 0.2, messages: [
      { role: 'system', content: 'You are a Solana research analyst. Write a concise memo (max 160 words) using ONLY numbers present in the JSON. Cite the step number like [#2] after every figure. Never invent data.' },
      { role: 'user', content: JSON.stringify({ memo: { title: memo.title, decision: memo.decision, items: memo.items }, trace: steps.map(({ step, tool, output }) => ({ step, tool, output: { ...output, sources: undefined, universe: undefined } })) }).slice(0, 60000) }] };
    const r = await fetch((s.base || 'https://api.openai.com/v1').replace(/\/$/, '') + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.key }, body: JSON.stringify(body) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || 'HTTP ' + r.status);
    box.innerHTML = '<div class="prose">' + esc(j.choices?.[0]?.message?.content || '(empty)') + '</div>';
  } catch (e) { box.innerHTML = '<div class="err">LLM call failed: ' + esc(e.message) + ' (the verified trace above is unaffected)</div>'; }
}

async function runMission(kind, outSel, input, btn) {
  const out = $(outSel); const T = traceView(out); const steps = [];
  if (btn) btn.disabled = true;
  try {
    const memo = await MISSIONS[kind](ctx, (e) => { T.emit(e); if (e.type === 'result') steps.push(e); }, input);
    verdictView(out, memo, steps.map((e) => ({ step: e.step, tool: e.tool, ms: e.ms, output: e.output, args: null })));
  } catch (e) { $('.trace', out).insertAdjacentHTML('beforeend', '<div class="err">Agent stopped: ' + esc(e.message) + '. No figures were fabricated; try again in a minute (public API rate limits).</div>'); }
  finally { if (btn) btn.disabled = false; }
}

// ---------- Mission 1 ----------
$('#huntRun').onclick = (e) => runMission('hunt', '#o-hunt', { minLiquidityUsd: Number($('#huntLiq').value) || 0 }, e.currentTarget);
// ---------- Mission 2 ----------
$('#ddForm').onsubmit = (e) => { e.preventDefault(); const q = $('#ddQ').value.trim(); if (!q) return; location.hash = '#/dd/' + encodeURIComponent(q); };
async function loadChips() {
  try {
    const ep = endpoints(); const r = await client.get('gt', ep.trending(), { ttl: 120000, init: { headers: ep.headers } });
    const seen = new Set(); const list = normPools(r.data).filter(tradeable).filter((p) => !seen.has(p.mint) && seen.add(p.mint)).slice(0, 8);
    $('#ddChips').innerHTML = '<span class="tiny">Trending now:</span>' + ['BONK', 'JUP'].map((s) => '<button class="chip" data-q="' + s + '">' + s + '</button>').join('') + list.map((p) => '<button class="chip" data-q="' + p.mint + '" title="' + esc(p.mint) + '">' + esc(p.symbol) + '</button>').join('');
  } catch (e) { $('#ddChips').innerHTML = '<span class="tiny">Trending chips unavailable (' + esc(e.message) + ')</span>'; }
}
$('#ddChips').onclick = (e) => { const c = e.target.closest('.chip'); if (!c) return; $('#ddQ').value = c.dataset.q; location.hash = '#/dd/' + encodeURIComponent(c.dataset.q); };
// ---------- Mission 3 ----------
let policy = JSON.parse(localStorage.getItem('solscout/v1/policy') || 'null') || structuredClone(DEFAULT_POLICY);
function renderRules() {
  $('#gSize').value = policy.tradeSizeUsd; $('#gUnknown').value = policy.unknownData;
  $('#rules').innerHTML = Object.entries(policy.rules).map(([k, r]) => '<div class="rule" data-k="' + k + '"><div class="rn">' + k + '</div><div class="rd">' + esc(RULES[k].doc) + '</div><div class="row2"><label>' + (RULES[k].unit === 'bool' ? 'enabled' : 'value (' + RULES[k].unit + ')') +
    (RULES[k].unit === 'bool' ? '<select data-f="value"><option value="true"' + (r.value ? ' selected' : '') + '>true</option><option value="false"' + (!r.value ? ' selected' : '') + '>false</option></select>' : '<input data-f="value" type="number" step="any" value="' + r.value + '">') +
    '</label><label>on fail<select data-f="onFail">' + ['BLOCK', 'CAUTION', 'ALLOW'].map((o) => '<option' + (o === r.onFail ? ' selected' : '') + '>' + o + '</option>').join('') + '</select></label></div></div>').join('');
}
function readPolicy() {
  policy.tradeSizeUsd = Number($('#gSize').value) || 1000; policy.unknownData = $('#gUnknown').value;
  for (const el of document.querySelectorAll('.rule')) { const r = policy.rules[el.dataset.k]; const v = $('[data-f=value]', el).value; r.value = RULES[el.dataset.k].unit === 'bool' ? v === 'true' : Number(v); r.onFail = $('[data-f=onFail]', el).value; }
  localStorage.setItem('solscout/v1/policy', JSON.stringify(policy)); return policy;
}
renderRules();
$('#m-guard').addEventListener('change', () => readPolicy());
$('#polExport').onclick = () => { const p = readPolicy(); const e = validatePolicy(p); if (e.length) return toast(e.join('; ')); download('solscout-policy.json', p); };
$('#guardRun').onclick = async (ev) => {
  const p = readPolicy(); const errs = validatePolicy(p); if (errs.length) return toast(errs.join('; '));
  await runMission('guard', '#o-guard', { policy: p, universe: $('#gUni').value, limit: 6 }, ev.currentTarget);
};
// ---------- MCP tab ----------
const cfg = { mcpServers: { solscout: { command: 'node', args: ['/path/to/solscout-agent-solana/mcp/server.mjs'], env: { COINGECKO_API_KEY: '', COINGECKO_API_TIER: 'demo' } } } };
$('#cfgClaude').textContent = JSON.stringify(cfg, null, 2);
$('#cfgCursor').textContent = JSON.stringify({ mcpServers: { solscout: { command: 'node', args: ['./mcp/server.mjs'] } } }, null, 2);
document.querySelectorAll('.copy').forEach((b) => (b.onclick = async () => { try { await navigator.clipboard.writeText($('#' + b.dataset.for).textContent); toast('Copied'); } catch { toast('Select and copy manually'); } }));
$('#schemas').innerHTML = toolSchemas().map((t) => '<details class="schema"><summary>' + t.name + '<span>' + esc(t.description) + '</span></summary><div class="json">' + tree(t.inputSchema) + '</div></details>').join('');
const EX = { search_solana_pools: { query: 'JUP', limit: 5 }, inspect_token_safety: { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' }, get_pool_ohlcv_regime: { pool: '', timeframe: 'day', limit: 90 }, scan_solana_anomalies: { limit: 5 }, evaluate_agent_policy: { universe: 'trending', limit: 4 } };
$('#tryTool').innerHTML = TOOLS.map((t) => '<option>' + t.name + '</option>').join('');
const setEx = () => { $('#tryArgs').value = JSON.stringify(EX[$('#tryTool').value]); }; setEx(); $('#tryTool').onchange = setEx;
$('#tryRun').onclick = async (ev) => {
  const b = ev.currentTarget; let args; try { args = JSON.parse($('#tryArgs').value || '{}'); } catch { return toast('arguments must be JSON'); }
  b.disabled = true; $('#tryOut').innerHTML = '<p class="tiny">calling ' + esc($('#tryTool').value) + '…</p>';
  try { const r = await runTool(ctx, $('#tryTool').value, args); $('#tryOut').innerHTML = '<p class="tiny">result in ' + r.ms + ' ms · same JSON an MCP client receives as structuredContent</p><div class="json">' + tree(r.output) + '</div>'; }
  catch (e) { $('#tryOut').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; } finally { b.disabled = false; }
};

// ---------- settings ----------
const llm = () => JSON.parse(localStorage.getItem('solscout/v1/llm') || '{}');
$('#settingsBtn').onclick = () => { const s = llm(); $('#llmBase').value = s.base || ''; $('#llmModel').value = s.model || ''; $('#llmKey').value = s.key || ''; $('#settings').showModal(); };
$('#llmSave').onclick = () => { localStorage.setItem('solscout/v1/llm', JSON.stringify({ base: $('#llmBase').value.trim(), model: $('#llmModel').value.trim(), key: $('#llmKey').value.trim() })); toast('Saved in this browser only'); };
$('#llmClear').onclick = () => { localStorage.removeItem('solscout/v1/llm'); toast('Key cleared'); };

// ---------- router ----------
let chips = false; let lastDD = '';
function route() {
  const [, tab = 'hunt', arg] = location.hash.split('/');
  const t = ['hunt', 'dd', 'guard', 'mcp'].includes(tab) ? tab : 'hunt';
  document.querySelectorAll('.mission').forEach((m) => (m.hidden = m.id !== 'm-' + t));
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.t === t));
  if (t === 'dd' && !chips) { chips = true; loadChips(); }
  if (t === 'dd' && arg) { const q = decodeURIComponent(arg); if (q !== lastDD) { lastDD = q; $('#ddQ').value = q; runMission('diligence', '#o-dd', { query: q, policy: readPolicy() }); } }
}
addEventListener('hashchange', route); route();
