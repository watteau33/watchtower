'use strict';
// Vercel serverless function: same code path as the local server.
const { handleTicker } = require('../lib/ticker');

module.exports = async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const { status, body } = await handleTicker(url.searchParams);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', body.items.every((i) => i.ok && !i.stale) ? 'public, s-maxage=300' : 'no-store');
  res.end(JSON.stringify(body));
};
