from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path


DEFAULT_DB = Path(__file__).resolve().parent.parent / "data" / "kalshi_paper.db"


def database_path() -> Path:
    return Path(os.getenv("KALSHI_PAPER_DB", DEFAULT_DB))


@contextmanager
def connect():
    path = database_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    finally:
        connection.close()


SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    starting_bankroll REAL NOT NULL DEFAULT 10000,
    estimated_fee_per_contract REAL NOT NULL DEFAULT 0.01,
    max_order_cost REAL NOT NULL DEFAULT 1000,
    max_contracts_per_order INTEGER NOT NULL DEFAULT 1000,
    paper_orders_enabled INTEGER NOT NULL DEFAULT 1
);

INSERT OR IGNORE INTO settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS research_notes (
    ticker TEXT PRIMARY KEY,
    yes_probability REAL,
    probability_low REAL,
    probability_high REAL,
    confidence TEXT NOT NULL DEFAULT 'medium',
    thesis TEXT NOT NULL DEFAULT '',
    counter_thesis TEXT NOT NULL DEFAULT '',
    catalysts TEXT NOT NULL DEFAULT '',
    invalidation TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS paper_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    event_ticker TEXT NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    settlement_source TEXT NOT NULL DEFAULT '',
    side TEXT NOT NULL CHECK (side IN ('yes', 'no')),
    contracts INTEGER NOT NULL CHECK (contracts > 0),
    limit_price REAL NOT NULL CHECK (limit_price >= 0 AND limit_price <= 1),
    fill_price REAL,
    yes_probability REAL,
    status TEXT NOT NULL CHECK (status IN ('working', 'filled', 'cancelled', 'settled')),
    outcome TEXT CHECK (outcome IN ('yes', 'no') OR outcome IS NULL),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    filled_at TEXT,
    settled_at TEXT
);

CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    title TEXT NOT NULL,
    condition TEXT NOT NULL CHECK (condition IN ('price_above', 'price_below', 'spread_below', 'volume_above', 'edge_above')),
    value REAL NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS market_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    yes_bid REAL,
    yes_ask REAL,
    no_bid REAL,
    no_ask REAL,
    last_price REAL,
    volume REAL
);

CREATE INDEX IF NOT EXISTS idx_snapshots_ticker_time ON market_snapshots (ticker, captured_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON paper_orders (status);
"""


def init_db() -> None:
    with connect() as connection:
        connection.executescript(SCHEMA)


def row_dict(row: sqlite3.Row | None) -> dict | None:
    return dict(row) if row is not None else None

