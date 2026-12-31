import type { ServerMessageCatalog } from './en.js';

export const zhTW: ServerMessageCatalog = {
  // HTTP / Router errors
  'http.invalidRequestUrl': '無效的請求 URL',
  'http.unauthorized': '未經授權：缺少或無效的驗證權杖',
  'http.invalidRouteParam': '無效的 URL 編碼路由參數',
  'http.notFound': '找不到資源',
  'http.internalServerError': '內部伺服器錯誤',
  'http.payloadTooLarge': '請求內容過大：超過允許的上限',
  'http.invalidJsonBody': '無效的 JSON 請求內容',
  'http.bodyMustBeJsonObject': '請求內容必須為 JSON 物件',
  'http.forbiddenHost': '禁止存取：無效的 Host 標頭',
  'http.forbiddenOrigin': '禁止存取：已攔截跨來源請求',
  'http.forbiddenCrossSite': '禁止存取：已攔截跨網站請求',
  'http.unsupportedMediaType': '不支援的媒體類型：請使用 application/json',

  // Common
  'common.missingSessionId': '缺少 sessionId',

  // Auth routes
  'auth.google.errorPrefix': 'Google 官方認證發生錯誤: {message}',
  'auth.google.stateInvalid': 'OAuth state 驗證失敗或已逾時，請重新登入。',
  'auth.google.missingClientSecret': 'Google OAuth 缺少 clientSecret 設定，無法完成授權碼交換。',
  'auth.google.tokenExchangeFailed': 'Google OAuth Token 交換失敗，請重新登入。',
  'auth.google.missingAccessToken': 'Google OAuth 未回傳有效的 access_token。',
  'auth.google.networkError': '無法連線至 Google OAuth 服務，請稍後再試。',
  'auth.google.missingCodeOrAccount': '缺少 Google 授權碼 (code) 或帳號資訊，請重新登入。',
  'auth.google.missingEmail': '無法取得 Google 帳號 Email，請確認授權範圍後重新登入。',
  'auth.google.invalidConfigField': 'clientId 與 clientSecret 必須為字串',
  'auth.anthropic.missingCode': '缺少授權碼',
  'auth.anthropic.invalidState': '登入階段已逾時或 state 不符，請重新點「使用 Claude 登入」。',

  // OAuth pages & helpers
  'oauth.google.redirectTitle': '正在導向 Google 官方登入頁面...',
  'oauth.google.redirectHeading': '正在開啟 Google 官方登入頁面',
  'oauth.google.redirectBody': '系統正在為您導向 Google 帳號授權頁面（accounts.google.com）以選擇登入帳號...',
  'oauth.google.redirectLink': '若未自動跳轉，請點此前往',
  'oauth.google.callbackTitle': 'Google 認證完成',
  'oauth.google.callbackHeading': 'Google 官方帳號認證成功！',
  'oauth.google.callbackNote': '憑證已加密儲存，視窗將自動關閉並同步至 Harni...',

  'oauth.anthropic.tokenExchangeFailed': 'Anthropic 權杖交換失敗 ({status})：{detail}',
  'oauth.anthropic.tokenRefreshFailed': 'Anthropic 權杖更新失敗 ({status})：{detail}',
  'oauth.anthropic.modelSonnet45Desc': 'Claude 訂閱 - 最新旗艦編程模型 (預設)',
  'oauth.anthropic.modelOpus41Desc': 'Claude 訂閱 - 最強推理 (Max 方案)',
  'oauth.anthropic.modelSonnet37Desc': 'Claude 訂閱 - 上一代主力',
  'oauth.anthropic.modelHaiku35Desc': 'Claude 訂閱 - 高速輕量',

  'oauth.openai.pageTitle': 'OpenAI 登入',
  'oauth.openai.successHeading': 'OpenAI 登入完成',
  'oauth.openai.failureHeading': 'OpenAI 登入失敗',
  'oauth.openai.closeWindowHint': '現在可以關閉此視窗。',
  'oauth.openai.stateMismatch': 'OAuth state 不符，請重新登入。',
  'oauth.openai.missingAuthCode': '未收到授權碼。',
  'oauth.openai.connectedMessage': '已連結 ChatGPT 訂閱帳號。',
  'oauth.openai.tokenExchangeFailed': 'Token 交換失敗 ({status})',
  'oauth.openai.sessionExpired': 'OpenAI 登入已過期，請重新登入。',
  'oauth.openai.modelsFetchFailed': 'OpenAI 模型清單讀取失敗 ({status})',
  'oauth.openai.noAvailableModels': '此 ChatGPT 帳號目前沒有可用的 Codex 模型。',
  'oauth.openai.modelGpt56SolDesc': 'ChatGPT 訂閱 - Codex 模型',

  // Checkpoint / Git routes
  'checkpoint.missingBranchName': '缺少分支名稱',
  'checkpoint.missingPathQuery': '缺少 path 查詢參數',
  'checkpoint.missingFilePath': '缺少檔案路徑',
  'checkpoint.invalidRequestField': '無效的請求欄位型別',

  // Credentials routes
  'credentials.providerRequired': '必須指定模型供應商 (provider)',
  'credentials.apiKeyString': 'apiKey 必須為字串',

  // DB routes
  'db.sessionNotFound': '找不到對話階段',

  // Models routes
  'models.openaiSessionInvalid': 'OpenAI 訂閱登入已失效，請重新登入。',
  'models.localOnlyBlocked':
    "純本機隱私模式已攔截非本機供應商 '{provider}' 的模型探索請求。",
  'models.apiKeyInQueryDisallowed':
    '不允許於 URL 查詢參數傳遞 apiKey，請改用 POST /api/models（JSON Body）或 x-provider-api-key 標頭。',

  // Plugins routes
  'plugins.invalidTogglePayload': '無效的外掛 ID 或啟用狀態',
  'plugins.notFound': "找不到外掛 '{id}'",

  // Swarm routes
  'swarm.invalidMessageContent': '缺少或無效的訊息內容',
  'swarm.invalidModelPayload': '成員名稱 (name) 與模型 (model) 必須為非空字串',
  'swarm.invalidWorktreePayload': "無效的請求內容：需要 subagentId 與 action ('merge' | 'discard')",

  // Memories routes
  'memories.settingsAtLeastOneField': '至少須提供 learningMode、embedding 或 reflectionModel 其中一項',
  'memories.invalidLearningMode': '無效的 learningMode，應為 manual、light 或 auto',
  'memories.embeddingMustBeObject': 'embedding 必須為 JSON 物件',
  'memories.embeddingEnabledBoolean': 'embedding.enabled 必須為布林值',
  'memories.invalidEmbeddingProvider': '無效的 embedding.provider，應為 openai、ollama 或 custom',
  'memories.embeddingBaseUrlString': 'embedding.baseURL 必須為字串',
  'memories.embeddingBaseUrlRequired': '啟用 embedding 時，embedding.baseURL 不可為空',
  'memories.embeddingBaseUrlInvalid': 'embedding.baseURL 必須為有效的 URL',
  'memories.embeddingBaseUrlProtocol': 'embedding.baseURL 必須使用 http: 或 https: 通訊協定',
  'memories.embeddingBaseUrlUnsafe':
    '不允許使用不安全的 embedding.baseURL：已封鎖 metadata 或本機連結位址',
  'memories.embeddingModelString': 'embedding.model 必須為字串',
  'memories.embeddingModelRequired': '啟用 embedding 時，embedding.model 不可為空',
  'memories.embeddingApiKeyString': 'embedding.apiKey 必須為字串',
  'memories.reflectionModelObject': 'reflectionModel 必須為 JSON 物件',
  'memories.reflectionProviderString': 'reflectionModel.provider 必須為字串',
  'memories.reflectionModelString': 'reflectionModel.model 必須為字串',
  'memories.reflectionAntigravityUnsupported':
    'Antigravity ACP 供應商不支援直接反思推論，請選擇其他模型供應商',
  'memories.reflectionModelRequired': '指定 provider 時，reflectionModel.model 不可為空',
  'memories.serviceUnavailable': '記憶服務目前無法使用',
  'memories.workspaceRootString': 'workspaceRoot 必須為字串',
  'memories.invalidQueryScope': "無效的 scope '{scope}'，應為 global、workspace 或 all",
  'memories.invalidCategoryWithVal':
    "無效的 category '{category}'，應為 preference、fact、procedural、pitfall 或 decision",
  'memories.titleRequired': 'title 為必填項目且必須為非空字串',
  'memories.contentRequired': 'content 為必填項目且必須為非空字串',
  'memories.invalidMutationScope': "無效的 scope，應為 'global' 或 'workspace'",
  'memories.invalidCategory': '無效的 category，應為 preference、fact、procedural、pitfall 或 decision',
  'memories.tagsArray': 'tags 必須為字串陣列',
  'memories.relatedFilesArray': 'relatedFiles 必須為字串陣列',
  'memories.pinnedBoolean': 'pinned 必須為布林值',
  'memories.confidenceRange': 'confidence 必須為介於 0 與 1 之間的有限數值',
  'memories.triggerConditionString': 'triggerCondition 必須為字串',
  'memories.idRequired': '必須提供記憶 ID',
  'memories.titleNonEmpty': 'title 必須為非空字串',
  'memories.contentNonEmpty': 'content 必須為非空字串',
  'memories.triggerConditionStringOrNull': 'triggerCondition 必須為字串或 null',
  'memories.notFound': '找不到指定的記憶項目',
  'memories.invalidPromoteTarget': "無效的 target，應為 'harnirules' 或 'skill'",

  // Decision model routes
  'decision.invalidProvider':
    '無效的 provider，應為 gemini、typesafe、liquid、microsoft、levanto、openrouter、ollama 或 custom',
  'decision.invalidAuthMode':
    '無效的 authMode，應為 x-goog-api-key、bearer、api-key 或 none',
  'decision.enabledBoolean': 'enabled 必須為布林值',
  'decision.baseUrlString': 'baseURL 必須為字串',
  'decision.baseUrlRequired': '所選的決策模型供應商必須填寫 baseURL',
  'decision.baseUrlInvalid': 'baseURL 必須為有效的 URL',
  'decision.baseUrlProtocol': 'baseURL 必須使用 http: 或 https: 通訊協定',
  'decision.baseUrlUnsafe':
    '不允許使用不安全的 baseURL：已封鎖 metadata 或本機連結位址',
  'decision.apiKeyRequiredForBaseUrlOverride':
    '測試未儲存的自訂 baseURL 時，必須明確提供 apiKey',
  'decision.modelString': 'model 必須為字串',
  'decision.modelRequired': '啟用決策模型時，model 不可為空',
  'decision.useSharedGeminiKeyBoolean': 'useSharedGeminiKey 必須為布林值',
  'decision.useSharedProviderKeyBoolean': 'useSharedProviderKey 必須為布林值',
  'decision.timeoutRange': 'timeoutMs 必須為介於 500 與 15000 之間的整數',
  'decision.minConfidenceRange': 'minConfidence 必須為介於 0.5 與 0.99 之間的有限數值',
  'decision.featuresObject': 'features 必須為包含布林值 subagentIntent 與 memoryRerank 旗標的物件',
  'decision.apiKeyString': 'apiKey 必須為字串',
  'decision.missingApiKey': '測試所選的決策模型連線需要提供 API 金鑰',
  'decision.statsLimitRange': 'limit 必須為介於 1 與 200 之間的整數',
  'decision.usageLimitRange': 'limit 必須為介於 1 與 100 之間的整數',

  // Workspace routes
  'workspace.browseDialogPrompt': '請選擇專案工作目錄',

  // MCP OAuth routes & callback page
  'mcp.oauth.serverNotFound': "在設定中找不到 MCP 伺服器 '{serverName}'",
  'mcp.oauth.notHttpServer': "MCP 伺服器 '{serverName}' 未設定為 HTTP 伺服器",
  'mcp.oauth.invalidState': 'OAuth state 驗證失敗或已過期，請重新進行授權連線。',
  'mcp.oauth.callbackTitle': 'MCP 伺服器授權',
  'mcp.oauth.successHeading': 'MCP 伺服器授權成功',
  'mcp.oauth.failureHeading': 'MCP 伺服器授權失敗',
  'mcp.oauth.successBody': "已完成 '{serverName}' 的授權，憑證已加密儲存。",
  'mcp.oauth.closeWindowHint': '此視窗將自動關閉，您也可以立即手動關閉。',
  'mcp.oauth.localOnlyBlocked':
    "純本機隱私模式已攔截非本機 MCP 伺服器 '{serverName}' 的 OAuth 授權請求。",
  'mcp.apps.invalidResourceUri': "MCP App 資源 URI 必須以 'ui://' 開頭",
  'mcp.apps.invalidToolCallPayload':
    '無效的 MCP App 工具呼叫內容：必須提供非空 name 與選填的物件型別 arguments',
  'mcp.apps.serverNotRunning': "MCP 伺服器 '{serverName}' 目前未執行",
  'mcp.apps.resourceReadFailed': "無法從 '{serverName}' 讀取 MCP App 資源 '{uri}'",
  'mcp.apps.toolCallFailed': "無法在 '{serverName}' 執行 MCP App 工具 '{toolName}'",

  // WebSocket errors
  'ws.terminalUnauthorized': "無權限存取終端機 '{terminalId}'",
  'ws.terminalNotSubscribed': "此用戶端尚未訂閱終端機 '{terminalId}'",
  'ws.invalidMessage': '無法處理訊息：{error}',
  'ws.workspaceOutsideAllowedRoots':
    "路徑存取遭拒：workspaceRoot '{workspaceRoot}' 超出允許的工作目錄範圍",
  'ws.missingSessionIdForCompact': 'session:compact 缺少 sessionId',
  'ws.workspaceDirNotFound': '工作目錄不存在：{path}',
  'ws.workspaceSetFailed': '無法設定工作目錄：{error}',
  'ws.swarmPostMissingFields': '缺少 sessionId 或訊息內容',
  'ws.swarmModelMissingFields': '缺少 sessionId、成員名稱或模型',
  'ws.swarmWorktreeInvalidPayload': '無效的 swarm:worktree 請求內容',
  'ws.swarmPlanMissingFields': '缺少 sessionId 或計畫內容',
  'ws.terminalAlreadyOwned': "終端機 '{terminalId}' 已被其他用戶端使用",
  'ws.invalidShellParam': '無效的 shell 參數',
  'ws.invalidShellPath': "無效的 shell 路徑：'{shell}'",
  'ws.shellNotAllowed': "Shell '{shell}' 不在允許的清單內",
  'ws.invalidTerminalDimensions':
    '無效的終端機尺寸：cols 與 rows 必須為介於 1 到 500 的整數',

  // OS Sandbox routes
  'sandbox.enabledBoolean': 'enabled 必須為布林值',
  'sandbox.invalidBackend': '無效的 backend，應為 auto、bubblewrap 或 seatbelt',
  'sandbox.invalidOnUnavailable': '無效的 onUnavailable，應為 fail 或 unsandboxed',
  'sandbox.invalidNetworkMode': '無效的 networkMode，應為 disabled、allowlist 或 unrestricted',
  'sandbox.allowedDomainsArray': 'allowedDomains 必須為網域字串陣列',
  'sandbox.invalidAllowedDomain': "無效的 allowedDomains 項目：'{domain}'",
  'sandbox.allowLocalhostBoolean': 'allowLocalhostNetwork 必須為布林值',
  'sandbox.writablePathsArray': 'additionalWritablePaths 必須為路徑字串陣列',
  'sandbox.deniedReadPathsArray': 'deniedReadPaths 必須為路徑字串陣列',
  'sandbox.invalidPathEntry': '路徑項目必須為不包含換行或 NUL 字元的字串',
  'sandbox.denyDefaultSensitiveBoolean': 'denyDefaultSensitiveReadPaths 必須為布林值',
  'sandbox.isolateTmpBoolean': 'isolateTmp 必須為布林值',
  'sandbox.binaryPathDisallowed':
    '基於安全性考量，不允許透過 HTTP 設定 binaryPath，請改於主機設定 HARNI_SANDBOX_BINARY 環境變數。',
  'sandbox.blockedPortsDisallowed':
    '基於安全性考量，不允許透過 HTTP 設定 blockedLocalhostPorts，受保護的伺服器連接埠由主機自動管理。',

  // User Lifecycle Hooks routes
  'hooks.enabledBoolean': 'enabled 必須為布林值',
  'hooks.allowWorkspaceHooksBoolean': 'allowWorkspaceHooks 必須為布林值',
  'hooks.runInOsSandboxBoolean': 'runInOsSandbox 必須為布林值',
  'hooks.failClosedBoolean': 'failClosed 必須為布林值',
  'hooks.applyToSubagentsBoolean': 'applyToSubagents 必須為布林值',
  'hooks.timeoutRange': 'timeoutMs 必須為介於 {min} 到 {max} 的整數',
  'hooks.maxStopContinuationsRange': 'maxStopContinuations 必須為介於 0 到 {max} 的整數',
  'hooks.hooksMustBeArray': 'hooks 必須為 Hook 規則陣列',
  'hooks.tooManyRules': 'Hook 規則數量超過上限（最多 {max} 筆）',
  'hooks.ruleMustBeObject': '每筆 Hook 規則必須為 JSON 物件',
  'hooks.invalidEvent':
    '無效的 Hook 事件，應為 PreToolUse、PostToolUse、UserPromptSubmit 或 Stop',
  'hooks.commandRequired': 'command 必須為非空且不包含 NUL 字元的字串',
  'hooks.idString': 'id 必須為字串',
  'hooks.nameString': 'name 必須為字串',
  'hooks.matcherInvalid': 'matcher 必須為不超過 {max} 個字元的字串',
  'hooks.envInvalid': 'env 必須為合法環境變數名稱對應至字串（不含 NUL 字元）的物件',

  // Automation routes
  'automation.notFound': "找不到自動化任務 '{id}'",
  'automation.runNotFound': "找不到自動化任務 '{id}' 的執行紀錄 '{runId}'",
  'automation.inputRequired': 'input 必須為非空字串',
  'automation.nameRequired': 'name 必須為非空字串',
  'automation.promptRequired': 'prompt 必須為非空字串',
  'automation.cronRequired': 'cronExpression 必須為非空字串',
  'automation.invalidScope': '無效的 scope，應為 workspace 或 global',
  'automation.invalidEnabled': 'enabled 必須為布林值',
  'automation.invalidGrantsArray': 'grants 必須為非空的窄授權陣列',
  'automation.invalidImportPayload': '無效的自動化匯出 JSON 格式（預期 schemaVersion 為 1）',
  'automation.invalidMode': '無效的執行模式，應為 trial 或 strict',
  'automation.templateIdRequired': 'templateId 必須為非空字串',
  'automation.invalidStatusFilter': '無效的狀態篩選值',
  'automation.webhookNotFound': "找不到 Webhook '{webhookId}'",
  'automation.webhookNameRequired': 'webhook 名稱為必填欄位',
  'automation.webhookUrlRequired': 'webhook URL 為必填欄位',
  'automation.agentBoardSecretRejected': "禁止將敏感欄位 '{field}' 寫入 agentBoard 自動化定義，請改用 PUT /api/automations/agent-board/config 存入加密保險庫。",
  'automation.invalidEventKind':
    '無效的事件觸發類型，應為 git_push、file_change、webhook 或 ci_failure',
  'automation.invalidEventOutcome': '無效的事件觸發結果篩選值',
  'automation.webhookSecretRequired': 'secret 必須為非空字串',
  'automation.triggerSecretDisallowed':
    "禁止將敏感欄位 '{field}' 寫入 triggers 自動化定義，請改用 POST /api/automations/:id/webhook-secret 存入加密保險庫。",
};
