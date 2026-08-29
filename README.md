# Northstar — Kalshi Paper Terminal

A local, paper-only web interface for screening public Kalshi markets, recording independent probability research, comparing related outcomes, and measuring a simulated portfolio.

The application deliberately has no live order-placement code, private-key field, or authenticated trading endpoint. “Orders” are simulations stored in a local SQLite database.

## Included

- High-probability opportunity screener with spread, volume, customizable expiration window, rules risk, and researched net edge
- Research desk with probability ranges, thesis/counter-thesis, catalysts, invalidation, contract rules, sources, and local price history
- Relative-value review for outcome bundles and wide-spread entries
- Paper portfolio with simulated limit fills, P&L, event/category/source concentration, and manual resolution
- Price, spread, volume, and research-edge alerts evaluated on refresh
- Brier-score calibration after paper positions resolve
- Paper-order preflight, configurable limits, duplicate warnings, conservative marks, and a simulation pause switch

## Run it

Python 3.11 or newer is required.

```bash
uv sync
./run.sh
```

Then open <http://127.0.0.1:8000>.

To use a different interface or port:

```bash
KALSHI_PAPER_HOST=0.0.0.0 KALSHI_PAPER_PORT=8080 ./run.sh
```

The first refresh requests public market data from Kalshi. If that request is unavailable, the interface immediately remains usable with clearly labeled demonstration data. Research, alerts, settings, snapshots, and paper transactions persist in `data/kalshi_paper.db`.

## Test

```bash
uv run pytest
node --check kalshi_paper/static/app.js
```

## Configuration

These optional environment variables are supported:

| Variable | Default | Purpose |
|---|---|---|
| `KALSHI_PAPER_DB` | `data/kalshi_paper.db` | SQLite database location |
| `KALSHI_API_BASE` | Kalshi public v2 API | Alternate public-data base URL |
| `KALSHI_CACHE_SECONDS` | `45` | Minimum seconds between upstream refreshes |

The estimated fee in Safeguards is intentionally configurable rather than presented as an exact exchange fee calculator. Use a conservative per-contract estimate appropriate to the markets being simulated.
