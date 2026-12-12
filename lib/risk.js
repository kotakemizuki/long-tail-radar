'use strict';

// Transparent risk scoring for Solana DEX pools.
// Score 0 (lower risk) to 100 (higher risk). Every component is returned
// with its inputs so the UI can show exactly where the points came from.
// Missing inputs produce a null component and the total is rescaled over
// the available weights, flagged as incomplete. Nothing is invented.

const WEIGHTS = { liquidity: 35, volume: 25, age: 20, priceChange: 20 };

function clamp01(x) {
  if (!Number.isFinite(x)) return null;
  return Math.min(1, Math.max(0, x));
}

// Log-scale position of value between floor (0) and ceiling (1).
function logPosition(value, floor, ceiling) {
  if (!Number.isFinite(value) || value <= 0) return null;
  const pos = (Math.log10(value) - Math.log10(floor)) /
    (Math.log10(ceiling) - Math.log10(floor));
  return clamp01(pos);
}

function liquidityComponent(reserveUsd) {
  const pos = logPosition(reserveUsd, 5000, 500000);
  if (pos === null) return null;
  // Thin pools are hard to exit: $5k reserve = full points, $500k = none.
  return {
    points: round1((1 - pos) * WEIGHTS.liquidity),
    max: WEIGHTS.liquidity,
    detail: reserveUsd >= 500000
      ? 'Reserve at or above $500k, deep enough to exit a small position.'
      : reserveUsd <= 5000
        ? 'Reserve at or below $5k, a small sell can move the price hard.'
        : 'Reserve between $5k and $500k, scored on a log scale.'
  };
}

function volumeComponent(volume24hUsd, reserveUsd) {
  const pos = logPosition(volume24hUsd, 1000, 250000);
  if (pos === null) return null;
  // Two volume risks: almost no trading (dead pool) and churn far above
  // the reserve (wash-like turnover). Absolute volume carries 15 points,
  // turnover ratio carries 10.
  const deadPoints = (1 - pos) * 15;
  let churnPoints = 0;
  let ratio = null;
  if (Number.isFinite(reserveUsd) && reserveUsd > 0) {
    ratio = volume24hUsd / reserveUsd;
    // Ratio 1x or below: no churn points. 10x or above: full 10 points.
    churnPoints = clamp01((ratio - 1) / 9) * 10;
  }
  return {
    points: round1(deadPoints + churnPoints),
    max: WEIGHTS.volume,
    ratio: ratio === null ? null : round2(ratio),
    detail: ratio !== null && ratio > 3
      ? '24h volume is more than 3x the reserve, turnover looks churny.'
      : volume24hUsd <= 1000
        ? '24h volume at or below $1k, the pool barely trades.'
        : 'Volume scored on a log scale from $1k to $250k, plus turnover check.'
  };
}

function ageComponent(poolCreatedAt, nowMs) {
  const created = Date.parse(poolCreatedAt || '');
  if (!Number.isFinite(created)) return null;
  const ageHours = Math.max(0, (nowMs - created) / 3600000);
  // Under 1 hour: full points. 30 days or older: none. Log scale between.
  const pos = logPosition(Math.max(ageHours, 1), 1, 720);
  return {
    points: round1((1 - pos) * WEIGHTS.age),
    max: WEIGHTS.age,
    ageHours: round1(ageHours),
    detail: ageHours < 24
      ? 'Pool is under a day old, no track record yet.'
      : ageHours >= 720
        ? 'Pool is 30 days or older.'
        : 'Pool age scored on a log scale from 1 hour to 30 days.'
  };
}

function priceChangeComponent(change24hPct) {
  if (!Number.isFinite(change24hPct)) return null;
  const abs = Math.abs(change24hPct);
  // 0 percent move: no points. 200 percent or more either way: full points.
  const pos = clamp01(abs / 200);
  return {
    points: round1(pos * WEIGHTS.priceChange),
    max: WEIGHTS.priceChange,
    detail: abs >= 100
      ? 'Price moved 100 percent or more in 24h, entry timing risk is high.'
      : 'Absolute 24h price move scored linearly to a 200 percent cap.'
  };
}

function round1(x) { return Math.round(x * 10) / 10; }
function round2(x) { return Math.round(x * 100) / 100; }

function bandFor(score) {
  if (score === null) return 'Unknown';
  if (score < 25) return 'Lower';
  if (score < 50) return 'Moderate';
  if (score < 75) return 'High';
  return 'Extreme';
}

// Warning flags use fields CoinGecko already returns but the weighted
// score does not consume: trade counts, unique traders, and FDV versus
// reserve. Flags never change the score. They name patterns a trader
// should check before sizing, and each one only fires on reported data.
function warningFlags(pool) {
  const flags = [];
  const { buys24h, sells24h, buyers24h, sellers24h, fdvUsd, reserveUsd, volume24hUsd } = pool;
  if (Number.isFinite(buys24h) && Number.isFinite(sells24h) &&
      buys24h + sells24h >= 20 && sells24h > buys24h * 1.5) {
    flags.push({
      id: 'sell-pressure',
      label: 'Sell pressure',
      detail: `${sells24h} sells against ${buys24h} buys in 24h. Exit flow is beating entry flow.`
    });
  }
  if (Number.isFinite(buyers24h) && Number.isFinite(sellers24h) &&
      buyers24h + sellers24h > 0 && buyers24h + sellers24h < 25) {
    flags.push({
      id: 'thin-trader-base',
      label: 'Thin trader base',
      detail: `Only ${buyers24h + sellers24h} unique traders in 24h. A few wallets can set this price.`
    });
  }
  if (Number.isFinite(fdvUsd) && Number.isFinite(reserveUsd) && reserveUsd > 0 &&
      fdvUsd / reserveUsd > 50) {
    flags.push({
      id: 'fdv-reserve-gap',
      label: 'FDV far above reserve',
      detail: `Fully diluted value is ${Math.round(fdvUsd / reserveUsd)}x the pool reserve. Most supply sits outside this pool.`
    });
  }
  if (Number.isFinite(volume24hUsd) && Number.isFinite(reserveUsd) && reserveUsd > 0 &&
      volume24hUsd / reserveUsd > 5) {
    flags.push({
      id: 'churn-turnover',
      label: 'Churn turnover',
      detail: `24h volume is ${(volume24hUsd / reserveUsd).toFixed(1)}x the reserve. Turnover this high rarely means new holders.`
    });
  }
  return flags;
}

// The component carrying the largest share of its own maximum, so the UI
// can say in one line what is driving the score.
function mainDriver(components) {
  let best = null;
  for (const key of Object.keys(WEIGHTS)) {
    const comp = components[key];
    if (!comp) continue;
    const share = comp.points / comp.max;
    if (!best || share > best.share) {
      best = { key, points: comp.points, max: comp.max, share: round2(share) };
    }
  }
  return best;
}

// pool: { reserveUsd, volume24hUsd, poolCreatedAt, priceChange24hPct }
function scorePool(pool, nowMs = Date.now()) {
  const components = {
    liquidity: liquidityComponent(pool.reserveUsd),
    volume: volumeComponent(pool.volume24hUsd, pool.reserveUsd),
    age: ageComponent(pool.poolCreatedAt, nowMs),
    priceChange: priceChangeComponent(pool.priceChange24hPct)
  };
  let earned = 0;
  let available = 0;
  for (const key of Object.keys(WEIGHTS)) {
    if (components[key] !== null) {
      earned += components[key].points;
      available += WEIGHTS[key];
    }
  }
  const complete = available === 100;
  const score = available === 0 ? null : round1((earned / available) * 100);
  return {
    score, band: bandFor(score), complete, components, weights: WEIGHTS,
    driver: mainDriver(components), flags: warningFlags(pool)
  };
}

module.exports = { scorePool, bandFor, warningFlags, WEIGHTS };
