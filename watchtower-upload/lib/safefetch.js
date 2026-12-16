'use strict';
// Fetching pages and feeds on request without becoming a way into this machine or the local network.
const dns = require('node:dns').promises;
const net = require('node:net');

const TIMEOUT_MS = 8000;
const MAX_BYTES = 2.5 * 1024 * 1024;
const MAX_REDIRECTS = 5;

// ---- safe fetching -------------------------------------------------------------------------
// The preview endpoint fetches pages on request, so it must not become a way to reach this machine
// or the local network. Only public http(s) addresses are allowed, checked again after every redirect.

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
}

async function assertPublic(url) {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only http(s) links can be previewed');
  if (u.username || u.password) throw new Error('links with passwords are not previewed');
  if (process.env.WATCHTOWER_PREVIEW_ALLOW_PRIVATE === '1') return; // tests only: fixture servers run on 127.0.0.1
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new Error('local addresses are not previewed');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('private network addresses are not previewed');
}

/**
 * Fetch a public page. Returns { url (after redirects), html }; with { binary: true } also { body } as raw bytes
 * (sitemaps can be gzip files). Errors carry .url (where it failed) and .status (HTTP status) when known.
 */
async function fetchPage(url, { binary = false } = {}) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublic(current);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(current, {
        signal: ctrl.signal,
        redirect: 'manual',
        headers: {
          'user-agent': 'Watchtower/0.1 (personal news reader)',
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          'accept-language': 'en-US,en;q=0.8',
        },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        current = new URL(res.headers.get('location'), current).href;
        continue;
      }
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const type = res.headers.get('content-type') || '';
      const okType = binary ? /html|xml|text\/plain|gzip|octet-stream/i : /html|xml|text\/plain/i;
      if (type && !okType.test(type)) throw new Error(`not a web page (${type.split(';')[0]})`);
      const reader = res.body.getReader();
      const chunks = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) { ctrl.abort(); break; }
        chunks.push(value);
      }
      const body = Buffer.concat(chunks);
      return binary ? { url: current, html: '', body } : { url: current, html: body.toString('utf8') };
    } catch (e) {
      const at = { url: current, status: e.status };
      if (e.name === 'AbortError') throw Object.assign(new Error(`timed out after ${TIMEOUT_MS / 1000}s`), at);
      const cause = e.cause && (e.cause.code || e.cause.message);
      throw Object.assign(new Error(cause ? `${e.message} (${cause})` : e.message), at);
    } finally {
      clearTimeout(timer);
    }
  }
  throw Object.assign(new Error('too many redirects'), { url: current });
}

module.exports = { fetchPage, assertPublic, isPrivateIp };
