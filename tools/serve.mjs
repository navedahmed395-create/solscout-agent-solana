// Local dev server: static web/ + the same /api/solana relay as Netlify. node tools/serve.mjs [port]
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import relay from '../netlify/functions/solana.mjs';
const root = fileURLToPath(new URL('../web/', import.meta.url));
const port = Number(process.argv[2] || 8095);
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/solana') {
    const chunks = []; for await (const c of req) chunks.push(c);
    const r = await relay(new Request('http://x/api/solana', { method: req.method, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined, headers: { 'content-type': 'application/json' } }));
    res.writeHead(r.status, { 'content-type': 'application/json' }); return res.end(await r.text());
  }
  let p = decodeURIComponent(u.pathname); if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(root, p)); if (!file.startsWith(root)) return res.writeHead(403).end();
  try { const b = await readFile(file); res.writeHead(200, { 'content-type': T[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(b); }
  catch { res.writeHead(404).end('not found'); }
}).listen(port, () => console.log('SolScout workbench on http://localhost:' + port));
