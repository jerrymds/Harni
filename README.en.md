# Harni

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D26.0.0-green.svg)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D9.0.0%20%2812.18.0%29-orange.svg)](https://pnpm.io/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[繁體中文](README.md) | English

> **Web-based Autonomous Coding Agent IDE — Zero-Install, Browser-First**  
> Open any modern browser to orchestrate multi-agent coding workflows inside a full two-column IDE (Monaco + Diff + Xterm.js), backed by **Git Worktree & OS-level Sandbox (`bubblewrap` / `Seatbelt`) isolation with Checkpoint rollback**, **Background Automations & Self-Hosted Daemon**, **User Lifecycle Hooks**, **SQLite hybrid long-term memory & Dual-Layer Token/Cost Tracking**, a **Headless CLI**, and flexible support for **existing subscription OAuth & local offline models (Ollama / LM Studio / vLLM)**.

![harni-mission-control](docs/assets/harni-mission-control.png)

![harni-subagents](docs/assets/harni-subagents.png)

![harni-swarm-board](docs/assets/harni-swarm-board.png)
---

## Five Core Value Propositions

### 1. Pure Web, Zero-Install IDE (Works on Non-Git Directories Too)
- **A Full IDE in Your Browser**: No local editor extensions required. Includes a two-column workspace, Monaco Editor (multi-language syntax highlighting & Diff viewer), Xterm.js PTY terminal, floating document drawer (`DocumentViewerDrawer` with clickable `file://` line navigation), and conversation turn anchor rail (`TurnAnchorRail`).
- **Keyboard-First & Rich Context**: Features a `Ctrl/Cmd + K` Command Palette, `@` fuzzy file mentions, `/` slash commands (`/swarm`, `/compact`, `/clear`, `/code`, `/ask`, `/memory`, and Skills), an active Follow-up Queue while agents are running, multimodal image/file drag-and-paste, and strict-mode Mermaid diagram rendering (`securityLevel: 'strict'`, zoom, and SVG export).
- **Full-Stack i18n & Desktop Notifications**: Native `en` / `zh-TW` / `zh-CN` UI and synchronized agent response locales, plus browser/desktop notifications and audio cues when tasks complete, await approval, or stall in Swarm mode.
- **Non-Git Directory Compatible**: Regular folders without `.git` work out of the box for browsing, chatting, and editing; only advanced Git features (Worktree isolation, shadow checkpoints, and Git Diff) require a Git repository.

### 2. Multi-Agent Orchestration (Mission Control × Swarm 2.0)
- **Mission Control (`OrchestratorPanel`)**: Centrally monitors active sessions, nested subagent matrices, and the Action Queue (`ask_question` prompts and tool approvals), with per-card collapse and expand/collapse-all controls.
- **Swarm 2.0 Peer Collaboration Board**: Supports task sharding (`tasks`), homogeneous replicas (`n`), multi-channel subscriptions (`@#channel`), `SwarmPlanOverview`, stall detection (`SwarmStallMonitor`, 120s default), zero-cost `swarm_wait` sleep, and hot-swapping member models—all persisted across 4 SQLite tables.
- **Hierarchical Subagents & Strict Orchestration**: Built-in `researcher` (read-only exploration), `coder` (implementation), `reviewer` (review & testing), `architect` (planning), and `self` roles, plus `define_subagent`, context `fork`, and depth/token/timeout circuit breakers. Enabling **Strict Orchestration** enforces automatic `modelTierMap` routing (`researcher` → `fast`, `coder` → `inherit`, `reviewer` → `reasoning`).
- **Reactive Scheduling (`schedule`)**: Supports one-shot timers and 5-field Cron jobs that wake the orchestrator via system notifications without polling.

### 3. Isolation × Verification × Rollback Safety Net ("Why Trust Harni on Production Repos?")
Harni structures safe autonomous coding into three layers:
1. **Back Up & Isolate Before Editing**:
   - **Git Shadow Checkpoints**: Automatically creates `refs/harni/checkpoints/<id>` snapshots (preserving unstaged dirty state) before edits. Restore losslessly from the **Checkpoint Timeline** (cleaning newly created untracked files), or edit-and-resend / `Fork` from any user turn.
   - **Git Worktree Sandboxes**: Isolates tasks on separate branches under `.harni-worktrees/<sessionId>` (sharing `node_modules` via Windows NTFS Junctions / POSIX Symlinks with zero extra disk overhead), with Swarm `share` / `branch` cloning, `autoMergeWorktree`, and one-stop Worktree review in `DiffReviewPanel` to **Accept & Merge**, **Discard**, or **Create PR** via `/api/worktrees/create-pr` (`gh` CLI).
   - **Minimal Dual Modes & Read-Only Guardrails**: Switch between `code` (full autonomous coding) and `ask` (read-only exploration), where file writes and terminal side-effect tools are strictly blocked.
   - **Per-Task / Per-Subagent File Scope Guard (`FileScopeGuard`)**: Specify `writablePaths` (allowed glob/directory whitelist) and `readonlyPaths` (forbidden patterns, taking precedence) via `startTask`, `invoke_subagent`, `swarm (action="add")`, or `.harnirules/sub-agent.md`. Enforces pre-flight blocking and prompt injection via `ToolGuardPlugin`, plus post-execution and pre-merge Git audit that automatically reverts out-of-scope edits while preserving pre-existing baseline dirty files.
   - **OS-Level Sandbox (`OsSandbox`)**: Isolates shell execution via Linux **`bubblewrap` (`bwrap`)** and macOS **`Seatbelt` (`sandbox-exec`)** (fail-closed by default on unsupported platforms). Restricts writes to the workspace, locks `.git/hooks` and `.git/config` read-only, masks sensitive host paths (`~/.ssh`, `~/.aws`, `~/.harni/.master.key`, etc.), isolates `/tmp`, supports three network modes (`disabled` / `allowlist` via a DNS-rebinding-safe proxy / `unrestricted`), and automatically blocks Harni's own localhost server port—configurable via `/api/sandbox/*` and `OsSandboxSection`.
   - **User Lifecycle Hooks (`UserHooksPlugin`)**: Runs custom shell hooks on `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, and `Stop` events. Supports both Harni flat-array and Claude Code event-map formats (`.harni/hooks.json` / `.harni/hooks.local.json`, opt-in workspace trust). Supports exit code `2` blocking, JSON `allow` / `block` / `deny` / `ask` (`ask` penetrates `autoApprove`), `updatedInput` (re-checked by `FileScopeGuard`), `updatedPrompt`, `additionalContext`, `maxStopContinuations` loop capping, and optional OS Sandbox execution—with a visual/JSON editor, templates, one-click test, and execution history (`UserHooksSection`, `/api/hooks/*`).
2. **Self-Healing Loop While Coding**:
   - **Real-Time Syntax & Linter Feedback**: Every `write_file` / `edit_file` triggers fast in-memory TypeScript Compiler AST parsing (< 5ms) and ESLint checks, appending line numbers and fix hints directly to the tool output for immediate self-correction.
   - **Unified 4-Stage Verification & Auto-Repair Loop (`VerificationRunner` + `AutoTestRepairPlugin`)**: Automatically detects and executes the `typecheck` → `lint` → `build` → `test` pipeline across Node.js (`pnpm`/`yarn`/`bun`/`npm`), Rust, Go, and Python with secret-redacted output, feeding failure stacktraces back into the agent loop until all stages pass (with circuit-breaker protection).
   - **Post-Circuit-Breaker Contrastive Probe**: When repairs hit a circuit breaker or face competing hypotheses, `contrastive_probe` runs parallel candidate probes, compares diffs, and arbitrates the best path forward.
3. **Pre-Merge Verification Gate & Diff Review**:
   - **Diff Review & Verification Gate (`DiffReviewPanel`)**: Supports switching review targets across the main workspace, session worktrees, and Swarm worktrees, displaying a top Verification Gate bar with `typecheck` / `lint` / `build` / `test` status badges, durations, one-click full verification, and expandable error summaries alongside modified file stats, side-by-side Monaco Diff views, confirmed single-file reverts, AI-generated commit messages, and direct Worktree **Accept & Merge**, **Discard**, or **Create PR** actions. Worktree merges (`mergeWorktree` and Swarm worktree merge) enforce the verification gate by default (blocking failures with HTTP `422` unless manually overridden with `force: true`).

### 4. Remembers Your Project (Long-Term Memory × Adaptive Experience)
- **Hybrid Retrieval Memory**: Combines SQLite FTS5 (with CJK Bigram tokenization) and vector embeddings via RRF hybrid search (`memory_search`, `memory_save`, `memory_forget`, and the `MemoryManager` UI).
- **Automatic Reflection & Staleness Detection**: Features three-tier reflection (`manual` / `light` / `auto`), pre-compaction memory rescue, episodic recall across past sessions, per-file `git diff` staleness detection, and one-click promotion of memories into `.harnirules/` or `.agents/skills/`.
- **Adaptive Experience Learning**: Extracts structured experience cards (Workflow / Pitfall / Pattern) from successful tasks into SQLite for future injection, while dynamically pruning subagent toolsets to reduce token overhead.

### 5. Subscription OAuth × Local Offline Models
- **Use Your Existing Subscriptions**: Supports Google Antigravity (official OAuth + native `agy acp` + live quota pool monitoring), Anthropic Claude (Pro / Max PKCE), OpenAI (Plus / Pro Codex PKCE), and Google Gemini API (AI Studio 1M context).
- **Run Local Open-Source Models Key-Free & One-Click Local-Only Privacy Mode**: Built-in Ollama support plus one-click LM Studio / vLLM presets with zero API key requirement on `localhost` / `127.0.0.1` for both chat and memory embeddings, paired with a **Local-Only Mode** toggle that hard-blocks all outbound cloud API calls.
- **Multi-Provider Decision Model & Dual-Layer Token / Cost Tracking**: `DecisionService` supports Gemini Decisions and SystemOne-compatible providers (including local Ollama `/v1/systemone`) for subagent intent classification and memory reranking. `UsageTrackingService` tracks **Production (main + subagents)** vs **Decision** tokens and estimated USD cost separately in SQLite (`session_usage`), surfaced in the header `TokenCostPopover`, `DecisionModelStatsPanel`, and `OrchestratorPanel`.

<details>
<summary><strong>Expand for Engine Internals & Architecture Details</strong></summary>

- **8 Built-in Workflow Plugins (`WorkflowPluginManager`)**: `UserHooksPlugin` (user lifecycle hooks for `PreToolUse` / `PostToolUse` / `UserPromptSubmit` / `Stop`), `ToolGuardPlugin`, `GitWorkspacePlugin`, `RulesAndSkillsPlugin`, `ExperienceLearningPlugin`, `SyntaxDiagnosticsPlugin` (single-file TS AST / ESLint), `AutoTestRepairPlugin`, and `RateLimitPlugin` (TPM/RPM/RPD 429 diagnostics & `RateLimitCard`), hot-pluggable via `/api/plugins` and the UI.
- **Multi-Provider Decision Routing & Dual-Layer Usage Ledger**: `DecisionService` manages Gemini Decisions and SystemOne-compatible decision providers with latency/token/cost telemetry; `UsageTrackingService` handles dual-layer (Production vs Decision) token/cost estimation, SQLite hydration, and cross-session aggregation.
- **Antigravity Native ACP Bridge**: `HarniAcpMcpBridge` (In-Process Streamable HTTP MCP Bridge) paired with `AgyAcpSession` / `AgyAcpSessionPool` provides a 300s default turn timeout, 900s `maxActiveToolWaitMs` active-tool guard, `start(signal)` cancellation, Windows `taskkill` timeout cleanup, and periodic `reapTimer` reclamation; native write/exec tools are automatically denied in `ask` mode, Strict Orchestration, or read-only subagents.
- **Full-Stack i18n Negotiation & Prompt Pipeline**: Zero-dependency frontend `useI18n` (11 domain dictionaries, `harni_web_locale`); backend `resolveRequestLocale` negotiating `X-Harni-Locale`, `?lang=`, DB `locale`, and `Accept-Language`; 5-layer `SystemPromptBuilder` (core identity, tool rules, `.harnirules`, memories, experience cards) with 4-tier Context Window resolution; `DynamicSubagentHarness` intent-based tool pruning.
- **Standardized Core Toolset**: `read_file`, `write_file`, `edit_file`, `list_files`, `search_files`, `run_command`, `ask_question`, `invoke_subagent`, `swarm`, `swarm_wait`, `schedule`, `contrastive_probe`, `memory_search`, `memory_save`, `memory_forget`.

</details>

---

## Background Automations & Self-Hosted Daemon (`Automations`)

Harni ships with a full **background automation scheduler and event-trigger system**, plus a completely self-hosted **Headless Automation Daemon** that runs on your local machine, LAN, or private server (no cloud hosting required; see [docs/AUTOMATION_DAEMON.md](docs/AUTOMATION_DAEMON.md) for full deployment guides and system service templates):

- **Resilient Scheduler Engine**: Extends `SchedulerService` with `timezone`, `jitterMs` (random jitter), `missedTriggerPolicy`, and `overlapPolicy`.
- **Event Triggers & Condition Gates**: Supports `file_change` (debounced file watching), `git_push` (Git refs polling or hook trigger), `ci_failure` (CI failure integration), and `webhook` (enforcing `HMAC-SHA256` signatures with `timingSafeEqual` verification), with built-in deduplication (5-minute default) and cooldown (1-minute default) guards. Condition rules are evaluated solely by the lightweight decision model so the primary task prompt executes verbatim (`verbatimPrompt: true`).
- **Multi-Client Management UI & Notifications**:
  - **Web Management Panel (`AutomationsPanel`)**: Includes creation modal, template gallery (`AutomationTemplatesView`), event log (`AutomationEventsView`), notification center (`AutomationNotificationsView`), cost tracking (`AutomationCostView`), live notification banner (`AutomationNotificationBanner`), and full trilingual i18n, accessible via the `Ctrl/Cmd + K` Command Palette.
  - **Native Desktop Notifications & Cross-Module Integration**: The Electron desktop shell (`apps/desktop`) subscribes to `automation:notification` events to emit native OS notifications; supports draft creation (`AutomationDraftService`), budget controls (`automationBudgetUtils`), and AgentBoard sync (`AutomationAgentBoardBridge`).
- **Strict Security Guardrails**: Newly created or imported automations **default to paused (`enabled: false`)**. Unattended runs use narrow permission grants (`permissionGrants`) and permanently block `ask_question`. Write-mode tasks run inside isolated Git Worktrees with mandatory `skipCopyEnv: true` (never copying `.env`), paired with `SecretGuard` strict mode to prevent `.harniignore` negation rules from overriding sensitive file protection.

---

## Local Open-Source Models & Offline Privacy

Harni natively supports local inference engines so you can code and maintain project memory without external API keys:

- **Ollama (Built-in Provider)**:
  - Automatically probes local `/v1/models` and `/api/tags` endpoints to discover installed models (e.g., Qwen, DeepSeek, Llama, gpt-oss).
  - Includes compatibility handling for models returning `content: null` in tool-calling responses.
- **LM Studio / vLLM / Local Custom Endpoints (One-Click Presets)**:
  - Under **Settings → Models → Provider Marketplace (`ProviderModal`)**, attach **LM Studio**, **vLLM**, or any OpenAI/Anthropic-compatible local server in one click.
  - Endpoints on `localhost` / `127.0.0.1` automatically bypass API key requirements.
- **Local Long-Term Memory Embeddings**:
  - `MemoryEmbeddingClient` supports **Ollama** for local vector embeddings alongside local SQLite storage (`~/.harni/harni.db`), enabling fully offline coding and memory retrieval workflows.
- **One-Click Local-Only Privacy Mode (`localOnlyMode`)**:
  - Toggling **Local-Only Mode** under **Settings → Models** locks all cloud providers in the UI and enforces engine-level blocking (`localOnlyGuard` / `LocalOnlyModeError`) across primary chat, subagents/Swarm, memory embeddings, and background memory reflection so no request can leave `localhost` / `127.0.0.1` (Ollama, LM Studio, vLLM, or local endpoints).

---

## Model Providers & Authentication

### Google Antigravity (OAuth / Native ACP / Quota Pool)
1. Go to **Settings → Models** and select **Google Antigravity**.
2. Sign in via official Google OAuth. Harni runs native **ACP mode (`agy acp`)** to bridge Harni tools, Mission Control, and subagent orchestration.
3. Built-in **Antigravity Quota Pool (`AntigravityQuotaPool`)** displays real-time remaining quota percentages and reset countdowns per model group.

### Google Gemini API (AI Studio)
1. Select **Gemini API** and enter your Google AI Studio API key (`AIza...`).
2. Dynamically discovers models via `/v1beta/models` (such as `gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-2.5-flash-lite`) and can serve as the background memory reflection model.

### Anthropic Claude Subscription (Pro / Max)
1. Select **Anthropic Claude** and click **Sign in with Claude** to open the `claude.ai` PKCE authorization page.
2. Paste the returned `code#state` string back into the settings box; credentials are stored encrypted with AES-256-GCM and refreshed automatically.

### OpenAI Subscription (Plus / Pro)
1. Select **OpenAI GPT** and click **Sign in with OpenAI** to authorize your ChatGPT account (redirects back to `localhost:1455`—ensure the port is free).
2. Unlocks subscription Codex models (if a direct OpenAI API key is also saved, the direct API key takes precedence).

### Cloud & Custom Provider Marketplace (`ProviderModal`)
Built-in support also covers OpenRouter and OpenCode, plus one-click marketplace presets for DeepSeek, Groq, xAI, Mistral, or custom compatible gateways.

---

## MCP, Custom Rules & Skills

### Model Context Protocol (MCP)
- **Dual Transport Support**: Supports both local **stdio (JSON-RPC 2.0)** and remote **Streamable HTTP MCP** servers.
- **Full MCP OAuth 2.0 Lifecycle**: Built-in OAuth 2.0 authorization, automatic token refresh, and revocation for protected remote MCP servers, stored in the AES-256-GCM encrypted vault.
- **Visual Management & Hot-Reload**: Includes an MCP management panel, curated marketplace (GitHub, PostgreSQL, Playwright, Codebase Memory, etc.), and config hot-reloading.

### Custom Subagent Rules (`.harnirules/sub-agent.md`)
Create `.harnirules/sub-agent.md` in your workspace root to customize subagent roles, model tiers (`fast` / `inherit` / `reasoning`), and allowed tools:

```markdown
# Subagent Roles & Models

## researcher
- **Model Tier**: `fast`
- **Role**: Codebase deep search and architecture explorer
- **Allowed Tools**: `read_file`, `list_files`, `search_files`
- **Instructions**: Focus on repository-wide search and dependency tracing with exact line references. Strictly never modify files.

## coder
- **Model Tier**: `inherit`
- **Role**: Core implementation and refactoring engineer
- **Allowed Tools**: `read_file`, `write_file`, `edit_file`, `list_files`, `search_files`, `run_command`
- **Writable Paths**: `apps/web/**`, `packages/types/src/ui.ts`
- **Readonly Paths**: `apps/web/package.json`, `*.lock`
- **Instructions**: Follow strict TypeScript conventions and prefer edit_file for targeted changes.
```

### Custom Agent Skills (`.agents/skills/<name>/SKILL.md`)
Harni ships with 15+ built-in SOP skills (`memory-bank`, `git-checkpoint-worktree`, `git-commit-from-memory`, `grill-me`, `code_review`, etc.) and automatically loads custom skills from `.agents/skills/<skill-name>/SKILL.md` (or `.skills/*.md`), triggered directly via `/` slash commands:

```markdown
---
name: api-smoke-check
description: Run typecheck and server tests after API route changes to verify contract compatibility.
category: verification
tools: run_command, read_file
---

# API Smoke Check

1. Run `pnpm typecheck` to verify shared frontend/backend types.
2. Run `pnpm test:server` to validate affected routes and WebSocket events.
3. Inspect any failure traces, fix the root cause, and re-run.
```

---

## Quick Start

### 1. Supported Platforms & Prerequisites
- **Runtime Platforms**:
  - **Web Edition**: Cross-platform across **Windows / macOS / Linux** (any modern browser).
  - **Electron Desktop (`apps/desktop`)**: Full cross-platform packaging support for **Windows (NSIS `.exe`)**, **macOS (`.dmg` / `.zip`, arm64 + x64)**, and **Linux (`.AppImage` / `.deb`, x64)**, complete with an automated GitHub Actions multi-platform build and Draft Release workflow (`.github/workflows/release-desktop.yml`, generating `SHA256SUMS.txt`).
- **Prerequisites**:
  - **Node.js** >= 26.0.0
  - **pnpm** >= 9.0.0 (`pnpm@12.18.0` pinned in `packageManager`)
  - **C/C++ Build Tools** (required to compile the native `node-pty` terminal module):
    - **Windows**: Visual Studio Build Tools ("Desktop development with C++") and Python
    - **Linux / macOS**: `gcc` / `g++` / `make` (or Xcode Command Line Tools) and `python3`

### 2. Installation & Launch
```bash
# Clone the repository
git clone https://github.com/jerrymds/Harni.git
cd Harni

# Copy environment configuration (defaults to secure localhost-only 127.0.0.1 binding)
cp .env.example .env

# Install all workspace dependencies
pnpm install

# Start development servers (Backend on Port 3001 + Web UI on Port 3000)
pnpm dev
```

Open **`http://localhost:3000`** in your browser to start coding with Harni.

```bash
# Build all packages and production bundles
pnpm build

# Package Electron desktop app (auto-detects host OS, or target a specific platform)
pnpm package:desktop
pnpm package:desktop:win
pnpm package:desktop:mac
pnpm package:desktop:linux
```

### 3. Environment Variables Reference

LLM API keys and OAuth tokens are configured in the Web UI Settings and stored AES-256-GCM encrypted in SQLite—you do not need to put LLM keys in `.env`. Use `.env` for server runtime options:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Server bind address; setting `0.0.0.0` for LAN/public access strictly requires `AUTH_TOKEN` |
| `PORT` | `3001` | Backend HTTP and WebSocket listening port |
| `AUTH_TOKEN` | Unset | Access bearer token; mandatory when binding to non-localhost addresses to prevent unauthorized RCE |
| `ALLOW_INSECURE_REMOTE_ACCESS` | `false` | Overrides the `AUTH_TOKEN` requirement on remote bind (**for isolated test environments only—never enable in production**) |
| `WORKSPACE_ROOT` | Current working dir | Default root workspace directory for agent operations |
| `HARNI_ALLOWED_WORKSPACE_ROOTS` | Unset | Allowlist of additional workspace root directories permitted for switching/access (separated by OS path delimiter: `;` on Windows, `:` on macOS/Linux) |
| `HARNI_DB_PATH` | `~/.harni/harni.db` | Path to the SQLite database storing encrypted credentials, sessions, memories, and Swarm state |

### 4. Troubleshooting

- **`node-pty` native module build or runtime failure**:
  - **Windows**: Ensure Visual Studio Build Tools ("Desktop development with C++") and a Windows SDK are installed, then run `pnpm rebuild node-pty` or reinstall dependencies with `pnpm install`.
  - **Linux / macOS**: Verify `python3`, `make`, and C++ compilers are available (`build-essential` on Ubuntu/Debian; `xcode-select --install` on macOS).
- **Antigravity native ACP (`agy acp`) fails to start or times out**:
  - Verify that the Antigravity CLI (`agy`) is installed and available on your system `PATH` (`agy --version`).
  - Ensure your Google OAuth login is active. If a run is aborted mid-flight, Harni's `start(signal)` cancellation, Windows `taskkill` cleanup, and session pool reaper clean up leftover processes before your next turn.

---

## Headless CLI (`@harni/cli`)

Alongside the Web IDE and Electron desktop app, Harni ships a headless CLI (`pnpm cli` / `harni`) for CI/CD pipelines, scripting, and remote server environments:

- **`harni exec`** (or pass prompts via `-p` / stdin): Runs headless autonomous tasks with `text` / `json` / `jsonl` output, `--yes` auto-approval, `--auto-test`, `--local-only`, OS Sandbox, and User Hooks.
- **`harni daemon`** (`start` / `stop` / `status` / `logs`): Starts or manages the self-hosted **Automation Daemon** (supports foreground/background modes, `--port` inbound webhook, `--no-http`, `--no-watch-files`, `--poll-git-ms`, and `--local-only`; see [docs/AUTOMATION_DAEMON.md](docs/AUTOMATION_DAEMON.md)).
- **`harni trigger`**: Manually or programmatically triggers event automations from Git hooks or CI scripts (supports `git_push`, `ci_failure`, `webhook`, `file_change`, and `--format json`).
- **`harni verify`**: Standalone runner for the unified 4-stage verification pipeline (`typecheck`, `lint`, `build`, `test`).
- **`harni sandbox status`**: Reports host OS Sandbox (`bubblewrap` / `Seatbelt`) capabilities and effective configuration.
- **`harni hooks status`**: Displays global, DB, and workspace-detected hook rules and status.

```bash
# Run a headless task with JSONL streaming and auto-verification
pnpm cli exec "Fix type errors in utils.ts and add tests" --format jsonl --yes --auto-test

# Start the self-hosted Automation Daemon in the background (with local webhook port)
pnpm cli daemon start --cwd /path/to/repo --port 4899 --host 127.0.0.1

# Check Daemon status and recent logs, or stop the Daemon
pnpm cli daemon status
pnpm cli daemon logs --lines 100
pnpm cli daemon stop

# Trigger an automation event from a Git hook or CI script
pnpm cli trigger --kind git_push --cwd /path/to/repo --branch main --commit HEAD --format json

# Enable OS Sandbox with a domain allowlist
pnpm cli exec "Install test packages and run suite" --yes --sandbox --sandbox-network allowlist --sandbox-allow-domain registry.npmjs.org

# Load a custom Hooks configuration file
pnpm cli exec "Refactor API routes" --yes --hooks-config .harni/hooks.json

# Run the standalone 4-stage verification pipeline
pnpm cli verify --stages typecheck,lint,test
```

---

## Security & Defense in Depth

> [!CAUTION]
> Harni can execute terminal commands (PTY) and read/write workspace files:
> - **Localhost Isolation by Default**: The server binds strictly to `127.0.0.1`.
> - **Mandatory Auth for Remote Binding**: Binding to `0.0.0.0` requires a strong `AUTH_TOKEN` in `.env` or startup is blocked.
> - See [SECURITY.md](SECURITY.md) for responsible vulnerability disclosure.

**Implemented Defense-in-Depth Controls**:
- **Encrypted Vault & Atomic Transactions**: API keys, OAuth tokens, and MCP OAuth credentials are encrypted via PBKDF2/Scrypt + **AES-256-GCM** in local SQLite (`~/.harni/harni.db`) with `runInTransaction` atomicity.
- **SSRF, DNS Rebinding & CSRF Protection**: Blocks cloud metadata (`169.254.169.254`, etc.) and link-local addresses against **SSRF** with strict IPv4/IPv6 CIDR parsing (`ipUtils.ts`), validates loopback `Host` headers (`isTrustedLoopbackHostHeader`) against DNS rebinding, rejects cross-origin / `Sec-Fetch-Site: cross-site` state-changing and side-effectful GET requests, enforces a **WebSocket Origin allowlist**, and uses **timing-safe token comparison**.
- **OS Sandbox, Electron Ephemeral Auth Token & Child Env Isolation**: Electron generates a per-launch 32-byte `desktopAuthToken` injected into local API/WS requests via `session.webRequest` (and blocks `will-attach-webview`); spawned terminal, MCP, hook, and sandbox child processes strip sensitive host credentials via `stripSensitiveChildEnv`.
- **DoS / OOM Stream Guard**: Counts incoming HTTP request streams in real time, aborting payloads exceeding the 10MB hard limit with `413 Payload Too Large`.
- **Path & Boundary Guards**: Defends against dangling symlinks and directory traversal (`pathSecurity.ts`), enforces workspace root allowlists (`workspaceSecurity.ts`), redacts sensitive URL tokens in the frontend (`safeUrlTransform` / `redactUrlToken`), and restricts Electron `openExternal` schemes.
- **Secret File Protection & Output Redaction (`SecretGuard`)**: Built-in `SecretGuard` blocks `read_file`, `write_file`, and `edit_file` from accessing `.env`, `.env.*` (excluding templates like `.env.example`, `.env.sample`, `.env.template`, and `.env.dist`), private keys/certificates (`*.pem`, `*.key`, `id_rsa`, `secrets.json`, `credentials.json`, `service-account*.json`, `.npmrc`, etc.), and `.harniignore` rules (supporting `!pattern` overrides), while uniformly applying `.harniignore`, `.gitignore`, and secret filtering to both `list_files` and `search_files`. Strict automation mode sets `allowIgnoreNegationOverride: false` to prevent `.harniignore` negation patterns from overriding sensitive file protection. High-risk credentials (API keys, tokens, `Bearer` headers, PEM private key blocks, database URLs with passwords, and sensitive env assignments) are automatically redacted via `redactSecrets()` in `run_command` and `ToolGuardPlugin`.
- **Per-Task / Per-Subagent File Scope Guard (`FileScopeGuard`)**: Enforces `writablePaths` / `readonlyPaths` boundaries with two-layer protection—pre-flight blocking and prompt injection in `ToolGuardPlugin`, plus automatic post-execution and pre-merge Git revert for any out-of-scope changes (including `run_command` side effects) while preserving pre-existing baseline dirty files.
- **Worktree Boundary Disclosure**: Creating an interactive isolated Git worktree copies gitignored `.env` files so local project tests can run directly, but LLM file tools (`read_file`, `write_file`, `edit_file`, `list_files`, `search_files`) cannot read, modify, or enumerate those files, and tool outputs are scrubbed by `redactSecrets()`. **Background automation worktrees strictly enforce `skipCopyEnv: true` and never copy `.env`.**

---

## System Architecture (Monorepo)

Harni is built as a strict-mode TypeScript **pnpm Monorepo**:

```
harni/
├── packages/
│   ├── types/               # Shared TypeScript contracts (WebSocket/Automation/Swarm/Memory/Verification/FileScope/Worktree/Quota/Sandbox/Hooks/Pricing/Usage/i18n) & zero-dependency localOnly / ipUtils guards
│   ├── agent-core/          # Autonomous Coding Agent engine (state machine, Automation Daemon, Subagents, Swarm 2.0, Memory, Scheduler, 8 Plugins, Harness, ACP Bridge, VerificationRunner, OS Sandbox, User Hooks, Dual-Layer Usage, SecretGuard, FileScopeGuard, LocalOnlyGuard, Git/PR, MCP)
│   └── cli/                 # Headless CLI package (@harni/cli: exec, daemon, trigger, verify, sandbox status, hooks status)
└── apps/
    ├── server/              # Node.js HTTP (DoS/SSRF/CSRF/DNS Rebinding guards) + WebSocket + PTY + SQLite encrypted vault/automation/memory/usage/Swarm persistence + modular routers
    ├── web/                 # React 19 + Vite + TailwindCSS + Monaco + Xterm.js + Mission Control + AutomationsPanel + Diff Review + TokenCostPopover + OS Sandbox/Hooks UI + MemoryManager
    └── desktop/             # Electron 37 cross-platform desktop shell (Windows NSIS / macOS dmg+zip / Linux AppImage+deb packaging, ephemeral desktopAuthToken, native OS notifications, shared ~/.harni/harni.db & app icons)
```

```mermaid
graph TD
    subgraph Browser["Web Frontend (apps/web)"]
        UI_Chat["Chat & Thinking Panel<br/>(Thinking Chain, TurnAnchorRail, BranchDropdown)"]
        UI_MC["OrchestratorPanel (Mission Control)<br/>(Cross-Session Orchestration & Swarm 2.0)"]
        UI_Drawer["DocumentViewerDrawer<br/>(Markdown Preview, file:// Line Jump)"]
        UI_Question["Question Card & RateLimit<br/>(Interactive Prompts, 429 Diagnostics, Quota Pool)"]
        UI_Editor["Monaco Editor & Diff Review<br/>(Multi-Language Highlight, Verification Gate, Worktree Merge/PR & Revert)"]
        UI_Tree["File Explorer & Xterm.js<br/>(Project Tree, Diagnostics & Terminal)"]
        UI_MCP["MCP, ProviderModal & MemoryManager<br/>(Tool Servers, Local/Cloud Providers & Memory)"]
    end

    subgraph Server["Backend Server (apps/server)"]
        WS_Gateway["WebSocket Gateway<br/>(Origin Allowlist, Multi-Session Routing, Events)"]
        Router_Mod["Modular Routers & Security Guard<br/>(10MB DoS Guard, SSRF Guard, Timing-safe Auth)"]
        DB_Service["SQLite Encrypted Vault & Store<br/>(AES-256-GCM Vault, Swarm Tables, runInTransaction)"]
        FS_Service["Workspace FS & Security<br/>(File I/O, workspaceSecurity Allowlist)"]
        PTY_Service["Terminal PTY Service<br/>(node-pty Pseudo-Terminal)"]
    end

    subgraph AgentCore["Agent Core Engine (packages/agent-core)"]
        Session_Tasks["Multi-Session Task Manager<br/>(Session Isolation & Background Queues)"]
        State_Machine["Task State Machine<br/>(code/ask Modes, Tool Calls, Self-Healing Loop)"]
        Plugin_Mgr["WorkflowPluginManager<br/>(ToolGuard/UserHooks & 8 Plugins)"]
        Subagent_Mgr["Subagent Orchestrator<br/>(Strict Orchestration, modelTierMap, Fork, Worktree)"]
        Swarm_Sched["Scheduler, SwarmBoard & StallMonitor<br/>(Cron/Timer, Multi-Channel Board, swarm_wait)"]
        Memory_Sys["Long-Term Memory & Dual-Layer Usage<br/>(SQLite FTS5, RRF, DecisionService, UsageTracking)"]
        Harness_Exp["Harness & ExperienceManager<br/>(Tool Pruning, Experience Cards, ContrastiveProbe)"]
        ACP_Bridge["HarniAcpMcpBridge & AgyAcpSessionPool<br/>(Antigravity ACP MCP Bridge & Pool Reaper)"]
        Auto_Tester["Unified Verification & OS Sandbox<br/>(typecheck/lint/build/test, bubblewrap/Seatbelt)"]
        Git_Checkpoint["Git Checkpoint Service<br/>(Shadow Snapshots, Worktree Clone, Auto-Merge & PR Creation)"]
        MCP_Client["MCP Client / Manager<br/>(stdio / Streamable HTTP + OAuth 2.0)"]
        LLM_Adapter["Multi-Provider Adapters & Local-Only Guard<br/>(Antigravity ACP, Gemini, Claude, OpenAI, Ollama/LM Studio/vLLM)"]
    end

    UI_Chat <-->|WebSocket| WS_Gateway
    UI_MC <-->|WebSocket| WS_Gateway
    UI_Drawer <-->|WebSocket| WS_Gateway
    UI_Question <-->|WebSocket| WS_Gateway
    UI_Editor <-->|WebSocket| WS_Gateway
    UI_Tree <-->|WebSocket| WS_Gateway
    UI_MCP <-->|REST API| Router_Mod

    WS_Gateway <--> Session_Tasks
    Session_Tasks --> State_Machine
    Router_Mod <--> DB_Service
    WS_Gateway <--> FS_Service
    WS_Gateway <--> PTY_Service

    State_Machine --> Plugin_Mgr
    State_Machine --> Subagent_Mgr
    State_Machine --> Swarm_Sched
    State_Machine --> Memory_Sys
    State_Machine --> Harness_Exp
    State_Machine --> ACP_Bridge
    State_Machine --> Auto_Tester
    State_Machine --> Git_Checkpoint
    State_Machine --> MCP_Client
    State_Machine --> LLM_Adapter
```

### Package Structure

<details>
<summary><strong>Expand to view Monorepo package responsibilities</strong></summary>

| Package | Description |
| :--- | :--- |
| **`packages/types`** (`@harni/types`) | Shared TypeScript contracts, WebSocket event protocols (`ServerToClientEvents`, `ClientToServerEvents`), Automation (scheduling policies, `automation:*` events), Subagent, Swarm 2.0, Memory, Schedule, WorkflowPlugin, VerificationReport, FileScopePolicy, WorktreeTarget / PR, AntigravityQuota, OsSandbox, UserHooks, Pricing / Usage, DecisionModel, i18n types (`AppLocale`, `i18n.ts`), and zero-dependency guards (`localOnly.ts`, `ipUtils.ts`) |
| **`packages/agent-core`** (`@harni/agent-core`) | Autonomous Coding Agent core: task state machine (`engine.ts`), background automation & self-hosted Daemon (`automation/`: Service, Runner, SQLite Store, Event/Condition, Permission Guard, Notification, Draft, Templates, AgentBoard Bridge, Budget utils), 5-layer prompt builder (`prompts/`), 8 lifecycle plugins (including `UserHooksPlugin`), hierarchical subagents & Strict Orchestration (`subagents/`), hybrid long-term memory with Ollama embeddings (`memory/`), dual-layer token/cost tracking (`usage/`), multi-provider decision service (`decision/`), OS Sandbox & network proxy (`sandbox/`), User Lifecycle Hooks (`hooks/`), dynamic pruning & contrastive probe (`harness/`), enhanced Cron/Timer scheduler & Swarm 2.0 (`scheduler/`, `swarm/`), stdio / Streamable HTTP + OAuth 2.0 MCP (`mcp/`), ACP bridge & local/cloud provider adapters (`providers/`), unified 4-stage `VerificationRunner` & TS AST/ESLint diagnostics (`testing/`, `diagnostics/`), Git shadow checkpoints, Worktrees (with `skipCopyEnv` & `getDiffPreview`) & one-click PR creation (`git/`), standardized tools (`tools/`), and `SecretGuard` (with `allowIgnoreNegationOverride` strict mode) / `FileScopeGuard` / `LocalOnlyGuard` / rate-limit utilities (`utils/`) |
| **`packages/cli`** (`@harni/cli`) | Headless CLI (`harni exec`, `harni daemon`, `harni trigger`, `harni verify`, `harni sandbox status`, `harni hooks status`) with `text` / `json` / `jsonl` output, read-only DB credential resolution with `.env` exfiltration checks, OS Sandbox, and User Hooks integration |
| **`apps/server`** (`@harni/server`) | Node.js HTTP + WebSocket + `node-pty` server, SQLite AES-256-GCM encrypted vault & automation/Swarm/`session_usage` persistence (`runInTransaction`), full-stack i18n negotiation (`i18n/`), `workspaceSecurity.ts` allowlist, SSRF / DNS Rebinding / CSRF / WebSocket Origin guards, timing-safe token comparison, 10MB stream DoS protection, `AntigravityQuotaService`, `ModelService` (including Ollama / Gemini discovery), and `/api/automations/*` (including HMAC inbound webhook), `/api/sandbox/*`, `/api/hooks/*`, `/api/decision/usage*`, `/api/verification/*`, and `/api/worktrees*` (including `create-pr`) routes |
| **`apps/web`** (`@harni/web`) | React 19 + Vite + TailwindCSS web IDE integrating Monaco Editor / Diff, Xterm.js, zero-dependency `useI18n`, Mission Control / Swarm 2.0 (`OrchestratorPanel`, `OrchestratorInspector`), `AutomationsPanel` (templates/events/notifications/cost/creation modal/notification banner), `TokenCostPopover`, `DecisionModelStatsPanel`, `OsSandboxSection`, `UserHooksSection`, `DiffReviewPanel`, `CommandPalette`, `MermaidBlock`, `CheckpointTimelineDropdown`, `TurnAnchorRail`, `DocumentViewerDrawer`, `MemoryManager`, `ProviderModal`, `AntigravityQuotaPool`, `SubagentPanel`, `QuestionCard`, `RateLimitCard`, and MCP panel |
| **`apps/desktop`** (`@harni/desktop`) | Electron 37 cross-platform desktop shell supporting **Windows (NSIS `.exe`)**, **macOS (`.dmg` / `.zip`, arm64 + x64)**, and **Linux (`.AppImage` / `.deb`, x64)** packaging via `scripts/package-desktop.mjs` and `apps/desktop/scripts/dist.mjs`, bundled cross-platform app icons (`apps/desktop/build/`), per-launch ephemeral `desktopAuthToken` injection, `will-attach-webview` blocking, native OS notifications via `automation:notification`, shared local SQLite storage (`~/.harni/harni.db`), localized startup error dialogs (`resolveDesktopLocale`), and `openExternal` scheme allowlisting |

</details>

---

## Running Automated Tests

Harni uses **Vitest** for multi-tier automated testing and static checks:

```bash
# Run the full test suite
pnpm test

# Run tests per workspace package
pnpm test:core
pnpm test:cli
pnpm test:server
pnpm test:web

# Generate coverage report
pnpm test:coverage

# TypeScript typechecking and ESLint checks
pnpm typecheck
pnpm lint
```

---

## Community & Security

Contributions, issues, and pull requests are welcome!
- **Contributing Guide**: Read [CONTRIBUTING.md](CONTRIBUTING.md) for development standards and PR guidelines.
- **Security Policy**: See [SECURITY.md](SECURITY.md) for responsible vulnerability reporting.

---

## License

Licensed under the [MIT License](LICENSE).
