export type DecisionProviderType = 'gemini';

export interface NoulDecisionQuestion {
  type: 'noul';
  instructions: string;
}

export interface ChoiceDecisionQuestion {
  type: 'choice';
  instructions: string;
  criteria: Record<string, string>;
}

export interface ScoreDecisionQuestion {
  type: 'score';
  instructions: string;
  rubric: string[];
}

export type DecisionQuestion =
  | NoulDecisionQuestion
  | ChoiceDecisionQuestion
  | ScoreDecisionQuestion;

export interface NoulDecisionAnswer {
  type: 'noul';
  noul: number;
  confidence: number;
}

export interface ChoiceDecisionAnswer {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export interface ScoreDecisionAnswer {
  type: 'score';
  score: number;
  probabilities?: Record<string, number> | number[];
  confidence: number;
}

export type DecisionAnswer =
  | NoulDecisionAnswer
  | ChoiceDecisionAnswer
  | ScoreDecisionAnswer;

export interface DecisionRequest {
  input: string;
  questions: Record<string, DecisionQuestion>;
  model?: string;
}

export interface DecisionUsage {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
}

export interface DecisionResponse {
  answers: Record<string, DecisionAnswer>;
  usage?: DecisionUsage;
  latencyMs: number;
}

export interface DecisionFeatureFlags {
  subagentIntent: boolean;
  memoryRerank: boolean;
}

export interface DecisionModelConfig {
  enabled: boolean;
  provider: DecisionProviderType;
  baseURL: string;
  model: string;
  useSharedGeminiKey: boolean;
  apiKey?: string;
  timeoutMs: number;
  minConfidence: number;
  features: DecisionFeatureFlags;
}

export interface DecisionModelPublicConfig {
  enabled: boolean;
  provider: DecisionProviderType;
  baseURL: string;
  model: string;
  useSharedGeminiKey: boolean;
  hasOwnApiKey: boolean;
  hasSharedGeminiKey: boolean;
  effectiveAvailable: boolean;
  blockedByLocalOnly: boolean;
  timeoutMs: number;
  minConfidence: number;
  features: DecisionFeatureFlags;
}

export interface DecisionTestResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  error?: string;
}

export const DEFAULT_DECISION_BASE_URL = 'https://generativelanguage.googleapis.com';
export const DEFAULT_DECISION_MODEL = 'gemini-decision-2';
export const DEFAULT_DECISION_TIMEOUT_MS = 2500;
export const DEFAULT_DECISION_MIN_CONFIDENCE = 0.75;
