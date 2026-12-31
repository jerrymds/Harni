# Harni

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D26.0.0-green.svg)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D9.0.0%20%2812.18.0%29-orange.svg)](https://pnpm.io/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

繁體中文 | [English](README.en.md)

> **純網頁零安裝的自主 Coding Agent 開發平台（Web-based Autonomous Coding Agent IDE）**  
> 打開瀏覽器即可在完整雙欄 IDE（Monaco + Diff + Xterm.js）中指揮多代理人協作寫碼，結合 **Git Worktree / OS Sandbox（`bubblewrap` / `Seatbelt`）隔離與 Checkpoint 時間軸還原**、**背景自動化與自架 Daemon**、**User Lifecycle Hooks**、**SQLite 混合長期記憶與雙層 Token/Cost 追蹤**、**Headless CLI**，以及**既有訂閱 OAuth × 本機離線模型（Ollama / LM Studio / vLLM）通吃**的彈性模型架構。

![harni-mission-control](docs/assets/harni-mission-control.png)

![harni-subagents](docs/assets/harni-subagents.png)

![harni-swarm-board](docs/assets/harni-swarm-board.png)
---

## 五大核心價值主張

### 1. 純網頁零安裝 IDE（支援非 Git 目錄）
- **瀏覽器即完整開發環境**：無需安裝本機 IDE 外掛，開箱即享雙欄工作區、Monaco 編輯器（多語言高亮與 Diff 比對）、Xterm.js 偽終端、右側浮動文件檢視器抽屜（`DocumentViewerDrawer`，點擊 `file://` 連結直開行號）與對話回合錨點導航列（`TurnAnchorRail`）。
- **極速鍵盤與上下文互動**：支援 `Ctrl/Cmd + K` 全域指令面板、`@` 模糊搜尋檔案引用、`/` 擴充斜線指令（`/swarm`、`/compact`、`/clear`、`/code`、`/ask`、`/memory` 與 Skills）、執行中訊息佇列（Follow-up Queue）、多模態圖片／檔案拖貼與安全 Mermaid 圖表即時渲染（`securityLevel: 'strict'`、縮放與 SVG 下載）。
- **全端多語系與系統提醒**：原生支援 `en` / `zh-TW` / `zh-CN` 介面與 Agent 回覆語系同步，並於任務完成、等待審批或 Swarm 停滯時發送瀏覽器／桌面通知與提示音。
- **非 Git 目錄相容**：即使是一般資料夾（無 `.git`）也能正常瀏覽、編輯與執行 Agent 任務；僅 Worktree 隔離、影子檢查點與 Git Diff 等進階功能需在 Git Repository 下啟用。

### 2. 多代理人協作編排（Mission Control × Swarm 2.0）
- **Mission Control 跨對話調度中心（`OrchestratorPanel`）**：集中監控所有活躍對話的執行狀態、巢狀子代理人矩陣、待處理行動佇列（`ask_question` 決策提問與工具審批），支援單卡摺疊與一鍵全收合。
- **Swarm 2.0 同儕協作看板**：支援任務分片（`tasks`）、同質多副本（`n`）、多頻道訂閱（`@#channel`）、計畫概覽（`SwarmPlanOverview`）、停滯監控（`SwarmStallMonitor`，預設 120s）、`swarm_wait` 零成本休眠等待與成員模型熱切換，並透過 SQLite 4 張資料表持久化。
- **階層式子代理人與嚴格編排（Strict Orchestration）**：內建 `researcher`（唯讀檢索）、`coder`（實作）、`reviewer`（審查測試）、`architect`（架構規劃）與 `self` 角色，支援 `define_subagent` 自訂、`fork` 上下文繼承與深度／Token／逾時熔斷保護；啟用 **Strict Orchestration** 時強制透過 `modelTierMap` 自動分級調度（`researcher` → `fast`、`coder` → `inherit`、`reviewer` → `reasoning`）。
- **反應式排程（`schedule`）**：支援單次計時器與 5 欄位 Cron 週期排程，時間到時自動透過系統通知喚醒主控代理人，無需輪詢。

### 3. 隔離 × 驗證 × 還原安全網（「為什麼敢讓 Harni 改正式專案？」）
Harni 將「安全敢用」拆解為三層防線：
1. **改動前先備份與隔離**：
   - **Git 影子檢查點（Shadow Checkpoint）**：Agent 修改檔案前自動建立 `refs/harni/checkpoints/<id>` 快照（保留未暫存修改），隨時可從頂部 **Checkpoint 時間軸** 一鍵無損還原並清理新增的 untracked 檔案；每個使用者回合也支援編輯重送（連動還原快照）或 `Fork` 分叉對話。
   - **Git Worktree 隔離沙盒**：在 `.harni-worktrees/<sessionId>` 建立獨立分支（Windows NTFS Junction / POSIX Symlink 共用 `node_modules` 零額外磁碟開銷），支援 Swarm `share` / `branch` 隔離複製、完成後自動合併（`autoMergeWorktree`），以及於 `DiffReviewPanel` 一站式切換審核隔離分支並執行「接受並合併（Accept & Merge）」、「捨棄分支（Discard）」或透過 `/api/worktrees/create-pr`（`gh` CLI）一鍵推送並「發起 PR（Create PR）」。
   - **極簡雙模式與唯讀護欄**：可一鍵切換 `code`（自主開發）與 `ask`（唯讀探索），`ask` 模式下強制攔截檔案寫入與終端機副作用工具。
   - **逐任務／逐代理人檔案範圍限制（`FileScopeGuard`）**：支援透過 `startTask`、`invoke_subagent`、`swarm (action="add")` 或 `.harnirules/sub-agent.md` 指定 `writablePaths`（允許白名單）與 `readonlyPaths`（禁止黑名單，優先級更高）；由 `ToolGuardPlugin` 事前攔截越界寫檔並注入系統提示詞，且於任務結束與 Worktree 合併前透過 Git 比對自動還原越界修改（完整保護啟動前原有之 baseline dirty 檔案）。
   - **OS 層級沙盒隔離（`OsSandbox`）**：支援 Linux **`bubblewrap` (`bwrap`)** 與 macOS **`Seatbelt` (`sandbox-exec`)**（預設對不支援平台採 fail-closed 保護），限制僅工作區可寫、唯讀鎖定 `.git/hooks` 與 `.git/config`、遮罩敏感主機路徑（如 `~/.ssh`、`~/.aws`、`~/.harni/.master.key`）、隔離 `/tmp`，並提供三段網路政策（`disabled` / 經 DNS Rebinding 防護代理之 `allowlist` / `unrestricted`）與 Harni 伺服器本機連接埠自動封鎖；可透過 `/api/sandbox/*` 與設定面板 `OsSandboxSection` 管理。
   - **使用者生命週期 Hooks（`UserHooksPlugin`）**：支援於 `PreToolUse`、`PostToolUse`、`UserPromptSubmit` 與 `Stop` 事件執行自訂 Shell Hooks，相容 Harni 陣列格式與 Claude Code 事件映射格式（`.harni/hooks.json`、`.harni/hooks.local.json`，專案層級預設需明確開啟信任）。支援 exit code `2` 阻擋、JSON `allow` / `block` / `deny` / `ask`（`ask` 可穿透 `autoApprove`）、`updatedInput`（會再次經 `FileScopeGuard` 驗證）、`updatedPrompt`、`additionalContext`、`maxStopContinuations` 防無限迴圈上限與選配 OS Sandbox 執行，並內建視覺化／JSON 雙編輯器、範本、一鍵測試與執行歷史（`UserHooksSection`、`/api/hooks/*`）。
2. **改動中「邊做邊修」自癒閉環**：
   - **即時語法與 Linter 回饋**：每次 `write_file` 或 `edit_file` 後，即時以 TypeScript Compiler AST（< 5ms）與 ESLint 檢查單檔語法與規則錯誤，將行號與修復指引附加於工具結果中，促使模型下一輪立即修正。
   - **統一四階段驗證與自動修復閉環（`VerificationRunner` + `AutoTestRepairPlugin`）**：修改完成後自動依技術棧探測並串聯執行 `typecheck` → `lint` → `build` → `test` 管線（支援 Node.js `pnpm`/`yarn`/`bun`/`npm`、Rust、Go 與 Python，並對輸出執行憑證脫敏），任一階段失敗時擷取錯誤堆疊注入下一輪自動修復，並具備熔斷保護。
   - **熔斷後自動對比探測（Contrastive Probe）**：當重複修復觸發熔斷或面臨多解法分歧時，透過 `contrastive_probe` 平行探測多個候選方案並進行差異比較與仲裁評估。
3. **交付前審查與合併關卡**：
   - **任務變更總覽與統一驗證關卡（`DiffReviewPanel`）**：支援在主工作區、Session Worktree 與 Swarm Worktree 之間切換審核目標，頂部內建「統一驗證關卡（Verification Gate）」狀態列，即時呈現 `typecheck` / `lint` / `build` / `test` 四階段綠燈／紅燈／跳過徽章、耗時、一鍵重跑驗證與可展開之失敗摘要；同時集中檢視異動檔案、開啟 Monaco Diff 逐行比對、單檔二次確認還原、一鍵生成 Commit Message，並直接於面板內完成 Worktree 接受合併、捨棄分支或發起 GitHub Pull Request。此外，`mergeWorktree` 與 Swarm Worktree 合併預設執行合併前驗證關卡（未通過自動攔截並回傳 `422`，支援 `force: true` 手動覆寫）。

### 4. 記得你的專案（長期記憶 × 經驗學習）
- **混合檢索長期記憶**：結合 SQLite FTS5（含 CJK Bigram 分詞）與向量嵌入 RRF 混合檢索，非同步注入最相關的專案脈絡，並支援 `memory_search` / `memory_save` / `memory_forget` 工具與前端 `MemoryManager` 管理面板。
- **自動反思與防過時**：內建三段式自動反思（`manual` / `light` / `auto`）、對話壓縮前記憶搶救、過去對話情節回溯（Episodic Recall）與逐檔 `git diff` 過時記憶偵測，並可一鍵將記憶升級為 `.harnirules/` 規則或 `.agents/skills/` 技能。
- **自適應經驗學習**：從成功任務自動提煉結構化經驗卡片（Workflow / Pitfall / Pattern）持久化至 SQLite，於後續相似任務自動注入，同時動態裁剪子代理人工具集以降低 Token 消耗。

### 5. 訂閱 OAuth × 本地離線模型通吃
- **直接使用既有訂閱額度**：整合 Google Antigravity（官方 OAuth + 原生 `agy acp` 與即時配額池監控）、Anthropic Claude（Pro / Max PKCE）、OpenAI（Plus / Pro Codex PKCE）與 Google Gemini API（AI Studio 1M Context）。
- **全本機開源模型免 Key 運行與一鍵純本機隱私模式**：內建 Ollama 支援與 LM Studio / vLLM 市集一鍵預設，`localhost` / `127.0.0.1` 免 API Key 即可驅動主對話與長期記憶 Embedding；並提供「純本機隱私模式（Local-Only Mode）」一鍵鎖定，硬性攔截任何對外雲端 API 連線。
- **多供應商決策模型與雙層 Token / Cost 追蹤**：`DecisionService` 支援 Gemini Decisions 與 SystemOne 相容端點（含本機 Ollama `/v1/systemone`）用於子代理人意圖分類與記憶重排；`UsageTrackingService` 將 **Production（主代理人＋子代理人）** 與 **Decision** 雙層 Token 用量與預估美元成本分層統計並持久化至 SQLite（`session_usage`），即時呈現於頂部 `TokenCostPopover`、`DecisionModelStatsPanel` 與 `OrchestratorPanel`。

<details>
<summary><strong>展開查看進階引擎機制與內部架構細節</strong></summary>

- **8 大內建 Workflow Plugins (`WorkflowPluginManager`)**：`UserHooksPlugin`（使用者生命週期 Hooks，支援 `PreToolUse` / `PostToolUse` / `UserPromptSubmit` / `Stop`）、`ToolGuardPlugin`（模式安全護欄）、`GitWorkspacePlugin`（Git/Worktree 注入）、`RulesAndSkillsPlugin`（規則與技能推薦）、`ExperienceLearningPlugin`（自適應經驗學習）、`SyntaxDiagnosticsPlugin`（單檔 TS AST / ESLint 診斷）、`AutoTestRepairPlugin`（自動測試修復）與 `RateLimitPlugin`（TPM/RPM/RPD 429 診斷與 `RateLimitCard` 倒數建議），可透過 `/api/plugins` 與前端設定熱插拔啟停。
- **多供應商決策路由與雙層用量帳本**：`DecisionService` 統一管理 Gemini Decisions 與 SystemOne 相容決策模型並回傳耗時／Token／費用事件；`UsageTrackingService` 負責雙層（Production vs Decision）Token 與費用預估、SQLite 持久化還原與跨會話彙總。
- **Antigravity 原生 ACP 橋接細節**：透過 `HarniAcpMcpBridge`（In-Process Streamable HTTP MCP Bridge）結合 `AgyAcpSession` / `AgyAcpSessionPool`，提供 300s 預設 turn timeout、900s `maxActiveToolWaitMs` 活躍工具等待防護、`start(signal)` 中斷支援、Windows `taskkill` 超時清理與 `reapTimer` 週期性回收；在 `ask` 模式、Strict Orchestration 或唯讀子代理人下自動拒絕寫入／執行類原生工具。
- **全端 i18n 協商與系統提示詞管線**：前端零依賴 `useI18n`（11 個領域翻譯字典、`harni_web_locale`）；後端 `resolveRequestLocale` 依序協商 `X-Harni-Locale`、`?lang=`、資料庫 `locale` 與 `Accept-Language`；`SystemPromptBuilder` 依 5 層架構（核心身份、工具規範、`.harnirules`、記憶庫、經驗卡片）與 4 級 Context Window 解析動態組裝提示詞；`DynamicSubagentHarness` 依意圖裁剪工具集。
- **標準化核心工具集**：`read_file`、`write_file`、`edit_file`、`list_files`、`search_files`、`run_command`、`ask_question`、`invoke_subagent`、`swarm`、`swarm_wait`、`schedule`、`contrastive_probe`、`memory_search`、`memory_save`、`memory_forget`。

</details>

---

## 背景自動化與自架 Daemon（Automations）

Harni 內建完整的**背景自動化排程與事件觸發系統**，以及完全自架於本機／內網／私人伺服器的 **Headless Automation Daemon**（無需任何雲端託管服務，完整部署與系統服務範本請參閱 [docs/AUTOMATION_DAEMON.md](docs/AUTOMATION_DAEMON.md)）：

- **強健排程引擎**：在 `SchedulerService` 上擴充 `timezone`（時區）、`jitterMs`（隨機抖動）、`missedTriggerPolicy`（錯過觸發補償策略）與 `overlapPolicy`（重疊執行策略）。
- **事件驅動與條件閘門**：支援 `file_change`（防抖檔案監聽）、`git_push`（Git refs 輪詢或 hook 觸發）、`ci_failure`（CI 失敗串接）與 `webhook`（強制 `HMAC-SHA256` 簽章與 `timingSafeEqual` 驗證），內建去重（預設 5 分鐘）與冷卻（預設 1 分鐘）保護；條件規則僅交由決策層小模型判斷，確保主任務提示詞原樣執行（`verbatimPrompt: true`）。
- **多端管理介面與通知**：
  - **Web 管理面板（`AutomationsPanel`）**：涵蓋自動化建立視窗、範本庫（`AutomationTemplatesView`）、事件紀錄（`AutomationEventsView`）、通知中心（`AutomationNotificationsView`）、成本追蹤（`AutomationCostView`）、即時通知橫幅（`AutomationNotificationBanner`）與三語 i18n，並可透過 `Ctrl/Cmd + K` 指令面板快速開啟。
  - **桌面原生通知與跨模組整合**：Electron 桌面版（`apps/desktop`）串接 `automation:notification` 事件發送原生 OS 系統通知；支援草稿建立（`AutomationDraftService`）、預算管控（`automationBudgetUtils`）與 AgentBoard 看板連動（`AutomationAgentBoardBridge`）。
- **嚴格安全防護**：新建或匯入自動化**預設暫停（`enabled: false`）**；無人值守執行採窄權限授權（`permissionGrants`）並永久封鎖 `ask_question`；寫入模式預設於獨立 Git Worktree 隔離執行且強制 `skipCopyEnv: true`（不複製 `.env`），搭配 `SecretGuard` 嚴格模式防止 `.harniignore` 否定規則覆寫敏感檔案保護。

---

## 本地開源模型與離線隱私

Harni 原生支援多種本機推論引擎，無需外部 API Key 即可在本機執行程式碼輔助與長期記憶：

- **Ollama（內建原生供應商）**：
  - 自動探測本機 `/v1/models` 與 `/api/tags` 端點取得已安裝模型清單（如 Qwen、DeepSeek、Llama、gpt-oss 等）。
  - 內建相容層自動處理部分模型回傳 `content: null` 的工具呼叫（Tool Calling）回應格式。
- **LM Studio / vLLM / 本機自訂端點（供應商市集一鍵預設）**：
  - 在「設定 → 模型 → 動態供應商市集（`ProviderModal`）」可一鍵掛載 **LM Studio**、**vLLM** 或任意 OpenAI / Anthropic 相容之本機端點。
  - 系統自動識別 `localhost` / `127.0.0.1` 位址並**免除 API Key 驗證**。
- **本機長期記憶 Embedding**：
  - 長期記憶系統（`MemoryEmbeddingClient`）支援直接使用 **Ollama** 作為本機向量嵌入模型，搭配本地 SQLite（`~/.harni/harni.db`）儲存記憶與對話，確保推論與記憶檢索皆可於內網／離線環境完成。
- **一鍵純本機隱私模式（Local-Only Mode）**：
  - 於「設定 → 模型」開啟 **純本機隱私模式** 後，前端會鎖定所有雲端模型服務商選項，後端引擎則透過 `localOnlyGuard` 硬性攔截主對話推論、子代理人／Swarm、記憶 Embedding 與背景記憶反思對非本機端點（非 Ollama / LM Studio / vLLM / `localhost` / `127.0.0.1`）的任何請求並拋出 `LocalOnlyModeError`，確保程式碼與對話資料完全不離開本機。

---

## 模型配置與服務商認證

### Google Antigravity（OAuth / 原生 ACP / 配額池監控）
1. 前往「設定 → 模型」，服務商選擇 **Google Antigravity**。
2. 透過 Google OAuth 完成授權登入，系統採用原生 **ACP 模式（`agy acp`）**，橋接 Harni 工具集、Mission Control 與子代理人調度。
3. 設定面板與狀態列內建 **Antigravity 即時配額池監控（`AntigravityQuotaPool`）**，即時顯示各模型剩餘額度百分比與重置倒數。

### Google Gemini API（AI Studio）
1. 服務商選擇 **Gemini API**，輸入 Google AI Studio 核發之 API Key（`AIza...`）。
2. 自動串接 `/v1beta/models` 探索最新可用模型（如 `gemini-2.5-pro`、`gemini-2.5-flash`、`gemini-2.5-flash-lite`），並可兼作長期記憶系統的背景反思模型。

### Anthropic Claude 訂閱（Pro / Max）
1. 服務商選擇 **Anthropic Claude**，點擊「**使用 Claude 登入**」開啟 `claude.ai` PKCE 授權頁。
2. 授權後將顯示的 `code#state` 貼回輸入框即可使用訂閱額度；憑證以 AES-256-GCM 加密儲存並支援自動續期。

### OpenAI 訂閱（Plus / Pro）
1. 服務商選擇 **OpenAI GPT**，點擊「**使用 OpenAI 登入**」完成 ChatGPT 帳號授權（回呼本機 `localhost:1455`，請確保該埠未被占用），登入後即可使用訂閱額度內之 Codex 模型（若另存直接 API Key 則以 API Key 優先）。

### 雲端與自訂供應商市集（`ProviderModal`）
除了上述認證方式與本機模型外，亦內建 OpenRouter、OpenCode 等選項，並可於 `ProviderModal` 一鍵掛載 DeepSeek、Groq、xAI、Mistral 或自訂兼容端點。

---

## MCP 與客製化規則／技能

### Model Context Protocol (MCP)
- **雙傳輸協定支援**：同時支援本機 **stdio（JSON-RPC 2.0）** 與遠端 **Streamable HTTP MCP** 伺服器。
- **完整 MCP OAuth 2.0 生命週期**：支援遠端受保護 MCP 伺服器的 OAuth 2.0 授權流程、Token 自動續期與手動撤銷，憑證同樣受 AES-256-GCM 加密保護。
- **視覺化管理與熱重載**：內建 MCP 管理面板、精選市集（GitHub、PostgreSQL、Playwright、Codebase Memory 等）與設定熱重載（Hot-Reload）。

### 客製化子代理人規則（`.harnirules/sub-agent.md`）
在專案根目錄建立 `.harnirules/sub-agent.md`，即可定義專屬子代理人角色、模型分級（`fast` / `inherit` / `reasoning`）與允許工具集：

```markdown
# 階層式子代理人角色與模型配置 (Subagent Roles & Models)

## researcher
- **Model Tier**: `fast`
- **Role**: 代碼庫深度檢索與架構探索員
- **Allowed Tools**: `read_file`, `list_files`, `search_files`
- **Instructions**: 專注於全專案搜索與架構依賴分析，嚴格禁止修改任何檔案。

## coder
- **Model Tier**: `inherit`
- **Role**: 核心功能實作與重構工程師
- **Allowed Tools**: `read_file`, `write_file`, `edit_file`, `list_files`, `search_files`, `run_command`
- **Writable Paths**: `apps/web/**`, `packages/types/src/ui.ts`
- **Readonly Paths**: `apps/web/package.json`, `*.lock`
- **Instructions**: 嚴格遵循 TypeScript 嚴格模式與專案規範，優先使用 edit_file 進行精準修改。
```

### 客製化專業技能（`.agents/skills/<name>/SKILL.md`）
Harni 內建 15+ 款常用 SOP 技能（如 `memory-bank`、`git-checkpoint-worktree`、`git-commit-from-memory`、`grill-me`、`code_review`），亦支援於 `.agents/skills/<skill-name>/SKILL.md`（或 `.skills/*.md`）自動載入自訂技能，並透過 `/` 斜線指令一鍵填入：

```markdown
---
name: api-smoke-check
description: 變更 API 路由後執行型別檢查與核心伺服器測試，確保介面契約相容。
category: verification
tools: run_command, read_file
---

# API Smoke Check

1. 先執行 `pnpm typecheck` 確認前後端共用型別無誤。
2. 執行 `pnpm test:server` 驗證受影響的路由與 WebSocket 事件。
3. 若有錯誤，依據堆疊輸出定位檔案並修正後重測。
```

---

## 快速開始 (Quick Start)

### 1. 支援平台與環境需求
- **執行型態支援**：
  - **Web 版**：跨平台支援 **Windows / macOS / Linux**（建議使用現代瀏覽器）。
  - **Electron 桌面版（`apps/desktop`）**：完整支援 **Windows (NSIS `.exe`)**、**macOS (`.dmg` / `.zip`, arm64 + x64)** 與 **Linux (`.AppImage` / `.deb`, x64)** 跨平台打包，並配備 GitHub Actions 三平台自動化建置與 Draft Release 工作流（`.github/workflows/release-desktop.yml`，自動產出 `SHA256SUMS.txt`）。
- **系統需求**：
  - **Node.js** >= 26.0.0
  - **pnpm** >= 9.0.0（建議使用專案鎖定版本 `pnpm@12.18.0`）
  - **C/C++ 建置工具**（供原生終端模組 `node-pty` 編譯使用）：
    - **Windows**：Visual Studio Build Tools（勾選「使用 C++ 的桌面開發」）與 Python
    - **Linux / macOS**：`gcc` / `g++` / `make`（或 Xcode Command Line Tools）與 `python3`

### 2. 安裝與啟動
```bash
# 複製專案
git clone https://github.com/jerrymds/Harni.git
cd Harni

# 複製環境變數設定（預設僅監聽 127.0.0.1 本機安全模式）
cp .env.example .env

# 安裝所有相依套件
pnpm install

# 啟動開發伺服器（後端 Port 3001 + 前端 Vite Port 3000）
pnpm dev
```

開啟瀏覽器造訪 **`http://localhost:3000`** 即可開始使用。

```bash
# 建置全專案生產環境產物
pnpm build

# 打包 Electron 桌面應用程式（自動偵測當前作業系統，或指定目標平台）
pnpm package:desktop
pnpm package:desktop:win
pnpm package:desktop:mac
pnpm package:desktop:linux
```

### 3. 常用環境變數對照表

所有 LLM API Key 與 OAuth Token 皆可於網頁「偏好設定」直接配置並加密存入 SQLite，無需寫入 `.env`。伺服端運作參數可透過 `.env` 調整：

| 變數名稱 | 預設值 | 用途說明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | 伺服器監聽位址；設為 `0.0.0.0` 對外網或區網開放時，強制要求設定 `AUTH_TOKEN` |
| `PORT` | `3001` | 後端 HTTP 與 WebSocket 監聽連接埠 |
| `AUTH_TOKEN` | 未設定 | 遠端存取認證權杖；監聽非本機位址時為必填，防止未授權遠端指令執行 (RCE) |
| `ALLOW_INSECURE_REMOTE_ACCESS` | `false` | 允許未設 `AUTH_TOKEN` 下開放遠端存取（**僅限隔離測試環境使用，正式環境切勿開啟**） |
| `WORKSPACE_ROOT` | 當前執行目錄 | 指定 Agent 預設操作的工作區根目錄 |
| `HARNI_ALLOWED_WORKSPACE_ROOTS` | 未設定 | 允許動態切換或存取的額外工作區根目錄白名單（以系統路徑分隔符分隔：Windows 為 `;`，macOS / Linux 為 `:`） |
| `HARNI_DB_PATH` | `~/.harni/harni.db` | SQLite 資料庫檔案路徑（存放加密憑證、對話、長期記憶與 Swarm 狀態） |

### 4. 常見故障排除 (Troubleshooting)

- **`node-pty` 原生模組安裝或啟動失敗**：
  - **Windows**：確認已安裝 Visual Studio Build Tools 的「使用 C++ 的桌面開發」工作負載與 Windows SDK，再於專案根目錄執行 `pnpm rebuild node-pty` 或重新執行 `pnpm install`。
  - **Linux / macOS**：確認已安裝 `python3`、`make` 與 C++ 編譯器（Ubuntu/Debian 可安裝 `build-essential`；macOS 請執行 `xcode-select --install`）。
- **Antigravity 原生 ACP 模式（`agy acp`）無法啟動或逾時**：
  - 確認本機已安裝 Antigravity CLI 且 `agy` 指令位於系統 `PATH` 環境變數中（可先於終端機執行 `agy --version` 驗證）。
  - 確認已完成 Google OAuth 授權；若中途強制中止或子程序殘留，Harni 內建 `start(signal)` 取消機制與 Windows `taskkill` 清理與會話池自動回收，可於對話停止後重新發起任務。

---

## Headless CLI（`@harni/cli`）

除了 Web IDE 與 Electron 桌面版外，Harni 也提供無頭命令列工具（`pnpm cli` / `harni`），便於 CI/CD 自動化、腳本整合與遠端伺服器環境使用：

- **`harni exec`**（或直接以 `-p` / stdin 管線傳入提示詞）：執行無頭自主開發任務，支援 `text` / `json` / `jsonl` 輸出格式、`--yes` 自動核准、`--auto-test`、`--local-only`、OS Sandbox 與 User Hooks。
- **`harni daemon`**（`start` / `stop` / `status` / `logs`）：啟動或管理自架常駐的 **Automation Daemon**（支援前景／背景模式、`--port` Inbound Webhook、`--no-http`、`--no-watch-files`、`--poll-git-ms` 與 `--local-only`；詳見 [docs/AUTOMATION_DAEMON.md](docs/AUTOMATION_DAEMON.md)）。
- **`harni trigger`**：手動或透過 Git hook / CI 腳本主動觸發事件自動化（支援 `git_push`、`ci_failure`、`webhook`、`file_change` 等種類與 `--format json`）。
- **`harni verify`**：獨立執行統一四階段驗證管線（`typecheck`、`lint`、`build`、`test`）。
- **`harni sandbox status`**：檢測當前平台 OS Sandbox（`bubblewrap` / `Seatbelt`）可用性與有效設定。
- **`harni hooks status`**：檢視全域、DB 與工作區偵測到的 Hooks 規則與設定狀態。

```bash
# 以 JSONL 串流模式執行無頭任務並自動驗證
pnpm cli exec "修復 utils.ts 的型別錯誤並補齊測試" --format jsonl --yes --auto-test

# 在背景啟動自架 Automation Daemon（含本機 Webhook 埠）
pnpm cli daemon start --cwd /path/to/repo --port 4899 --host 127.0.0.1

# 查詢 Daemon 狀態與最近日誌、停止 Daemon
pnpm cli daemon status
pnpm cli daemon logs --lines 100
pnpm cli daemon stop

# 由 Git hook 或 CI 腳本觸發自動化事件
pnpm cli trigger --kind git_push --cwd /path/to/repo --branch main --commit HEAD --format json

# 啟用 OS Sandbox 並僅允許存取指定網域
pnpm cli exec "安裝測試套件並執行驗證" --yes --sandbox --sandbox-network allowlist --sandbox-allow-domain registry.npmjs.org

# 載入自訂 Hooks 設定檔
pnpm cli exec "重構 API 路由" --yes --hooks-config .harni/hooks.json

# 獨立執行四階段驗證管線
pnpm cli verify --stages typecheck,lint,test
```

---

## 安全性須知與縱深防禦

> [!CAUTION]
> Harni 具備終端指令執行（PTY）與工作區檔案讀寫能力：
> - **預設本機隔離**：伺服端預設僅監聽 `127.0.0.1`。
> - **遠端存取強制保護**：若設定 `HOST=0.0.0.0`，系統將強制要求設定強密碼 `AUTH_TOKEN`，未配置將拒絕啟動（除非明確覆寫測試旗標）。
> - 完整安全通報政策請參閱 [SECURITY.md](SECURITY.md)。

**已實作的縱深防禦機制**：
- **加密保險箱與交易原子性**：所有 API Key、OAuth Token 與 MCP OAuth 憑證均透過 PBKDF2/Scrypt 與 **AES-256-GCM** 加密存入本地 SQLite（`~/.harni/harni.db`），並以 `runInTransaction` 確保寫入原子性。
- **SSRF、DNS Rebinding 與 CSRF 防護**：內建雲端 Metadata（`169.254.169.254` 等）與 Link-local 位址之 **SSRF 防護**（含嚴格 IPv4/IPv6 CIDR 解析 `ipUtils.ts`）、本機綁定 `Host` 標頭驗證（`isTrustedLoopbackHostHeader` 防範 DNS Rebinding）、狀態變更與具副作用 GET 端點之跨來源／`Sec-Fetch-Site: cross-site` CSRF 攔截、**WebSocket Origin 白名單驗證**，以及 **Timing-safe Token 比對**（防範時序側信道攻擊）。
- **OS Sandbox、Electron 臨時權杖與子行程環境隔離**：Electron 啟動時自動產生 32-byte 臨時 `desktopAuthToken` 並透過 `session.webRequest` 注入本地 API/WS 請求（同時攔截 `will-attach-webview`）；衍生之終端、MCP、Hook 與 Sandbox 子行程統一透過 `stripSensitiveChildEnv` 移除敏感主機金鑰。
- **DoS / OOM 串流防護**：HTTP 請求即時計數串流大小，超過 10MB 硬上限立即熔斷並回傳 `413 Payload Too Large`。
- **路徑與工作區邊界防護**：透過 `pathSecurity.ts` 防範懸空符號連結（Dangling Symlink）與目錄穿越、`workspaceSecurity.ts` 驗證工作區白名單、前端 `safeUrlTransform` / `redactUrlToken` 遮罩敏感權杖，以及 Electron `openExternal` 安全協定白名單。
- **秘密檔案防護與輸出憑證脫敏（`SecretGuard`）**：內建 `SecretGuard` 預設阻擋 `read_file` / `write_file` / `edit_file` 存取 `.env`、`.env.*`（`.env.example` / `.env.sample` / `.env.template` / `.env.dist` 範本除外）、金鑰與憑證檔（`*.pem`、`*.key`、`id_rsa`、`secrets.json`、`credentials.json`、`service-account*.json`、`.npmrc` 等），並於 `list_files` 與 `search_files` 統一套用 `.harniignore`（支援 `!pattern` 否定放行）與 `.gitignore` 過濾；自動化嚴格模式可透過 `allowIgnoreNegationOverride: false` 防止 `.harniignore` 否定規則覆寫敏感檔案保護；同時透過 `redactSecrets()` 於 `run_command` 與 `ToolGuardPlugin` 自動遮罩工具輸出中的高風險憑證（API Key、Token、Bearer、PEM 私鑰區塊、含密碼 DB 連線字串與敏感環境變數）。
- **逐任務／逐代理人檔案範圍護欄（`FileScopeGuard`）**：支援 `writablePaths` / `readonlyPaths` 雙層範圍限制（`ToolGuardPlugin` 事前攔截 + System Prompt 注入 + 結束／合併前自動偵測並還原包括 `run_command` 在內的越界變更，並保留啟動前既有之 baseline dirty 檔案）。
- **Worktree 邊界說明（誠實揭露）**：一般互動式隔離 Git Worktree 建立時會複製已忽略的 `.env` 以便專案測試直接運行，但 LLM 工具（`read_file` / `write_file` / `edit_file` / `list_files` / `search_files`）無法讀取、修改或列舉該檔案，且工具輸出均經 `redactSecrets()` 脫敏防護；**背景自動化 Worktree 則強制啟用 `skipCopyEnv: true`，完全不複製 `.env`**。

---

## 系統架構 (Monorepo)

專案採用 **pnpm Monorepo** 與 TypeScript 嚴格模式：

```
harni/
├── packages/
│   ├── types/               # 前後端共用 TypeScript 型別合約（WebSocket/Automation/Swarm/Memory/Verification/FileScope/Worktree/Quota/Sandbox/Hooks/Pricing/Usage/i18n）與零依賴 localOnly / ipUtils 守衛
│   ├── agent-core/          # 獨立 Coding Agent 核心引擎 (狀態機, Automation Daemon, Subagents, Swarm 2.0, Memory, Scheduler, 8 大 Plugins, Harness, ACP Bridge, VerificationRunner, OS Sandbox, User Hooks, Dual-Layer Usage, SecretGuard, FileScopeGuard, LocalOnlyGuard, Git/PR, MCP)
│   └── cli/                 # Headless CLI 工具 (@harni/cli：exec, daemon, trigger, verify, sandbox status, hooks status)
└── apps/
    ├── server/              # Node.js HTTP (DoS/SSRF/CSRF/DNS Rebinding 防護) + WebSocket + PTY 終端 + SQLite 加密保險箱/自動化/記憶庫/用量/Swarm持久化 + 模組化路由
    ├── web/                 # React 19 + Vite + TailwindCSS + Monaco + Xterm.js + Mission Control + AutomationsPanel + Diff Review + TokenCostPopover + OS Sandbox/Hooks 設定 + MemoryManager
    └── desktop/             # Electron 37 跨平台桌面殼層 (Windows NSIS / macOS dmg+zip / Linux AppImage+deb 打包、臨時 desktopAuthToken、原生系統通知、共用 ~/.harni/harni.db 與圖示資源)
```

```mermaid
graph TD
    subgraph Browser["Web Frontend (apps/web)"]
        UI_Chat["Chat & Thinking Panel<br/>(思維鏈、TurnAnchorRail、BranchDropdown)"]
        UI_MC["OrchestratorPanel (Mission Control)<br/>(跨對話調度、Swarm 2.0 檢視與操作)"]
        UI_Drawer["DocumentViewerDrawer (浮動文件抽屜)<br/>(Markdown 預覽、file:// 行號直開)"]
        UI_Question["Question Card & RateLimit<br/>(互動決策提問、429 診斷與配額池)"]
        UI_Editor["Monaco Editor & Diff Review<br/>(多語言高亮、統一驗證、Worktree 合併/PR 與單檔還原)"]
        UI_Tree["File Explorer & Xterm.js<br/>(專案目錄樹、即時診斷與終端)"]
        UI_MCP["MCP, ProviderModal & MemoryManager<br/>(工具伺服器、本地/雲端供應商與長期記憶)"]
    end

    subgraph Server["Backend Server (apps/server)"]
        WS_Gateway["WebSocket Gateway<br/>(Origin 白名單、多會話路由、事件排程)"]
        Router_Mod["Modular Routers & Security Guard<br/>(10MB DoS 防護、SSRF 防護、Timing-safe Auth)"]
        DB_Service["SQLite Encrypted Vault & Store<br/>(AES-256-GCM 憑證、Swarm 持久化、runInTransaction)"]
        FS_Service["Workspace FS & Security<br/>(檔案讀寫、workspaceSecurity 白名單)"]
        PTY_Service["Terminal PTY Service<br/>(node-pty 偽終端行程)"]
    end

    subgraph AgentCore["Agent Core Engine (packages/agent-core)"]
        Session_Tasks["Multi-Session Task Manager<br/>(對話隔離與背景並行排程)"]
        State_Machine["Task State Machine<br/>(code/ask 雙模式、思考、工具調用、自癒閉環)"]
        Plugin_Mgr["WorkflowPluginManager<br/>(ToolGuard/UserHooks 等 8 大插件)"]
        Subagent_Mgr["Subagent Orchestrator<br/>(Strict Orchestration、modelTierMap、Fork、Worktree)"]
        Swarm_Sched["Scheduler, SwarmBoard & StallMonitor<br/>(Cron/Timer、多頻道看板、swarm_wait、停滯偵測)"]
        Memory_Sys["Long-Term Memory & Dual-Layer Usage<br/>(SQLite FTS5、RRF、DecisionService、UsageTracking)"]
        Harness_Exp["Harness & ExperienceManager<br/>(動態意圖裁剪、經驗提煉、ContrastiveProbe)"]
        ACP_Bridge["HarniAcpMcpBridge & AgyAcpSessionPool<br/>(Antigravity ACP MCP 橋接與會話池回收)"]
        Auto_Tester["Unified Verification & OS Sandbox<br/>(typecheck/lint/build/test、bubblewrap/Seatbelt)"]
        Git_Checkpoint["Git Checkpoint Service<br/>(影子快照、Worktree 隔離複製、自動合併與一鍵 PR)"]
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

### 套件結構說明

<details>
<summary><strong>展開查看 Monorepo 各套件模組職責對照表</strong></summary>

| 套件路徑 | 說明 |
| :--- | :--- |
| **`packages/types`** (`@harni/types`) | 前後端共用 TypeScript 型別合約、WebSocket 事件協定（`ServerToClientEvents`, `ClientToServerEvents`）、Automation（排程策略、`automation:*` 事件）、Subagent、Swarm 2.0、Memory、Schedule、WorkflowPlugin、VerificationReport、FileScopePolicy、WorktreeTarget / PR、AntigravityQuota、OsSandbox、UserHooks、Pricing / Usage、DecisionModel、多語系型別（`AppLocale`, `i18n.ts`）與零依賴守衛（`localOnly.ts`, `ipUtils.ts`） |
| **`packages/agent-core`** (`@harni/agent-core`) | 獨立 Coding Agent 核心引擎：任務狀態機（`engine.ts`）、背景自動化與自架 Daemon（`automation/`：Service、Runner、SQLite Store、Event/Condition、Permission Guard、Notification、Draft、Templates、AgentBoard Bridge、Budget 工具）、5 層系統提示詞組裝（`prompts/`）、8 大生命週期插件（含 `UserHooksPlugin`）、階層式子代理人與嚴格編排（`subagents/`）、長期記憶與 Ollama Embedding 混合檢索（`memory/`）、雙層 Token/Cost 追蹤（`usage/`）、多供應商決策模型（`decision/`）、OS Sandbox 與網路代理（`sandbox/`）、User Lifecycle Hooks（`hooks/`）、動態裁剪與對比探測（`harness/`）、排程強化與 Swarm 2.0（`scheduler/`, `swarm/`）、stdio / Streamable HTTP + OAuth 2.0 MCP（`mcp/`）、ACP 橋接與本地／雲端服務商適配器（`providers/`）、統一四階段驗證管線 `VerificationRunner` 與 TS AST / ESLint 診斷（`testing/`, `diagnostics/`）、Git 影子快照、Worktree（含 `skipCopyEnv` 與 `getDiffPreview`）與一鍵 PR（`git/`）、標準工具集（`tools/`）及 `SecretGuard`（含 `allowIgnoreNegationOverride` 嚴格模式）/ `FileScopeGuard` / `LocalOnlyGuard` / 限流安全模組（`utils/`） |
| **`packages/cli`** (`@harni/cli`) | 無頭命令列工具（`harni exec`、`harni daemon`、`harni trigger`、`harni verify`、`harni sandbox status`、`harni hooks status`），支援 `text` / `json` / `jsonl` 輸出、唯讀讀取 DB 憑證與 `.env` 防外洩檢查、OS Sandbox 與 User Hooks 整合 |
| **`apps/server`** (`@harni/server`) | Node.js HTTP + WebSocket + `node-pty` 伺服器、SQLite AES-256-GCM 加密保險箱與自動化／Swarm／`session_usage` 持久化（`runInTransaction`）、全端 i18n 協商（`i18n/`）、`workspaceSecurity.ts` 工作區白名單、SSRF / DNS Rebinding / CSRF / WebSocket Origin 防護、Timing-safe Token 比對、10MB 串流 DoS 防護、`AntigravityQuotaService`、`ModelService`（含 Ollama / Gemini 動態探索）、`/api/automations/*`（含 HMAC Inbound Webhook）、`/api/sandbox/*`、`/api/hooks/*`、`/api/decision/usage*`、`/api/verification/*` 與 `/api/worktrees*`（含 `create-pr`）路由 |
| **`apps/web`** (`@harni/web`) | React 19 + Vite + TailwindCSS 網頁端 IDE，整合 Monaco Editor / Diff、Xterm.js、零依賴 `useI18n`、Mission Control / Swarm 2.0（`OrchestratorPanel`, `OrchestratorInspector`）、`AutomationsPanel`（模板／事件／通知／成本／建立視窗／通知橫幅）、`TokenCostPopover`、`DecisionModelStatsPanel`、`OsSandboxSection`、`UserHooksSection`、`DiffReviewPanel`、`CommandPalette`、`MermaidBlock`、`CheckpointTimelineDropdown`、`TurnAnchorRail`、`DocumentViewerDrawer`、`MemoryManager`、`ProviderModal`、`AntigravityQuotaPool`、`SubagentPanel`、`QuestionCard`、`RateLimitCard` 與 MCP 管理面板 |
| **`apps/desktop`** (`@harni/desktop`) | Electron 37 跨平台桌面應用程式殼層，透過 `scripts/package-desktop.mjs` 與 `apps/desktop/scripts/dist.mjs` 支援打包 **Windows (NSIS `.exe`)**、**macOS (`.dmg` / `.zip`, arm64 + x64)** 與 **Linux (`.AppImage` / `.deb`, x64)**，內建跨平台應用圖示（`apps/desktop/build/`）、啟動臨時 `desktopAuthToken` 請求注入、`will-attach-webview` 阻擋、串接 `automation:notification` 原生 OS 系統通知、共用本地 SQLite 資料庫（`~/.harni/harni.db`）、`resolveDesktopLocale` 與 `openExternal` 協定白名單 |

</details>

---

## 執行自動化測試

專案使用 **Vitest** 建構多層級測試與靜態驗證體系：

```bash
# 執行全專案自動化測試
pnpm test

# 分別測試核心引擎 / CLI / 後端伺服器 / 前端元件
pnpm test:core
pnpm test:cli
pnpm test:server
pnpm test:web

# 產出全專案測試覆蓋率報告
pnpm test:coverage

# 全專案 TypeScript 型別檢查與 ESLint 驗證
pnpm typecheck
pnpm lint
```

---

## 社群參與與安全 (Community & Security)

歡迎提交 Issue、建議或 Pull Request 共同完善 Harni！
- **貢獻指引**：請詳閱 [CONTRIBUTING.md](CONTRIBUTING.md) 了解開發規範與 PR 流程。
- **安全政策**：若發現安全漏洞，請參閱 [SECURITY.md](SECURITY.md) 進行負責任的私下通報。

---

## License

本專案採用 [MIT License](LICENSE) 開源授權。
