#!/usr/bin/env bash

set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$script_dir"

paper_host="${KALSHI_PAPER_HOST:-127.0.0.1}"
paper_port="${KALSHI_PAPER_PORT:-8000}"

echo "Starting Northstar Kalshi Paper Terminal"
echo "Open http://${paper_host}:${paper_port} in your browser"

if command -v uv >/dev/null 2>&1; then
    exec uv run python -m uvicorn kalshi_paper.app:app \
        --host "$paper_host" \
        --port "$paper_port"
fi

if python -c 'import fastapi, httpx, uvicorn' >/dev/null 2>&1; then
    exec python -m uvicorn kalshi_paper.app:app \
        --host "$paper_host" \
        --port "$paper_port"
fi

echo "Missing Python dependencies." >&2
echo "Install uv, then run: uv sync" >&2
exit 1
