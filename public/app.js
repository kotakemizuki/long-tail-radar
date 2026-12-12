'use strict';

const state = { pools: [], fetchedAt: null, shown: [] };
const $ = (id) => document.getElementById(id);

function money(v) {
  if (v === null || v === undefined) return 'not reported';
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs >= 1e9) return sign + '$' + (abs / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(2) + 'M';
  if (abs >= 1e3) return sign + '$' + (abs / 1e3).toFixed(1) + 'k';
  return sign + '$' + abs.toFixed(2);
}
function pct(v) {
  if (v === null || v === undefined) return 'not reported';
  return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
}
function ageText(iso) {
  if (!iso) return 'not reported';
  const hours = (Date.now() - Date.parse(iso)) / 3600000;
  if (!Number.isFinite(hours) || hours < 0) return 'not reported';
  if (hours < 1) return Math.max(1, Math.round(hours * 60)) + ' min';
  if (hours < 48) return hours.toFixed(1) + ' h';
  const days = hours / 24;
  if (days < 365) return days.toFixed(days < 10 ? 1 : 0) + ' d';
  return (days / 365).toFixed(1) + ' y';
}
function bandColor(band) {
  return { Lower: 'var(--green)', Moderate: 'var(--yellow)', High: 'var(--orange)', Extreme: 'var(--red)' }[band] || 'var(--muted)';
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function shortAddr(addr) {
  if (!addr) return 'address not reported';
  return addr.length > 14 ? addr.slice(0, 6) + '...' + addr.slice(-6) : addr;
}
// Solana addresses are base58, 32 to 44 chars. Only link out when the
// address really looks like one, so a malformed upstream value can never
// become a misleading explorer link.
function isSolanaAddress(addr) {
  return typeof addr === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr);
}

// Watchlist lives in this browser only. No account, no server state.
const WATCH_KEY = 'long-tail-radar-watchlist';
function loadWatchlist() {
  try { return new Set(JSON.parse(localStorage.getItem(WATCH_KEY) || '[]')); }
  catch { return new Set(); }
}
const watchlist = loadWatchlist();
function poolKey(p) { return p.address || p.id; }
function toggleWatch(p) {
  const key = poolKey(p);
  if (watchlist.has(key)) watchlist.delete(key); else watchlist.add(key);
  try { localStorage.setItem(WATCH_KEY, JSON.stringify([...watchlist])); } catch { /* private mode */ }
  render();
}

function componentHtml(name, comp) {
  if (!comp) {
    return `<div class="comp"><h5>${name}</h5><span class="pts">missing</span>
      <p>CoinGecko returned no value, so this component is excluded and the total is rescaled.</p></div>`;
  }
  const width = Math.round((comp.points / comp.max) * 100);
  return `<div class="comp"><h5>${name}</h5>
    <span class="pts">${comp.points} / ${comp.max} points</span>
    <div class="bar"><i style="width:${width}%;background:var(--amber)"></i></div>
    <p>${esc(comp.detail)}</p></div>`;
}

const DRIVER_NAMES = {
  liquidity: 'liquidity', volume: 'volume', age: 'pool age', priceChange: '24h price move'
};
function driverText(p) {
  const d = p.risk.driver;
  if (!d || d.share === 0) return 'No single component drives this score. Every component is near its floor.';
  return `Main risk driver: ${DRIVER_NAMES[d.key] || d.key}, ${d.points} of ${d.max} points. Fix that one input and the score moves most.`;
}

function flagsHtml(p) {
  const flags = p.risk.flags || [];
  if (!flags.length) return '<p class="flags-none">No warning flags from trade counts, trader base, FDV, or turnover.</p>';
  return '<div class="flags">' + flags.map((f) =>
    `<div class="flag"><strong>${esc(f.label)}</strong><span>${esc(f.detail)}</span></div>`
  ).join('') + '</div>';
}

function exitCheck(p) {
  if (p.reserveUsd === null || p.reserveUsd === undefined) return 'Exit check: reserve not reported, so exit depth is unknown.';
  const onePct = p.reserveUsd * 0.01;
  const turnover = (p.volume24hUsd !== null && p.volume24hUsd !== undefined && p.reserveUsd > 0)
    ? (p.volume24hUsd / p.reserveUsd) : null;
  let text = `Exit check: 1% of reserve is about ${money(onePct)}. A sell near that size already tests this pool.`;
  if (turnover !== null) text += ` 24h volume is ${turnover.toFixed(2)}x the reserve.`;
  return text;
}

function renderStats() {
  const pools = state.pools;
  const bands = { Lower: 0, Moderate: 0, High: 0, Extreme: 0 };
  pools.forEach((p) => { if (bands[p.risk.band] !== undefined) bands[p.risk.band] += 1; });
  const reserves = pools.map((p) => p.reserveUsd).filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
  // True median: average the middle pair on an even count.
  const median = !reserves.length ? null
    : reserves.length % 2 ? reserves[Math.floor(reserves.length / 2)]
    : (reserves[reserves.length / 2 - 1] + reserves[reserves.length / 2]) / 2;
  const flagged = pools.filter((p) => (p.risk.flags || []).length > 0).length;
  const total = pools.length || 1;
  const seg = (band) => `<span class="seg" style="width:${(bands[band] / total) * 100}%;background:${bandColor(band)}" title="${band}: ${bands[band]}"></span>`;
  $('stats').innerHTML = `
    <div class="stat"><strong>${pools.length}</strong><span>Solana pools scanned</span></div>
    <div class="stat"><strong style="color:var(--green)">${bands.Lower}</strong><span>Lower risk</span></div>
    <div class="stat"><strong style="color:var(--red)">${bands.High + bands.Extreme}</strong><span>High or Extreme</span></div>
    <div class="stat"><strong>${money(median)}</strong><span>Median reserve</span></div>
    <div class="stat"><strong style="color:var(--amber)">${flagged}</strong><span>Pools with warning flags</span></div>
    <div class="stat wide"><div class="distbar">${seg('Lower')}${seg('Moderate')}${seg('High')}${seg('Extreme')}</div>
    <span>Risk mix: ${bands.Lower} Lower, ${bands.Moderate} Moderate, ${bands.High} High, ${bands.Extreme} Extreme. Data by CoinGecko API.</span></div>`;
}

function sourceTags(p) {
  const sources = p.sources && p.sources.length ? p.sources : [p.source];
  return sources.map((s) => `<span class="tag">${esc(s)}</span>`).join('');
}

function render() {
  const query = $('filter-search').value.trim().toLowerCase();
  const source = $('filter-source').value;
  const minReserve = Number($('filter-reserve').value);
  const maxRisk = Number($('filter-risk').value);
  const watchOnly = $('filter-watch').checked;
  const sort = $('sort').value;
  let rows = state.pools.filter((p) => {
    const haystack = [p.name, p.dex, p.address, p.baseToken && p.baseToken.symbol]
      .filter(Boolean).join(' ').toLowerCase();
    const sources = p.sources && p.sources.length ? p.sources : [p.source];
    return (!query || haystack.includes(query)) &&
      (source === 'all' || sources.includes(source)) &&
      (p.reserveUsd ?? 0) >= minReserve &&
      (p.risk.score === null || p.risk.score <= maxRisk) &&
      (!watchOnly || watchlist.has(poolKey(p)));
  });
  const by = {
    risk: (a, b) => (a.risk.score ?? 101) - (b.risk.score ?? 101),
    reserve: (a, b) => (b.reserveUsd ?? -1) - (a.reserveUsd ?? -1),
    volume: (a, b) => (b.volume24hUsd ?? -1) - (a.volume24hUsd ?? -1),
    age: (a, b) => Date.parse(b.poolCreatedAt || 0) - Date.parse(a.poolCreatedAt || 0),
    change: (a, b) => Math.abs(b.priceChange24hPct ?? 0) - Math.abs(a.priceChange24hPct ?? 0)
  };
  rows.sort(by[sort]);
  state.shown = rows;
  $('summary').textContent =
    `${rows.length} of ${state.pools.length} Solana pools shown. Sorted by ${sort}. Data by CoinGecko API.`;
  $('rows').innerHTML = rows.map((p, i) => {
    const changeClass = p.priceChange24hPct === null ? '' : p.priceChange24hPct >= 0 ? 'pos' : 'neg';
    const score = p.risk.score === null ? 'n/a' : p.risk.score;
    const flagCount = (p.risk.flags || []).length;
    const watched = watchlist.has(poolKey(p));
    const explorer = isSolanaAddress(p.address)
      ? ` <a href="https://solscan.io/account/${esc(p.address)}" target="_blank" rel="noopener noreferrer">Solscan</a>` : '';
    const copy = p.address
      ? ` <button type="button" class="mini" data-copy="${esc(p.address)}">Copy</button>` : '';
    return `<tr>
      <td><button type="button" class="star${watched ? ' on' : ''}" data-watch="${i}"
          aria-pressed="${watched}" aria-label="${watched ? 'Remove from' : 'Add to'} watchlist: ${esc(p.name)}">${watched ? '★' : '☆'}</button>
        <span class="poolname">${esc(p.name)}</span>${sourceTags(p)}
        <div class="sub" title="${esc(p.address || '')}">${esc(shortAddr(p.address))}${copy}${explorer}</div></td>
      <td>${esc(p.dex || 'not reported')}</td>
      <td>${money(p.reserveUsd)}</td>
      <td>${money(p.volume24hUsd)}</td>
      <td class="${changeClass}">${pct(p.priceChange24hPct)}</td>
      <td>${ageText(p.poolCreatedAt)}</td>
      <td><span class="score" style="color:${bandColor(p.risk.band)}">${score}</span>
        <div class="band">${esc(p.risk.band)}${p.risk.complete ? '' : ', incomplete data'}${flagCount ? `, ${flagCount} flag${flagCount > 1 ? 's' : ''}` : ''}</div>
        <div class="bar"><i style="width:${p.risk.score ?? 0}%;background:${bandColor(p.risk.band)}"></i></div></td>
      <td><button type="button" data-detail="${i}" aria-expanded="false" aria-controls="detail-${i}">Why</button></td>
    </tr>
    <tr class="detail" id="detail-${i}" hidden><td colspan="8">
      <p class="driver">${esc(driverText(p))}</p>
      <div class="compgrid">
        ${componentHtml('liquidity', p.risk.components.liquidity)}
        ${componentHtml('volume', p.risk.components.volume)}
        ${componentHtml('age', p.risk.components.age)}
        ${componentHtml('price change', p.risk.components.priceChange)}
      </div>
      ${flagsHtml(p)}
      <p class="exitcheck">${esc(exitCheck(p))}</p>
      <p class="muted">Buys 24h: ${p.buys24h ?? 'not reported'}, sells 24h: ${p.sells24h ?? 'not reported'},
      buyers: ${p.buyers24h ?? 'not reported'}, sellers: ${p.sellers24h ?? 'not reported'}.
      FDV: ${money(p.fdvUsd)}. Pool address: ${esc(p.address || 'not reported')}. Data by CoinGecko API.</p>
    </td></tr>`;
  }).join('') || `<tr><td colspan="8">No pools match these filters.
    <button type="button" class="mini" id="reset-filters">Reset filters</button></td></tr>`;
  document.querySelectorAll('[data-detail]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = $('detail-' + btn.dataset.detail);
      row.hidden = !row.hidden;
      btn.textContent = row.hidden ? 'Why' : 'Hide';
      btn.setAttribute('aria-expanded', String(!row.hidden));
    });
  });
  document.querySelectorAll('[data-watch]').forEach((btn) => {
    btn.addEventListener('click', () => toggleWatch(rows[Number(btn.dataset.watch)]));
  });
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        btn.textContent = 'Copied';
      } catch { btn.textContent = 'Copy failed'; }
      setTimeout(() => { btn.textContent = 'Copy'; }, 1600);
    });
  });
  const reset = $('reset-filters');
  if (reset) reset.addEventListener('click', () => {
    $('filter-search').value = '';
    $('filter-source').value = 'all';
    $('filter-reserve').value = '0';
    $('filter-risk').value = '100';
    $('filter-watch').checked = false;
    render();
  });
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function exportCsv() {
  const header = ['pool', 'dex', 'sources', 'address', 'reserve_usd', 'volume_24h_usd',
    'price_change_24h_pct', 'pool_created_at', 'risk_score', 'band', 'complete_data',
    'main_driver', 'warning_flags', 'attribution'];
  const lines = [header.join(',')].concat(state.shown.map((p) => [
    p.name, p.dex, (p.sources || [p.source]).join('+'), p.address, p.reserveUsd,
    p.volume24hUsd, p.priceChange24hPct, p.poolCreatedAt, p.risk.score, p.risk.band,
    p.risk.complete, p.risk.driver ? p.risk.driver.key : '',
    (p.risk.flags || []).map((f) => f.id).join('+'), 'Data by CoinGecko API'
  ].map(csvCell).join(',')));
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'long-tail-radar-' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

async function load() {
  const refresh = $('refresh');
  refresh.disabled = true;
  refresh.textContent = 'Loading...';
  $('freshness').textContent = 'Loading';
  try {
    const res = await fetch('/api/radar');
    const data = await res.json();
    if (!data.configured) {
      $('setup').hidden = false;
      $('board').hidden = true;
      $('setup-message').textContent = data.message;
      $('freshness').textContent = 'Setup needed';
      return;
    }
    if (data.error) {
      $('error').hidden = false;
      $('error-message').textContent = data.error + (data.status ? ` Upstream status: ${data.status}.` : '');
      $('freshness').textContent = 'Request failed';
      return;
    }
    $('setup').hidden = true;
    $('error').hidden = true;
    $('board').hidden = false;
    state.pools = data.pools;
    state.fetchedAt = data.fetchedAt;
    const warnings = data.warnings || [];
    const notice = $('notice');
    if (data.stale || warnings.length) {
      notice.hidden = false;
      notice.textContent = (data.stale ? 'Stale board. ' : 'Partial board. ') + warnings.join(' ');
    } else {
      notice.hidden = true;
    }
    $('freshness').textContent =
      (data.stale ? 'Stale, fetched ' : 'Fetched ') + new Date(data.fetchedAt).toLocaleTimeString();
    renderStats();
    render();
  } catch (err) {
    $('error').hidden = false;
    $('error-message').textContent = 'Could not reach the local server endpoint /api/radar.';
    $('freshness').textContent = 'Offline';
  } finally {
    refresh.disabled = false;
    refresh.textContent = 'Refresh data';
  }
}

['filter-source', 'filter-reserve', 'filter-risk', 'sort', 'filter-watch'].forEach((id) =>
  $(id).addEventListener('change', render));
$('filter-search').addEventListener('input', render);
$('refresh').addEventListener('click', load);
$('export').addEventListener('click', exportCsv);
load();
