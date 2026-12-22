#!/bin/sh
# Optional local SDK for Cursor Shell. Keep the agent's interpreter and PATH unchanged.
set -eu
version=0.46.0
root="$HOME/.cache/noop/headroom/$version"
python3 -m venv "$root"
"$root/bin/python3" -m pip install --disable-pip-version-check --only-binary=:all: "headroom-ai==$version"
# Fetch the verified tokenizer vocabulary now, never during a task.
TIKTOKEN_CACHE_DIR="$root/tokenizer" "$root/bin/python3" -I -c 'import tiktoken; tiktoken.get_encoding("o200k_base")'
