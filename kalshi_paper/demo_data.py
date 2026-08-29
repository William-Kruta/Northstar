from __future__ import annotations

from datetime import datetime, timedelta, timezone


def demo_markets() -> list[dict]:
    """Credible sample data used when the public Kalshi API is unavailable."""
    now = datetime.now(timezone.utc)

    def market(
        ticker: str,
        event: str,
        title: str,
        category: str,
        yes_bid: float,
        yes_ask: float,
        volume: float,
        days: int,
        *,
        source: str,
        mutually_exclusive: bool = False,
    ) -> dict:
        no_bid = round(max(0.0, 1 - yes_ask), 4)
        no_ask = round(min(1.0, 1 - yes_bid), 4)
        close_at = now + timedelta(days=days)
        expected_at = close_at + timedelta(hours=3)
        return {
            "ticker": ticker,
            "event_ticker": event,
            "title": title,
            "subtitle": title,
            "category": category,
            "status": "active",
            "yes_bid": yes_bid,
            "yes_ask": yes_ask,
            "no_bid": no_bid,
            "no_ask": no_ask,
            "last_price": round((yes_bid + yes_ask) / 2, 4),
            "yes_bid_size": round(volume / 45, 2),
            "yes_ask_size": round(volume / 38, 2),
            "volume": volume,
            "volume_24h": round(volume * 0.08, 2),
            "open_interest": round(volume * 0.32, 2),
            "liquidity": round(volume * 0.12, 2),
            "close_time": close_at.isoformat(),
            "expected_expiration_time": expected_at.isoformat(),
            "latest_expiration_time": expected_at.isoformat(),
            "expiration_time": expected_at.isoformat(),
            "updated_time": now.isoformat(),
            "rules_primary": f"This sample market resolves Yes if the event described by “{title}” occurs according to {source}.",
            "rules_secondary": "This is demonstration data. Review the live contract terms before making any decision.",
            "settlement_sources": [{"name": source, "url": "https://kalshi.com"}],
            "mutually_exclusive": mutually_exclusive,
            "is_demo": True,
        }

    return [
        market("KXDEMO-CPI-U30", "KXDEMO-CPI", "Will annual CPI be under 3.0%?", "Economics", .83, .84, 24_410, 19, source="Bureau of Labor Statistics", mutually_exclusive=True),
        market("KXDEMO-CPI-30T35", "KXDEMO-CPI", "Will annual CPI be between 3.0% and 3.5%?", "Economics", .10, .11, 19_802, 19, source="Bureau of Labor Statistics", mutually_exclusive=True),
        market("KXDEMO-CPI-A35", "KXDEMO-CPI", "Will annual CPI be above 3.5%?", "Economics", .02, .03, 11_901, 19, source="Bureau of Labor Statistics", mutually_exclusive=True),
        market("KXDEMO-FED-HOLD", "KXDEMO-FED", "Will the Fed hold rates at its next meeting?", "Economics", .91, .925, 84_220, 35, source="Federal Reserve", mutually_exclusive=True),
        market("KXDEMO-FED-CUT", "KXDEMO-FED", "Will the Fed cut rates at its next meeting?", "Economics", .06, .075, 61_330, 35, source="Federal Reserve", mutually_exclusive=True),
        market("KXDEMO-NYC-RAIN", "KXDEMO-WEATHER", "Will NYC record rain tomorrow?", "Weather", .76, .79, 8_640, 1, source="National Weather Service"),
        market("KXDEMO-OSCAR", "KXDEMO-AWARDS", "Will North Star win Best Picture?", "Entertainment", .88, .91, 16_740, 61, source="Academy of Motion Picture Arts and Sciences"),
        market("KXDEMO-SENATE", "KXDEMO-SENATE", "Will the Senate pass the example bill?", "Politics", .69, .72, 44_880, 12, source="United States Senate"),
        market("KXDEMO-GDP", "KXDEMO-GDP", "Will quarterly real GDP growth be positive?", "Economics", .94, .955, 32_200, 47, source="Bureau of Economic Analysis"),
        market("KXDEMO-SPACE", "KXDEMO-SPACE", "Will the example mission launch this month?", "Science", .57, .61, 5_430, 22, source="NASA"),
        market("KXDEMO-SPORT", "KXDEMO-SPORT", "Will Harbor City make the playoffs?", "Sports", .86, .89, 73_004, 90, source="Official league statistics"),
        market("KXDEMO-ENERGY", "KXDEMO-ENERGY", "Will WTI settle above $70 on Friday?", "Financials", .78, .81, 9_810, 4, source="CME Group"),
    ]
