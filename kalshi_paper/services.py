from __future__ import annotations

import asyncio
import math
import os
import re
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

import httpx

from .database import connect, row_dict
from .demo_data import demo_markets


def number(value: Any, default: float = 0.0) -> float:
    try:
        parsed = float(value)
        return parsed if math.isfinite(parsed) else default
    except (TypeError, ValueError):
        return default


def iso_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _usable_price(value: Any) -> float | None:
    price = number(value, -1)
    return round(price, 4) if 0 < price < 1 else None


def _market_from_api(raw: dict, event: dict) -> dict:
    yes_bid = _usable_price(raw.get("yes_bid_dollars"))
    yes_ask = _usable_price(raw.get("yes_ask_dollars"))
    no_bid = _usable_price(raw.get("no_bid_dollars"))
    no_ask = _usable_price(raw.get("no_ask_dollars"))

    # Kalshi returns bids on both outcome books. The opposing bid implies an ask.
    if yes_ask is None and no_bid is not None:
        yes_ask = round(1 - no_bid, 4)
    if no_ask is None and yes_bid is not None:
        no_ask = round(1 - yes_bid, 4)

    last = _usable_price(raw.get("last_price_dollars"))
    if yes_bid is not None and yes_ask is not None:
        implied = round((yes_bid + yes_ask) / 2, 4)
    else:
        implied = last or yes_ask or yes_bid or 0.0

    spread = round(yes_ask - yes_bid, 4) if yes_bid is not None and yes_ask is not None else None
    sources = event.get("settlement_sources") or []
    rules_primary = raw.get("rules_primary") or ""
    settlement_risk = "low" if sources and len(rules_primary) > 60 else ("medium" if sources or rules_primary else "high")
    if spread is None:
        quote_quality = "empty"
    elif spread <= .02:
        quote_quality = "tight"
    elif spread <= .05:
        quote_quality = "moderate"
    else:
        quote_quality = "wide"

    base_title = raw.get("title") or event.get("title") or raw.get("ticker", "Untitled market")
    subtitle = raw.get("yes_sub_title") or event.get("sub_title") or ""
    title = base_title
    if raw.get("yes_sub_title") and subtitle.lower() not in base_title.lower() and subtitle.lower() not in {"yes", "no"}:
        title = f"{base_title} — {subtitle}"

    return {
        "ticker": raw.get("ticker", ""),
        "event_ticker": raw.get("event_ticker") or event.get("event_ticker", ""),
        "series_ticker": event.get("series_ticker", ""),
        "title": title,
        "subtitle": subtitle,
        "event_title": event.get("title") or raw.get("title") or "",
        "category": event.get("category") or "Other",
        "status": raw.get("status", "unknown"),
        "yes_bid": yes_bid,
        "yes_ask": yes_ask,
        "no_bid": no_bid,
        "no_ask": no_ask,
        "last_price": last,
        "implied_probability": implied,
        "spread": spread,
        "yes_bid_size": number(raw.get("yes_bid_size_fp")),
        "yes_ask_size": number(raw.get("yes_ask_size_fp")),
        "volume": number(raw.get("volume_fp")),
        "volume_24h": number(raw.get("volume_24h_fp")),
        "open_interest": number(raw.get("open_interest_fp")),
        "liquidity": number(raw.get("liquidity_dollars")),
        "close_time": raw.get("close_time"),
        "expected_expiration_time": raw.get("expected_expiration_time") or raw.get("occurrence_datetime") or raw.get("close_time"),
        "latest_expiration_time": raw.get("latest_expiration_time") or raw.get("expiration_time"),
        "expiration_time": raw.get("expiration_time"),
        "updated_time": raw.get("updated_time"),
        "result": (raw.get("result") or raw.get("market_result") or "").lower(),
        "rules_primary": rules_primary,
        "rules_secondary": raw.get("rules_secondary") or "",
        "settlement_sources": sources,
        "mutually_exclusive": bool(event.get("mutually_exclusive")),
        "settlement_risk": settlement_risk,
        "quote_quality": quote_quality,
        "is_demo": False,
    }


def _decorate(market: dict, notes: dict[str, dict], fee: float) -> dict:
    decorated = dict(market)
    note = notes.get(market["ticker"])
    estimate = note.get("yes_probability") if note else None
    ask = market.get("yes_ask")
    decorated["user_probability"] = estimate
    decorated["edge"] = round(estimate - ask - fee, 4) if estimate is not None and ask is not None else None
    decorated["gross_return"] = round((1 - ask) / ask, 4) if ask else None
    decorated["days_to_close"] = _days_to(market.get("close_time"))
    expected_resolution = (
        market.get("expected_expiration_time")
        or market.get("close_time")
        or market.get("latest_expiration_time")
        or market.get("expiration_time")
    )
    decorated["filter_expiration_time"] = expected_resolution
    decorated["days_to_expiration"] = _days_to(expected_resolution)
    return decorated


def _days_to(value: str | None) -> float | None:
    if not value:
        return None
    try:
        target = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return round(max(0.0, (target - datetime.now(timezone.utc)).total_seconds() / 86400), 2)
    except ValueError:
        return None


class MarketService:
    def __init__(self) -> None:
        self.base_url = os.getenv("KALSHI_API_BASE", "https://api.elections.kalshi.com/trade-api/v2")
        self.cache_seconds = int(os.getenv("KALSHI_CACHE_SECONDS", "45"))
        self.max_pages = int(os.getenv("KALSHI_MAX_PAGES", "25"))
        self.max_markets = int(os.getenv("KALSHI_MAX_MARKETS", "5000"))
        self.near_term_days = int(os.getenv("KALSHI_NEAR_TERM_DAYS", "365"))
        self._markets: list[dict] = []
        self._cached_at: datetime | None = None
        self._source = "loading"
        self._error: str | None = None
        self._feed_details: dict[str, Any] = {}
        self._lock = asyncio.Lock()

    async def get_markets(self, force: bool = False) -> tuple[list[dict], dict]:
        now = datetime.now(timezone.utc)
        if not force and self._markets and self._cached_at and (now - self._cached_at).total_seconds() < self.cache_seconds:
            return self._with_notes(self._markets), self.status()

        async with self._lock:
            now = datetime.now(timezone.utc)
            if not force and self._markets and self._cached_at and (now - self._cached_at).total_seconds() < self.cache_seconds:
                return self._with_notes(self._markets), self.status()
            try:
                timeout = httpx.Timeout(18.0, connect=8.0)
                async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
                    events, event_pages, events_truncated = await self._fetch_paginated(
                        client,
                        "/events",
                        "events",
                        {"status": "open"},
                        page_size=200,
                    )
                    raw_markets, market_pages, markets_truncated = await self._fetch_paginated(
                        client,
                        "/markets",
                        "markets",
                        {"status": "open", "mve_filter": "exclude"},
                        page_size=1000,
                    )
                event_map = {event.get("event_ticker"): event for event in events}
                markets = [
                    _market_from_api(raw, event_map.get(raw.get("event_ticker"), {}))
                    for raw in raw_markets
                    if raw.get("status") in {"active", "open"}
                ]
                if not markets:
                    raise RuntimeError("Kalshi returned no active markets")
                self._markets = self._prioritize_markets(markets)
                self._source = "live"
                self._error = None
                self._feed_details = {
                    "event_pages": event_pages,
                    "market_pages": market_pages,
                    "events_truncated": events_truncated,
                    "markets_truncated": markets_truncated,
                    "markets_received": len(raw_markets),
                }
            except Exception as exc:  # An offline terminal should still be fully usable.
                self._markets = [_normalize_demo(item) for item in demo_markets()]
                self._source = "demo"
                self._error = str(exc)
                self._feed_details = {}
            self._cached_at = datetime.now(timezone.utc)
            self._snapshot(self._markets)
            self._sync_working_orders(self._markets)
            self._sync_settlements(self._markets)
            return self._with_notes(self._markets), self.status()

    def status(self) -> dict:
        return {
            "source": self._source,
            "error": self._error,
            "updated_at": self._cached_at.isoformat() if self._cached_at else None,
            "market_count": len(self._markets),
            "paper_only": True,
            **self._feed_details,
        }

    async def _fetch_paginated(
        self,
        client: httpx.AsyncClient,
        path: str,
        result_key: str,
        params: dict[str, Any],
        *,
        page_size: int,
    ) -> tuple[list[dict], int, bool]:
        items: list[dict] = []
        cursor: str | None = None
        pages = 0
        for _ in range(self.max_pages):
            query = {**params, "limit": page_size}
            if cursor:
                query["cursor"] = cursor
            payload = await self._request_json(client, f"{self.base_url}{path}", query)
            items.extend(payload.get(result_key, []))
            pages += 1
            next_cursor = payload.get("cursor") or None
            if not next_cursor:
                return items, pages, False
            if next_cursor == cursor:
                raise RuntimeError(f"Kalshi returned a repeated pagination cursor for {path}")
            cursor = next_cursor
            await asyncio.sleep(0.08)
        return items, pages, cursor is not None

    async def _request_json(
        self,
        client: httpx.AsyncClient,
        url: str,
        params: dict[str, Any],
    ) -> dict:
        for attempt in range(6):
            response = await client.get(url, params=params)
            if response.status_code != 429:
                response.raise_for_status()
                return response.json()
            if attempt == 5:
                response.raise_for_status()
            await asyncio.sleep(min(4.0, 0.4 * (2 ** attempt)))
        raise RuntimeError("Kalshi request retry loop ended unexpectedly")

    def _prioritize_markets(self, markets: list[dict]) -> list[dict]:
        """Retain every useful near-term market, then fill remaining capacity by activity."""
        now = datetime.now(timezone.utc)
        horizon_seconds = self.near_term_days * 86400
        near_term: list[dict] = []
        longer_term: list[dict] = []
        seen: set[str] = set()
        for market in markets:
            ticker = market.get("ticker")
            if not ticker or ticker in seen:
                continue
            seen.add(ticker)
            resolution = (
                market.get("expected_expiration_time")
                or market.get("close_time")
                or market.get("latest_expiration_time")
                or market.get("expiration_time")
            )
            seconds_to_resolution: float | None = None
            if resolution:
                try:
                    target = datetime.fromisoformat(resolution.replace("Z", "+00:00"))
                    seconds_to_resolution = (target - now).total_seconds()
                except ValueError:
                    pass
            if seconds_to_resolution is not None and seconds_to_resolution <= horizon_seconds:
                near_term.append(market)
            else:
                longer_term.append(market)

        activity_key = lambda item: (item.get("volume_24h", 0), item.get("volume", 0))
        near_term.sort(key=activity_key, reverse=True)
        longer_term.sort(key=activity_key, reverse=True)
        if len(near_term) >= self.max_markets:
            return near_term[: self.max_markets]
        remaining = self.max_markets - len(near_term)
        return near_term + longer_term[:remaining]

    async def get_market(self, ticker: str) -> dict | None:
        markets, _ = await self.get_markets()
        return next((market for market in markets if market["ticker"] == ticker), None)

    def _with_notes(self, markets: list[dict]) -> list[dict]:
        with connect() as connection:
            notes = {row["ticker"]: dict(row) for row in connection.execute("SELECT * FROM research_notes")}
            settings = row_dict(connection.execute("SELECT * FROM settings WHERE id = 1").fetchone()) or {}
        fee = number(settings.get("estimated_fee_per_contract"))
        return [_decorate(market, notes, fee) for market in markets]

    def _snapshot(self, markets: list[dict]) -> None:
        captured = iso_now()
        with connect() as connection:
            connection.executemany(
                """INSERT INTO market_snapshots
                   (ticker, captured_at, yes_bid, yes_ask, no_bid, no_ask, last_price, volume)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                [
                    (
                        m["ticker"], captured, m.get("yes_bid"), m.get("yes_ask"), m.get("no_bid"),
                        m.get("no_ask"), m.get("last_price"), m.get("volume"),
                    )
                    for m in markets
                ],
            )

    def _sync_working_orders(self, markets: list[dict]) -> None:
        market_map = {market["ticker"]: market for market in markets}
        with connect() as connection:
            orders = connection.execute("SELECT * FROM paper_orders WHERE status = 'working'").fetchall()
            for order in orders:
                market = market_map.get(order["ticker"])
                if not market:
                    continue
                ask = market.get(f"{order['side']}_ask")
                if ask is not None and ask <= order["limit_price"]:
                    connection.execute(
                        "UPDATE paper_orders SET status = 'filled', fill_price = ?, filled_at = ? WHERE id = ?",
                        (ask, iso_now(), order["id"]),
                    )

    def _sync_settlements(self, markets: list[dict]) -> None:
        results = {m["ticker"]: m.get("result") for m in markets if m.get("result") in {"yes", "no"}}
        if not results:
            return
        with connect() as connection:
            for ticker, outcome in results.items():
                connection.execute(
                    """UPDATE paper_orders SET status = 'settled', outcome = ?, settled_at = ?
                       WHERE ticker = ? AND status = 'filled'""",
                    (outcome, iso_now(), ticker),
                )


def _normalize_demo(market: dict) -> dict:
    normalized = dict(market)
    normalized["implied_probability"] = round((market["yes_bid"] + market["yes_ask"]) / 2, 4)
    normalized["spread"] = round(market["yes_ask"] - market["yes_bid"], 4)
    normalized["settlement_risk"] = "low"
    normalized["quote_quality"] = "tight" if normalized["spread"] <= .02 else "moderate"
    normalized["series_ticker"] = market["event_ticker"]
    normalized["event_title"] = market["title"]
    normalized["result"] = ""
    return normalized


def research_for(ticker: str) -> dict:
    with connect() as connection:
        note = connection.execute("SELECT * FROM research_notes WHERE ticker = ?", (ticker,)).fetchone()
    return row_dict(note) or {
        "ticker": ticker,
        "yes_probability": None,
        "probability_low": None,
        "probability_high": None,
        "confidence": "medium",
        "thesis": "",
        "counter_thesis": "",
        "catalysts": "",
        "invalidation": "",
        "notes": "",
        "updated_at": None,
    }


def save_research(ticker: str, payload: dict) -> dict:
    values = (
        ticker, payload.get("yes_probability"), payload.get("probability_low"), payload.get("probability_high"),
        payload.get("confidence", "medium"), payload.get("thesis", ""), payload.get("counter_thesis", ""),
        payload.get("catalysts", ""), payload.get("invalidation", ""), payload.get("notes", ""), iso_now(),
    )
    with connect() as connection:
        connection.execute(
            """INSERT INTO research_notes
               (ticker, yes_probability, probability_low, probability_high, confidence, thesis,
                counter_thesis, catalysts, invalidation, notes, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(ticker) DO UPDATE SET
                 yes_probability=excluded.yes_probability, probability_low=excluded.probability_low,
                 probability_high=excluded.probability_high, confidence=excluded.confidence,
                 thesis=excluded.thesis, counter_thesis=excluded.counter_thesis,
                 catalysts=excluded.catalysts, invalidation=excluded.invalidation,
                 notes=excluded.notes, updated_at=excluded.updated_at""",
            values,
        )
    return research_for(ticker)


def history_for(ticker: str) -> list[dict]:
    with connect() as connection:
        rows = connection.execute(
            """SELECT captured_at, yes_bid, yes_ask, last_price, volume FROM market_snapshots
               WHERE ticker = ? ORDER BY captured_at DESC LIMIT 120""",
            (ticker,),
        ).fetchall()
    return [dict(row) for row in reversed(rows)]


def relative_value(markets: list[dict]) -> list[dict]:
    groups: dict[str, list[dict]] = defaultdict(list)
    for market in markets:
        groups[market["event_ticker"]].append(market)

    signals: list[dict] = []
    for event_ticker, members in groups.items():
        if len(members) < 2:
            continue
        priced = [m for m in members if m.get("yes_ask") is not None and m.get("yes_bid") is not None]
        if len(priced) < 2:
            continue
        sum_asks = sum(m["yes_ask"] for m in priced)
        sum_bids = sum(m["yes_bid"] for m in priced)
        # A bundle is actionable only when every outcome has a two-sided quote.
        # Omitting unquoted outcomes makes the sum look artificially cheap.
        if len(priced) == len(members) and any(m.get("mutually_exclusive") for m in priced):
            if sum_bids > 1:
                gap = round(sum_bids - 1, 4)
                description = "Mutually exclusive YES bids total above $1"
            elif sum_asks < 1 and _is_exhaustive(priced):
                gap = round(1 - sum_asks, 4)
                description = "Exhaustive outcome bundle asks total below $1"
            else:
                continue
            signals.append({
                "id": f"bundle:{event_ticker}",
                "type": "bundle",
                "event_ticker": event_ticker,
                "title": priced[0].get("event_title") or priced[0]["title"],
                "description": description,
                "sum_asks": round(sum_asks, 4),
                "sum_bids": round(sum_bids, 4),
                "gap": gap,
                "strength": abs(gap),
                "markets": [{"ticker": m["ticker"], "title": m["title"], "yes_bid": m["yes_bid"], "yes_ask": m["yes_ask"]} for m in priced],
            })

    for market in markets:
        spread = market.get("spread")
        two_sided_depth = min(market.get("yes_bid_size", 0), market.get("yes_ask_size", 0))
        recently_active = market.get("volume_24h", 0) >= 10 or market.get("open_interest", 0) >= 500
        if spread is not None and .06 <= spread <= .30 and two_sided_depth >= 1 and recently_active:
            signals.append({
                "id": f"spread:{market['ticker']}",
                "type": "wide_spread",
                "event_ticker": market["event_ticker"],
                "ticker": market["ticker"],
                "title": market["title"],
                "description": "Wide but two-sided: a patient paper limit may improve entry",
                "gap": spread,
                "strength": spread,
                "markets": [market],
            })
    signals.sort(key=lambda item: item["strength"], reverse=True)
    return signals


def _is_exhaustive(markets: list[dict]) -> bool:
    """Use conservative wording clues before treating a cheap bundle as exhaustive."""
    titles = " ".join(m["title"].lower() for m in markets)
    has_catch_all = any(marker in titles for marker in ("other", "none of the above", "or less", "or more"))
    has_lower_tail = any(marker in titles for marker in ("under", "below", "or less"))
    has_upper_tail = any(marker in titles for marker in ("over", "above", "or more"))
    has_middle = "between" in titles
    return has_catch_all or (has_lower_tail and has_upper_tail and has_middle)


def settings() -> dict:
    with connect() as connection:
        return row_dict(connection.execute("SELECT * FROM settings WHERE id = 1").fetchone()) or {}


def save_settings(payload: dict) -> dict:
    current = settings()
    merged = {**current, **payload}
    with connect() as connection:
        connection.execute(
            """UPDATE settings SET starting_bankroll = ?, estimated_fee_per_contract = ?,
               max_order_cost = ?, max_contracts_per_order = ?, paper_orders_enabled = ? WHERE id = 1""",
            (
                merged["starting_bankroll"], merged["estimated_fee_per_contract"], merged["max_order_cost"],
                merged["max_contracts_per_order"], int(bool(merged["paper_orders_enabled"])),
            ),
        )
    return settings()


def preflight(market: dict, payload: dict) -> dict:
    config = settings()
    side = payload["side"]
    ask = market.get(f"{side}_ask")
    limit = number(payload.get("limit_price"), ask or 0)
    contracts = int(payload["contracts"])
    fee = number(config["estimated_fee_per_contract"])
    estimated_cost = round((limit + fee) * contracts, 2)
    yes_probability = payload.get("yes_probability")
    selected_probability = None
    if yes_probability is not None:
        selected_probability = number(yes_probability) if side == "yes" else 1 - number(yes_probability)
    edge = round(selected_probability - limit - fee, 4) if selected_probability is not None else None
    with connect() as connection:
        duplicate = connection.execute(
            "SELECT COUNT(*) FROM paper_orders WHERE ticker = ? AND side = ? AND status IN ('working', 'filled')",
            (market["ticker"], side),
        ).fetchone()[0]
    warnings: list[str] = []
    if duplicate:
        warnings.append("You already have an open paper position or order on this outcome.")
    if ask is None:
        warnings.append("There is no executable ask; this will remain a working paper order.")
    if edge is not None and edge <= 0:
        warnings.append("Your estimate does not show a positive edge after estimated fees.")
    if estimated_cost > config["max_order_cost"]:
        warnings.append("Estimated cost exceeds your configured per-order limit.")
    return {
        "paper_only": True,
        "market_ask": ask,
        "limit_price": limit,
        "contracts": contracts,
        "estimated_cost": estimated_cost,
        "max_loss": estimated_cost,
        "max_payout": contracts,
        "max_profit": round(contracts - estimated_cost, 2),
        "selected_probability": selected_probability,
        "edge": edge,
        "will_fill": ask is not None and ask <= limit,
        "warnings": warnings,
        "blocked": estimated_cost > config["max_order_cost"] or contracts > config["max_contracts_per_order"] or not config["paper_orders_enabled"],
    }


def place_paper_order(market: dict, payload: dict) -> dict:
    check = preflight(market, payload)
    config = settings()
    if not payload.get("confirm_paper"):
        raise ValueError("Paper-trade confirmation is required")
    if not config["paper_orders_enabled"]:
        raise ValueError("Paper orders are paused in safeguards")
    if int(payload["contracts"]) > config["max_contracts_per_order"]:
        raise ValueError("Contract count exceeds your safeguard")
    if check["estimated_cost"] > config["max_order_cost"]:
        raise ValueError("Estimated cost exceeds your safeguard")

    status = "filled" if check["will_fill"] else "working"
    fill_price = check["market_ask"] if status == "filled" else None
    source = (market.get("settlement_sources") or [{}])[0].get("name", "")
    timestamp = iso_now()
    with connect() as connection:
        cursor = connection.execute(
            """INSERT INTO paper_orders
               (ticker, event_ticker, title, category, settlement_source, side, contracts, limit_price,
                fill_price, yes_probability, status, filled_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                market["ticker"], market["event_ticker"], market["title"], market["category"], source,
                payload["side"], payload["contracts"], check["limit_price"], fill_price,
                payload.get("yes_probability"), status, timestamp if status == "filled" else None,
            ),
        )
        order_id = cursor.lastrowid
        order = connection.execute("SELECT * FROM paper_orders WHERE id = ?", (order_id,)).fetchone()
    return dict(order)


def cancel_order(order_id: int) -> dict:
    with connect() as connection:
        order = connection.execute("SELECT * FROM paper_orders WHERE id = ?", (order_id,)).fetchone()
        if not order:
            raise LookupError("Paper order not found")
        if order["status"] != "working":
            raise ValueError("Only working paper orders can be cancelled")
        connection.execute("UPDATE paper_orders SET status = 'cancelled' WHERE id = ?", (order_id,))
        updated = connection.execute("SELECT * FROM paper_orders WHERE id = ?", (order_id,)).fetchone()
    return dict(updated)


def settle_order(order_id: int, outcome: str) -> dict:
    if outcome not in {"yes", "no"}:
        raise ValueError("Outcome must be yes or no")
    with connect() as connection:
        order = connection.execute("SELECT * FROM paper_orders WHERE id = ?", (order_id,)).fetchone()
        if not order:
            raise LookupError("Paper order not found")
        if order["status"] != "filled":
            raise ValueError("Only filled paper positions can be resolved")
        connection.execute(
            "UPDATE paper_orders SET status = 'settled', outcome = ?, settled_at = ? WHERE id = ?",
            (outcome, iso_now(), order_id),
        )
        updated = connection.execute("SELECT * FROM paper_orders WHERE id = ?", (order_id,)).fetchone()
    return dict(updated)


def portfolio(markets: list[dict]) -> dict:
    config = settings()
    market_map = {market["ticker"]: market for market in markets}
    fee = number(config["estimated_fee_per_contract"])
    with connect() as connection:
        orders = [dict(row) for row in connection.execute("SELECT * FROM paper_orders ORDER BY created_at DESC")]

    invested = 0.0
    payouts = 0.0
    marked_value = 0.0
    realized = 0.0
    positions = []
    category_exposure: dict[str, float] = defaultdict(float)
    source_exposure: dict[str, float] = defaultdict(float)
    event_exposure: dict[str, float] = defaultdict(float)

    for order in orders:
        if order["status"] not in {"filled", "settled"}:
            continue
        cost = (number(order["fill_price"]) + fee) * order["contracts"]
        invested += cost
        if order["status"] == "settled":
            payout = order["contracts"] if order["side"] == order["outcome"] else 0
            payouts += payout
            realized += payout - cost
            continue

        market = market_map.get(order["ticker"], {})
        mark = market.get(f"{order['side']}_bid")
        if mark is None:
            yes_mark = market.get("implied_probability", number(order["fill_price"]))
            mark = yes_mark if order["side"] == "yes" else 1 - yes_mark
        value = number(mark) * order["contracts"]
        marked_value += value
        exposure = cost
        category_exposure[order["category"]] += exposure
        source_exposure[order["settlement_source"] or "Unspecified"] += exposure
        event_exposure[order["event_ticker"]] += exposure
        positions.append({
            **order,
            "mark_price": round(number(mark), 4),
            "cost_basis": round(cost, 2),
            "market_value": round(value, 2),
            "unrealized_pnl": round(value - cost, 2),
            "max_payout": order["contracts"],
        })

    cash = number(config["starting_bankroll"]) - invested + payouts
    equity = cash + marked_value
    return {
        "summary": {
            "starting_bankroll": config["starting_bankroll"],
            "cash": round(cash, 2),
            "equity": round(equity, 2),
            "open_cost": round(sum(p["cost_basis"] for p in positions), 2),
            "open_value": round(marked_value, 2),
            "unrealized_pnl": round(sum(p["unrealized_pnl"] for p in positions), 2),
            "realized_pnl": round(realized, 2),
            "total_return": round((equity / config["starting_bankroll"] - 1) if config["starting_bankroll"] else 0, 4),
        },
        "positions": positions,
        "orders": orders,
        "risk": {
            "by_category": _exposure_rows(category_exposure),
            "by_source": _exposure_rows(source_exposure),
            "by_event": _exposure_rows(event_exposure),
            "largest_event_exposure": round(max(event_exposure.values(), default=0), 2),
            "worst_case_loss": round(sum(p["cost_basis"] for p in positions), 2),
        },
    }


def _exposure_rows(values: dict[str, float]) -> list[dict]:
    total = sum(values.values())
    return [
        {"name": name, "exposure": round(value, 2), "share": round(value / total, 4) if total else 0}
        for name, value in sorted(values.items(), key=lambda item: item[1], reverse=True)
    ]


def calibration() -> dict:
    with connect() as connection:
        rows = [dict(row) for row in connection.execute(
            """SELECT * FROM paper_orders
               WHERE status = 'settled' AND yes_probability IS NOT NULL ORDER BY settled_at DESC"""
        )]
    scored = []
    buckets: dict[int, list[int]] = defaultdict(list)
    for row in rows:
        probability = number(row["yes_probability"])
        actual = 1 if row["outcome"] == "yes" else 0
        brier = (probability - actual) ** 2
        bucket = min(9, int(probability * 10)) * 10
        buckets[bucket].append(actual)
        scored.append({**row, "brier": round(brier, 4), "actual": actual})
    return {
        "count": len(scored),
        "brier_score": round(sum(row["brier"] for row in scored) / len(scored), 4) if scored else None,
        "buckets": [
            {
                "label": f"{bucket}–{bucket + 10}%",
                "forecast": (bucket + 5) / 100,
                "actual": round(sum(actuals) / len(actuals), 4),
                "count": len(actuals),
            }
            for bucket, actuals in sorted(buckets.items())
        ],
        "trades": scored,
    }


def alerts(markets: list[dict]) -> list[dict]:
    market_map = {market["ticker"]: market for market in markets}
    with connect() as connection:
        rows = [dict(row) for row in connection.execute("SELECT * FROM alerts ORDER BY created_at DESC")]
    for alert in rows:
        market = market_map.get(alert["ticker"])
        current = None
        triggered = False
        if market:
            if alert["condition"] in {"price_above", "price_below"}:
                current = market.get("implied_probability")
            elif alert["condition"] == "spread_below":
                current = market.get("spread")
            elif alert["condition"] == "volume_above":
                current = market.get("volume")
            elif alert["condition"] == "edge_above":
                current = market.get("edge")
            if current is not None:
                triggered = current >= alert["value"] if alert["condition"] in {"price_above", "volume_above", "edge_above"} else current <= alert["value"]
        alert.update({"current": current, "triggered": bool(triggered and alert["active"]), "market_found": market is not None})
    return rows


def create_alert(payload: dict) -> dict:
    with connect() as connection:
        cursor = connection.execute(
            "INSERT INTO alerts (ticker, title, condition, value) VALUES (?, ?, ?, ?)",
            (payload["ticker"], payload["title"], payload["condition"], payload["value"]),
        )
        row = connection.execute("SELECT * FROM alerts WHERE id = ?", (cursor.lastrowid,)).fetchone()
    return dict(row)


def toggle_alert(alert_id: int) -> dict:
    with connect() as connection:
        row = connection.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone()
        if not row:
            raise LookupError("Alert not found")
        connection.execute("UPDATE alerts SET active = ? WHERE id = ?", (0 if row["active"] else 1, alert_id))
        updated = connection.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone()
    return dict(updated)


def delete_alert(alert_id: int) -> None:
    with connect() as connection:
        connection.execute("DELETE FROM alerts WHERE id = ?", (alert_id,))


def market_search_url(title: str) -> str:
    words = re.sub(r"[^a-zA-Z0-9 ]", " ", title)
    return "https://www.google.com/search?q=" + "+".join(words.split())
