'use strict';
/**
 * Local preview: serves public/ and answers POST /api by running the real
 * apps-script/Code.gs against a made-up in-memory sheet. No Google account,
 * no real data. `node dev/server.js` then open the printed link.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadBackend } = require('./mock-sheets');
const { buildSpreadsheet } = require('./fixture');

const PORT = +process.env.PORT || 4173;
const KEY = 'local-dev-key';
const ROOT = path.join(__dirname, '..', 'public');
// Same response headers as the hosted app, so a rule that would break it breaks the tests first.
const HOSTED = Object.fromEntries(require('../vercel.json').headers[0].headers.map((h) => [h.key, h.value]));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

function start(port = PORT, today = () => new Date()) {
  let spreadsheet = buildSpreadsheet(today());
  let backend = loadBackend(spreadsheet, { props: { PT_APP_KEY: KEY } });
  const control = { offline: false, calls: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/api') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if (control.offline) { req.socket.destroy(); return; }
        const parsed = JSON.parse(body || '{}');
        control.calls.push(parsed);
        const out = backend.post(parsed);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      });
      return;
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { ...HOSTED, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  const code = Buffer.from(JSON.stringify({ u: '/api', k: KEY })).toString('base64url');
  return new Promise((resolve) => server.listen(port, () => resolve({
    server, control, link: `http://localhost:${port}/#c=${code}`,
    get spreadsheet() { return spreadsheet; },
    reset() { spreadsheet = buildSpreadsheet(today()); backend = loadBackend(spreadsheet, { props: { PT_APP_KEY: KEY } }); },
  })));
}

if (require.main === module) start().then((s) => console.log('Preview with made-up data:\n  ' + s.link));
module.exports = { start };
