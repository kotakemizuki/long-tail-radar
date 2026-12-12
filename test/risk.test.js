'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scorePool, bandFor, warningFlags } = require('../lib/risk');
const { normalizeResponse, getSolanaRadar } = require('../lib/coingecko');

const NOW = Date.parse('2026-12-10T00:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();

test('deep, old, calm pool scores low', () => {
  const r = scorePool({
    reserveUsd: 1000000, volume24hUsd: 200000,
    poolCreatedAt: daysAgo(90), priceChange24hPct: 2
  }, NOW);
  assert.equal(r.complete, true);
  assert.ok(r.score < 10, `expected under 10, got ${r.score}`);
  assert.equal(r.band, 'Lower');
});

test('thin, brand new, violent pool scores extreme', () => {
  const r = scorePool({
    reserveUsd: 3000, volume24hUsd: 60000,
    poolCreatedAt: new Date(NOW - 1800000).toISOString(),
    priceChange24hPct: 350
  }, NOW);
  assert.ok(r.score >= 75, `expected extreme, got ${r.score}`);
  assert.equal(r.band, 'Extreme');
  assert.equal(r.components.liquidity.points, 35);
  assert.equal(r.components.age.points, 20);
  assert.equal(r.components.priceChange.points, 20);
});

test('liquidity is log scaled between 5k and 500k', () => {
  const at = (reserveUsd) => scorePool({
    reserveUsd, volume24hUsd: 100000, poolCreatedAt: daysAgo(60), priceChange24hPct: 0
  }, NOW).components.liquidity.points;
  assert.equal(at(5000), 35);
  assert.equal(at(500000), 0);
  // Geometric midpoint of 5k and 500k is 50k, so half the points.
  assert.equal(at(50000), 17.5);
  assert.ok(at(10000) > at(100000));
});

test('churn volume earns extra points over calm volume', () => {
  const base = { reserveUsd: 50000, poolCreatedAt: daysAgo(60), priceChange24hPct: 0 };
  const calm = scorePool({ ...base, volume24hUsd: 50000 }, NOW);
  const churn = scorePool({ ...base, volume24hUsd: 500000 }, NOW);
  assert.equal(calm.components.volume.ratio, 1);
  assert.equal(churn.components.volume.ratio, 10);
  assert.ok(churn.components.volume.points > calm.components.volume.points);
});

test('dead volume earns points', () => {
  const r = scorePool({
    reserveUsd: 200000, volume24hUsd: 500,
    poolCreatedAt: daysAgo(60), priceChange24hPct: 0
  }, NOW);
  assert.ok(r.components.volume.points >= 15);
});

test('price change is symmetric and capped', () => {
  const at = (priceChange24hPct) => scorePool({
    reserveUsd: 500000, volume24hUsd: 250000,
    poolCreatedAt: daysAgo(60), priceChange24hPct
  }, NOW).components.priceChange.points;
  assert.equal(at(0), 0);
  assert.equal(at(100), 10);
  assert.equal(at(-100), 10);
  assert.equal(at(900), 20);
});

test('missing data is flagged and rescaled, never invented', () => {
  const r = scorePool({
    reserveUsd: null, volume24hUsd: null,
    poolCreatedAt: null, priceChange24hPct: 200
  }, NOW);
  assert.equal(r.complete, false);
  assert.equal(r.components.liquidity, null);
  assert.equal(r.score, 100); // only component present is maxed
  const empty = scorePool({}, NOW);
  assert.equal(empty.score, null);
  assert.equal(empty.band, 'Unknown');
});

test('bands follow the documented cutoffs', () => {
  assert.equal(bandFor(0), 'Lower');
  assert.equal(bandFor(24.9), 'Lower');
  assert.equal(bandFor(25), 'Moderate');
  assert.equal(bandFor(50), 'High');
  assert.equal(bandFor(75), 'Extreme');
  assert.equal(bandFor(null), 'Unknown');
});

test('normalizeResponse maps CoinGecko pool fields and keeps nulls', () => {
  const json = {
    data: [{
      id: 'solana_pool1',
      attributes: {
        name: 'ABC / SOL', address: 'pooladdr',
        pool_created_at: '2026-12-09T00:00:00Z',
        reserve_in_usd: '12345.6',
        volume_usd: { h24: '9999' },
        price_change_percentage: { h24: '-12.5' },
        fdv_usd: null,
        transactions: { h24: { buys: 10, sells: 4, buyers: 8, sellers: 3 } }
      },
      relationships: {
        base_token: { data: { id: 'solana_token1' } },
        dex: { data: { id: 'raydium' } }
      }
    }],
    included: [
      { id: 'solana_token1', attributes: { name: 'ABC Token', symbol: 'ABC', address: 'tokenaddr' } },
      { id: 'raydium', attributes: { name: 'Raydium' } }
    ]
  };
  const [pool] = normalizeResponse(json);
  assert.equal(pool.reserveUsd, 12345.6);
  assert.equal(pool.volume24hUsd, 9999);
  assert.equal(pool.priceChange24hPct, -12.5);
  assert.equal(pool.fdvUsd, null);
  assert.equal(pool.dex, 'Raydium');
  assert.equal(pool.baseToken.symbol, 'ABC');
  assert.equal(pool.buys24h, 10);
});

test('warning flags fire only on reported data and never change the score', () => {
  const pool = {
    reserveUsd: 10000, volume24hUsd: 80000, poolCreatedAt: daysAgo(2),
    priceChange24hPct: 40, buys24h: 10, sells24h: 40,
    buyers24h: 6, sellers24h: 9, fdvUsd: 2000000
  };
  const ids = warningFlags(pool).map((f) => f.id);
  assert.deepEqual(ids.sort(), ['churn-turnover', 'fdv-reserve-gap', 'sell-pressure', 'thin-trader-base']);
  const calm = {
    reserveUsd: 1000000, volume24hUsd: 200000, poolCreatedAt: daysAgo(90),
    priceChange24hPct: 2, buys24h: 500, sells24h: 450,
    buyers24h: 300, sellers24h: 280, fdvUsd: 5000000
  };
  assert.deepEqual(warningFlags(calm), []);
  assert.deepEqual(warningFlags({}), []);
  // Same inputs with and without flag fields score identically.
  const bare = scorePool({ reserveUsd: 10000, volume24hUsd: 80000, poolCreatedAt: daysAgo(2), priceChange24hPct: 40 }, NOW);
  assert.equal(scorePool(pool, NOW).score, bare.score);
});

test('main driver names the component carrying its largest share', () => {
  const r = scorePool({
    reserveUsd: 3000, volume24hUsd: 200000,
    poolCreatedAt: daysAgo(90), priceChange24hPct: 0
  }, NOW);
  assert.equal(r.driver.key, 'liquidity');
  assert.equal(r.driver.share, 1);
  assert.equal(scorePool({}, NOW).driver, null);
});

function fakeFeed(poolsByPath) {
  return async (url) => {
    const key = url.includes('trending_pools') ? 'trending' : 'new';
    const entry = poolsByPath[key];
    if (entry instanceof Error) throw entry;
    return { ok: true, json: async () => entry };
  };
}
const poolJson = (id) => ({
  data: [{ id, attributes: { name: id, reserve_in_usd: '1000' }, relationships: {} }],
  included: []
});

test('a pool in both feeds keeps both sources', async () => {
  const { pools, warnings } = await getSolanaRadar('test-key', fakeFeed({
    trending: poolJson('solana_a'), new: poolJson('solana_a')
  }));
  assert.equal(pools.length, 1);
  assert.deepEqual(pools[0].sources, ['trending', 'new']);
  assert.deepEqual(warnings, []);
});

test('one failed feed degrades to a partial board with a warning', async () => {
  const rateLimited = new Error('nope'); rateLimited.status = 429;
  const { pools, warnings } = await getSolanaRadar('test-key', fakeFeed({
    trending: rateLimited, new: poolJson('solana_b')
  }));
  assert.equal(pools.length, 1);
  assert.equal(pools[0].source, 'new');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Trending pools unavailable/);
  assert.match(warnings[0], /429/);
});

test('both feeds failing throws so the server can serve stale cache', async () => {
  const down = new Error('down'); down.status = 503;
  await assert.rejects(
    getSolanaRadar('test-key', fakeFeed({ trending: down, new: down })),
    (err) => err.status === 503
  );
});
