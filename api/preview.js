'use strict';
// Vercel serverless function: same code path as the local server.
const { handlePreview } = require('../lib/preview');

module.exports = async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const { status, body } = await handlePreview(url.searchParams);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', status === 200 && body.basis === 'article' ? 'public, s-maxage=1800' : 'no-store');
  res.end(JSON.stringify(body));
};
