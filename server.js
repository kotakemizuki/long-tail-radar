'use strict';

// Long Tail Radar server. Node standard library only, no dependencies.
// Serves the static UI and one JSON endpoint. The CoinGecko API key is
// read from the environment and stays on the server.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { getSolanaRadar } = require('./lib/coingecko');
const { scorePool } = require('./lib/risk');

// Minimal .env loader so judges need no dependencies and no flags.
// Existing environment variables win over .env values.
try {
  const envText = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  for (const line of envText.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  }
} catch { /* no .env file, setup state will explain */ }

const PORT = Number(process.env.PORT || 4173);
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

// Small cache so a room full of judges does not burn the rate limit.
// CoinGecko trending data updates about every 60 seconds. Concurrent
// requests share one upstream fetch, and if CoinGecko fails after a good
// fetch, the last good board is served flagged as stale instead of an
// error page. Stale is labeled, never passed off as fresh.
let cache = { at: 0, payload: null };
let inflight = null;
const CACHE_MS = 60000;

async function fetchRadar(apiKey) {
  const { pools, warnings } = await getSolanaRadar(apiKey);
  const now = Date.now();
  const scored = pools.map((pool) => ({ ...pool, risk: scorePool(pool, now) }));
  scored.sort((a, b) => (a.risk.score ?? 101) - (b.risk.score ?? 101));
  const payload = {
    configured: true,
    stale: false,
    warnings,
    fetchedAt: new Date(now).toISOString(),
    network: 'solana',
    attribution: 'Data by CoinGecko API',
    pools: scored
  };
  cache = { at: now, payload };
  return payload;
}

async function radarPayload() {
  const apiKey = process.env.COINGECKO_API_KEY;
  if (!apiKey) {
    return {
      configured: false,
      message: 'COINGECKO_API_KEY is not set on the server. Add it to .env and restart. No data is shown without a key, because this app does not invent market numbers.'
    };
  }
  if (cache.payload && Date.now() - cache.at < CACHE_MS) return cache.payload;
  if (!inflight) {
    inflight = fetchRadar(apiKey).finally(() => { inflight = null; });
  }
  try {
    return await inflight;
  } catch (err) {
    if (cache.payload) {
      return {
        ...cache.payload,
        stale: true,
        warnings: [
          ...(cache.payload.warnings || []),
          'CoinGecko request failed, so this is the last good board. Check the fetched time before acting.'
        ]
      };
    }
    throw err;
  }
}

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'"
};

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...SECURITY_HEADERS
  });
  res.end(text);
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method not allowed. This is a read-only screen.' });
    return;
  }
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/health') {
    // Liveness for deploy platforms. Reports configuration, never the key.
    sendJson(res, 200, { ok: true, configured: Boolean(process.env.COINGECKO_API_KEY) });
    return;
  }
  if (url.pathname === '/api/radar') {
    try {
      sendJson(res, 200, await radarPayload());
    } catch (err) {
      sendJson(res, 502, {
        configured: true,
        error: 'CoinGecko request failed. Check the API key plan and rate limit, then retry.',
        status: err.status || null
      });
    }
    return;
  }
  let file;
  try {
    file = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain', ...SECURITY_HEADERS });
    res.end('Bad request');
    return;
  }
  const full = path.resolve(PUBLIC_DIR, file);
  // Boundary check with a separator, so a sibling like public-evil can
  // never pass a plain prefix test.
  const inside = full === PUBLIC_DIR || full.startsWith(PUBLIC_DIR + path.sep);
  if (!inside || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain', ...SECURITY_HEADERS });
    res.end('Not found');
    return;
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(full)] || 'application/octet-stream',
    'cache-control': file === 'index.html' ? 'no-cache' : 'public, max-age=300',
    ...SECURITY_HEADERS
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(full).pipe(res);
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Long Tail Radar listening on http://localhost:${PORT}`);
    console.log(process.env.COINGECKO_API_KEY
      ? 'CoinGecko API key detected in environment.'
      : 'No COINGECKO_API_KEY set. UI will show the setup state.');
  });
}

module.exports = { server, radarPayload };
