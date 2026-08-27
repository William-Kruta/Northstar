from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from .database import init_db
from .services import (
    MarketService,
    alerts,
    calibration,
    cancel_order,
    create_alert,
    delete_alert,
    history_for,
    market_search_url,
    place_paper_order,
    portfolio,
    preflight,
    relative_value,
    research_for,
    save_research,
    save_settings,
    settings,
    settle_order,
    toggle_alert,
)


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="Kalshi Paper Terminal",
    description="Paper-only market research, screening, and portfolio analytics.",
    version="0.1.0",
    lifespan=lifespan,
)
market_service = MarketService()


class ResearchPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    yes_probability: float | None = Field(default=None, ge=0, le=1)
    probability_low: float | None = Field(default=None, ge=0, le=1)
    probability_high: float | None = Field(default=None, ge=0, le=1)
    confidence: Literal["low", "medium", "high"] = "medium"
    thesis: str = ""
    counter_thesis: str = ""
    catalysts: str = ""
    invalidation: str = ""
    notes: str = ""


class PaperOrderPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticker: str = Field(min_length=1)
    side: Literal["yes", "no"]
    contracts: int = Field(ge=1, le=1_000_000)
    limit_price: float = Field(gt=0, lt=1)
    yes_probability: float | None = Field(default=None, ge=0, le=1)
    confirm_paper: bool = False


class ResolvePayload(BaseModel):
    outcome: Literal["yes", "no"]


class AlertPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticker: str = Field(min_length=1)
    title: str = Field(min_length=1)
    condition: Literal["price_above", "price_below", "spread_below", "volume_above", "edge_above"]
    value: float = Field(ge=0)


class SettingsPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    starting_bankroll: float = Field(gt=0, le=100_000_000)
    estimated_fee_per_contract: float = Field(ge=0, le=1)
    max_order_cost: float = Field(gt=0, le=100_000_000)
    max_contracts_per_order: int = Field(ge=1, le=1_000_000)
    paper_orders_enabled: bool = True


@app.get("/api/health")
def health() -> dict:
    return {"ok": True, "paper_only": True, "service": "kalshi-paper-terminal"}


@app.get("/api/markets")
async def markets(force: bool = Query(False)) -> dict:
    items, status = await market_service.get_markets(force=force)
    return {"markets": items, "status": status}


@app.get("/api/markets/{ticker}")
async def market_detail(ticker: str) -> dict:
    market = await market_service.get_market(ticker)
    if not market:
        raise HTTPException(status_code=404, detail="Market not found in the current feed")
    all_markets, status = await market_service.get_markets()
    related = [item for item in all_markets if item["event_ticker"] == market["event_ticker"] and item["ticker"] != ticker]
    return {
        "market": market,
        "research": research_for(ticker),
        "history": history_for(ticker),
        "related": related,
        "research_url": market_search_url(market["title"]),
        "status": status,
    }


@app.put("/api/research/{ticker}")
def update_research(ticker: str, payload: ResearchPayload) -> dict:
    data = payload.model_dump()
    if data["probability_low"] is not None and data["yes_probability"] is not None and data["probability_low"] > data["yes_probability"]:
        raise HTTPException(status_code=422, detail="Low estimate cannot exceed the base estimate")
    if data["probability_high"] is not None and data["yes_probability"] is not None and data["probability_high"] < data["yes_probability"]:
        raise HTTPException(status_code=422, detail="High estimate cannot be below the base estimate")
    return save_research(ticker, data)


@app.get("/api/relative-value")
async def relative_value_api() -> dict:
    items, status = await market_service.get_markets()
    return {"signals": relative_value(items), "status": status}


@app.post("/api/paper/preflight")
async def paper_preflight(payload: PaperOrderPayload) -> dict:
    market = await market_service.get_market(payload.ticker)
    if not market:
        raise HTTPException(status_code=404, detail="Market not found")
    return preflight(market, payload.model_dump())


@app.post("/api/paper/orders", status_code=201)
async def create_paper_order(payload: PaperOrderPayload) -> dict:
    market = await market_service.get_market(payload.ticker)
    if not market:
        raise HTTPException(status_code=404, detail="Market not found")
    try:
        return place_paper_order(market, payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/paper/orders/{order_id}/cancel")
def cancel_paper_order(order_id: int) -> dict:
    try:
        return cancel_order(order_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/paper/orders/{order_id}/resolve")
def resolve_paper_order(order_id: int, payload: ResolvePayload) -> dict:
    try:
        return settle_order(order_id, payload.outcome)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get("/api/portfolio")
async def paper_portfolio() -> dict:
    items, status = await market_service.get_markets()
    return {**portfolio(items), "status": status}


@app.get("/api/calibration")
def calibration_api() -> dict:
    return calibration()


@app.get("/api/alerts")
async def alerts_api() -> dict:
    items, status = await market_service.get_markets()
    return {"alerts": alerts(items), "status": status}


@app.post("/api/alerts", status_code=201)
def create_alert_api(payload: AlertPayload) -> dict:
    return create_alert(payload.model_dump())


@app.post("/api/alerts/{alert_id}/toggle")
def toggle_alert_api(alert_id: int) -> dict:
    try:
        return toggle_alert(alert_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.delete("/api/alerts/{alert_id}", status_code=204)
def delete_alert_api(alert_id: int) -> JSONResponse:
    delete_alert(alert_id)
    return JSONResponse(status_code=204, content=None)


@app.get("/api/settings")
def settings_api() -> dict:
    return settings()


@app.put("/api/settings")
def update_settings(payload: SettingsPayload) -> dict:
    return save_settings(payload.model_dump())


static_dir = Path(__file__).parent / "static"
app.mount("/", StaticFiles(directory=static_dir, html=True), name="static")

