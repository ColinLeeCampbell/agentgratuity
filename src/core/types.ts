/**
 * Harness-agnostic types shared by the AgentGratuity core.
 *
 * Nothing in src/core imports a harness SDK. Harness adapters (src/adapters/*)
 * translate harness events and APIs into these shapes.
 */

/** Token usage for one model response, normalized across providers. */
export interface NormalizedUsage {
  /** Uncached input tokens (prompt tokens that were neither read from nor written to a cache). */
  input: number;
  /** Output tokens, including hidden reasoning tokens when the provider counts them as output. */
  output: number;
  /** Input tokens served from a prompt cache. */
  cacheRead: number;
  /** Input tokens written to a prompt cache. */
  cacheWrite: number;
  /** Reasoning tokens when reported. Always a subset of `output`; never added to totals separately. */
  reasoning?: number;
  /** input + output + cacheRead + cacheWrite, or the provider total when no breakdown was reported. */
  total: number;
  /** Cost in USD when the harness reports one. */
  costUsd?: number;
  /** True when `costUsd` is billed cost reported by the provider rather than a catalog estimate. */
  costFromProvider?: boolean;
}

/** Where a usage record came from inside a task. */
export type UsageSource = "assistant" | "nested-tool" | "compaction";

/** Accumulated usage for one user task. */
export interface TaskUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  total: number;
  /** Sum of known costs. Undefined when no record carried a cost. */
  costUsd?: number;
  /** Number of usage records (model responses, nested calls, compactions) included. */
  records: number;
  /** Records that had no usage metadata at all. */
  recordsMissingUsage: number;
  /** Distinct "provider/model" identifiers that contributed usage. */
  models: string[];
}

export type AutoPromptStyle = "modal" | "status";

/** How the gratuity basis is computed from task usage. */
export type GratuityBasis = "fresh" | "all";

export interface GratuityConfig {
  enabled: boolean;
  autoPrompt: boolean;
  /**
   * How the automatic prompt appears. "modal" (default) opens the tip screen; "status" only
   * puts a quiet hint in the footer, and the tip screen opens when the user runs /gratuity.
   */
  autoPromptStyle: AutoPromptStyle;
  percentages: number[];
  minTaskTokens: number;
  minGratuityTokens: number;
  maxGratuityTokens: number;
  defaultPercentage: number;
  /** What a gratuity buys. "insider-tip" is the only mode in this version. */
  mode: "insider-tip";
  /**
   * "fresh" (default): input + output + cache-write tokens. Cache reads are excluded because
   * agent loops re-read the same cached prefix on every turn, which would inflate the basis.
   * "all": every token, including cache reads.
   */
  gratuityBasis: GratuityBasis;
  showEstimatedCost: boolean;
  persistReceipts: boolean;
  promptOnFailure: boolean;
  requestTimeoutMs: number;
  requireConfirmation: boolean;
  /**
   * Minimum effective percentage that unlocks each perk, or false to disable it.
   * The insider tip itself is included at every amount.
   */
  perks: PerkThresholds;
  /** Show the agent's canned reactions (also gates the tip screen's deadpan extras). */
  reactions: boolean;
  /**
   * Reasoning for the insider tip. Applied only on APIs whose output cap already includes
   * reasoning tokens (the OpenAI Responses family); elsewhere it stays off. Default "off".
   */
  insiderTipReasoning: InsiderTipReasoning;
  /**
   * Tool calls at which the tip screen notes a "large party". Purely cosmetic: it changes no
   * amount and no default. false hides it.
   */
  largePartyToolCalls: number | false;
}

/** Reasoning effort for the insider-tip request. "off" sends none. */
export type InsiderTipReasoning = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

export interface PerkThresholds {
  /** Keep the prompt cache warm while the user is away. */
  memoryRetention: number | false;
  /** Raise the thinking level for the next task. */
  thinkingBoost: number | false;
  /** Allow up to three insider tips instead of one. */
  extraInsiderTips: number | false;
}

/** A user's tip selection before it is turned into a token amount. */
export type GratuitySelection =
  { kind: "percent"; percent: number } | { kind: "tokens"; tokens: number } | { kind: "none" };

/** One insider tip parsed from the model's response. */
export interface InsiderTip {
  /** True when the transcript demonstrates it; false when it is the agent's hunch. */
  verified: boolean;
  headline: string;
}

export type ReceiptStatus = "declined" | "completed" | "cancelled" | "failed";

/**
 * Persisted receipt. Contains only metadata: no source code, prompts, insider-tip text,
 * credentials, or headers. See src/storage/receipts.ts for the serializer allowlist.
 */
export interface GratuityReceipt {
  id: string;
  timestamp: string;
  sessionId: string;
  taskId: string;
  provider: string;
  model: string;
  originalTaskTokens: number;
  gratuityBasis: GratuityBasis;
  gratuityPercentage?: number;
  requestedTokens: number;
  outputTokenCap?: number;
  estimatedInputTokens?: number;
  actualInputTokens?: number;
  actualOutputTokens?: number;
  actualCacheReadTokens?: number;
  actualCacheWriteTokens?: number;
  actualTotalTokens?: number;
  /** Tokens actually used beyond the authorized budget (input estimate was low). Never hidden. */
  overBudgetTokens?: number;
  estimatedCostUsd?: number;
  actualCostUsd?: number;
  /** Number of insider tips delivered. 0 means the agent had nothing to add. Absent when uncountable. */
  insiderTips?: number;
  /** Memory retention granted, in approximate minutes of warm cache. */
  memoryRetentionMinutes?: number;
  /** Thinking boost granted for the next task, e.g. "low->medium". */
  thinkingBoost?: string;
  status: ReceiptStatus;
  /** Short machine-readable failure reason, e.g. "timeout", "provider-error", "budget-too-small". */
  failureReason?: string;
}

/** The completed task a gratuity can be offered for. */
export interface CompletedTask {
  taskId: string;
  sessionId: string;
  usage: TaskUsage;
  /** True when the task was started by a person (typed or RPC prompt), not by an extension. */
  userOriginated: boolean;
  /** True when the task ended through abort or with a provider error. */
  failed: boolean;
  completedAt: number;
}
