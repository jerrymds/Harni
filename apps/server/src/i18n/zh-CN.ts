import type { ServerMessageCatalog } from './en.js';

export const zhCN: ServerMessageCatalog = {
  // HTTP / Router errors
  'http.invalidRequestUrl': '无效的请求 URL',
  'http.unauthorized': '未经授权：缺少或无效的身份验证令牌',
  'http.invalidRouteParam': '无效的 URL 编码路由参数',
  'http.notFound': '未找到资源',
  'http.internalServerError': '服务器内部错误',
  'http.payloadTooLarge': '请求体过大：超出允许的最大限制',
  'http.invalidJsonBody': '无效的 JSON 请求体',
  'http.bodyMustBeJsonObject': '请求体必须为 JSON 对象',
  'http.forbiddenHost': '禁止访问：无效的 Host 请求头',
  'http.forbiddenOrigin': '禁止访问：已拦截跨来源请求',
  'http.forbiddenCrossSite': '禁止访问：已拦截跨站请求',
  'http.unsupportedMediaType': '不支持的媒体类型：请使用 application/json',

  // Common
  'common.missingSessionId': '缺少 sessionId',

  // Auth routes
  'auth.google.errorPrefix': 'Google 官方认证发生错误: {message}',
  'auth.google.stateInvalid': 'OAuth state 验证失败或已过期，请重新登录。',
  'auth.google.missingClientSecret': 'Google OAuth 缺少 clientSecret 配置，无法完成授权码交换。',
  'auth.google.tokenExchangeFailed': 'Google OAuth Token 交换失败，请重新登录。',
  'auth.google.missingAccessToken': 'Google OAuth 未返回有效的 access_token。',
  'auth.google.networkError': '无法连接到 Google OAuth 服务，请稍后再试。',
  'auth.google.missingCodeOrAccount': '缺少 Google 授权码 (code) 或账号信息，请重新登录。',
  'auth.google.missingEmail': '无法获取 Google 账号 Email，请确认授权范围后重新登录。',
  'auth.google.invalidConfigField': 'clientId 与 clientSecret 必须为字符串',
  'auth.anthropic.missingCode': '缺少授权码',
  'auth.anthropic.invalidState': '登录会话已过期或 state 不匹配，请重新点击“使用 Claude 登录”。',

  // OAuth pages & helpers
  'oauth.google.redirectTitle': '正在跳转至 Google 官方登录页面...',
  'oauth.google.redirectHeading': '正在打开 Google 官方登录页面',
  'oauth.google.redirectBody': '系统正在为您跳转至 Google 账号授权页面（accounts.google.com）以选择登录账号...',
  'oauth.google.redirectLink': '如果未自动跳转，请点此前往',
  'oauth.google.callbackTitle': 'Google 认证完成',
  'oauth.google.callbackHeading': 'Google 官方账号认证成功！',
  'oauth.google.callbackNote': '凭证已加密保存，窗口将自动关闭并同步至 Harni...',

  'oauth.anthropic.tokenExchangeFailed': 'Anthropic 令牌交换失败 ({status})：{detail}',
  'oauth.anthropic.tokenRefreshFailed': 'Anthropic 令牌刷新失败 ({status})：{detail}',
  'oauth.anthropic.modelSonnet45Desc': 'Claude 订阅 - 最新旗舰编程模型 (默认)',
  'oauth.anthropic.modelOpus41Desc': 'Claude 订阅 - 最强推理 (Max 方案)',
  'oauth.anthropic.modelSonnet37Desc': 'Claude 订阅 - 上一代主力',
  'oauth.anthropic.modelHaiku35Desc': 'Claude 订阅 - 高速轻量',

  'oauth.openai.pageTitle': 'OpenAI 登录',
  'oauth.openai.successHeading': 'OpenAI 登录完成',
  'oauth.openai.failureHeading': 'OpenAI 登录失败',
  'oauth.openai.closeWindowHint': '现在可以关闭此窗口。',
  'oauth.openai.stateMismatch': 'OAuth state 不匹配，请重新登录。',
  'oauth.openai.missingAuthCode': '未收到授权码。',
  'oauth.openai.connectedMessage': '已绑定 ChatGPT 订阅账号。',
  'oauth.openai.tokenExchangeFailed': 'Token 交换失败 ({status})',
  'oauth.openai.sessionExpired': 'OpenAI 登录已过期，请重新登录。',
  'oauth.openai.modelsFetchFailed': 'OpenAI 模型列表获取失败 ({status})',
  'oauth.openai.noAvailableModels': '此 ChatGPT 账号当前没有可用的 Codex 模型。',
  'oauth.openai.modelGpt56SolDesc': 'ChatGPT 订阅 - Codex 模型',

  // Checkpoint / Git routes
  'checkpoint.missingBranchName': '缺少分支名称',
  'checkpoint.missingPathQuery': '缺少 path 查询参数',
  'checkpoint.missingFilePath': '缺少文件路径',
  'checkpoint.invalidRequestField': '无效的请求字段类型',

  // Credentials routes
  'credentials.providerRequired': '必须指定模型提供商 (provider)',
  'credentials.apiKeyString': 'apiKey 必须为字符串',

  // DB routes
  'db.sessionNotFound': '未找到对话会话',

  // Models routes
  'models.openaiSessionInvalid': 'OpenAI 订阅登录已失效，请重新登录。',
  'models.localOnlyBlocked':
    "纯本地隐私模式已拦截非本地提供商 '{provider}' 的模型发现请求。",
  'models.apiKeyInQueryDisallowed':
    '不允许在 URL 查询参数中传递 apiKey，请改用 POST /api/models（JSON Body）或 x-provider-api-key 请求头。',

  // Plugins routes
  'plugins.invalidTogglePayload': '无效的插件 ID 或启用状态',
  'plugins.notFound': "未找到插件 '{id}'",

  // Swarm routes
  'swarm.invalidMessageContent': '缺少或无效的消息内容',
  'swarm.invalidModelPayload': '成员名称 (name) 与模型 (model) 必须为非空字符串',
  'swarm.invalidWorktreePayload': "无效的请求内容：需要 subagentId 与 action ('merge' | 'discard')",

  // Memories routes
  'memories.settingsAtLeastOneField': '至少需提供 learningMode、embedding 或 reflectionModel 其中一项',
  'memories.invalidLearningMode': '无效的 learningMode，应为 manual、light 或 auto',
  'memories.embeddingMustBeObject': 'embedding 必须为 JSON 对象',
  'memories.embeddingEnabledBoolean': 'embedding.enabled 必须为布尔值',
  'memories.invalidEmbeddingProvider': '无效的 embedding.provider，应为 openai、ollama 或 custom',
  'memories.embeddingBaseUrlString': 'embedding.baseURL 必须为字符串',
  'memories.embeddingBaseUrlRequired': '启用 embedding 时，embedding.baseURL 不能为空',
  'memories.embeddingBaseUrlInvalid': 'embedding.baseURL 必须为有效的 URL',
  'memories.embeddingBaseUrlProtocol': 'embedding.baseURL 必须使用 http: 或 https: 协议',
  'memories.embeddingBaseUrlUnsafe':
    '不允许使用不安全的 embedding.baseURL：已拦截 metadata 或链路本地地址',
  'memories.embeddingModelString': 'embedding.model 必须为字符串',
  'memories.embeddingModelRequired': '启用 embedding 时，embedding.model 不能为空',
  'memories.embeddingApiKeyString': 'embedding.apiKey 必须为字符串',
  'memories.reflectionModelObject': 'reflectionModel 必须为 JSON 对象',
  'memories.reflectionProviderString': 'reflectionModel.provider 必须为字符串',
  'memories.reflectionModelString': 'reflectionModel.model 必须为字符串',
  'memories.reflectionAntigravityUnsupported':
    'Antigravity ACP 提供商不支持直接反思推理，请选择其他模型提供商',
  'memories.reflectionModelRequired': '指定 provider 时，reflectionModel.model 不能为空',
  'memories.serviceUnavailable': '记忆服务当前不可用',
  'memories.workspaceRootString': 'workspaceRoot 必须为字符串',
  'memories.invalidQueryScope': "无效的 scope '{scope}'，应为 global、workspace 或 all",
  'memories.invalidCategoryWithVal':
    "无效的 category '{category}'，应为 preference、fact、procedural、pitfall 或 decision",
  'memories.titleRequired': 'title 为必填项且必须为非空字符串',
  'memories.contentRequired': 'content 为必填项且必须为非空字符串',
  'memories.invalidMutationScope': "无效的 scope，应为 'global' 或 'workspace'",
  'memories.invalidCategory': '无效的 category，应为 preference、fact、procedural、pitfall 或 decision',
  'memories.tagsArray': 'tags 必须为字符串数组',
  'memories.relatedFilesArray': 'relatedFiles 必须为字符串数组',
  'memories.pinnedBoolean': 'pinned 必须为布尔值',
  'memories.confidenceRange': 'confidence 必须为介于 0 与 1 之间的有限数值',
  'memories.triggerConditionString': 'triggerCondition 必须为字符串',
  'memories.idRequired': '必须提供记忆 ID',
  'memories.titleNonEmpty': 'title 必须为非空字符串',
  'memories.contentNonEmpty': 'content 必须为非空字符串',
  'memories.triggerConditionStringOrNull': 'triggerCondition 必须为字符串或 null',
  'memories.notFound': '未找到指定的记忆条目',
  'memories.invalidPromoteTarget': "无效的 target，应为 'harnirules' 或 'skill'",

  // Decision model routes
  'decision.invalidProvider':
    '无效的 provider，应为 gemini、typesafe、liquid、microsoft、levanto、openrouter、ollama 或 custom',
  'decision.invalidAuthMode':
    '无效的 authMode，应为 x-goog-api-key、bearer、api-key 或 none',
  'decision.enabledBoolean': 'enabled 必须为布尔值',
  'decision.baseUrlString': 'baseURL 必须为字符串',
  'decision.baseUrlRequired': '所选的决策模型提供商必须填写 baseURL',
  'decision.baseUrlInvalid': 'baseURL 必须为有效的 URL',
  'decision.baseUrlProtocol': 'baseURL 必须使用 http: 或 https: 协议',
  'decision.baseUrlUnsafe':
    '不允许使用不安全的 baseURL：已拦截 metadata 或链路本地地址',
  'decision.apiKeyRequiredForBaseUrlOverride':
    '测试未保存的自定义 baseURL 时，必须明确提供 apiKey',
  'decision.modelString': 'model 必须为字符串',
  'decision.modelRequired': '启用决策模型时，model 不能为空',
  'decision.useSharedGeminiKeyBoolean': 'useSharedGeminiKey 必须为布尔值',
  'decision.useSharedProviderKeyBoolean': 'useSharedProviderKey 必须为布尔值',
  'decision.timeoutRange': 'timeoutMs 必须为介于 500 与 15000 之间的整数',
  'decision.minConfidenceRange': 'minConfidence 必须为介于 0.5 与 0.99 之间的有限数值',
  'decision.featuresObject': 'features 必须为包含布尔值 subagentIntent 与 memoryRerank 标志的对象',
  'decision.apiKeyString': 'apiKey 必须为字符串',
  'decision.missingApiKey': '测试所选的决策模型连接需要提供 API 密钥',
  'decision.statsLimitRange': 'limit 必须为介于 1 与 200 之间的整数',
  'decision.usageLimitRange': 'limit 必须为介于 1 与 100 之间的整数',

  // Workspace routes
  'workspace.browseDialogPrompt': '请选择项目工作目录',

  // MCP OAuth routes & callback page
  'mcp.oauth.serverNotFound': "在配置中未找到 MCP 服务器 '{serverName}'",
  'mcp.oauth.notHttpServer': "MCP 服务器 '{serverName}' 未配置为 HTTP 服务器",
  'mcp.oauth.invalidState': 'OAuth state 验证失败或已过期，请重新进行授权连接。',
  'mcp.oauth.callbackTitle': 'MCP 服务器授权',
  'mcp.oauth.successHeading': 'MCP 服务器授权成功',
  'mcp.oauth.failureHeading': 'MCP 服务器授权失败',
  'mcp.oauth.successBody': "已完成 '{serverName}' 的授权，凭证已加密保存。",
  'mcp.oauth.closeWindowHint': '此窗口将自动关闭，您也可以立即手动关闭。',
  'mcp.oauth.localOnlyBlocked':
    "纯本地隐私模式已拦截非本地 MCP 服务器 '{serverName}' 的 OAuth 授权请求。",
  'mcp.apps.invalidResourceUri': "MCP App 资源 URI 必须以 'ui://' 开头",
  'mcp.apps.invalidToolCallPayload':
    '无效的 MCP App 工具调用内容：必须提供非空 name 与可选的对象类型 arguments',
  'mcp.apps.serverNotRunning': "MCP 服务器 '{serverName}' 当前未运行",
  'mcp.apps.resourceReadFailed': "无法从 '{serverName}' 读取 MCP App 资源 '{uri}'",
  'mcp.apps.toolCallFailed': "无法在 '{serverName}' 执行 MCP App 工具 '{toolName}'",

  // WebSocket errors
  'ws.terminalUnauthorized': "无权限访问终端 '{terminalId}'",
  'ws.terminalNotSubscribed': "此客户端尚未订阅终端 '{terminalId}'",
  'ws.invalidMessage': '无法处理消息：{error}',
  'ws.workspaceOutsideAllowedRoots':
    "路径访问被拒绝：workspaceRoot '{workspaceRoot}' 超出允许的工作目录范围",
  'ws.missingSessionIdForCompact': 'session:compact 缺少 sessionId',
  'ws.workspaceDirNotFound': '工作目录不存在：{path}',
  'ws.workspaceSetFailed': '无法设置工作目录：{error}',
  'ws.swarmPostMissingFields': '缺少 sessionId 或消息内容',
  'ws.swarmModelMissingFields': '缺少 sessionId、成员名称或模型',
  'ws.swarmWorktreeInvalidPayload': '无效的 swarm:worktree 请求内容',
  'ws.swarmPlanMissingFields': '缺少 sessionId 或计划内容',
  'ws.terminalAlreadyOwned': "终端 '{terminalId}' 已被其他客户端使用",
  'ws.invalidShellParam': '无效的 shell 参数',
  'ws.invalidShellPath': "无效的 shell 路径：'{shell}'",
  'ws.shellNotAllowed': "Shell '{shell}' 不在允许的列表内",
  'ws.invalidTerminalDimensions':
    '无效的终端尺寸：cols 与 rows 必须为介于 1 到 500 的整数',

  // OS Sandbox routes
  'sandbox.enabledBoolean': 'enabled 必须为布尔值',
  'sandbox.invalidBackend': '无效的 backend，应为 auto、bubblewrap 或 seatbelt',
  'sandbox.invalidOnUnavailable': '无效的 onUnavailable，应为 fail 或 unsandboxed',
  'sandbox.invalidNetworkMode': '无效的 networkMode，应为 disabled、allowlist 或 unrestricted',
  'sandbox.allowedDomainsArray': 'allowedDomains 必须为域名字符串数组',
  'sandbox.invalidAllowedDomain': "无效的 allowedDomains 项目：'{domain}'",
  'sandbox.allowLocalhostBoolean': 'allowLocalhostNetwork 必须为布尔值',
  'sandbox.writablePathsArray': 'additionalWritablePaths 必须为路径字符串数组',
  'sandbox.deniedReadPathsArray': 'deniedReadPaths 必须为路径字符串数组',
  'sandbox.invalidPathEntry': '路径项目必须为不包含换行或 NUL 字符的字符串',
  'sandbox.denyDefaultSensitiveBoolean': 'denyDefaultSensitiveReadPaths 必须为布尔值',
  'sandbox.isolateTmpBoolean': 'isolateTmp 必须为布尔值',
  'sandbox.binaryPathDisallowed':
    '出于安全考虑，不允许通过 HTTP 设置 binaryPath，请改在主机设置 HARNI_SANDBOX_BINARY 环境变量。',
  'sandbox.blockedPortsDisallowed':
    '出于安全考虑，不允许通过 HTTP 设置 blockedLocalhostPorts，受保护的服务器端口由主机自动管理。',

  // User Lifecycle Hooks routes
  'hooks.enabledBoolean': 'enabled 必须为布尔值',
  'hooks.allowWorkspaceHooksBoolean': 'allowWorkspaceHooks 必须为布尔值',
  'hooks.runInOsSandboxBoolean': 'runInOsSandbox 必须为布尔值',
  'hooks.failClosedBoolean': 'failClosed 必须为布尔值',
  'hooks.applyToSubagentsBoolean': 'applyToSubagents 必须为布尔值',
  'hooks.timeoutRange': 'timeoutMs 必须为介于 {min} 到 {max} 的整数',
  'hooks.maxStopContinuationsRange': 'maxStopContinuations 必须为介于 0 到 {max} 的整数',
  'hooks.hooksMustBeArray': 'hooks 必须为 Hook 规则数组',
  'hooks.tooManyRules': 'Hook 规则数量超过上限（最多 {max} 条）',
  'hooks.ruleMustBeObject': '每条 Hook 规则必须为 JSON 对象',
  'hooks.invalidEvent':
    '无效的 Hook 事件，应为 PreToolUse、PostToolUse、UserPromptSubmit 或 Stop',
  'hooks.commandRequired': 'command 必须为非空且不包含 NUL 字符的字符串',
  'hooks.idString': 'id 必须为字符串',
  'hooks.nameString': 'name 必须为字符串',
  'hooks.matcherInvalid': 'matcher 必须为不超过 {max} 个字符的字符串',
  'hooks.envInvalid': 'env 必须为合法环境变量名称映射至字符串（不含 NUL 字符）的对象',

  // Automation routes
  'automation.notFound': "找不到自动化任务 '{id}'",
  'automation.runNotFound': "找不到自动化任务 '{id}' 的执行记录 '{runId}'",
  'automation.inputRequired': 'input 必须为非空字符串',
  'automation.nameRequired': 'name 必须为非空字符串',
  'automation.promptRequired': 'prompt 必须为非空字符串',
  'automation.cronRequired': 'cronExpression 必须为非空字符串',
  'automation.invalidScope': '无效的 scope，应为 workspace 或 global',
  'automation.invalidEnabled': 'enabled 必须为布尔值',
  'automation.invalidGrantsArray': 'grants 必须为非空的窄授权数组',
  'automation.invalidImportPayload': '无效的自动化导出 JSON 格式（预期 schemaVersion 为 1）',
  'automation.invalidMode': '无效的执行模式，应为 trial 或 strict',
  'automation.templateIdRequired': 'templateId 必须为非空字符串',
  'automation.invalidStatusFilter': '无效的状态筛选值',
  'automation.webhookNotFound': "找不到 Webhook '{webhookId}'",
  'automation.webhookNameRequired': 'webhook 名称为必填字段',
  'automation.webhookUrlRequired': 'webhook URL 为必填字段',
  'automation.agentBoardSecretRejected': "禁止将敏感字段 '{field}' 写入 agentBoard 自动化定义，请改用 PUT /api/automations/agent-board/config 存入加密保险库。",
  'automation.invalidEventKind':
    '无效的事件触发类型，应为 git_push、file_change、webhook 或 ci_failure',
  'automation.invalidEventOutcome': '无效的事件触发结果筛选值',
  'automation.webhookSecretRequired': 'secret 必须为非空字符串',
  'automation.triggerSecretDisallowed':
    "禁止将敏感字段 '{field}' 写入 triggers 自动化定义，请改用 POST /api/automations/:id/webhook-secret 存入加密保险库。",
};
