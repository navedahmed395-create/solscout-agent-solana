# SolScout Agent — Solana long-tail research & guardrail agent (CoinGecko data)

**Live workbench:** https://navedahmed395-create.github.io/solscout-agent-solana/ · **MCP server:** `node mcp/server.mjs` · Built from scratch in December 2026 for the CoinGecko *Long Tail: AI Agents* track.

SolScout is an open-source agent that does real research on Solana's long tail and **acts as a pre-trade guardrail for other autonomous agents**. It ships as two parts that share one core:

1. **A zero-dependency stdio MCP server** (`mcp/server.mjs`, JSON-RPC 2.0) exposing 5 tools any MCP agent (Claude Desktop, Cursor, Claude Code, custom agents) can call.
2. **A live Agent Workbench** (static web app, no API key) that runs a deterministic multi-step tool-calling agent and shows the full trace: **Plan → Tool Call → Live JSON payload → Reasoning → Structured Verdict**. Every figure in a memo is a clickable evidence chip that opens the exact step and highlights the JSON field it came from.

Grounding rule: the agent never invents a number. Each tool output carries a `sources` list (upstream URL, live/cached/stale origin, latency, fetch time). If an upstream call fails and there is no cached copy, the step fails visibly.

## Missions (web)
| Mission | What the agent does | Tools chained |
|---|---|---|
| 01 Autonomous Anomaly Hunter | Scans live trending + new + top-volume Solana pools, scores every token vs the universe with robust (median/MAD) z-scores on volume/liquidity turnover, last-hour volume acceleration, one-sided order flow and 1h move; drills the top 3; writes an Agent Brief (WATCH / AVOID) | `scan_solana_anomalies` → `inspect_token_safety` ×3 → `evaluate_agent_policy` |
| 02 Deep Token Due-Diligence | Any symbol or mint → resolves the real token (most 24h volume among exact-symbol matches, which filters idle clones), safety check cross-verified on-chain, 90-day regime, policy decision; Agent Memo with evidence links | `search_solana_pools` → `inspect_token_safety` → `get_pool_ohlcv_regime` → `evaluate_agent_policy` |
| 03 Pre-Trade Guardrail Policy | Edit a machine-readable policy (min liquidity, max top-10 holder %, mint/freeze authority revoked, honeypot, max 24h move, min pool age, max round-trip cost at trade size, min trades, max gap vs CoinGecko aggregated price; each rule BLOCK or CAUTION) and batch-evaluate the live set → ALLOW / CAUTION / BLOCK + full audit table; export policy and audit log as JSON | `evaluate_agent_policy` |
| MCP Tools | Schema inspector, copy-paste Claude Desktop / Cursor config, and "try a tool live" (returns exactly the MCP `structuredContent`) | any |

Optional: **BYOK LLM prose** (⚙ LLM). Paste an OpenAI-compatible base URL/model/key; it is stored only in your browser's localStorage and is used only to turn the already-verified trace into prose citing step numbers. Not needed for anything else.

## MCP tools
| Tool | Purpose |
|---|---|
| `search_solana_pools` | Resolve a symbol/name/mint to live Solana pools sorted by liquidity + best-matching mint |
| `inspect_token_safety` | CoinGecko token info (mint/freeze authority, top-10 holders, honeypot, GT score) **cross-checked against the on-chain mint account via Solana RPC**, plus CoinGecko aggregate price |
| `get_pool_ohlcv_regime` | Real OHLCV (day/4h/hour) → regime label, daily vol, ATR, max drawdown, distance from high, 7d/30d returns |
| `scan_solana_anomalies` | Autonomous discovery over trending/new/top-volume pools with robust z-score reasons |
| `evaluate_agent_policy` | ALLOW / CAUTION / BLOCK for mints or the live trending/new set under a policy, with per-rule audit log |

### Run the MCP server
```bash
git clone https://github.com/navedahmed395-create/solscout-agent-solana && cd solscout-agent-solana
node mcp/server.mjs          # Node 18+, no npm install needed
```
Claude Desktop (`claude_desktop_config.json`) / Cursor (`.cursor/mcp.json`):
```json
{ "mcpServers": { "solscout": { "command": "node", "args": ["/abs/path/solscout-agent-solana/mcp/server.mjs"], "env": { "COINGECKO_API_KEY": "", "COINGECKO_API_TIER": "demo" } } } }
```
Quick manual check: `printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | node mcp/server.mjs`

## Setup (web workbench)
```bash
npm start          # http://localhost:8095 (static web/ + the same read-only /api/solana relay used on Netlify)
npm test           # 20 unit tests: policy, metrics, normalisers, rate-limited client, MCP JSON-RPC + real stdio child process
npm run smoke:live # runs the due-diligence mission end-to-end against live APIs from Node
```
Environment: copy `.env.example` → `.env` (all optional, never commit real keys). The web app needs no key.

## How CoinGecko API is used
CoinGecko data is the agent's entire evidence base:
- **On-chain (GeckoTerminal) Solana endpoints**: `networks/solana/trending_pools`, `new_pools`, `pools?sort=h24_volume_usd_desc` (anomaly universe), `search/pools` and `tokens/{mint}/pools` (token resolution), `tokens/{mint}/info` (mint/freeze authority, holder distribution, honeypot, GT score), `pools/{pool}/ohlcv/{day|hour}` (regime), `pools/multi`/`tokens/multi` (batch aggregated token price for the price-gap rule).
- **CoinGecko core API**: `simple/token_price/solana` as the aggregate market-price cross-check.
- Keyless by default via the public GeckoTerminal API. With `COINGECKO_API_KEY` the MCP server sends the same paths to `api.coingecko.com/api/v3/onchain` (demo) or `pro-api.coingecko.com/api/v3/onchain` (pro / Analyst) with the proper header.
- Polite client (`web/core/http.mjs`): sliding-window rate limiter per upstream, TTL cache (memory + localStorage), in-flight de-duplication, exponential back-off honouring `Retry-After` with a shared cool-down, stale-copy fallback clearly labelled, and live/cached/retry status pills in the UI.
- Attribution: "Data powered by CoinGecko API" + GeckoTerminal links in the footer and on every pool link.

## How Solana is used
- Everything analysed is Solana on-chain market data: Solana DEX pools (Raydium, Orca, Meteora, PumpSwap…), SPL / Token-2022 mints, holder concentration.
- `inspect_token_safety` and `evaluate_agent_policy` read the **mint account directly from Solana mainnet RPC** (`getAccountInfo`, jsonParsed) to verify mint authority, freeze authority, supply, decimals, program (SPL Token vs Token-2022) and extensions, and report whether the chain agrees with CoinGecko's flags. On-chain state wins when they differ.
- The guardrail policy is designed to sit in front of a Solana trading agent (e.g. a Solana Agent Kit plugin calling the MCP tool before a swap): BLOCK means the agent must not trade.
- Read-only: no wallet, no signing. On Netlify a tiny allow-listed relay (`netlify/functions/solana.mjs`, `getAccountInfo` only); on GitHub Pages the browser calls a CORS-enabled public RPC (publicnode).

## Architecture
```
web/core/http.mjs     isomorphic rate-limited cache client (browser + Node)
web/core/gecko.mjs    endpoint builder (keyless / demo / pro) + normalisers
web/core/metrics.mjs  robust z-scores, anomaly features, round-trip cost, OHLCV regime
web/core/policy.mjs   machine-readable policy schema, validation, evaluation
web/core/tools.mjs    the 5 tools (shared by MCP server and web)
web/core/agent.mjs    deterministic planner/runtime: missions, trace events, evidence pointers
mcp/server.mjs        stdio JSON-RPC 2.0 MCP server (initialize, ping, tools/list, tools/call)
web/app.js            workbench UI
```

## Screenshots
![Anomaly hunter](docs/screenshot-1-anomaly-hunter.png)
![Due diligence memo](docs/screenshot-2-due-diligence.png)
![Guardrail policy audit](docs/screenshot-3-guardrail-policy.png)
![MCP tools](docs/screenshot-4-mcp-tools.png)

## Assumptions & limits
- Round-trip cost uses a constant-product estimate (each side ≈ half the pool's USD liquidity) plus an assumed 0.3% fee per side; concentrated-liquidity pools may be cheaper.
- Anomaly z-scores are relative to the universe scanned at that moment (≈60 pools), not absolute thresholds.
- Holder data and honeypot flags come from CoinGecko token info and can lag; missing data is never treated as safe (policy `unknownData`, default CAUTION).
- Keyless public APIs are rate-limited (~30 req/min); a full Anomaly Hunter run makes ~15 upstream calls, so a busy minute may show retry pills.
- Not financial advice. The agent researches and gates; it never moves funds.

## License
MIT
