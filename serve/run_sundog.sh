#!/bin/bash
set -euo pipefail

VERSION="${1:-0.2}"
PORT="${SUNDOG_PORT:-8199}"
HOST="${SUNDOG_HOST:-127.0.0.1}"
MODELS_DIR="${SUNDOG_MODELS_DIR:-./models}"
ADAPTERS_DIR="${SUNDOG_ADAPTERS_DIR:-./adapters}"

case "$VERSION" in
  0.1)
    MODEL="$MODELS_DIR/sundog-0.1-mlx-4bit"
    exec python3 -m mlx_lm server --model "$MODEL" --host "$HOST" --port "$PORT" --temp 0.0
    ;;
  0.2)
    MODEL="$MODELS_DIR/Qwen3.5-35B-A3B-4bit"
    ADAPTER="$ADAPTERS_DIR/sundog-0.2"
    exec python3 -m mlx_lm server --model "$MODEL" --adapter-path "$ADAPTER" --host "$HOST" --port "$PORT" --temp 0.0
    ;;
  0.3)
    MODEL="$MODELS_DIR/gemma-4-26B-A4B-it-QAT-MLX-4bit"
    ADAPTER="$ADAPTERS_DIR/sundog-0.3"
    exec python3 -m mlx_lm server --model "$MODEL" --adapter-path "$ADAPTER" --host "$HOST" --port "$PORT" --temp 0.0
    ;;
  *)
    echo "Usage: ./serve/run_sundog.sh [0.1|0.2|0.3]" >&2
    exit 1
    ;;
esac
