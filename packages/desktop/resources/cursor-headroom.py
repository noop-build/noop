"""Filter one completed Cursor Shell display. No provider requests or proxy."""

import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory


def offline(event, args):
    # tiktoken can try to download a missing vocabulary even in SDK offline mode.
    if event in ("socket.connect", "socket.getaddrinfo"):
        raise OSError("Headroom runs offline")


def transform(profile, raw, state, original=None):
    sys.addaudithook(offline)
    os.environ.update(
        HEADROOM_OFFLINE="1", HEADROOM_BEACON="off", HEADROOM_TELEMETRY="off",
        HEADROOM_WORKSPACE_DIR=state, HEADROOM_CONFIG_DIR=state,
        TIKTOKEN_CACHE_DIR=str(Path(sys.prefix) / "tokenizer"),
        LITELLM_LOCAL_MODEL_COST_MAP="True", HF_HUB_OFFLINE="1",
    )
    from headroom.agent_savings import get_agent_savings_profile
    from headroom import compress
    import tiktoken

    policy = get_agent_savings_profile(profile)
    if policy.name != profile:
        raise ValueError("Unrecognized Headroom profile")
    os.environ.update(policy.proxy_env())
    encoding = tiktoken.get_encoding("o200k_base")
    if raw is None:
        from importlib.metadata import version
        if version("headroom-ai") != "0.46.0":
            raise RuntimeError("Run prepare-headroom.sh to install Headroom 0.46.0")
        return

    text = original.decode("utf-8")
    tool = {"name": "Shell", "arguments": raw.with_suffix(".json").read_text()}
    messages = [
        {"role": "assistant", "content": None, "tool_calls": [
            {"id": "shell", "type": "function", "function": tool},
        ]},
        {"role": "tool", "tool_call_id": "shell", "content": text},
    ]
    # model selects the local tokenizer only. Cursor owns the actual model route.
    result = compress(messages, model="gpt-4o", savings_profile=profile)
    output = result.messages[-1]["content"]
    if not output or output == text:
        return original
    # Give the agent the entire original, including any CCR fields, without MCP.
    display = f'[Full stdout including CCR: cat "$NOOP_HEADROOM_DIR/{raw.name}"]\n{output}'
    if len(encoding.encode_ordinary(display)) >= len(encoding.encode_ordinary(text)):
        return original
    return display.encode("utf-8")


def main(profile, status, filename=None):
    if status == "--check":
        with TemporaryDirectory() as state:
            transform(profile, None, state)
        return 0

    raw = Path(filename)
    # Preserve failures, binary data and short results. Headroom 0.46 protects
    # shell displays under 2,000 characters, so skip SDK startup for small files.
    data = raw.read_bytes()
    if int(status) == 0 and len(data) >= 2000 and b"\0" not in data:
        try:
            with TemporaryDirectory(dir=raw.parent) as state:
                data = transform(profile, raw, state, data)
        except UnicodeDecodeError:
            pass
        except Exception as error:
            print(f"Headroom skipped: {type(error).__name__}", file=sys.stderr)
    sys.stdout.buffer.write(data)
    return int(status)


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
