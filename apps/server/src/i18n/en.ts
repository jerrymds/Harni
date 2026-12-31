export const en = {
  // HTTP / Router errors
  'http.invalidRequestUrl': 'Invalid request URL',
  'http.unauthorized': 'Unauthorized: Missing or invalid authentication token',
  'http.invalidRouteParam': 'Invalid URL-encoded route parameter',
  'http.notFound': 'Not Found',
  'http.internalServerError': 'Internal Server Error',
  'http.payloadTooLarge': 'Payload Too Large: Request body exceeds maximum allowed size',
  'http.invalidJsonBody': 'Invalid JSON request body',
  'http.bodyMustBeJsonObject': 'Request body must be a JSON object',
  'http.forbiddenHost': 'Forbidden: Invalid Host header',
  'http.forbiddenOrigin': 'Forbidden: Cross-origin request blocked',
  'http.forbiddenCrossSite': 'Forbidden: Cross-site request blocked',
  'http.unsupportedMediaType': 'Unsupported Media Type: Expected application/json',

  // Common
  'common.missingSessionId': 'Missing sessionId',

  // Auth routes
  'auth.google.errorPrefix': 'Google OAuth error: {message}',
  'auth.google.stateInvalid': 'OAuth state verification failed or expired. Please sign in again.',
  'auth.google.missingClientSecret':
    'Google OAuth is missing clientSecret configuration and cannot complete authorization code exchange.',
  'auth.google.tokenExchangeFailed': 'Google OAuth token exchange failed. Please sign in again.',
  'auth.google.missingAccessToken': 'Google OAuth did not return a valid access_token.',
  'auth.google.networkError': 'Unable to connect to Google OAuth service. Please try again later.',
  'auth.google.missingCodeOrAccount':
    'Missing Google authorization code or account information. Please sign in again.',
  'auth.google.missingEmail':
    'Unable to retrieve Google account email. Please verify authorization scopes and sign in again.',
  'auth.google.invalidConfigField': 'clientId and clientSecret must be strings',
  'auth.anthropic.missingCode': 'Missing authorization code',
  'auth.anthropic.invalidState':
    'Login session expired or state mismatch. Please click "Sign in with Claude" again.',

  // OAuth pages & helpers
  'oauth.google.redirectTitle': 'Redirecting to Google Official Sign-In...',
  'oauth.google.redirectHeading': 'Opening Google Official Sign-In',
  'oauth.google.redirectBody':
    'Redirecting you to Google Account authorization (accounts.google.com) to choose an account...',
  'oauth.google.redirectLink': 'Click here if not redirected automatically',
  'oauth.google.callbackTitle': 'Google Authentication Complete',
  'oauth.google.callbackHeading': 'Google Account Authentication Successful!',
  'oauth.google.callbackNote':
    'Credentials encrypted and saved. This window will close automatically and sync with Harni...',

  'oauth.anthropic.tokenExchangeFailed': 'Anthropic token exchange failed ({status}): {detail}',
  'oauth.anthropic.tokenRefreshFailed': 'Anthropic token refresh failed ({status}): {detail}',
  'oauth.anthropic.modelSonnet45Desc': 'Claude Subscription - Latest flagship coding model (Default)',
  'oauth.anthropic.modelOpus41Desc': 'Claude Subscription - Strongest reasoning (Max plan)',
  'oauth.anthropic.modelSonnet37Desc': 'Claude Subscription - Previous flagship model',
  'oauth.anthropic.modelHaiku35Desc': 'Claude Subscription - Fast and lightweight',

  'oauth.openai.pageTitle': 'OpenAI Sign-In',
  'oauth.openai.successHeading': 'OpenAI Sign-In Complete',
  'oauth.openai.failureHeading': 'OpenAI Sign-In Failed',
  'oauth.openai.closeWindowHint': 'You may now close this window.',
  'oauth.openai.stateMismatch': 'OAuth state mismatch. Please sign in again.',
  'oauth.openai.missingAuthCode': 'Authorization code was not received.',
  'oauth.openai.connectedMessage': 'ChatGPT subscription account linked.',
  'oauth.openai.tokenExchangeFailed': 'Token exchange failed ({status})',
  'oauth.openai.sessionExpired': 'OpenAI sign-in has expired. Please sign in again.',
  'oauth.openai.modelsFetchFailed': 'Failed to fetch OpenAI model list ({status})',
  'oauth.openai.noAvailableModels': 'No Codex models are currently available for this ChatGPT account.',
  'oauth.openai.modelGpt56SolDesc': 'ChatGPT Subscription - Codex Model',

  // Checkpoint / Git routes
  'checkpoint.missingBranchName': 'Missing branch name',
  'checkpoint.missingPathQuery': 'Missing path query parameter',
  'checkpoint.missingFilePath': 'Missing file path',
  'checkpoint.invalidRequestField': 'Invalid request field type',

  // Credentials routes
  'credentials.providerRequired': 'Provider is required',
  'credentials.apiKeyString': 'apiKey must be a string',

  // DB routes
  'db.sessionNotFound': 'Session not found',

  // Models routes
  'models.openaiSessionInvalid': 'OpenAI subscription sign-in has expired. Please sign in again.',
  'models.localOnlyBlocked':
    "Local-Only Mode blocked model discovery for non-local provider '{provider}'.",
  'models.apiKeyInQueryDisallowed':
    'Passing apiKey in URL query string is not allowed. Use POST /api/models with a JSON body or the x-provider-api-key header.',

  // Plugins routes
  'plugins.invalidTogglePayload': 'Invalid plugin id or enabled state',
  'plugins.notFound': "Plugin '{id}' not found",

  // Swarm routes
  'swarm.invalidMessageContent': 'Missing or invalid message content',
  'swarm.invalidModelPayload': 'Both name and model must be non-empty strings',
  'swarm.invalidWorktreePayload': "Invalid payload: requires subagentId and action ('merge' | 'discard')",

  // Memories routes
  'memories.settingsAtLeastOneField':
    'At least one of learningMode, embedding, or reflectionModel must be provided',
  'memories.invalidLearningMode': 'Invalid learningMode. Expected one of: manual, light, auto',
  'memories.embeddingMustBeObject': 'embedding must be a JSON object',
  'memories.embeddingEnabledBoolean': 'embedding.enabled must be a boolean',
  'memories.invalidEmbeddingProvider':
    'Invalid embedding.provider. Expected one of: openai, ollama, custom',
  'memories.embeddingBaseUrlString': 'embedding.baseURL must be a string',
  'memories.embeddingBaseUrlRequired': 'embedding.baseURL must be non-empty when embedding is enabled',
  'memories.embeddingBaseUrlInvalid': 'embedding.baseURL must be a valid URL',
  'memories.embeddingBaseUrlProtocol': 'embedding.baseURL must use http: or https: protocol',
  'memories.embeddingBaseUrlUnsafe':
    'Unsafe embedding.baseURL is not allowed: blocked metadata/link-local host',
  'memories.embeddingModelString': 'embedding.model must be a string',
  'memories.embeddingModelRequired': 'embedding.model must be non-empty when embedding is enabled',
  'memories.embeddingApiKeyString': 'embedding.apiKey must be a string',
  'memories.reflectionModelObject': 'reflectionModel must be a JSON object',
  'memories.reflectionProviderString': 'reflectionModel.provider must be a string',
  'memories.reflectionModelString': 'reflectionModel.model must be a string',
  'memories.reflectionAntigravityUnsupported':
    'Antigravity ACP provider does not support direct reflection; please choose another provider',
  'memories.reflectionModelRequired': 'reflectionModel.model must be non-empty when provider is specified',
  'memories.serviceUnavailable': 'Memory service is not available',
  'memories.workspaceRootString': 'workspaceRoot must be a string',
  'memories.invalidQueryScope': "Invalid scope '{scope}'. Expected one of: global, workspace, all",
  'memories.invalidCategoryWithVal':
    "Invalid category '{category}'. Expected one of: preference, fact, procedural, pitfall, decision",
  'memories.titleRequired': 'title is required and must be a non-empty string',
  'memories.contentRequired': 'content is required and must be a non-empty string',
  'memories.invalidMutationScope': "Invalid scope. Expected 'global' or 'workspace'",
  'memories.invalidCategory':
    'Invalid category. Expected one of: preference, fact, procedural, pitfall, decision',
  'memories.tagsArray': 'tags must be an array of strings',
  'memories.relatedFilesArray': 'relatedFiles must be an array of strings',
  'memories.pinnedBoolean': 'pinned must be a boolean',
  'memories.confidenceRange': 'confidence must be a finite number between 0 and 1',
  'memories.triggerConditionString': 'triggerCondition must be a string',
  'memories.idRequired': 'Memory id is required',
  'memories.titleNonEmpty': 'title must be a non-empty string',
  'memories.contentNonEmpty': 'content must be a non-empty string',
  'memories.triggerConditionStringOrNull': 'triggerCondition must be a string or null',
  'memories.notFound': 'Memory not found',
  'memories.invalidPromoteTarget': "Invalid target. Expected 'harnirules' or 'skill'",

  // Decision model routes
  'decision.invalidProvider':
    'Invalid provider. Expected one of: gemini, typesafe, liquid, microsoft, levanto, openrouter, ollama, custom',
  'decision.invalidAuthMode':
    'Invalid authMode. Expected one of: x-goog-api-key, bearer, api-key, none',
  'decision.enabledBoolean': 'enabled must be a boolean',
  'decision.baseUrlString': 'baseURL must be a string',
  'decision.baseUrlRequired': 'baseURL must be non-empty for the selected decision model provider',
  'decision.baseUrlInvalid': 'baseURL must be a valid URL',
  'decision.baseUrlProtocol': 'baseURL must use http: or https: protocol',
  'decision.baseUrlUnsafe':
    'Unsafe baseURL is not allowed: blocked metadata/link-local host',
  'decision.apiKeyRequiredForBaseUrlOverride':
    'An explicit apiKey is required when testing an unsaved custom baseURL',
  'decision.modelString': 'model must be a string',
  'decision.modelRequired': 'model must be non-empty when decision model is enabled',
  'decision.useSharedGeminiKeyBoolean': 'useSharedGeminiKey must be a boolean',
  'decision.useSharedProviderKeyBoolean': 'useSharedProviderKey must be a boolean',
  'decision.timeoutRange': 'timeoutMs must be an integer between 500 and 15000',
  'decision.minConfidenceRange': 'minConfidence must be a finite number between 0.5 and 0.99',
  'decision.featuresObject':
    'features must be an object with boolean subagentIntent and memoryRerank flags',
  'decision.apiKeyString': 'apiKey must be a string',
  'decision.missingApiKey': 'API key is required to test the selected decision model provider',
  'decision.statsLimitRange': 'limit must be an integer between 1 and 200',
  'decision.usageLimitRange': 'limit must be an integer between 1 and 100',

  // Workspace routes
  'workspace.browseDialogPrompt': 'Select project workspace directory',

  // MCP OAuth routes & callback page
  'mcp.oauth.serverNotFound': "MCP server '{serverName}' not found in configuration",
  'mcp.oauth.notHttpServer': "MCP server '{serverName}' is not configured as an HTTP server",
  'mcp.oauth.invalidState': 'OAuth state verification failed or expired. Please try connecting again.',
  'mcp.oauth.callbackTitle': 'MCP Server Authorization',
  'mcp.oauth.successHeading': 'MCP Server Authorized',
  'mcp.oauth.failureHeading': 'MCP Server Authorization Failed',
  'mcp.oauth.successBody': "Authorization completed for '{serverName}'. Credentials encrypted and saved.",
  'mcp.oauth.closeWindowHint': 'This window will close automatically, or you may close it now.',
  'mcp.oauth.localOnlyBlocked':
    "Local-Only Mode blocked OAuth authorization for non-local MCP server '{serverName}'.",
  'mcp.apps.invalidResourceUri': "MCP App resource URI must start with 'ui://'",
  'mcp.apps.invalidToolCallPayload':
    'Invalid MCP App tool call payload: expected non-empty name and optional object arguments',
  'mcp.apps.serverNotRunning': "MCP server '{serverName}' is not running",
  'mcp.apps.resourceReadFailed': "Failed to read MCP App resource '{uri}' from '{serverName}'",
  'mcp.apps.toolCallFailed': "Failed to invoke MCP App tool '{toolName}' on '{serverName}'",

  // WebSocket errors
  'ws.terminalUnauthorized': "Not authorized to access terminal '{terminalId}'",
  'ws.terminalNotSubscribed': "Terminal '{terminalId}' is not subscribed by this client",
  'ws.invalidMessage': 'Failed to process message: {error}',
  'ws.workspaceOutsideAllowedRoots':
    "Path traversal denied: workspaceRoot '{workspaceRoot}' is outside allowed workspace roots",
  'ws.missingSessionIdForCompact': 'Missing sessionId for session:compact',
  'ws.workspaceDirNotFound': 'Workspace directory does not exist: {path}',
  'ws.workspaceSetFailed': 'Failed to set workspace directory: {error}',
  'ws.swarmPostMissingFields': 'Missing sessionId or message content',
  'ws.swarmModelMissingFields': 'Missing sessionId, member name, or model',
  'ws.swarmWorktreeInvalidPayload': 'Invalid swarm:worktree payload',
  'ws.swarmPlanMissingFields': 'Missing sessionId or plan payload',
  'ws.terminalAlreadyOwned': "Terminal '{terminalId}' is already owned by another client",
  'ws.invalidShellParam': 'Invalid shell parameter',
  'ws.invalidShellPath': "Invalid shell path: '{shell}'",
  'ws.shellNotAllowed': "Shell '{shell}' is not in the allowed shell allowlist",
  'ws.invalidTerminalDimensions':
    'Invalid terminal dimensions: cols and rows must be integers between 1 and 500',

  // OS Sandbox routes
  'sandbox.enabledBoolean': 'enabled must be a boolean',
  'sandbox.invalidBackend': 'Invalid backend. Expected one of: auto, bubblewrap, seatbelt',
  'sandbox.invalidOnUnavailable': 'Invalid onUnavailable. Expected one of: fail, unsandboxed',
  'sandbox.invalidNetworkMode': 'Invalid networkMode. Expected one of: disabled, allowlist, unrestricted',
  'sandbox.allowedDomainsArray': 'allowedDomains must be an array of domain strings',
  'sandbox.invalidAllowedDomain': "Invalid allowedDomains entry '{domain}'",
  'sandbox.allowLocalhostBoolean': 'allowLocalhostNetwork must be a boolean',
  'sandbox.writablePathsArray': 'additionalWritablePaths must be an array of path strings',
  'sandbox.deniedReadPathsArray': 'deniedReadPaths must be an array of path strings',
  'sandbox.invalidPathEntry': 'Path entries must be non-empty strings without control newlines or NUL bytes',
  'sandbox.denyDefaultSensitiveBoolean': 'denyDefaultSensitiveReadPaths must be a boolean',
  'sandbox.isolateTmpBoolean': 'isolateTmp must be a boolean',
  'sandbox.binaryPathDisallowed':
    'Setting binaryPath over HTTP is not allowed. Configure HARNI_SANDBOX_BINARY on the host instead.',
  'sandbox.blockedPortsDisallowed':
    'Setting blockedLocalhostPorts over HTTP is not allowed. Protected server ports are managed automatically by the host.',

  // User Lifecycle Hooks routes
  'hooks.enabledBoolean': 'enabled must be a boolean',
  'hooks.allowWorkspaceHooksBoolean': 'allowWorkspaceHooks must be a boolean',
  'hooks.runInOsSandboxBoolean': 'runInOsSandbox must be a boolean',
  'hooks.failClosedBoolean': 'failClosed must be a boolean',
  'hooks.applyToSubagentsBoolean': 'applyToSubagents must be a boolean',
  'hooks.timeoutRange': 'timeoutMs must be an integer between {min} and {max}',
  'hooks.maxStopContinuationsRange': 'maxStopContinuations must be an integer between 0 and {max}',
  'hooks.hooksMustBeArray': 'hooks must be an array of hook rules',
  'hooks.tooManyRules': 'Too many hook rules (maximum {max})',
  'hooks.ruleMustBeObject': 'Each hook rule must be a JSON object',
  'hooks.invalidEvent':
    'Invalid hook event. Expected one of: PreToolUse, PostToolUse, UserPromptSubmit, Stop',
  'hooks.commandRequired': 'command must be a non-empty string without NUL bytes',
  'hooks.idString': 'id must be a string',
  'hooks.nameString': 'name must be a string',
  'hooks.matcherInvalid': 'matcher must be a string with at most {max} characters',
  'hooks.envInvalid': 'env must be an object mapping valid env var names to strings without NUL bytes',

  // Automation routes
  'automation.notFound': "Automation '{id}' not found",
  'automation.runNotFound': "Run '{runId}' not found for automation '{id}'",
  'automation.inputRequired': 'input is required and must be a non-empty string',
  'automation.nameRequired': 'name is required and must be a non-empty string',
  'automation.promptRequired': 'prompt is required and must be a non-empty string',
  'automation.cronRequired': 'cronExpression is required and must be a non-empty string',
  'automation.invalidScope': "Invalid scope. Expected 'workspace' or 'global'",
  'automation.invalidEnabled': 'enabled must be a boolean',
  'automation.invalidGrantsArray': 'grants must be a non-empty array of narrow permission grants',
  'automation.invalidImportPayload': 'Invalid automation export JSON payload (expected schemaVersion 1)',
  'automation.invalidMode': "Invalid run mode. Expected 'trial' or 'strict'",
  'automation.templateIdRequired': 'templateId is required and must be a non-empty string',
  'automation.invalidStatusFilter': 'Invalid status filter value',
  'automation.webhookNotFound': "Webhook '{webhookId}' not found",
  'automation.webhookNameRequired': 'webhook name is required',
  'automation.webhookUrlRequired': 'webhook url is required',
  'automation.agentBoardSecretRejected': "Secret field '{field}' cannot be stored inside agentBoard definition. Use PUT /api/automations/agent-board/config to save the token in the encrypted vault.",
  'automation.invalidEventKind':
    'Invalid event kind. Expected one of: git_push, file_change, webhook, ci_failure',
  'automation.invalidEventOutcome': 'Invalid trigger event outcome filter value',
  'automation.webhookSecretRequired': 'secret is required and must be a non-empty string',
  'automation.triggerSecretDisallowed':
    "Secret field '{field}' cannot be stored inside triggers definition. Use POST /api/automations/:id/webhook-secret to save the HMAC secret in the encrypted vault.",
} as const;

export type ServerMessageKey = keyof typeof en;
export type ServerMessageCatalog = Record<ServerMessageKey, string>;
