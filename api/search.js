'use strict';
// Vercel serverless function: same code path as the local server.
const { handleSearch } = require('../lib/search');

module.exports = async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const { status, body } = await handleSearch(url.searchParams);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  // A failed or rate-limited search must not be cached at the edge, or it would outlive its retry time.
  const allOk = status === 200 && body.results.every((r) => r.ok);
  res.setHeader('cache-control', allOk && url.searchParams.get('refresh') !== '1' ?'public, s-maxage=300, stale-while-revalidate=600' : 'no-store');
  res.end(JSON.stringify(body));
};
