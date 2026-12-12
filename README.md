# Long Tail Radar

Solana small-token risk screen for the Long Tail CoinGecko hackathon, Trading and Financial Markets track.

Trending and newly created Solana DEX pools are pulled from CoinGecko onchain data and given one transparent risk score from 0 to 100. Liquidity, volume, pool age, and 24h price move each contribute visible points, and every pool row expands to show exactly where its points came from. The app is a screen, not a buy signal and not financial advice.

Data by CoinGecko API.

## Run it

Requirements: Node 18 or newer. No dependencies to install.

```bash
cp .env.example .env
# edit .env and set COINGECKO_API_KEY to your CoinGecko Analyst key
npm start
```

Then open http://localhost:4173

Without a key the page shows an honest setup state and no pools. That is deliberate: this app never invents market numbers. With a key, the server calls CoinGecko, scores every pool, caches the result for 60 seconds, and serves it at `/api/radar`.

Run the tests:

```bash
npm test
```

## How CoinGecko API is used

CoinGecko data is the core of the product. The server calls two onchain endpoints with the `x-cg-pro-api-key` header against `https://pro-api.coingecko.com/api/v3`:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/trending_pools?include=base_token,quote_token,dex&page=1&duration=24h` | Trending Solana DEX pools with reserve, 24h volume, 24h price change, transactions, and pool creation time |
| `GET /onchain/networks/solana/new_pools?include=base_token,quote_token,dex&page=1` | Newly created Solana pools, where age and thin liquidity risk are highest |

Fields used per pool: `reserve_in_usd`, `volume_usd.h24`, `price_change_percentage.h24`, `pool_created_at`, `transactions.h24` buys, sells, buyers, sellers, `fdv_usd`, plus base token and DEX names from the included resources. Missing fields stay null in the API response and are shown as not reported in the UI. Attribution "Data by CoinGecko API" appears in the hero, above the table summary, under the table, in every expanded pool detail, and in the footer.

The API key is read from the `COINGECKO_API_KEY` environment variable on the server only. It is never sent to the browser, never logged, and `.env` is gitignored. `.env.example` contains a placeholder only.

## How Solana is used

Solana onchain data is the subject. Every pool, token, reserve, and transaction count comes from Solana DEXes through CoinGecko onchain endpoints scoped to network `solana`. Pool contract addresses are shown so a trader can verify a pool on a Solana explorer before acting. No wallet connection or transaction signing is required, because the tool is a read-only risk screen and asking for a signature would add risk without adding information.

## Risk score

Weights: liquidity 35, volume 25, pool age 20, price move 20.

- Liquidity: reserve in USD on a log scale. At or below $5k earns full points, at or above $500k earns none.
- Volume: 24h volume on a log scale from $1k to $250k for dead-pool risk, plus a turnover check where volume many times the reserve earns churn points.
- Pool age: under one hour earns full points, thirty days or older earns none, log scale between.
- Price move: absolute 24h change, linear to a 200 percent cap, symmetric for pumps and dumps.

Bands: under 25 Lower, 25 to 49 Moderate, 50 to 74 High, 75 and above Extreme. If CoinGecko returns no value for a component, that component is marked missing and the total is rescaled over the available weights, flagged as incomplete data in the UI. The math lives in `lib/risk.js` and is covered by `test/risk.test.js`, including log-scale midpoints, churn versus calm volume, symmetric price moves, and missing-data handling.

Each pool also carries warning flags from the same CoinGecko fields, separate from the score: sell pressure (sells beating buys by 1.5x over at least 20 trades), thin trader base (under 25 unique traders in 24h), FDV far above reserve (over 50x), and churn turnover (24h volume over 5x reserve). Flags never change the score, they name what to verify before sizing. The expanded row names the main risk driver, the component carrying the largest share of its maximum, plus an exit check based on 1 percent of reserve. Traders can star pools into a browser-local watchlist, copy the pool address, open it on Solscan, and export the filtered board as CSV with attribution included.

Resilience: if one CoinGecko feed fails, the board degrades to the other feed with a named warning. If both fail after a good fetch, the last good board is served flagged as stale with its original fetched time. Upstream calls time out after 10 seconds, concurrent requests share one fetch, and `/api/health` reports liveness and configuration without exposing the key.

## Screenshots

Live board with real CoinGecko data, captured 10 Dec 2026 with the hackathon Analyst key. The board returned 40 Solana pools, 20 trending and 20 new:

- `screenshots/desktop-live.png` board sorted by risk, lowest first
- `screenshots/desktop-live-why.png` one expanded pool showing all four score components
- `screenshots/desktop-live-filtered.png` filters applied, minimum reserve $50k and maximum risk 50, 14 of 40 pools shown
- `screenshots/mobile-live.png` mobile board view, table scrolls sideways inside its panel
- `screenshots/desktop-polish-20261211.png` board after the 11 Dec polish round, warning-flag stat visible
- `screenshots/desktop-polish-why-20261211.png` extreme pool expanded: main driver, four components, warning flag, exit check
- `screenshots/mobile-polish-20261211.png` mobile board after polish

Setup state without an API key, desktop and mobile, captured 10 Dec 2026:

- `screenshots/desktop-setup.png`
- `screenshots/mobile-setup.png`

## Demo script outline, 3 minutes

1. 0:00 Problem. Small Solana tokens trend fast, and the chart hides thin liquidity, churn volume, and pool age. Traders size positions blind.
2. 0:30 The board. Live trending and new Solana pools from CoinGecko, sorted by risk, attribution on screen. Point at reserve, volume, change, and age columns.
3. 1:10 Why button. Expand one moderate pool and one extreme pool. Walk the four components and show the points add up. Numbers right, risk visible.
4. 1:50 Filters. Minimum reserve $50k, maximum risk 50. The list shrinks to pools a small trader can actually exit.
5. 2:20 Honesty. Show the setup state without a key and the missing-data flag. No fabricated numbers, ever.
6. 2:45 Close. One screen, one score, every point explained. Data by CoinGecko API.

## Project layout

- `server.js` Node standard library server, static UI plus `/api/radar`, 60 second cache
- `lib/coingecko.js` CoinGecko onchain client and response normalization
- `lib/risk.js` transparent risk scoring
- `public/` UI, no build step, no external assets
- `test/risk.test.js` scoring and normalization tests

Built during the Long Tail hackathon window. Original work, AI-assisted code, all data from the CoinGecko API at runtime.
