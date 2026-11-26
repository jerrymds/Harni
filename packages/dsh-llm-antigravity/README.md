# dsh-llm-antigravity

DeepSeek Harness (`dsh`) LLM provider bundle plugin that connects directly to the local **Antigravity CLI (`agy acp`)** over newline-delimited JSON-RPC 2.0 stdio — ported from Harni's Antigravity ACP direct-connection engine.

## Features

- **Zero API Key Required**: Uses your local `agy` CLI OAuth session (`agy acp --login`).
- **Warm Session Pooling**: Reuses persistent `agy acp` subprocesses across conversation turns via `AgyAcpSessionPool` (LRU eviction + idle TTL).
- **Direct Tool-Loop Integration**: Runs in `direct` mode (`disableBuiltInTools: true`) by default so DeepSeek Harness's own agent loop and sandboxed tool executors own every tool call (`Calling tool <name> with arguments: {...}` is streamed as structured `tool-call` blocks without leaking raw JSON into visible prose).
- **Live Model Discovery**: Implements `listModels()`, `resolveModel()`, and `registerModelDiscovery()` via `agy models` CLI probing merged with curated Gemini 3.8, Claude 3.5 (ACP), and GPT-OSS 120B (ACP) defaults.
- **Cordis Lifecycle Cleanups**: Automatically closes all pooled `agy acp` child processes when the plugin unloads or reloads.

## Installation in DeepSeek Harness (`dsh`)

### 1. Build the Plugin

```bash
pnpm --filter dsh-llm-antigravity build
```

### 2. Install into a `dsh` Profile

```bash
dsh plugin --profile web add link:D:/Work/Project/Harni/packages/dsh-llm-antigravity
```

Or load temporarily using a `--patch` overlay (`cordis.patch.yml`):

```yaml
- insert:
    - id: llm-antigravity
      name: D:/Work/Project/Harni/packages/dsh-llm-antigravity/lib/index.js
      config:
        providers:
          - antigravity
        reasoningEffort: medium
        mode: direct
```

Then start `dsh`:

```bash
dsh web --patch ./cordis.patch.yml
```

## Configuration (`cordis.patch.yml`)

```yaml
- id: llm-antigravity
  name: dsh-llm-antigravity
  config:
    providers:
      - antigravity
    displayName: Antigravity (ACP)
    mode: direct # 'direct' (dsh executes tools) or 'acp' (agy native tools enabled)
    reasoningEffort: medium # off | low | medium | high
    dangerouslySkipPermissions: true
    streamIdleTimeoutMs: 300000
    startupTimeoutMs: 30000
    # agyPath: /custom/path/to/agy
    # geminiDir: "" # empty string disables --gemini-dir isolation
```

In your `agent-loop` config, select `provider: antigravity` and e.g. `model: gemini-3.8-flash` or `model: claude-sonnet-5-5:acp`.
