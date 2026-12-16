'use strict';
// Vercel serverless function. Same code path as the local server.
const { getHeadlines } = require('../lib/feeds');

module.exports = async function handler(req, res) {
  try {
    const force = /(^|[?&])refresh=1\b/.test(req.url || '');
    const body = await getHeadlines({ force });
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    // Let Vercel's edge cache absorb repeat loads; the browser revalidates quickly.
    res.setHeader('cache-control', force ? 'no-store' : 'public, s-maxage=300, stale-while-revalidate=600');
    res.end(JSON.stringify(body));
  } catch (e) {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Could not build the headline list.' }));
  }
};
