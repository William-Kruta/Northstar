from __future__ import annotations

import pytest

from kalshi_paper.database import init_db
from kalshi_paper.demo_data import demo_markets
from kalshi_paper.services import (
    _decorate,
    _normalize_demo,
    alerts,
    calibration,
    create_alert,
    place_paper_order,
    portfolio,
    preflight,
    relative_value,
    research_for,
    save_research,
    save_settings,
    settle_order,
)


@pytest.fixture
def isolated_db(tmp_path, monkeypatch):
    monkeypatch.setenv("KALSHI_PAPER_DB", str(tmp_path / "paper.db"))
    init_db()
    return [_normalize_demo(item) for item in demo_markets()]


def test_research_persists_probability_and_thesis(isolated_db):
    ticker = isolated_db[0]["ticker"]
    saved = save_research(ticker, {
        "yes_probability": .91,
        "probability_low": .87,
        "probability_high": .94,
        "confidence": "high",
        "thesis": "The reference series is stable.",
        "counter_thesis": "A revision is possible.",
        "catalysts": "Official release",
        "invalidation": "Methodology change",
        "notes": "Paper research only.",
    })

    assert saved == research_for(ticker)
    assert saved["yes_probability"] == pytest.approx(.91)
    assert saved["confidence"] == "high"


def test_paper_order_fill_portfolio_and_calibration(isolated_db):
    market = isolated_db[0]
    payload = {
        "side": "yes",
        "contracts": 20,
        "limit_price": market["yes_ask"],
        "yes_probability": .92,
        "confirm_paper": True,
    }

    check = preflight(market, payload)
    assert check["paper_only"] is True
    assert check["will_fill"] is True
    assert check["max_loss"] > 0

    order = place_paper_order(market, payload)
    assert order["status"] == "filled"
    assert order["fill_price"] == market["yes_ask"]

    account = portfolio(isolated_db)
    assert len(account["positions"]) == 1
    assert account["summary"]["open_cost"] > 0

    settle_order(order["id"], "yes")
    score = calibration()
    assert score["count"] == 1
    assert score["brier_score"] == pytest.approx((.92 - 1) ** 2)


def test_safeguard_blocks_oversized_order(isolated_db):
    market = isolated_db[0]
    save_settings({
        "starting_bankroll": 10_000,
        "estimated_fee_per_contract": .01,
        "max_order_cost": 5,
        "max_contracts_per_order": 100,
        "paper_orders_enabled": True,
    })
    payload = {
        "side": "yes",
        "contracts": 20,
        "limit_price": market["yes_ask"],
        "yes_probability": .92,
        "confirm_paper": True,
    }

    assert preflight(market, payload)["blocked"] is True
    with pytest.raises(ValueError, match="exceeds"):
        place_paper_order(market, payload)


def test_alerts_and_relative_value_signals(isolated_db):
    market = isolated_db[0]
    create_alert({
        "ticker": market["ticker"],
        "title": market["title"],
        "condition": "price_above",
        "value": .5,
    })

    evaluated = alerts(isolated_db)
    assert evaluated[0]["triggered"] is True

    signals = relative_value(isolated_db)
    assert signals
    assert any(signal["type"] == "bundle" for signal in signals)


def test_market_decoration_includes_expiration_window(isolated_db):
    decorated = _decorate(isolated_db[0], {}, .01)

    assert decorated["days_to_expiration"] is not None
    assert decorated["days_to_expiration"] > decorated["days_to_close"]
