#!/bin/bash
set -euo pipefail

VERSION="${1:-0.7}"
PORT="${SUNDOG_PORT:-8199}"
HOST="${SUNDOG_HOST:-127.0.0.1}"
MODELS_DIR="${SUNDOG_MODELS_DIR:-./models}"
ADAPTERS_DIR="${SUNDOG_ADAPTERS_DIR:-./adapters}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

case "$VERSION" in
  0.7)
    exec node "$ROOT_DIR/runtime/server.mjs"
    ;;
  0.7-build)
    MODEL="${SUNDOG_MODEL:-mlx-community/Qwen3.5-35B-A3B-4bit}"
    ADAPTER="$ADAPTERS_DIR/sundog-0.7-build"
    exec python3 -m mlx_lm server --model "$MODEL" --adapter-path "$ADAPTER" --host "$HOST" --port "$PORT" --temp 0.0
    ;;
  0.7-field)
    MODEL="${SUNDOG_MODEL:-mlx-community/Qwen3.5-35B-A3B-4bit}"
    ADAPTER="$ADAPTERS_DIR/sundog-0.7-field"
    exec python3 -m mlx_lm server --model "$MODEL" --adapter-path "$ADAPTER" --host "$HOST" --port "$PORT" --temp 0.0
    ;;
  0.4-build)
    MODEL="${SUNDOG_MODEL:-mlx-community/Qwen3.5-35B-A3B-4bit}"
    ADAPTER="$ADAPTERS_DIR/sundog-0.4-build"
    exec python3 -m mlx_lm server --model "$MODEL" --adapter-path "$ADAPTER" --host "$HOST" --port "$PORT" --temp 0.0
    ;;
  0.3)
    MODEL="${SUNDOG_MODEL:-mlx-community/gemma-4-26b-a4b-it-4bit}"
    ADAPTER="$ADAPTERS_DIR/sundog-0.3-workers"
    exec python3 -m mlx_lm server --model "$MODEL" --adapter-path "$ADAPTER" --host "$HOST" --port "$PORT" --temp 0.0
    ;;
  0.2)
    MODEL="${SUNDOG_MODEL:-mlx-community/Qwen3.5-35B-A3B-4bit}"
    ADAPTER="$ADAPTERS_DIR/sundog-0.2-cli"
    exec python3 -m mlx_lm server --model "$MODEL" --adapter-path "$ADAPTER" --host "$HOST" --port "$PORT" --temp 0.0
    ;;
  0.1)
    MODEL="$MODELS_DIR/sundog-0.1-mlx-4bit"
    exec python3 -m mlx_lm server --model "$MODEL" --host "$HOST" --port "$PORT" --temp 0.0
    ;;
  *)
    echo "Usage: ./serve/run_sundog.sh [0.7|0.7-build|0.7-field|0.4-build|0.3|0.2|0.1]" >&2
    exit 1
    ;;
esac
