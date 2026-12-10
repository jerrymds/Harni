# Harni

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.0.0-green.svg)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D9.0.0%20%2812.18.0%29-orange.svg)](https://pnpm.io/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

> **純網頁版自主 Coding Agent 開發平台 (Web-based Autonomous Coding Agent IDE)**  
> 獨立封裝自主編程核心引擎，搭配瀏覽器端現代化雙欄式 IDE 介面（Monaco Editor + Monaco Diff 比對器 + Xterm.js 終端機 + Agent 思考鏈面板 + 對話回合錨點導航 `TurnAnchorRail` + `Ctrl/Cmd+K` 全域指令面板 + 內建 Mermaid 圖表渲染 + 右側浮動文件檢視器抽屜）。  
> 內建 **Mission Control 跨對話調度中心**、**階層式多代理人編排 (Multi-Agent)**、**Swarm 2.0 同儕協作看板（多頻道/停滯監控/持久化）與反應式排程**、**企業級長期記憶系統（SQLite FTS5 + 向量混合檢索 + 自動反思整合）**、**全端多語系國際化 (`en` / `zh-TW` / `zh-CN`)**、**`@` 檔案智慧引用與擴充 `/` 斜線指令（含 `/compact` 與 Skills 整合）**、**執行中訊息佇列 (Follow-up Queue)**、**任務變更總覽 Diff Review 與單檔還原**、**Checkpoint 時間軸與回合編輯重送／Fork 時光機**、**系統桌面通知與提示音提醒**、**Workflow Plugin 生命週期管線**、**極簡雙模式 (`code`/`ask`) 唯讀護欄**、**自適應經驗學習 (`ExperienceManager`)**、**互動式決策釐清工具**、**自動測試驅動修復 (Auto Test-Driven Repair)**、**語法與 Linter 即時回饋**、**Git 快照與 Worktree 隔離沙盒**、**MCP (Model Context Protocol) 整合**、**多服務商官方 OAuth 2.0 認證（含 Antigravity 原生 ACP 模式與 Google Gemini API）**、**串流 DoS/OOM 防護** 與 **SQLite AES-256-GCM 加密保險箱**。

---

## 核心特色

- **純網頁跨平台 IDE 與浮動文件檢視器**：
  - 無需安裝本機 VS Code 外掛，在任何現代瀏覽器即可與自主 Coding Agent 協同開發。
  - **雙欄式 (2-Column) 專注視圖**：左側目錄樹與多對話工作區，右側全幅對話流、思考鏈手風琴、Monaco 代碼檢視、Diff 比對與 Xterm.js 終端。
  - **對話回合錨點導航列 (`TurnAnchorRail`)**：在長對話右側提供垂直回合刻度條、Hover 預覽與點擊快速跳轉。
  - **`@` 檔案智慧引用與擴充 `/` 斜線指令**：輸入 `@` 即時模糊搜尋工作區檔案（串接 `/api/workspace/files` 與本地 `FileTree`）並轉為可移除之 Context Chips；輸入 `/` 支援 `/swarm`、`/compact`（手動壓縮上下文並搶救記憶）、`/clear`、`/code`、`/ask`、`/memory` 與所有可用 Skills，全程支援鍵盤上下鍵與 Tab/Enter 導航。
  - **全域指令面板 (`Ctrl/Cmd + K`) 與執行中訊息佇列 (Follow-up Queue)**：透過 `CommandPalette` 純鍵盤切換對話、模型、模式、Git 分支、開啟工作區檔案或直達 Diff Review；Agent 執行期間輸入框保持可編輯，可直接送出後續指示排入佇列並於任務完成後自動接續執行。
  - **對話管理強化與回合時光機**：左側欄支援對話關鍵字搜尋（自動展開命中之摺疊資料夾）、釘選置頂（SQLite 持久化）、內聯改名與一鍵匯出 GFM Markdown；每個 User 回合提供「編輯重送（可連動還原至指定 Checkpoint 快照）」與「分叉對話 (`Fork`)」。
  - **內建 Mermaid 圖表即時渲染 (`MermaidBlock`)**：對話串與右側 Markdown 文件預覽皆支援延遲載入之 Mermaid 渲染（採用 `securityLevel: 'strict'` 防範 SVG XSS），支援暗/亮色主題自動適配、50%–200% 縮放、圖表/原始碼切換、複製語法與下載 SVG。
  - **系統桌面通知與提示音提醒**：於任務完成、發生錯誤、等待工具審批、收到決策提問或 Swarm 停滯告警時，透過瀏覽器／Electron 原生通知與 Web Audio 輕量提示音提醒，點擊通知直接聚焦並切換至對應對話（設定頁支援開關、僅背景通知與測試通知）。
  - **右側浮動文件檢視器抽屜 (`DocumentViewerDrawer`) 與多語言高亮**：支援 Markdown 原始碼與智慧預覽一鍵切換，`file://` 超連結點擊直開並自動定位行號；內建 `getMonacoLanguage` 擴充支援 C#/.NET、PowerShell、Go、Rust、JVM、IaC、SQL、無副檔名檔案與 Dotfiles。
  - **多模態輸入與動態供應商市集**：對話框支援圖片與檔案拖曳/剪貼簿貼上附件；內建 `ProviderModal` 動態自訂 LLM 供應商註冊市集。
- **全端多語系國際化 (`en` / `zh-TW` / `zh-CN`)**：
  - **零依賴前端 i18n (`useI18n`)**：支援瀏覽器語系自動偵測、`localStorage` (`harni_web_locale`) 持久化與設定介面即時切換，涵蓋 11 個領域翻譯字典。
  - **後端與桌面端在地化**：Server 端透過 `resolveRequestLocale` 依序協商 `X-Harni-Locale`、`?lang=`、資料庫 `locale` 設定與 `Accept-Language`，完整覆蓋 REST API、WebSocket (`locale:set`) 與 Google/Anthropic/OpenAI OAuth 認證頁；Electron 桌面端透過 `resolveDesktopLocale` 依系統語系顯示啟動錯誤對話框。
  - **Agent 動態回覆語系調適**：`SystemPromptBuilder` 依當前 `locale` 動態注入回覆語言規範與 `ask_question` 引導範例，並透傳至子代理人。
- **Mission Control 跨 Session 調度中心 (`OrchestratorPanel`)**：
  - 集中監控所有活躍對話（Sessions）與巢狀子代理人執行矩陣、待處理行動佇列（Action Queue：待回覆 `ask_question` 與工具審批）、Swarm 協作看板訊息流與排程任務狀態。
  - **高密度卡片摺疊控制**：支援**單張對話卡片摺疊/展開**（摺疊時顯示精簡 `子代理人 (N)` 摘要徽章）與頂部**一鍵全部摺疊 / 全部展開**，搭配雙欄聚焦檢視器快速預覽與跨對話跳轉。
- **階層式多代理人、Swarm 同儕協作與反應式排程**：
  - **階層式子代理人 (`invoke_subagent`)**：內建 `researcher`（唯讀研究）、`coder`（實作）、`reviewer`（審查）、`architect`（架構規劃）、`self`（完整能力繼承），並支援 `define_subagent` 動態定義專屬角色與 `manage_subagents` 生命週期管理（`list` / `kill` / `kill_all`）。
  - **Context Fork (`fork`) 與 Worktree 自動合併**：支援 `fork` 繼承父代理人或指定成員的完整對話上下文；支援 Git Worktree 隔離沙盒與完成後自動合併 (`autoMergeWorktree`)，並具備深度防護 (Depth Guard)、Token 預算與逾時熔斷機制。
  - **Swarm 2.0 同儕協作看板 (`swarm` / `swarm_wait`)**：支援任務分片 (`tasks`)、同質多副本 (`n`)、多頻道訂閱管理 (`@#channel`)、`SwarmPlanOverview` 計畫概覽、`SwarmStallMonitor`（預設 120s 停滯偵測）、`swarm_wait` 零成本休眠等待、成員模型熱切換、`share`/`branch` Worktree 隔離複製（`GitCheckpointService.copyWorkingTreeState`），並以 SQLite 4 張資料表（`swarm_boards`, `swarm_members`, `swarm_channels`, `swarm_messages`）持久化，搭配 `/api/swarm/:sessionId*` 與 `OrchestratorInspector` 面板支援頻道切換、Plan 檢視與 Worktree `merge`/`discard` 操作。
  - **反應式排程與計時器 (`schedule`)**：支援單次倒數計時 (`durationSeconds`) 與 5 欄位 Cron 週期排程 (`cronExpression`)，無需輪詢即可透過 `[SYSTEM_NOTIFICATION]` 自動喚醒主控代理人。
  - **結構化報告解析 (`SubagentPanel`)**：前端自動將子代理人最終報告解析為 `Summary`、`Key Findings`、`Verification`、`Open Questions` 等結構化分段並即時串流進度。
- **Workflow Plugin 模組化管線與極簡雙模式 (`code` / `ask`)**：
  - **7 大內建生命週期插件 (`WorkflowPluginManager`)**：內建 `ToolGuardPlugin`（模式安全護欄）、`GitWorkspacePlugin`（Git/Worktree 注入）、`RulesAndSkillsPlugin`（規則與技能推薦）、`ExperienceLearningPlugin`（自適應經驗學習）、`SyntaxDiagnosticsPlugin`（語法與 Linter 診斷）、`AutoTestRepairPlugin`（自動測試修復）與 `RateLimitPlugin`（頻率限制診斷），支援透過 `/api/plugins` 與前端介面熱插拔啟停。
  - **極簡雙模式 (`code` / `ask`)**：收斂為 `code`（全功能自主開發）與 `ask`（架構諮詢與唯讀探索）雙模式；由 `ToolGuardPlugin` 在 `ask` 模式下強制攔截檔案寫入與終端機副作用工具，確保探索安全無虞。
- **自適應經驗學習與動態裁剪 (`contrastive_probe`)**：
  - **動態工具集裁剪 (`DynamicSubagentHarness`)**：依子代理人角色與任務意圖動態裁剪可用工具集與系統提示詞，降低 Token 消耗並提升工具調用精準度。
  - **自適應經驗學習 (`ExperienceManager`)**：從成功完成的任務中自動提煉可重用的結構化經驗卡片（Workflow / Pitfall / Pattern），持久化至 SQLite 並在後續相似任務中智慧注入。
  - **對比式探測 (`ContrastiveProbeRunner`)**：透過 `contrastive_probe` 工具支援多候選方案平行探測、差異比較與仲裁評估。
- **企業級長期記憶系統 (`packages/agent-core/src/memory/`)**：
  - **混合檢索與自動化反思整合**：結合 `SqliteMemoryStore`（SQLite FTS5 + CJK Bigram）與 `MemoryEmbeddingClient`（向量嵌入 RRF 混合檢索、批次嵌入與失敗逐段降級重試），透過 `MemoryService.getPromptMemoriesAsync` 非同步注入相關記憶；內建 `MemoryReflector`（`manual` / `light` / `auto` 三段式反思整合）與 `MemoryCompactionFlusher`（對話壓縮前自動搶救重要記憶）。
  - **情節回溯、過時偵測與規則升級**：提供 `EpisodicRecallService` 過去對話情節檢索、`MemoryStalenessChecker`（逐檔 git diff 計算偵測過時記憶）與 `MemoryPromoter`（一鍵升級記憶至 `.harnirules/` 規則或 `.agents/skills/` 技能）。
  - **工具與管理介面**：內建 `memory_search`、`memory_save`、`memory_forget` 工具、後端 `/api/memories*` REST API 及前端 `MemoryManager` 管理分頁。
- **版本控制：Git 影子檢查點、Worktree 隔離與分支快速管理**：
  - **自動影子快照 (`GitCheckpointService` / Shadow Commit & Stash)**：Agent 修改代碼前自動建立 `refs/harni/checkpoints/<id>` 快照，乾淨與未暫存骯髒工作區均受完整備份保護。
  - **Checkpoint 時間軸下拉選單 (`CheckpointTimelineDropdown`)**：頂部可展開檢視該對話所有歷史快照（依時間由新到舊顯示描述、短 Commit Hash 與檔案數），支援二次確認一鍵無損還原至任意指定快照並清理期間新增之 untracked 檔案。
  - **任務變更總覽 Diff Review (`DiffReviewPanel`) 與單檔還原**：串接 `/api/git/changes`、`/api/git/file-diff` 與 `/api/git/revert-file`（支援非 ASCII / 中文檔名與路徑穿越防護），集中檢視工作區所有異動檔案與行數增減統計、點擊直開 Monaco Diff 比對、支援二次確認單檔還原與一鍵觸發 AI 生成 Commit Message。
  - **Git Worktree 隔離沙盒與 CLI Skill**：在 `.harni-worktrees/<sessionId>` 建立獨立分支進行探索，透過 Windows NTFS Junction / POSIX Symlink 共用 `node_modules` 零額外磁碟開銷；同時提供獨立 `.agents/skills/git-checkpoint-worktree` CLI Skill。
  - **Git 分支快速選擇器 (`BranchDropdown`)**：對話輸入列內建分支下拉選單（串接 `/api/git/branches`），支援即時搜尋、一鍵切換分支與直接建立新分支。
  - **生命週期修剪**：自動依 `maxRetained` 修剪過期快照，定期清理無效的 `harni/task-*` 孤兒分支。
- **互動式提問與決策釐清 (`ask_question` & `QuestionCard`)**：
  - 當架構方向分歧或需求模糊時，Agent 主動調用 `ask_question` 工具發起結構化選項提問卡片。
  - 前端以 `QuestionCard` 渲染題目背景、單選/多選選項切換與自訂補充文字框，使用者確認後無縫恢復 Agent 自主編程。
- **自動測試驅動修復 (Auto Test-Driven Repair / Self-Correction)**：
  - Agent 在修改代碼後，系統自動於背景觸發單元測試（智慧探測 `pnpm test`, `npm test`, `pytest`, `cargo test`, `go test` 或自訂指令）。
  - **自癒閉環**：若測試失敗，系統精準擷取錯誤堆疊 (Error Stacktrace) 並自動注入為下一輪 Observation，讓 Agent 自主修復直到測試全數通過才通知使用者（具備熔斷保護）。
- **工具命名標準化與語法 / Linter 即時回饋**：
  - 全面標準化核心工具命名（`read_file`, `write_file`, `edit_file`, `list_files`, `search_files`, `run_command`）。
  - Agent 執行 `write_file` 或 `edit_file` 後，後端自動調用 TypeScript Compiler AST 記憶體內極速解析（< 5ms）與 ESLint；若有語法或規則錯誤，行號、欄號、錯誤碼與修復指引即時附加於 `ToolResult` 尾端，促使模型在下個 Turn 立即修正。
- **智慧頻率限制診斷 (Rate Limit Diagnostics)**：
  - 精確解析 TPM (Tokens per minute)、RPM (Requests per minute)、RPD、Rolling Window 等 429 錯誤特徵。
  - 前端以 `RateLimitCard` 呈現友善倒數指示與模型切換建議，取代冰冷錯誤堆疊。
- **Model Context Protocol (MCP) 完整整合**：
  - 支援 JSON-RPC 2.0 over stdio 標準協定，無縫串接外部 MCP 工具與資源伺服器。
  - 提供前端視覺化 MCP 管理面板、精選市集（GitHub, PostgreSQL, Playwright, Codebase Memory 等）與設定熱重載（Hot-Reload）。
- **多對話背景持續執行與狀態隔離 (Multi-Session Isolation)**：
  - 各對話任務由獨立的狀態機與背景佇列處理，切換對話或新增任務不中斷運算。
  - 側邊欄與 Mission Control 即時呈現各對話的動態狀態徽章（推理中、生成中、執行中、待審批、測試中）。
- **Context Window 管理與 5 層系統提示詞架構**：
  - 智慧過濾二進位檔案，自動套用 `.gitignore`，檔案讀取與全文搜尋自動超長截斷保護。
  - 內建 5 層模組化 System Prompt 組裝管線（核心身份、工具規範、專案規則 `.harnirules`、記憶庫與動態經驗卡片）與 4 級 Context Window 解析體系，精準適配 Gemini、Claude、OpenAI 等主流旗艦模型。
- **主流服務商官方 OAuth 2.0、Antigravity 原生 ACP 模式、Gemini API 與配額池監控**：
  - **Google Antigravity**：支援官方 OAuth 授權，統一採用原生 **ACP 模式 (`agy acp` + In-Process Streamable HTTP MCP Bridge `HarniAcpMcpBridge`)** 與唯讀工具護欄，並內建 **Antigravity 即時配額池監控 (`AntigravityQuotaService` / `AntigravityQuotaPool`)**，即時檢視各模型剩餘額度百分比與重置倒數。`AgyAcpSession` 與 `AgyAcpSessionPool` 支援 300s 預設 turn timeout、900s `maxActiveToolWaitMs` 活躍工具等待防護、`start(signal)` 中斷支援、Windows `taskkill` 超時防護與 `reapTimer` 週期性回收。
  - **Google Gemini API (AI Studio)**：內建官方 Gemini API 供應商（串接 Google OpenAI 相容端點 `https://generativelanguage.googleapis.com/v1beta/openai` 與 `/v1beta/models` 動態模型探索），支援 `gemini-2.5-pro`、`gemini-2.5-flash`、`gemini-2.5-flash-lite` 等 1M Context 模型，並可兼作長期記憶系統的背景反思模型。
  - **Anthropic Claude (Pro / Max)**：Claude Code 相容 PKCE 授權，直接使用訂閱額度驅動 Claude 系列模型。
  - **OpenAI (Plus / Pro)**：Codex 相容 PKCE 授權，使用 ChatGPT 方案內含額度。
- **縱深防禦與企業級安全**：
  - **串流 DoS/OOM 防護**：HTTP 伺服端即時計數資料流，超出 10MB 硬上限立即熔斷並回傳 413 Payload Too Large。
  - **SQLite AES-256-GCM 加密保險箱與交易原子性**：API 金鑰與 OAuth Token 全數由後端 `SecurityService` 透過 PBKDF2/Scrypt 與 AES-256-GCM 加密存入本地 SQLite (`~/.harni/harni.db`)，並透過 `runInTransaction` 確保批次寫入交易原子性。
  - **路徑與工作區邊界防護**：內建 `pathSecurity.ts` 懸空符號連結 (Dangling Symlink) 與目錄穿越防禦、`workspaceSecurity.ts` 工作區白名單驗證、前端 `safeUrlTransform` / `redactUrlToken` 敏感權杖遮罩與 Electron `openExternal` 協定白名單。
- **Agent Skills 專業技能系統**：
  - 內建 15+ 款常用 SOP 技能（包含 `memory-bank`, `git-checkpoint-worktree`, `git-commit-from-memory`, `grill-me`, `code_review` 等），支援前端技能選單一鍵填入與工作區 `.skills/*.md` / `.agents/skills/*/SKILL.md` 自動載入。

---

## 系統架構 (Monorepo)

專案採用 **pnpm Monorepo** 全 TypeScript 嚴格模式架構：

```
harni/
├── packages/
│   ├── types/               # 前後端共用 TypeScript 型別合約、WebSocket 事件、Swarm/Memory/Schedule/Plugin/Quota 型別
│   └── agent-core/          # 獨立 Coding Agent 核心引擎 (狀態機, Subagents, Swarm 2.0, Memory, Scheduler, Plugins, Harness, Experience, ACP Bridge, AutoTest, Linter, Git, MCP)
└── apps/
    ├── server/              # Node.js HTTP (DoS防護) + WebSocket + PTY 終端 + SQLite 加密保險箱/記憶庫/Swarm持久化 + 配額與分支路由
    ├── web/                 # React 19 + Vite + TailwindCSS + Monaco (多語言高亮) + Xterm.js + Mission Control + TurnAnchorRail + MemoryManager + 浮動文件抽屜
    └── desktop/             # Electron 37 桌面端整合應用 (共用 ~/.harni/harni.db 與安全協定白名單)
```

```mermaid
graph TD
    subgraph Browser["Web Frontend (apps/web)"]
        UI_Chat["Chat & Thinking Panel<br/>(思維鏈、TurnAnchorRail、BranchDropdown)"]
        UI_MC["OrchestratorPanel (Mission Control)<br/>(跨對話調度、Swarm 2.0 檢視與操作)"]
        UI_Drawer["DocumentViewerDrawer (浮動文件抽屜)<br/>(Markdown 預覽、file:// 行號直開)"]
        UI_Question["Question Card<br/>(互動決策提問與選項反饋)"]
        UI_RateLimit["RateLimit & AntigravityQuotaPool<br/>(429 診斷與即時配額池監控)"]
        UI_Subagent["Subagent Panel<br/>(多代理人結構化報告與即時監控)"]
        UI_Editor["Monaco Editor & Diff<br/>(多語言高亮與差異比對)"]
        UI_Tree["File Explorer<br/>(專案目錄樹與即時診斷)"]
        UI_Term["Xterm.js Terminal<br/>(即時指令輸出)"]
        UI_MCP["MCP, ProviderModal & MemoryManager<br/>(工具伺服器、動態供應商與長期記憶管理)"]
    end

    subgraph Server["Backend Server (apps/server)"]
        WS_Gateway["WebSocket Gateway<br/>(多會話路由、提問推播、事件排程)"]
        Router_Mod["Modular Routers & DoS Guard<br/>(Auth, DB, MCP, Models, Plugins, Swarm, Memories, Branches, Quota)"]
        DB_Service["SQLite Encrypted Vault & Store<br/>(AES-256-GCM 憑證、Swarm 持久化、runInTransaction)"]
        FS_Service["Workspace FS & Security<br/>(檔案讀寫、workspaceSecurity 白名單)"]
        PTY_Service["Terminal PTY Service<br/>(跨平台偽終端行程)"]
    end

    subgraph AgentCore["Agent Core Engine (packages/agent-core)"]
        Session_Tasks["Multi-Session Task Manager<br/>(對話隔離與背景並行排程)"]
        State_Machine["Task State Machine<br/>(code/ask 雙模式、思考、工具調用、自癒閉環)"]
        Plugin_Mgr["WorkflowPluginManager<br/>(ToolGuard 等 7 大生命週期插件)"]
        Subagent_Mgr["Subagent Orchestrator<br/>(Researcher, Coder, Reviewer, Fork, Worktree)"]
        Swarm_Sched["Scheduler, SwarmBoard & StallMonitor<br/>(Cron/Timer、多頻道看板、swarm_wait、停滯偵測)"]
        Memory_Sys["Long-Term Memory System<br/>(SqliteMemoryStore FTS5, RRF 混合檢索, Reflector, Promoter)"]
        Harness_Exp["Harness & ExperienceManager<br/>(動態意圖裁剪、經驗提煉、ContrastiveProbe)"]
        ACP_Bridge["HarniAcpMcpBridge & AgyAcpSessionPool<br/>(Antigravity ACP MCP 橋接與會話池回收)"]
        Auto_Tester["Auto Test Runner<br/>(技術棧探測、堆疊擷取、自癒閉環)"]
        Syntax_Linter["Syntax & Linter Service<br/>(TS AST 極速解析、JSON、ESLint)"]
        Git_Checkpoint["Git Checkpoint Service<br/>(影子快照、Worktree 隔離複製、自動合併)"]
        MCP_Client["MCP Client / Manager<br/>(JSON-RPC 2.0 stdio 協定)"]
        Rate_Limiter["Rate Limit Parser<br/>(TPM/RPM/429 診斷與等待時間計算)"]
        Context_Mgr["Context Window Manager<br/>(5 層提示詞、Token 防爆截斷)"]
        Tool_Runner["Tool Registry<br/>(write_file / edit_file / memory_* / swarm_wait)"]
        LLM_Adapter["Multi-Provider Adapters<br/>(Antigravity ACP/Direct, Claude, OpenAI, Custom)"]
    end

    UI_Chat <-->|WebSocket| WS_Gateway
    UI_MC <-->|WebSocket| WS_Gateway
    UI_Drawer <-->|WebSocket| WS_Gateway
    UI_Question <-->|WebSocket| WS_Gateway
    UI_RateLimit <-->|WebSocket| WS_Gateway
    UI_Subagent <-->|WebSocket| WS_Gateway
    UI_Editor <-->|WebSocket| WS_Gateway
    UI_Tree <-->|WebSocket| WS_Gateway
    UI_Term <-->|WebSocket| WS_Gateway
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
    State_Machine --> Syntax_Linter
    State_Machine --> Git_Checkpoint
    State_Machine --> MCP_Client
    State_Machine --> Rate_Limiter
    State_Machine --> Context_Mgr
    State_Machine --> Tool_Runner
    State_Machine --> LLM_Adapter
```

---

## 快速開始 (Quick Start)

### 1. 環境需求
- **Node.js** >= 20.0.0
- **pnpm** >= 9.0.0（推薦使用專案鎖定之 `pnpm@12.18.0`）
- **C/C++ 建置工具**（供原生終端模組 `node-pty` 編譯使用）：
  - **Windows**：Visual Studio Build Tools (包含 C++ 套件) 或 Python
  - **Linux / macOS**：`gcc` / `g++` / `make` / `python3`

### 2. 安裝與設定
```bash
# 複製專案
git clone https://github.com/jerrymds/Harni.git
cd Harni

# 複製環境變數設定（可選，預設已配置為本機安全模式）
cp .env.example .env

# 安裝所有相依套件
pnpm install
```

### 3. 啟動開發伺服器
一鍵啟動後端伺服器 (Port 3001) 與前端 Web 介面 (Port 3000)：
```bash
pnpm dev
```

開啟瀏覽器造訪 **`http://localhost:3000`**，即可開始體驗專屬 Coding Agent IDE！

> [!TIP]
> **生產環境建置與桌面版打包 (Production Build & Desktop Packaging)**：
> ```bash
> # 建置所有套件與前後端生產環境產物
> pnpm build
>
> # 一鍵打包 Electron 跨平台桌面應用程式 (apps/desktop)
> pnpm package:desktop
> ```

---

## 安全性須知 (Security Notice)

> [!CAUTION]
> Harni 具備終端指令執行 (PTY) 與本機檔案系統讀寫權限。
> - **本機隔離**：預設僅監聽 `127.0.0.1`，僅供本機開發者存取。
> - **公開網路防護**：若需對區域網路或公網開放（`HOST=0.0.0.0`），**系統強制要求在 `.env` 中設定強密碼 `AUTH_TOKEN`**，以嚴格防止未授權的遠端代碼執行 (RCE)。
> - 完整安全政策請參閱 [SECURITY.md](SECURITY.md)。

---

## 模型配置與服務商認證

### 使用 Google Antigravity (OAuth / 原生 ACP 執行模式 / 配額池監控)
1. 設定 -> 模型，服務商選擇 **Google Antigravity**。
2. 支援透過 Google OAuth 官方帳號授權登入，並統一採用 **ACP 模式 (`agy acp`)**：
   - 透過本機 Antigravity CLI 搭配內建 `HarniAcpMcpBridge`（In-Process Streamable HTTP MCP Bridge），以原生 ACP / MCP Tool Schema 橋接 Harni 工具集、Mission Control 與子代理人調度，並結合 `agy` 原生工具執行與互動審批。
   - 在 **Ask 唯讀模式**、**Strict Orchestration** 或**唯讀子代理人**情境下，Harni 會強制啟用 ACP 互動權限審批並自動拒絕寫入／執行類原生工具，確保唯讀護欄生效。
3. **即時配額池監控 (`AntigravityQuotaPool`)**：設定面板與狀態列即時顯示各模型群組的剩餘配額百分比與重置時間倒數。

### 使用 Google Gemini API (AI Studio)
1. 設定 -> 模型，服務商選擇 **Gemini API**（位於 Google Antigravity 正下方）。
2. 輸入 Google AI Studio 核發之 Gemini API Key（`AIza...`，亦可透過環境變數 `GEMINI_API_KEY` 提供）。
3. 系統會透過 Google `/v1beta/models` 自動探索最新可用模型並與官方清單合併（支援 `gemini-2.5-flash`、`gemini-2.5-pro`、`gemini-2.5-flash-lite`、`gemini-2.0-flash` 等），透過 Google 官方 OpenAI 相容端點直連，同時支援多模態附件與背景記憶反思。

### 使用 Claude 訂閱登入 (Pro / Max)
1. 設定 -> 模型，服務商選擇 **Anthropic Claude**。
2. 點擊「**使用 Claude 登入**」，新分頁開啟 `claude.ai` 授權頁。
3. 同意授權後 claude.ai 會顯示一段 `code#state` 授權碼，**複製整段**貼回設定頁的輸入框，按「完成登入」。
4. `sk-ant-oat…` 權杖以 **AES-256-GCM 加密存入本地 SQLite**（`anthropic-oauth` 槽），到期自動續期。模型清單切換為訂閱可用的 Claude 系列。

### 使用 OpenAI 訂閱登入 (Plus / Pro)
1. 設定 -> 模型，服務商選擇 **OpenAI GPT**。
2. 點擊「**使用 OpenAI 登入**」，在 OpenAI 官方頁面完成 ChatGPT 帳號授權。
3. 授權頁會回到本機 `localhost:1455` 完成 PKCE 登入；請確保該連接埠未被占用。
4. 登入後會切換為訂閱可用的 Codex 模型。若另行儲存 OpenAI API Key，直接 API Key 優先。

### 使用其他 Provider 與動態供應商市集 (`ProviderModal`)
在設定頁面可選擇內建服務商（如 Gemini API、Anthropic Claude、OpenAI GPT、OpenRouter、OpenCode、Ollama 等），或透過 **動態供應商市集 (`ProviderModal`)** 一鍵掛載 DeepSeek、Groq、xAI、Mistral 或任意 OpenAI / Anthropic 相容的自訂網關（輸入自訂名稱、API Key、Base URL 與模型清單即可動態啟用）。

---

## 執行自動化測試

專案使用 **Vitest** 構建完整的多層級測試體系：

```bash
# 執行全專案自動化測試
pnpm test

# 單獨測試 Agent Core 引擎 (包含狀態機、多代理人編排、Swarm、排程、Plugins、自癒測試、語法 Linter、MCP、Git 快照等)
pnpm test:core

# 單獨測試後端伺服器 (包含 WebSocket 協定、多對話隔離、SQLite、PTY、DoS 串流防護等)
pnpm test:server

# 單獨測試前端 React 元件與 Zustand Store (包含 OrchestratorPanel、DocumentViewerDrawer、QuestionCard、RateLimitCard、SubagentPanel 等)
pnpm test:web

# 產出全專案測試覆蓋率報告
pnpm test:coverage

# 型別檢查與程式碼風格驗證
pnpm typecheck
pnpm lint
```

---

## 套件結構說明

| 套件路徑 | 說明 |
| :--- | :--- |
| **`packages/types`** (`@harni/types`) | 前後端共用 TypeScript 型別合約、WebSocket 事件協定 (`ServerToClientEvents`, `ClientToServerEvents`)、Subagent、Swarm 2.0（多頻道/計畫/持久化/Worktree）、Memory、Schedule、WorkflowPlugin、AntigravityQuota、Diagnostics、QuestionPrompt、RateLimitInfo、AutoTest 與多語系型別/解析工具 (`AppLocale`, `i18n.ts`) |
| **`packages/agent-core`** (`@harni/agent-core`) | 獨立 Coding Agent 核心引擎：<br/>• `engine.ts`：多對話任務狀態機、`code`/`ask` 雙模式、自癒閉環與提問掛起<br/>• `prompts/`：`SystemPromptBuilder` 5 層提示詞組裝與動態回覆語系注入<br/>• `plugins/`：`WorkflowPluginManager` 與 `ToolGuardPlugin` 等 7 大內建生命週期插件<br/>• `subagents/`：階層式多代理人管理器、Context Fork 與生命週期調度<br/>• `memory/`：企業級長期記憶系統（`SqliteMemoryStore` FTS5 + CJK Bigram、`MemoryEmbeddingClient` RRF 混合檢索、`MemoryReflector`、`MemoryCompactionFlusher`、`EpisodicRecallService`、`MemoryStalenessChecker`、`MemoryPromoter`）<br/>• `harness/`：`DynamicSubagentHarness` 動態意圖裁剪、`ExperienceManager` 自適應經驗學習與 `ContrastiveProbeRunner` 對比式探測<br/>• `scheduler/` & `swarm/`：`SchedulerService` 反應式 Cron/Timer 排程、`SwarmBoardService`（多頻道/計畫/模型熱切換/持久化）與 `SwarmStallMonitor` 停滯監控<br/>• `mcp/`：JSON-RPC 2.0 stdio MCP Client 與 Manager<br/>• `providers/`：`HarniAcpMcpBridge`、`AgyAcpSession` / `AgyAcpSessionPool`（含 `start(signal)`、Windows `taskkill` 防護與 `reapTimer` 回收）與多服務商適配器<br/>• `testing/`：`AutoTestRunner` 跨技術棧測試探測與堆疊擷取<br/>• `diagnostics/`：`SyntaxLinterService` TypeScript AST 極速語法與 Linter 解析<br/>• `git/`：`GitCheckpointService` 影子快照、`copyWorkingTreeState` Worktree 隔離複製、自動合併與生命週期修剪<br/>• `tools/`：標準化內建工具集（`read_file`, `write_file`, `edit_file`, `list_files`, `search_files`, `run_command`, `ask_question`, `invoke_subagent`, `swarm`, `swarm_wait`, `schedule`, `contrastive_probe`, `memory_search`, `memory_save`, `memory_forget` 等）<br/>• `utils/`：`pathSecurity.ts` 懸空符號連結防禦與 `rateLimit.ts` TPM/RPM 頻率限制智慧解析器 |
| **`apps/server`** (`@harni/server`) | Node.js HTTP + WebSocket + `node-pty` 伺服器、SQLite AES-256-GCM 加密保險箱與 Swarm 持久化 4 表（支援 `runInTransaction` 交易原子性與對話釘選欄位遷移）、`i18n/`（`resolveRequestLocale` 與 REST/WS/OAuth 認證頁多語系）、`workspaceSecurity.ts` 工作區白名單防護、`AntigravityQuotaService` 配額監控、`ModelService`（含 Gemini API 動態探索）、模組化 Router（含 `/api/workspace/files`, `/api/git/changes`, `/api/git/file-diff`, `/api/git/revert-file`, `/api/git/branches`, `/api/plugins`, `/api/swarm/:sessionId*`, `/api/memories*` 等）與 DoS 串流防護 |
| **`apps/web`** (`@harni/web`) | React 19 + Vite + TailwindCSS 網頁端 IDE，整合 Monaco 編輯器（`getMonacoLanguage` 多語言高亮）、Diff Viewer、Xterm.js、`i18n/`（零依賴 `useI18n` 多語系即時切換 `en` / `zh-TW` / `zh-CN`）、`DiffReviewPanel`（變更總覽與單檔還原）、`CommandPalette`（`Ctrl/Cmd+K` 全域指令面板）、`MermaidBlock`（安全 Mermaid 圖表即時渲染）、`CheckpointTimelineDropdown`（快照時間軸）、`TurnAnchorRail`（對話回合錨點導航列）、Follow-up 訊息佇列、系統桌面通知與提示音、`OrchestratorPanel` & `OrchestratorInspector` (Mission Control / Swarm 2.0)、`MemoryManager`、`DocumentViewerDrawer` (浮動文件檢視器)、`BranchDropdown`、`AntigravityQuotaPool`、`ProviderModal`、`SubagentPanel`、`QuestionCard`、`RateLimitCard` 與 MCP 管理面板 |
| **`apps/desktop`** (`@harni/desktop`) | Electron 37 跨平台桌面應用程式殼層，支援 `pnpm package:desktop` 一鍵打包、與 Web/Server 共用本地 SQLite 資料庫 (`~/.harni/harni.db`)、`resolveDesktopLocale` 啟動錯誤多語系對話框及 `openExternal` 安全協定白名單防護 |

---

## 社群參與與安全 (Community & Security)

歡迎提交 Issue、建議或 Pull Request 共同完善 Harni！
- **貢獻指引**：請詳閱 [CONTRIBUTING.md](CONTRIBUTING.md) 了解開發規範與 PR 流程。
- **安全政策**：若發現安全漏洞，請參閱 [SECURITY.md](SECURITY.md) 進行負責任的私下通報。

---

## License

本專案採用 [MIT License](LICENSE) 開源授權。
