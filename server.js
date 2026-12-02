'use strict';
// Local development server. No dependencies: Node 20+ only.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { getHeadlines } = require('./lib/feeds');
const { handleSearch } = require('./lib/search');
const { handlePreview } = require('./lib/preview');
const { handleTicker } = require('./lib/ticker');

const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'x-content-type-options': 'nosniff', ...headers });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/api/headlines') {
    try {
      const data = await getHeadlines({ force: url.searchParams.get('refresh') === '1' });
      return send(res, 200, JSON.stringify(data), {
        'content-type': MIME['.json'],
        'cache-control': 'no-store',
      });
    } catch {
      return send(res, 500, JSON.stringify({ error: 'Could not build the headline list.' }), {
        'content-type': MIME['.json'],
      });
    }
  }

  if (url.pathname === '/api/search') {
    const { status, body } = await handleSearch(url.searchParams);
    return send(res, status, JSON.stringify(body), { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
  }

  if (url.pathname === '/api/preview') {
    const { status, body } = await handlePreview(url.searchParams);
    return send(res, status, JSON.stringify(body), { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
  }

  if (url.pathname === '/api/ticker') {
    const { status, body } = await handleTicker(url.searchParams);
    return send(res, status, JSON.stringify(body), { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
  }

  if (url.pathname === '/api/health') {
    return send(res, 200, '{"ok":true}', { 'content-type': MIME['.json'] });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');

  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad request'); }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');

  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
    send(res, 200, data, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
  });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try: PORT=${PORT + 1} npm start`);
  } else {
    console.error(e);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Watchtower running at http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`);
});
