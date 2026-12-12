'use strict';

// CoinGecko onchain client. Server side only. The API key comes from the
// COINGECKO_API_KEY environment variable and is sent as the
// x-cg-pro-api-key header to the Pro API base URL. It is never sent to
// the browser and never logged.

const BASE = 'https://pro-api.coingecko.com/api/v3';

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const TIMEOUT_MS = 10000;

async function fetchPools(path, apiKey, fetchImpl = fetch) {
  const url = `${BASE}${path}`;
  const options = {
    headers: { 'x-cg-pro-api-key': apiKey, accept: 'application/json' }
  };
  // A hung upstream must not hang the board. AbortSignal.timeout is
  // available on Node 18+, which package.json already requires.
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    options.signal = AbortSignal.timeout(TIMEOUT_MS);
  }
  const res = await fetchImpl(url, options);
  if (!res.ok) {
    const err = new Error(`CoinGecko request failed with status ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// Normalizes one CoinGecko pool resource into the shape the UI uses.
// Unknown or missing fields stay null so the UI can say so honestly.
function normalizePool(resource, includedById) {
  const a = resource.attributes || {};
  const rel = resource.relationships || {};
  const baseId = rel.base_token && rel.base_token.data && rel.base_token.data.id;
  const dexId = rel.dex && rel.dex.data && rel.dex.data.id;
  const base = baseId ? includedById.get(baseId) : null;
  const dex = dexId ? includedById.get(dexId) : null;
  const volume = a.volume_usd || {};
  const change = a.price_change_percentage || {};
  const tx = (a.transactions && a.transactions.h24) || {};
  return {
    id: resource.id,
    name: a.name || 'Unknown pool',
    address: a.address || null,
    dex: (dex && dex.attributes && dex.attributes.name) || dexId || null,
    baseToken: base && base.attributes
      ? {
          name: base.attributes.name || null,
          symbol: base.attributes.symbol || null,
          address: base.attributes.address || null
        }
      : null,
    poolCreatedAt: a.pool_created_at || null,
    reserveUsd: num(a.reserve_in_usd),
    volume24hUsd: num(volume.h24),
    priceChange24hPct: num(change.h24),
    baseTokenPriceUsd: num(a.base_token_price_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    buys24h: num(tx.buys),
    sells24h: num(tx.sells),
    buyers24h: num(tx.buyers),
    sellers24h: num(tx.sellers)
  };
}

function normalizeResponse(json) {
  const includedById = new Map();
  for (const item of json.included || []) includedById.set(item.id, item);
  return (json.data || []).map((r) => normalizePool(r, includedById));
}

// Returns { pools, warnings }. One endpoint failing (rate limit, timeout)
// degrades to a partial board with a named warning instead of an empty
// page. Only when both endpoints fail does this throw, so the server can
// fall back to its last good cache. A pool present in both lists keeps
// both sources, which is itself a signal worth showing.
async function getSolanaRadar(apiKey, fetchImpl = fetch) {
  const include = 'include=base_token,quote_token,dex';
  const feeds = [
    { source: 'trending', label: 'Trending pools', path: `/onchain/networks/solana/trending_pools?${include}&page=1&duration=24h` },
    { source: 'new', label: 'New pools', path: `/onchain/networks/solana/new_pools?${include}&page=1` }
  ];
  const results = await Promise.allSettled(
    feeds.map((feed) => fetchPools(feed.path, apiKey, fetchImpl))
  );
  const byId = new Map();
  const warnings = [];
  let failures = 0;
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      failures += 1;
      const status = result.reason && result.reason.status;
      warnings.push(`${feeds[i].label} unavailable from CoinGecko${status ? ` (status ${status})` : ''}. Showing the other feed only.`);
      return;
    }
    for (const pool of normalizeResponse(result.value)) {
      const existing = byId.get(pool.id);
      if (existing) {
        if (!existing.sources.includes(feeds[i].source)) existing.sources.push(feeds[i].source);
      } else {
        byId.set(pool.id, { ...pool, source: feeds[i].source, sources: [feeds[i].source] });
      }
    }
  });
  if (failures === feeds.length) {
    const first = results.find((r) => r.status === 'rejected');
    throw first.reason;
  }
  return { pools: [...byId.values()], warnings };
}

module.exports = { getSolanaRadar, normalizeResponse, BASE };
