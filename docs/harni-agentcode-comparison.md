# Harni 與 AGENTCode 功能對照與定位建議

查證日期：2026-12-15  
查證來源：Harni 公開 repo（https://github.com/jerrymds/Harni）README **與 2026-12-15 完成之 Harni 實際原始碼實地核對**；AGENTCode 公開 repo（https://github.com/kantorarthur/AGENTCode-IDE）與其 2026-12-09 發布說明。

> 原則：以下內容均依據公開資料與 Harni 實際原始碼核對結果撰寫，不誇大亦不遺漏缺口。Harni 端原先列為「未知」的 5 項細節皆已於原始碼核對後回填；僅 AGENTCode 端未深入查證的項目保留標示為「未知」。

## 一句話結論

AGENTCode 主打「桌面 IDE + 每個 agent 隔離工作 + 接受前自動驗證 + 可限制可改範圍」，賣的是**安全與可控**。經原始碼實地核對與後續補齊後，確認 Harni **已全數補齊 P0 與 P1 全部缺口**：具備 worktree 隔離與**一站式 Worktree 審核／接受合併／捨棄／發起 PR 工作流（P1-1）**、**統一四階段驗證關卡（`typecheck` → `lint` → `build` → `test` + 合併前攔截）**、單檔即時 linter、Diff Review、**SecretGuard 秘密檔案保護／憑證脫敏**、**逐任務／逐代理人 `writablePaths` / `readonlyPaths` 可改檔案範圍限制（含事前攔截與事後越界自動還原）**、**一鍵純本機隱私模式 `Local-Only Mode`（P1-2）**，以及 **Electron Windows / macOS / Linux 跨平台打包與 GitHub Actions Draft Release 自動化（P1-3）**；同時在**純網頁零安裝、非 Git 目錄相容、多代理人編排（Swarm 2.0 / Mission Control / Strict Orchestration）、長期記憶、多語系、多服務商 OAuth 與本地開源模型（Ollama / LM Studio / vLLM，含本機記憶 Embedding）**上擁有完整且顯著的差異優勢；原以為缺失的「本地模型支援」實為**已完整實作但文件未呈現**。

## 逐項對照

### 1. 獨立 git worktree 隔離

| | AGENTCode | Harni |
|---|---|---|
| 做法 | 每個 agent 有自己的 git worktree，互不碰彼此與使用者的檔案；可同時部署多個 agent，各有名稱與模型 | 有 Git Worktree 隔離沙盒（`.harni-worktrees/<sessionId>` 獨立分支）、完成後自動合併（`autoMergeWorktree`）、Swarm 成員的 `share`/`branch` worktree 隔離複製，並可於 `DiffReviewPanel` 一站式切換審核隔離分支並執行 `merge` / `discard` / `Create PR` |
| 附帶機制 | 本地資料放在 `.agentic_ide/` 並自動 gitignore | 另有影子檢查點快照（修改前自動備份）、Checkpoint 時間軸一鍵還原、過期快照與孤兒分支自動修剪 |

判斷：**這一項 Harni 不輸，甚至更完整**（多了檢查點時間軸與還原，且非 Git 目錄也能正常運作基礎 IDE 功能）。過去差異在呈現方式：AGENTCode 把「每個 agent 一個 worktree」當第一賣點講得很白話；新版 Harni README 已將「隔離 × 驗證 × 還原安全網」拉至開頭五大價值主張呈現。

### 2. 接受變更前的 build / test / lint 檢查

| | AGENTCode | Harni |
|---|---|---|
| 觸發時機 | agent 完成後、使用者接受前，IDE 自動 build、test、lint；沒接受前變更不進你的程式碼；也可改走 pull request 合併 | **已補齊統一四階段驗證管線（`VerificationRunner`）**：任務完成前由 `AutoTestRepairPlugin` 自動依序執行 `typecheck` → `lint` → `build` → `test`（探測 Node.js `pnpm`/`yarn`/`bun`/`npm`、Rust、Go、Python），失敗自動把錯誤階段與堆疊餵回 agent 修復，熔斷後觸發 Contrastive Probe；每次寫檔後亦即時做單檔 TS AST 與 ESLint 回饋 |
| build / typecheck 檢查 | 有，列為接受前三檢之一 | **已完整實作**：涵蓋跨檔 `typecheck`（`tsc` / `cargo check` / `go vet`）、`lint`、`build`（`package.json` `build` / `cargo build` / `go build`）與 `test`，輸出經 `redactSecrets()` 脫敏 |
| 接受流程 | 看 diff 後 Accept，或 merge PR | **已補齊統一驗證關卡與一站式 Worktree 審核／PR 流程（P1-1 完成）**：`DiffReviewPanel` 支援切換主工作區／Session Worktree／Swarm Worktree 作為審查目標，頂部內建 Verification Gate 狀態列（4 階段燈號、耗時、一鍵重跑與錯誤摘要展開），並提供「接受並合併」、「捨棄分支」與透過 `POST /api/worktrees/create-pr`（`gh` CLI）一鍵自動提交推送並發起 Pull Request；`mergeWorktree` 與 Swarm Worktree 合併預設執行驗證關卡，未通過回傳 `422` 攔截合併（支援 `force: true` 手動覆寫） |

判斷：**這一項 Harni 已補齊並結合「邊做邊修」自癒閉環與「合併前驗收」關卡**，不僅能在開發迴圈自動修復 `typecheck`/`lint`/`build`/`test` 失敗，也能在 worktree 合併與 Diff Review 時提供統一驗證報告與防呆攔截。

### 3. 可改檔案範圍限制

| | AGENTCode | Harni |
|---|---|---|
| 做法 | 部署 agent 時可指定它能改的檔案與資料夾；範圍外的變更會被撤銷；也可給 agent 專屬 skills/rules | 已實作：**模式層級**（`ask` 唯讀護欄）、**角色層級**（唯讀子代理人如 `researcher` 搭配 Strict Orchestration）、**工作區層級**（`workspaceRoot` / `workspaceSecurity` 白名單與路徑穿越／符號連結防護）、工具集裁剪（`DynamicSubagentHarness`），以及**任務／代理人層級 `FileScopeGuard`（`writablePaths` / `readonlyPaths` 雙層範圍防護）** |
| 逐 agent 檔案白名單 | 有，明確主打 | **已補齊（P0 完成）**：支援於 `startTask`、`invoke_subagent`、`swarm (action="add")` 與 `.harnirules/sub-agent.md` 指定 `writablePaths` / `readonlyPaths`（`readonlyPaths` 優先級高於 `writablePaths`，支援 glob 與目錄前綴語意）；`ToolGuardPlugin` 事前攔截越界寫檔並於系統提示詞注入範圍規則，任務／子代理人結束及 Worktree 合併前自動比對 Git 異動（保護啟動前 baseline dirty 檔案）並呼叫 `revertSingleFile()` 還原越界修改 |

判斷：**這一項 Harni 已完全補齊並進一步提供「事前提示 + 工具攔截 + baseline 保護的事後越界還原」雙層防護**，涵蓋主任務、一般子代理人、Swarm worker 與 `.harnirules` 靜態規則定義。

### 其他面向（定位相關）

| 面向 | AGENTCode | Harni（經原始碼核對更新） |
|---|---|---|
| 型態 | 桌面 IDE，Windows 10/11 與 Linux x64，尚無 macOS 版；專案需為至少有一個 commit 的 git repo | 純網頁跨平台版（Windows / macOS / Linux），**支援非 Git 目錄直接運作**（僅 Worktree / Git Diff 進階功能需 Git repo）；Electron 桌面端**已完整支援 Windows (NSIS `.exe`)、macOS (`.dmg` / `.zip`, arm64 + x64) 與 Linux (`.AppImage` / `.deb`, x64) 跨平台打包**，並配備 GitHub Actions 多平台自動建置與 Draft Release 工作流（P1-3 完成，跨平台覆蓋已超越僅支援 Win/Linux 的 AGENTCode） |
| 模型 | ChatGPT、Claude、Gemini、DeepSeek、Mistral；本地開源模型（Qwen、DeepSeek、gpt-oss、Llama）經 Ollama / LM Studio，免帳號免 key、程式碼不離開本機 | **本地模型與一鍵純本機隱私模式已完整實作（P1-2 完成）**：內建 `ollama`（自動探測 `/v1/models` 與 `/api/tags`，並處理 `content: null` 相容），市集一鍵預設 `lmstudio`、`vllm` 與本機 `custom`，`localhost`/`127.0.0.1` 免 API Key；長期記憶 Embedding 亦支援 `ollama`；設定面板提供「純本機隱私模式（`localOnlyMode`）」一鍵開關，鎖定雲端供應商並由 `localOnlyGuard` 於核心引擎硬性攔截任何非本機的主推論、子代理人／Swarm、Embedding 與背景反思請求。同時支援多服務商官方 OAuth（Google Antigravity ACP + 配額池、Claude Pro/Max、OpenAI Plus/Pro）與 Gemini API |
| 多代理人 | 多個 agent 平行部署、各自 worktree | 階層式子代理人（含 Strict Orchestration & `modelTierMap`）、Swarm 2.0 同儕協作看板、Mission Control 跨對話調度、反應式 Cron/Timer 排程 |
| 記憶 | 公開資料未強調（未知） | 企業級長期記憶：SQLite FTS5 + 向量 RRF 混合檢索（支援 Ollama Embedding）、三段式自動反思、壓縮前搶救、過時偵測與一鍵升級規則／技能 |
| 語系 | 公開資料未強調（未知） | 全端多語系 `en` / `zh-TW` / `zh-CN`，含 agent 回覆語系調適 |
| 隱私敘事 | gitignore 檔案與疑似秘密檔案（.env、keys、憑證）永不送出 | 已實作 SQLite AES-256-GCM 加密保險箱、10MB 串流 DoS/OOM 防護、雲端 Metadata / Link-local SSRF 防護、WebSocket Origin 白名單、Timing-safe Token 比對，以及 **`SecretGuard` 秘密防護層**：`read_file`/`write_file`/`edit_file` 強制阻擋 `.env`/`.pem`/`.key`/`id_rsa`/`secrets.json` 等秘密檔案與 `.harniignore`（支援 `!pattern` 否定放行、預設放行 `.env.example` 等範本）；`list_files`/`search_files` 統一套用秘密檔案、`.harniignore` 與 `.gitignore` 過濾；`run_command` 與 `ToolGuardPlugin` 透過 `redactSecrets()` 自動脫敏高風險憑證輸出。（註：建立 worktree 時仍會複製已忽略的 `.env` 供本機測試直接運行，但 LLM 工具無法讀取或外洩該檔案） |
| 擴充 | skills / rules 注入 agent 指令 | MCP 完整整合（本機 stdio + 遠端 Streamable HTTP + 完整 MCP OAuth 2.0 授權／續期／撤銷）、15+ 內建 Skills、7 大 Workflow Plugins 生命週期管線 |

## 上架介紹該強調的差異點（依說服力排序）

1. **純網頁、打開就能用（且支援非 Git 目錄）**：不用裝桌面 IDE、不用 VS Code 外掛，瀏覽器就是完整 IDE（Monaco + Diff + Xterm.js），而且一般非 Git 資料夾就能直接開工（AGENTCode 要求至少有一個 commit 的 git repo）。這是與 AGENTCode 桌面路線最直觀的區隔。
2. **多代理人協作而非單兵**：Swarm 2.0 同儕看板、Mission Control 跨對話調度、Strict Orchestration 與 `modelTierMap` 模型分級。AGENTCode 是「多個 agent 各做各的」，Harni 是「一群 agent 協作同一個目標」。
3. **訂閱 OAuth × 本地開源模型通吃**：既支援既有 Antigravity / Claude / OpenAI 訂閱額度，也已完整支援 **Ollama / LM Studio / vLLM** 本機免 Key 運行（連長期記憶 Embedding 都能跑在 Ollama），補齊隱私敏感開發者的離線需求。
4. **記得你的專案**：SQLite FTS5 + 向量混合長期記憶 + 經驗學習 + 過時偵測。這是 AGENTCode 公開資料沒有對應敘事的區塊。
5. **隔離與還原雙保險**：worktree 隔離沙盒 + 修改前影子檢查點 + Checkpoint 時間軸一鍵還原，正面回應「agent 會不會亂改我的 code」的疑慮。
6. **邊做邊驗證的自癒閉環**：自動測試修復 + 即時單檔 AST/Linter 回饋 + 熔斷後自動對比探測（Contrastive Probe），強調「錯誤在開發過程中就被 agent 自己修掉」。
7. **中文與多語系完整支援**（`zh-TW` / `zh-CN` / `en`）與 **完整 MCP 生態（stdio + 遠端 Streamable HTTP + OAuth 2.0）**，對華語使用者與企業內部工具串接有明顯門檻優勢。

對外介紹時應誠實揭露的安全邊界（3 項 P0 安全與驗收缺口已全數補齊）：
- 若有啟用使用者審批後的終端機指令（`run_command`），對外介紹時應誠實說明雖然工具層與 `ToolGuardPlugin` 已自動執行 `SecretGuard` 阻擋、`redactSecrets()` 輸出脫敏與事後 `FileScopeGuard` 越界自動還原，但終端指令本身在 OS 層仍執行於工作區環境。

## 值得補的缺口（優先順序與理由）

1. **【已完成】接受／合併前的統一驗證關卡（`typecheck` / `lint` / `build` / `test` 四階段管線與報告）**  
   實作說明：已建立 `VerificationRunner`（`packages/agent-core/src/testing/verificationRunner.ts`）與共用 `VerificationReport` 型別，升級 `AutoTestRepairPlugin` 執行多階段自癒閉環，於 `AgentCoreEngine.mergeWorktree` / `manageSwarmWorktree` 加入合併前驗證攔截（支援 `force: true` 手動覆寫），新增 `/api/verification/run`、`/api/verification/latest` 端點與 `422` 攔截回應，並於 `DiffReviewPanel` 頂部整合統一驗證狀態列。
2. **【已完成】逐 agent / 逐任務的可改檔案範圍限制（`writablePaths` / `readonlyPaths` + 越界自動還原）**  
   實作說明：已建立 `FileScopeGuard`（`packages/agent-core/src/utils/fileScopeGuard.ts`）與共用 `FileScopePolicy` / `ScopeViolationAuditResult` 型別；於 `ToolGuardPlugin` 實作 `write_file` / `edit_file` 事前攔截與系統提示詞範圍注入；擴充 `HarnirulesParser`（支援 `Writable Paths` / `Readonly Paths` 中英文語法）、`InvokeSubagentTool`、`SwarmTool (action="add")`、`SubagentInstance`、`SubagentManager` 與 `AgentCoreEngine.startTask()`；於任務／子代理人結束及 `mergeWorktree` / `mergeSubagentWorktree` 前以 `GitCheckpointService` 執行 `auditAndRevertOutOfScopeChanges()`，自動還原越界修改／新增檔案並完整保留啟動前 `baselineChangedFiles`。至此，3 項 P0 安全與驗收缺口已全數補齊。
3. **【已完成】SecretGuard 秘密檔案保護、`.harniignore` / `.gitignore` 統一過濾與輸出憑證脫敏**  
   實作說明：已建立 `SecretGuard`（`packages/agent-core/src/utils/secretGuard.ts`），於 `read_file` / `write_file` / `edit_file` 強制阻擋 `.env`、`.env.*`、金鑰憑證與 `.harniignore`（支援 `!pattern` 覆寫與範本白名單），於 `list_files` / `search_files` 統一套用秘密檔案、`.harniignore` 與 `.gitignore` 過濾，並於 `run_command` 與 `ToolGuardPlugin` 自動執行 `redactSecrets()` 憑證脫敏；建立 worktree 時雖仍保留複製已忽略的 `.env` 供本機測試執行，但 LLM 工具無法讀取或外洩該檔案。
4. **【已完成】P1-1 Worktree 一站式審核／合併／發起 PR 工作流**  
   實作說明：於 `GitCheckpointService`、`AgentCoreEngine` 與 `apps/server/src/routes/checkpoint.ts` 實作 `createWorktreePullRequest()` 與 `POST /api/worktrees/create-pr`（整合 `gh` CLI 自動提交、推送與建立 PR，並處理無遠端／缺少 `gh` CLI 之降級提示），同時於 `DiffReviewPanel` 新增審核目標切換（主工作區／Session Worktree／Swarm Worktree）與一站式接受合併／強制合併／捨棄分支／發起 PR 控制列。
5. **【已完成】P1-2 一鍵純本機隱私模式（`localOnlyMode` / `localOnlyGuard`）**  
   實作說明：建立 `packages/agent-core/src/utils/localOnlyGuard.ts`（`LocalOnlyModeError`、`isLocalHostname` 等），於引擎主推論、子代理人／Swarm、記憶 Embedding 與背景反思強制攔截非本機端點請求；於 `SettingsModal` 新增一鍵「純本機隱私模式」開關，啟用時自動鎖定雲端服務商並呈現鎖定狀態橫幅。
6. **【已完成】P1-3 Electron 跨平台桌面端打包與 Release 自動化（Windows / macOS / Linux）**  
   實作說明：補齊 `apps/desktop/package.json` 的 `win`（NSIS x64）、`mac`（DMG + ZIP, arm64 + x64）與 `linux`（AppImage + deb, x64）`build` 設定與統一 `artifactName`；抽離 `apps/desktop/scripts/distArgs.mjs` 並升級 `apps/desktop/scripts/dist.mjs` 支援 OS 自動偵測、平台／架構覆寫與可選 `--rebuild-pty`；新建跨平台 `scripts/package-desktop.mjs`（含 SHA256 計算與多架構輸出驗證）與根目錄 `package:desktop[:win|:mac|:linux]` 腳本（保留 `scripts/package-desktop.ps1` 向後相容）；建立 `.github/workflows/release-desktop.yml` 三平台 Matrix CI/CD 流程，於推送 `v*` tag 時自動產出 `SHA256SUMS.txt` 並建立 Draft GitHub Release。
7. **【已完成】README 敘事重排與已實作亮點補齊**（非功能缺口，為呈現缺口）  
   理由：將原本被功能牆埋沒的隔離／驗證／還原安全網、本地開源模型（Ollama / LM Studio / vLLM）與純本機隱私模式、Worktree 一站式審核與 PR、Electron 跨平台桌面打包、遠端 MCP OAuth 2.0、Strict Orchestration 與縱深安全細節整理呈現，並同步更新 `README.md` 與 `README.en.md`。

## 未知項目清單（僅保留未深入查證項目）

- AGENTCode 的長期記憶機制、多語系支援細節與內部實作架構（公開資料未強調，尚未深入查證）
