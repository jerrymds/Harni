import type { LLMProviderType } from './agent.js';

export type MemoryScope = 'global' | 'workspace';

export type MemoryCategory =
  | 'preference'
  | 'fact'
  | 'procedural'
  | 'pitfall'
  | 'decision';

export type MemorySource =
  | 'explicit_tool'
  | 'user_ui'
  | 'auto_experience'
  | 'migrated'
  | 'reflection'
  | 'user_feedback'
  | 'compaction_flush';

export type MemoryLearningMode = 'manual' | 'light' | 'auto';

export type MemoryConsolidationDecision =
  | 'ADD'
  | 'UPDATE'
  | 'MERGE'
  | 'SUPERSEDE'
  | 'NOOP';

export interface MemoryReflectionSummary {
  mode: MemoryLearningMode;
  extractedCount: number;
  addedCount: number;
  updatedCount: number;
  mergedCount: number;
  supersededCount: number;
  noopCount: number;
  usedFallback: boolean;
}

export type MemoryEmbeddingProvider = 'openai' | 'ollama' | 'custom';

export interface MemoryEmbeddingConfig {
  enabled: boolean;
  provider: MemoryEmbeddingProvider;
  baseURL: string;
  model: string;
  apiKey?: string;
}

export interface MemoryEmbeddingPublicConfig {
  enabled: boolean;
  provider: MemoryEmbeddingProvider;
  baseURL: string;
  model: string;
  hasApiKey: boolean;
}

export interface EpisodicRecallItem {
  sessionId: string;
  sessionTitle: string;
  messageId: string;
  role: 'user' | 'assistant';
  snippet: string;
  timestamp: number;
  score: number;
}

export interface MemoryStalenessReport {
  checkedCount: number;
  staleCount: number;
  verifiedCount: number;
  staleIds: string[];
}

export type MemoryPromoteTarget = 'harnirules' | 'skill';

export interface MemoryPromoteResult {
  memory: MemoryItem;
  target: MemoryPromoteTarget;
  promotedTo: string;
  absolutePath: string;
}

export interface MemoryReflectionModelConfig {
  provider?: LLMProviderType;
  model?: string;
}

export interface MemorySettingsResponse {
  learningMode: MemoryLearningMode;
  embedding?: MemoryEmbeddingPublicConfig;
  reflectionModel?: MemoryReflectionModelConfig;
}

export interface MemoryItem {
  id: string;
  scope: MemoryScope;
  workspaceRoot?: string;
  workspaceKey?: string;
  category: MemoryCategory;
  title: string;
  content: string;
  triggerCondition?: string;
  tags: string[];
  relatedFiles: string[];
  pinned: boolean;
  confidence: number;
  source: MemorySource;
  sourceSessionId?: string;
  accessCount: number;
  lastAccessedAt?: number;
  createdAt: number;
  updatedAt: number;
  stale?: boolean;
  staleReason?: string;
  staleCheckedAt?: number;
  gitCommit?: string;
  promotedTo?: string;
}

export interface MemorySearchOptions {
  query?: string;
  scope?: MemoryScope | 'all';
  workspaceRoot?: string;
  category?: MemoryCategory;
  tags?: string[];
  relatedFile?: string;
  pinnedOnly?: boolean;
  excludeStale?: boolean;
  limit?: number;
  offset?: number;
  recordAccess?: boolean;
}

export interface CreateMemoryInput {
  id?: string;
  scope?: MemoryScope;
  workspaceRoot?: string;
  category?: MemoryCategory;
  title: string;
  content: string;
  triggerCondition?: string;
  tags?: string[];
  relatedFiles?: string[];
  pinned?: boolean;
  confidence?: number;
  source?: MemorySource;
  sourceSessionId?: string;
  gitCommit?: string;
}

export interface UpdateMemoryInput {
  scope?: MemoryScope;
  workspaceRoot?: string;
  category?: MemoryCategory;
  title?: string;
  content?: string;
  triggerCondition?: string | null;
  tags?: string[];
  relatedFiles?: string[];
  pinned?: boolean;
  confidence?: number;
  stale?: boolean;
  staleReason?: string | null;
  staleCheckedAt?: number | null;
  gitCommit?: string | null;
  promotedTo?: string | null;
}

export interface MemoryStats {
  total: number;
  globalCount: number;
  workspaceCount: number;
  pinnedCount: number;
}

export interface MemoryListResponse {
  memories: MemoryItem[];
  total: number;
  stats: MemoryStats;
}

export interface MemorySearchParams {
  query?: string;
  scope?: MemoryScope | 'all';
  category?: MemoryCategory;
  tags?: string[];
  relatedFile?: string;
  pinnedOnly?: boolean;
  includeEpisodes?: boolean;
  limit?: number;
}

export interface MemorySaveParams {
  id?: string;
  title: string;
  content: string;
  scope?: MemoryScope;
  category?: MemoryCategory;
  triggerCondition?: string;
  tags?: string[];
  relatedFiles?: string[];
  pinned?: boolean;
  confidence?: number;
}

export interface MemoryForgetParams {
  id?: string;
  query?: string;
}
