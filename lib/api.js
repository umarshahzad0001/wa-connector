// Local API for the MCP shim: 127.0.0.1 only, bearer token on every request.
// POST /tool/<name> with a JSON body -> { ok: true, result } or { ok: false, error }.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// mcp.json holds the port and token so the shim can find the app. Created on first run.
function loadOrCreateCredentials(dir, port) {
  const file = path.join(dir, 'mcp.json');
  let c = {};
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (typeof c.token !== 'string' || c.token.length < 32) c.token = crypto.randomBytes(32).toString('hex');
  c.port = port;
  fs.writeFileSync(file, JSON.stringify(c, null, 2));
  return c;
}

const sameToken = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const MAX_BODY = 64 * 1024;

function startApi({ port, token, tools, log = () => {} }) {
  const server = http.createServer((req, res) => {
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    // Browsers send Origin; the shim never does. Refusing it stops web pages from reaching the API.
    if (req.headers.origin) return reply(403, { ok: false, error: 'forbidden' });
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!auth || !sameToken(auth[1], token)) { log('[api] refused: wrong or missing token'); return reply(401, { ok: false, error: 'unauthorized' }); }
    const m = /^\/tool\/(\w+)$/.exec(req.url);
    if (req.method !== 'POST' || !m) return reply(404, { ok: false, error: 'not found' });
    if (!Object.hasOwn(tools, m[1])) return reply(404, { ok: false, error: 'unknown tool ' + m[1] });
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > MAX_BODY) { reply(413, { ok: false, error: 'request too large' }); req.destroy(); } });
    req.on('end', async () => {
      if (res.headersSent) return;
      let args;
      try { args = body ? JSON.parse(body) : {}; } catch { return reply(400, { ok: false, error: 'bad JSON' }); }
      // One line per call: tool, chat, outcome, time taken. Never message text.
      const t0 = Date.now(); const chat = args?.chat_id || (String(args?.message_id || '').split('_')[1] ?? '');
      const line = (r) => log(`[api] ${new Date().toLocaleTimeString()} ${m[1]}${chat ? ' ' + chat : ''}: ${r} (${Date.now() - t0} ms)`);
      try { const result = await tools[m[1]](args || {}); line(result?.sent === false ? result.result : 'ok'); reply(200, { ok: true, result }); }
      catch (e) { line('error: ' + e.message); reply(200, { ok: false, error: e.message }); }
    });
  });
  server.requestTimeout = 0; // a send can wait on the approval popup
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { startApi, loadOrCreateCredentials };
