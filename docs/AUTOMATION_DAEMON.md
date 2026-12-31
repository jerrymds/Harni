# Harni Headless Automation Daemon（自架常駐執行指南）

> **核心定位**：Harni Automation Daemon 是**完全自架於使用者本機電腦、內網主機或私人伺服器的無 GUI 常駐程式**。Harni **不提供也不強制任何雲端託管服務**——所有 SQLite 資料庫（`harni.db`）、Webhook 簽章密鑰、Git 工作區與日誌檔皆保留在您自己的環境中。

---

## 1. 檔案與路徑預設位置

| 項目 | 預設路徑 | 說明 |
| :--- | :--- | :--- |
| SQLite 資料庫 | `~/.harni/harni.db` | 儲存自動化設定、執行歷史、事件稽核紀錄與加密憑證 |
| 狀態 / PID 檔 | `~/.harni/daemon.json` | 紀錄執行中 PID、啟動時間、監聽工作區與統計指標 |
| 日誌檔 | `~/.harni/logs/automation-daemon.log` | 結構化運作日誌（所有輸出皆經 `redactSecrets` 自動脫敏） |
| 工作區匯出檔 | `<workspace>/.harni/automations.json` | 不含任何密鑰的可攜式自動化設定匯出 |

---

## 2. 啟動、停止、狀態與日誌查詢

### 2.1 背景啟動（Detached 模式，預設）

```bash
# 使用預設工作區與 DB 在背景啟動 Daemon
harni daemon start

# 指定工作區、DB 並於本機回環埠開啟 Inbound Webhook 監聽器
harni daemon start \
  --cwd /path/to/your/repo \
  --db-path ~/.harni/harni.db \
  --port 4899 \
  --host 127.0.0.1
```

### 2.2 前景啟動（Foreground 模式，適合 systemd / Docker）

```bash
harni daemon start --foreground \
  --cwd /path/to/your/repo \
  --port 4899 \
  --host 127.0.0.1
```

常用旗標：
- `--no-http`：完全關閉 HTTP Inbound Webhook 監聽器，僅保留排程、檔案監聽與 Git ref 輪詢。
- `--no-watch-files`：停用 `fs.watch` 檔案變更監聽。
- `--poll-git-ms <ms>`：設定 Git refs 輪詢週期（預設 `10000` ms；`0` 表示停用輪詢，改用 Git hook 主動觸發）。
- `--local-only`：強制 Local-Only 模式，僅允許本機模型端點。
- `--pid-file <path>` / `--log-file <path>`：自訂狀態檔與日誌檔路徑。

### 2.3 查詢狀態、檢視日誌與停止

```bash
# 查看目前 Daemon 狀態（支援 --format json）
harni daemon status
harni daemon status --format json

# 檢視最近 100 行日誌（位於 ~/.harni/logs/automation-daemon.log）
harni daemon logs --lines 100

# 優雅停止背景 Daemon（發送 SIGTERM 並等待資源釋放）
harni daemon stop
```

---

## 3. 事件觸發與整合範例

### 3.1 Git Hook（`post-push` / `post-commit`）搭配 `harni trigger`

在 `.git/hooks/post-commit` 或 CI script 中直接呼叫 `harni trigger`，無需常駐 HTTP 端點即可觸發對應的自動化：

```bash
#!/usr/bin/env bash
BRANCH=$(git rev-parse --abbrev-ref HEAD)
COMMIT=$(git rev-parse HEAD)
FILES=$(git diff-tree --no-commit-id --name-only -r HEAD | paste -sd "," -)

harni trigger \
  --kind git_push \
  --cwd "$(pwd)" \
  --branch "$BRANCH" \
  --commit "$COMMIT" \
  --files "$FILES" \
  --format json
```

### 3.2 檔案變更監聽（`file_change`）

只要自動化設定 `triggers.enabled = true` 且 `triggers.kinds` 包含 `'file_change'`（並設定 `enabled: true` 啟用自動化），Daemon 會自動對該工作區啟用 `fs.watch`（防抖 300ms），並自動忽略 `.git`、`node_modules`、`.harni-worktrees`、`dist` 與 `.env*` 等機敏檔案。

### 3.3 Inbound Webhook 與 HMAC-SHA256 簽章驗證

當使用 `--port 4899` 啟動 Daemon（或透過 `apps/server` 的 `POST /api/automations/inbound/:automationId`）時，所有進站 Webhook **一律強制驗證 `HMAC-SHA256` 簽章**：

- 支援標頭：`X-Harni-Signature-256: sha256=<hex>` 或 GitHub 標準 `X-Hub-Signature-256: sha256=<hex>`。
- 驗證實作：使用 `crypto.timingSafeEqual` 常數時間比對，密鑰僅存放於加密 `AutomationSecretVault`，絕不寫入 `automations` 表或 `.harni/automations.json`。
- 未設定密鑰、缺少標頭或簽章不符一律回傳 `401`/`403` 並寫入 `automation_trigger_events` 稽核紀錄（不外洩密鑰明文）。

範例測試請求（Bash）：

```bash
SECRET="your-inbound-secret"
BODY='{"kind":"webhook","eventId":"evt-001","payloadSummary":"Manual sync"}'
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')"

curl -X POST "http://127.0.0.1:4899/inbound/auto_xxxxxxxxxxxx" \
  -H "Content-Type: application/json" \
  -H "X-Harni-Signature-256: $SIG" \
  -d "$BODY"
```

### 3.4 CI 失敗串接（`ci_failure`）

於 GitHub Actions / GitLab CI / 本機腳本失敗步驟觸發：

```bash
harni trigger \
  --kind ci_failure \
  --cwd /path/to/repo \
  --branch main \
  --ci-workflow "unit-tests" \
  --ci-status "failure" \
  --ci-error "vitest exited with code 1" \
  --event-id "ci-${GITHUB_RUN_ID:-local}"
```

---

## 4. 自架系統服務範本

### 4.1 Linux `systemd` User Service

建立 `~/.config/systemd/user/harni-daemon.service`：

```ini
[Unit]
Description=Harni Self-Hosted Headless Automation Daemon
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/youruser/projects/my-repo
ExecStart=/usr/bin/env harni daemon start --foreground --cwd /home/youruser/projects/my-repo --no-http
Restart=on-failure
RestartSec=5
StandardOutput=append:/home/youruser/.harni/logs/systemd-stdout.log
StandardError=append:/home/youruser/.harni/logs/systemd-stderr.log

[Install]
WantedBy=default.target
```

啟用與啟動：

```bash
systemctl --user daemon-reload
systemctl --user enable --now harni-daemon
systemctl --user status harni-daemon
```

### 4.2 Windows Task Scheduler（工作排程器）

```powershell
$Action = New-ScheduledTaskAction `
  -Execute "node.exe" `
  -Argument "D:\Work\Project\Harni\packages\cli\dist\bin.js daemon start --foreground --cwd D:\Projects\MyRepo --no-http"
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3
Register-ScheduledTask -TaskName "HarniAutomationDaemon" -Action $Action -Trigger $Trigger -Settings $Settings
```

### 4.3 Docker 自架範例

```dockerfile
FROM node:26-slim
WORKDIR /app
RUN npm install -g @harni/cli
VOLUME ["/root/.harni", "/workspace"]
CMD ["harni", "daemon", "start", "--foreground", "--cwd", "/workspace", "--host", "0.0.0.0", "--port", "4899"]
```

> 若透過反向代理對外開放 Webhook 埠，請務必使用 HTTPS（TLS）並為每支自動化設定獨立高強度 Inbound Secret。

---

## 5. 安全紅線（預設強制執行，不可繞過）

1. **新建與匯入預設暫停（`enabled: false`）**：任何新建或匯入的自動化在未經明確啟用前皆會忽略觸發事件（`paused_ignored`）。
2. **無彈窗窄授權（`permissionGrants`）**：無人值守執行僅允許預先核准的窄權限，且永久封鎖 `ask_question` 互動提問。
3. **機敏檔案永拒（`SecretGuard`）**：`.env`、金鑰與憑證檔案永久拒絕讀取，建立隔離 worktree 時 `skipCopyEnv: true`。
4. **寫入模式隔離（Worktree + Checkpoint）**：`executionKind: 'write'` 預設於獨立 Git worktree 執行並先建立 checkpoint，需人工檢視後再合併。
5. **原樣提示詞（`verbatimPrompt: true`）**：條件規則 `condition.rulePrompt` 僅送交決策層小模型判斷，絕不注入或竄改主任務 `automation.prompt`。
6. **去重與冷卻保護**：預設 5 分鐘去重（`dedupeWindowMs: 300000`）與 1 分鐘冷卻（`cooldownMs: 60000`），防止事件風暴與重複燒費。
