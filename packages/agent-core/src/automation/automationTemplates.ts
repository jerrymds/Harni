import {
  DEFAULT_AUTOMATION_BUDGET,
  DEFAULT_AUTOMATION_MAX_ITERATIONS,
  DEFAULT_AUTOMATION_MAX_RUNTIME_MS,
  type AppLocale,
  type AutomationTemplate,
} from '@harni/types';

interface LocalizedTemplateText {
  name: string;
  description: string;
  prompt: string;
  grantReasons: string[];
}

interface AutomationTemplateSpec {
  id: string;
  category: AutomationTemplate['category'];
  recommendedCron: string;
  recommendedTimezone: string;
  executionKind: AutomationTemplate['executionKind'];
  worktreeIsolation: boolean;
  fileScope?: AutomationTemplate['fileScope'];
  grants: Array<Omit<AutomationTemplate['recommendedGrants'][number], 'reason'>>;
  defaultBudget: AutomationTemplate['defaultBudget'];
  defaultMaxIterations: number;
  defaultMaxRuntimeMs: number;
  verificationEnabled: boolean;
  tags: string[];
  text: Record<AppLocale, LocalizedTemplateText>;
}

const TEMPLATE_SPECS: readonly AutomationTemplateSpec[] = [
  {
    id: 'daily-pr-check',
    category: 'review',
    recommendedCron: '0 9 * * *',
    recommendedTimezone: 'Asia/Taipei',
    executionKind: 'readonly',
    worktreeIsolation: false,
    grants: [
      { kind: 'command', toolName: 'run_command', commandPattern: 'git status' },
      { kind: 'command', toolName: 'run_command', commandPattern: 'git log' },
      { kind: 'command', toolName: 'run_command', commandPattern: 'gh pr list' },
      { kind: 'tool', toolName: 'read_file' },
    ],
    defaultBudget: { ...DEFAULT_AUTOMATION_BUDGET },
    defaultMaxIterations: DEFAULT_AUTOMATION_MAX_ITERATIONS,
    defaultMaxRuntimeMs: DEFAULT_AUTOMATION_MAX_RUNTIME_MS,
    verificationEnabled: true,
    tags: ['pr', 'review', 'readonly', 'daily'],
    text: {
      'zh-TW': {
        name: '每日 PR 檢查',
        description: '每日唯讀巡檢工作區狀態、近期 commit 與開啟中的 PR，輸出風險摘要與建議行動。',
        prompt: [
          '任務名稱：每日 PR 檢查',
          '執行目標：檢查目前儲存庫狀態、近期 commit 與開啟中的 Pull Requests，整理尚未審查、有潛在風險或需要追進的項目。',
          '執行要求：',
          '1. 僅使用已核准的唯讀指令（git status、git log、gh pr list）與 read_file。',
          '2. 絕對不得讀取或輸出任何敏感檔案（如 .env、私鑰、API 金鑰或環境變數）。',
          '3. 此為唯讀檢查任務，嚴禁修改工作區任何檔案。',
          '4. 輸出結構化摘要報告：PR 清單、風險等級、建議審查順序與阻塞項目。',
        ].join('\n'),
        grantReasons: [
          '檢視工作區 Git 狀態與未追蹤變更（唯讀）',
          '檢視近期 commit 歷史與訊息（唯讀）',
          '查詢開啟中的 GitHub PR 清單（唯讀）',
          '讀取相關設定與程式碼檔案以評估風險（Agent Path Guard 永久阻擋敏感檔）',
        ],
      },
      'zh-CN': {
        name: '每日 PR 检查',
        description: '每日只读巡检工作区状态、近期 commit 与打开中的 PR，输出风险摘要与建议行动。',
        prompt: [
          '任务名称：每日 PR 检查',
          '执行目标：检查当前仓库状态、近期 commit 与打开中的 Pull Requests，整理尚未审查、有潜在风险或需要跟进的项目。',
          '执行要求：',
          '1. 仅使用已批准的只读指令（git status、git log、gh pr list）与 read_file。',
          '2. 绝对不得读取或输出任何敏感文件（如 .env、私钥、API 密钥或环境变量）。',
          '3. 此为只读检查任务，严禁修改工作区任何文件。',
          '4. 输出结构化摘要报告：PR 列表、风险等级、建议审查顺序与阻塞项目。',
        ].join('\n'),
        grantReasons: [
          '查看工作区 Git 状态与未跟踪变更（只读）',
          '查看近期 commit 历史与消息（只读）',
          '查询打开中的 GitHub PR 列表（只读）',
          '读取相关配置与代码文件以评估风险（Agent Path Guard 永久阻挡敏感文件）',
        ],
      },
      en: {
        name: 'Daily PR Check',
        description: 'Daily read-only inspection of repository status, recent commits, and open pull requests with risk highlights.',
        prompt: [
          'Task: Daily PR Check',
          'Objective: Inspect repository status, recent commits, and open pull requests. Highlight unreviewed, risky, or stale PRs.',
          'Requirements:',
          '1. Use only approved read-only commands (git status, git log, gh pr list) and read_file.',
          '2. Never read or print secrets (.env files, private keys, API tokens, or environment variables).',
          '3. This is a read-only task; do not modify any workspace files.',
          '4. Produce a structured summary covering open PRs, risk levels, review priority, and blockers.',
        ].join('\n'),
        grantReasons: [
          'Inspect repository working tree status (read-only)',
          'Inspect recent commit history (read-only)',
          'List open GitHub pull requests (read-only)',
          'Read non-secret source/config files for risk context (secrets permanently blocked)',
        ],
      },
    },
  },
  {
    id: 'nightly-test-report',
    category: 'testing',
    recommendedCron: '0 2 * * *',
    recommendedTimezone: 'Asia/Taipei',
    executionKind: 'readonly',
    worktreeIsolation: false,
    grants: [
      { kind: 'command', toolName: 'run_command', commandPattern: 'pnpm test' },
      { kind: 'command', toolName: 'run_command', commandPattern: 'pnpm typecheck' },
      { kind: 'tool', toolName: 'read_file' },
      { kind: 'tool', toolName: 'search_files' },
    ],
    defaultBudget: {
      maxTokensPerRun: 120_000,
      maxCostUsdPerRun: 0.6,
      maxTotalTokens: 1_500_000,
      maxTotalCostUsd: 6.0,
      monthlyMaxTokens: 1_500_000,
      monthlyMaxCostUsd: 6.0,
    },
    defaultMaxIterations: 31,
    defaultMaxRuntimeMs: 600_000,
    verificationEnabled: true,
    tags: ['test', 'ci', 'nightly', 'readonly'],
    text: {
      'zh-TW': {
        name: '夜間測試報告',
        description: '每日凌晨執行自動化測試與型別檢查，彙整失敗案例、錯誤堆疊與修復建議。',
        prompt: [
          '任務名稱：夜間測試報告',
          '執行目標：執行專案測試套件與型別檢查，分析失敗案例、flaky 測試或型別錯誤並產出精簡報告。',
          '執行要求：',
          '1. 僅執行已核准的單一指令（pnpm test、pnpm typecheck）並以 read_file / search_files 定位錯誤來源。',
          '2. 絕對不得讀取或輸出任何敏感檔案或環境變數。',
          '3. 此為唯讀報告任務，請勿自行修改程式碼或提交變更。',
          '4. 輸出通過數/失敗數、失敗根因摘要、涉及檔案與建議修復步驟。',
        ].join('\n'),
        grantReasons: [
          '執行專案測試套件取得結果',
          '執行 TypeScript 靜態型別檢查',
          '讀取測試與錯誤相關檔案以整理根因',
          '搜尋失敗符號或相關測試定義',
        ],
      },
      'zh-CN': {
        name: '夜间测试报告',
        description: '每日凌晨执行自动化测试与类型检查，汇总失败用例、错误堆栈与修复建议。',
        prompt: [
          '任务名称：夜间测试报告',
          '执行目标：执行项目测试套件与类型检查，分析失败用例、flaky 测试或类型错误并产出精简报告。',
          '执行要求：',
          '1. 仅执行已批准的单一指令（pnpm test、pnpm typecheck）并以 read_file / search_files 定位错误来源。',
          '2. 绝对不得读取或输出任何敏感文件或环境变量。',
          '3. 此为只读报告任务，请勿自行修改代码或提交变更。',
          '4. 输出通过数/失败数、失败根因摘要、涉及文件与建议修复步骤。',
        ].join('\n'),
        grantReasons: [
          '执行项目测试套件获取结果',
          '执行 TypeScript 静态类型检查',
          '读取测试与错误相关文件以整理根因',
          '搜索失败符号或相关测试定义',
        ],
      },
      en: {
        name: 'Nightly Test Report',
        description: 'Runs tests and typecheck overnight, summarizing failures, flaky specs, and probable root causes.',
        prompt: [
          'Task: Nightly Test Report',
          'Objective: Run the repository test suite and static typecheck, then summarize any failures or regressions.',
          'Requirements:',
          '1. Run only approved single commands (pnpm test, pnpm typecheck) and inspect failures with read_file / search_files.',
          '2. Never read or print secrets (.env files, credentials, or environment variables).',
          '3. This is a read-only reporting task; do not modify files or commit changes.',
          '4. Output pass/fail counts, root cause summaries, affected files, and recommended next fixes.',
        ].join('\n'),
        grantReasons: [
          'Run project test suite for nightly status',
          'Run static TypeScript typecheck',
          'Read failing test and source files for root-cause analysis',
          'Search for referenced symbols and test files',
        ],
      },
    },
  },
  {
    id: 'dependency-update-scan',
    category: 'security',
    recommendedCron: '0 10 * * 1',
    recommendedTimezone: 'Asia/Taipei',
    executionKind: 'readonly',
    worktreeIsolation: false,
    grants: [
      { kind: 'command', toolName: 'run_command', commandPattern: 'pnpm outdated' },
      { kind: 'command', toolName: 'run_command', commandPattern: 'pnpm audit' },
      { kind: 'tool', toolName: 'read_file' },
    ],
    defaultBudget: {
      maxTokensPerRun: 80_000,
      maxCostUsdPerRun: 0.4,
      maxTotalTokens: 800_000,
      maxTotalCostUsd: 4.0,
      monthlyMaxTokens: 800_000,
      monthlyMaxCostUsd: 4.0,
    },
    defaultMaxIterations: 24,
    defaultMaxRuntimeMs: DEFAULT_AUTOMATION_MAX_RUNTIME_MS,
    verificationEnabled: true,
    tags: ['dependencies', 'security', 'audit', 'weekly'],
    text: {
      'zh-TW': {
        name: '依賴更新掃描',
        description: '每週檢查過期套件與已知安全漏洞，依嚴重度列出升級優先順序。',
        prompt: [
          '任務名稱：依賴更新掃描',
          '執行目標：掃描過期 npm 套件與已知安全弱點（advisories），標記重大版本破壞性變更風險與修補建議。',
          '執行要求：',
          '1. 僅執行已核准的唯讀指令（pnpm outdated、pnpm audit）並視需要以 read_file 檢視 package.json。',
          '2. 絕對不得讀取 .env、金鑰或憑證檔案，也不得執行自動升級安裝指令。',
          '3. 此為唯讀掃描任務，禁止修改任何檔案。',
          '4. 依嚴重度（Critical/High/Medium/Low）整理建議升級清單。',
        ].join('\n'),
        grantReasons: [
          '檢查過期依賴版本（唯讀）',
          '執行安全弱點稽核（唯讀）',
          '檢視 package.json 確認版本範圍',
        ],
      },
      'zh-CN': {
        name: '依赖更新扫描',
        description: '每周检查过期包与已知安全漏洞，按严重度列出升级优先级。',
        prompt: [
          '任务名称：依赖更新扫描',
          '执行目标：扫描过期 npm 包与已知安全弱点（advisories），标记重大版本破坏性变更风险与修补建议。',
          '执行要求：',
          '1. 仅执行已批准的只读指令（pnpm outdated、pnpm audit）并视需要以 read_file 查看 package.json。',
          '2. 绝对不得读取 .env、密钥或凭证文件，也不得执行自动升级安装指令。',
          '3. 此为只读扫描任务，禁止修改任何文件。',
          '4. 按严重度（Critical/High/Medium/Low）整理建议升级列表。',
        ].join('\n'),
        grantReasons: [
          '检查过期依赖版本（只读）',
          '执行安全漏洞审计（只读）',
          '查看 package.json 确认版本范围',
        ],
      },
      en: {
        name: 'Dependency Update Scan',
        description: 'Weekly scan for outdated packages and security advisories, prioritized by severity.',
        prompt: [
          'Task: Dependency Update Scan',
          'Objective: Identify outdated dependencies and known security advisories, flagging breaking upgrade risks.',
          'Requirements:',
          '1. Run only approved read-only commands (pnpm outdated, pnpm audit) and inspect package.json via read_file.',
          '2. Never read secrets or execute package install/upgrade commands.',
          '3. This is a read-only scan; do not modify workspace files.',
          '4. Output a prioritized upgrade table grouped by severity (Critical/High/Medium/Low).',
        ].join('\n'),
        grantReasons: [
          'List outdated dependency versions (read-only)',
          'Run package vulnerability audit (read-only)',
          'Inspect package.json version constraints',
        ],
      },
    },
  },
  {
    id: 'docs-sync',
    category: 'docs',
    recommendedCron: '0 18 * * 5',
    recommendedTimezone: 'Asia/Taipei',
    executionKind: 'write',
    worktreeIsolation: true,
    fileScope: {
      writablePaths: ['docs/**', 'README.md'],
    },
    grants: [
      { kind: 'command', toolName: 'run_command', commandPattern: 'git log' },
      { kind: 'command', toolName: 'run_command', commandPattern: 'git diff' },
      { kind: 'tool', toolName: 'read_file' },
      { kind: 'tool', toolName: 'search_files' },
      { kind: 'tool', toolName: 'edit_file', pathPattern: 'docs/**' },
      { kind: 'tool', toolName: 'write_file', pathPattern: 'docs/**' },
    ],
    defaultBudget: {
      maxTokensPerRun: 120_000,
      maxCostUsdPerRun: 0.6,
      maxTotalTokens: 1_200_000,
      maxTotalCostUsd: 6.0,
      monthlyMaxTokens: 1_200_000,
      monthlyMaxCostUsd: 6.0,
    },
    defaultMaxIterations: 20,
    defaultMaxRuntimeMs: 420_000,
    verificationEnabled: true,
    tags: ['docs', 'write', 'worktree', 'weekly'],
    text: {
      'zh-TW': {
        name: '文件同步',
        description: '每週檢視程式碼變更並於隔離 worktree 中更新 docs/ 與 README 草案，待人工審核 Accept。',
        prompt: [
          '任務名稱：文件同步',
          '執行目標：比對近期程式碼變更與 docs/、README.md 的內容差異，補齊過期說明與新增功能索引。',
          '執行要求：',
          '1. 僅使用已核准的 git log / git diff 與檔案檢視工具分析變更。',
          '2. 僅允許在 docs/** 與 README.md 範圍內修改文件，且系統會於隔離 Git worktree 執行，等待人工 accept 才會合併。',
          '3. 絕對不得讀取或寫入任何敏感檔案（如 .env、金鑰、憑證）。',
          '4. 產出變更摘要，說明更新了哪些章節及原因。',
        ].join('\n'),
        grantReasons: [
          '查詢近期功能變更提交（唯讀）',
          '比對近期變更差異（唯讀）',
          '讀取程式碼與既有文件（敏感檔永久阻擋）',
          '搜尋文件中的過期術語或路徑引用',
          '於隔離 worktree 內編輯 docs/** 文件',
          '於隔離 worktree 內新增 docs/** 文件',
        ],
      },
      'zh-CN': {
        name: '文档同步',
        description: '每周查看代码变更并于隔离 worktree 中更新 docs/ 与 README 草案，待人工审核 Accept。',
        prompt: [
          '任务名称：文档同步',
          '执行目标：比对近期代码变更与 docs/、README.md 的内容差异，补齐过期说明与新增功能索引。',
          '执行要求：',
          '1. 仅使用已批准的 git log / git diff 与文件查看工具分析变更。',
          '2. 仅允许在 docs/** 与 README.md 范围内修改文档，且系统会于隔离 Git worktree 执行，等待人工 accept 才会合并。',
          '3. 绝对不得读取或写入任何敏感文件（如 .env、密钥、凭证）。',
          '4. 产出变更摘要，说明更新了哪些章节及原因。',
        ].join('\n'),
        grantReasons: [
          '查询近期功能变更提交（只读）',
          '比对近期变更差异（只读）',
          '读取代码与既有文档（敏感文件永久阻挡）',
          '搜索文档中的过期术语或路径引用',
          '于隔离 worktree 内编辑 docs/** 文档',
          '于隔离 worktree 内新建 docs/** 文档',
        ],
      },
      en: {
        name: 'Docs Sync',
        description: 'Weekly review of recent code changes producing documentation updates inside an isolated worktree for human accept.',
        prompt: [
          'Task: Docs Sync',
          'Objective: Compare recent code changes against docs/ and README.md and draft updates for outdated sections.',
          'Requirements:',
          '1. Analyze changes using only approved git log / git diff and file reading tools.',
          '2. Only edit files within docs/** and README.md. All edits run in an isolated Git worktree awaiting human accept.',
          '3. Never read or write secrets (.env files, keys, or credentials).',
          '4. Summarize every updated section and the rationale.',
        ].join('\n'),
        grantReasons: [
          'Inspect recent commits for documentation drift (read-only)',
          'Inspect diffs for changed behavior (read-only)',
          'Read source and documentation files (secrets blocked)',
          'Search docs for stale references',
          'Edit documentation files under docs/** inside isolated worktree',
          'Write new documentation files under docs/** inside isolated worktree',
        ],
      },
    },
  },
  {
    id: 'issue-triage',
    category: 'triage',
    recommendedCron: '0 9 * * 1-5',
    recommendedTimezone: 'Asia/Taipei',
    executionKind: 'readonly',
    worktreeIsolation: false,
    grants: [
      { kind: 'command', toolName: 'run_command', commandPattern: 'gh issue list' },
      { kind: 'tool', toolName: 'read_file' },
      { kind: 'tool', toolName: 'search_files' },
    ],
    defaultBudget: {
      maxTokensPerRun: 80_000,
      maxCostUsdPerRun: 0.4,
      maxTotalTokens: 1_000_000,
      maxTotalCostUsd: 4.0,
      monthlyMaxTokens: 1_000_000,
      monthlyMaxCostUsd: 4.0,
    },
    defaultMaxIterations: 30,
    defaultMaxRuntimeMs: DEFAULT_AUTOMATION_MAX_RUNTIME_MS,
    verificationEnabled: false,
    tags: ['issues', 'triage', 'weekdays', 'readonly'],
    text: {
      'zh-TW': {
        name: 'Issue 分類',
        description: '平日上午整理新進 GitHub Issues，建議標籤、優先度與可能涉及的模組檔案。',
        prompt: [
          '任務名稱：Issue 分類',
          '執行目標：檢視近期開啟且尚未分類的 GitHub Issues，建議 bug/feature/docs 分類、優先級與對應程式碼模組。',
          '執行要求：',
          '1. 僅使用已核准的 gh issue list 與 read_file / search_files。',
          '2. 絕對不得讀取或輸出任何敏感檔案、金鑰或憑證。',
          '3. 此為唯讀分類建議任務，請勿修改檔案或自動關閉 Issue。',
          '4. 輸出結構化分類表：Issue 編號、建議標籤、優先級、可能涉及模組與後續確認問題。',
        ].join('\n'),
        grantReasons: [
          '查詢開啟中的 GitHub Issues 清單（唯讀）',
          '讀取相關程式碼檔案確認涉及模組（敏感檔永久阻擋）',
          '搜尋錯誤訊息或元件名稱以輔助定位',
        ],
      },
      'zh-CN': {
        name: 'Issue 分类',
        description: '工作日上午整理新进 GitHub Issues，建议标签、优先级与可能涉及的模块文件。',
        prompt: [
          '任务名称：Issue 分类',
          '执行目标：查看近期打开且尚未分类的 GitHub Issues，建议 bug/feature/docs 分类、优先级与对应代码模块。',
          '执行要求：',
          '1. 仅使用已批准的 gh issue list 与 read_file / search_files。',
          '2. 绝对不得读取或输出任何敏感文件、密钥或凭证。',
          '3. 此为只读分类建议任务，请勿修改文件或自动关闭 Issue。',
          '4. 输出结构化分类表：Issue 编号、建议标签、优先级、可能涉及模块与后续确认问题。',
        ].join('\n'),
        grantReasons: [
          '查询打开中的 GitHub Issues 列表（只读）',
          '读取相关代码文件确认涉及模块（敏感文件永久阻挡）',
          '搜索错误消息或组件名称以辅助定位',
        ],
      },
      en: {
        name: 'Issue Triage',
        description: 'Weekday triage of open GitHub issues with suggested labels, priorities, and likely code modules.',
        prompt: [
          'Task: Issue Triage',
          'Objective: Review open untriaged GitHub issues and propose labels (bug/feature/docs), priority, and likely source modules.',
          'Requirements:',
          '1. Use only approved gh issue list, read_file, and search_files.',
          '2. Never read or print secrets (.env files, keys, or credentials).',
          '3. This is a read-only triage task; do not modify files or close issues.',
          '4. Produce a structured table: issue number, suggested labels, priority, suspected modules, and clarifying questions.',
        ].join('\n'),
        grantReasons: [
          'List open GitHub issues (read-only)',
          'Read non-secret source files to map issues to modules',
          'Search codebase for error strings or feature references',
        ],
      },
    },
  },
];

function normalizeLocale(locale?: AppLocale): AppLocale {
  if (locale === 'en' || locale === 'zh-CN' || locale === 'zh-TW') {
    return locale;
  }
  return 'zh-TW';
}

function hydrateTemplate(spec: AutomationTemplateSpec, locale: AppLocale): AutomationTemplate {
  const localized = spec.text[locale];
  return {
    id: spec.id,
    category: spec.category,
    name: localized.name,
    description: localized.description,
    prompt: localized.prompt,
    recommendedCron: spec.recommendedCron,
    recommendedTimezone: spec.recommendedTimezone,
    executionKind: spec.executionKind,
    worktreeIsolation: spec.worktreeIsolation,
    ...(spec.fileScope ? { fileScope: { ...spec.fileScope } } : {}),
    recommendedGrants: spec.grants.map((g, idx) => ({
      ...g,
      reason: localized.grantReasons[idx] ?? 'Recommended narrow grant',
    })),
    defaultBudget: { ...spec.defaultBudget },
    defaultMaxIterations: spec.defaultMaxIterations,
    defaultMaxRuntimeMs: spec.defaultMaxRuntimeMs,
    verificationEnabled: spec.verificationEnabled,
    tags: [...spec.tags],
  };
}

export function getAutomationTemplates(locale?: AppLocale): AutomationTemplate[] {
  const effectiveLocale = normalizeLocale(locale);
  return TEMPLATE_SPECS.map((spec) => hydrateTemplate(spec, effectiveLocale));
}

export function getAutomationTemplateById(
  id: string,
  locale?: AppLocale,
): AutomationTemplate | null {
  const trimmed = id.trim();
  const spec = TEMPLATE_SPECS.find((s) => s.id === trimmed);
  return spec ? hydrateTemplate(spec, normalizeLocale(locale)) : null;
}
