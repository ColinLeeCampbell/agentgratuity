/**
 * Budget manager.
 *
 * An approved gratuity authorizes a token budget B for one review request. What can and
 * cannot be enforced:
 *
 * - Output (including hidden reasoning on providers that count it as output) is capped
 *   by the provider through `maxTokens`. This is a hard limit enforced server-side.
 * - Input is estimated before sending. The estimate is deliberately conservative
 *   (3 characters per token, plus a 15% safety margin), and the review context is
 *   trimmed to fit. Tokenizers differ, so actual input can still deviate. Any overage
 *   is reported on the receipt; it is never hidden and never "made up" later.
 * - Exactly one request is made per approved gratuity. Unused allowance is reported,
 *   not spent.
 */

/** Conservative characters-per-token ratio. Lower than Pi's own 3.5 so estimates err high. */
export const CHARS_PER_TOKEN = 3;
/** Multiplier applied to raw estimates to absorb tokenizer variance. */
export const INPUT_SAFETY_RATIO = 1.15;
/** Fixed per-request overhead for role markers and framing. */
export const REQUEST_OVERHEAD_TOKENS = 32;
/** Smallest output cap that can still produce a useful review. */
export const MIN_OUTPUT_TOKENS = 256;
/** Share of the budget reserved for output when trimming context. */
export const OUTPUT_SHARE = 0.35;
/** Room left free in the context window. */
export const CONTEXT_WINDOW_MARGIN = 1024;

export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** Raw estimate for a single-turn request (no safety margin). */
export function estimateRequestTokens(parts: { systemPrompt: string; userPrompt: string }): number {
  return (
    estimateTextTokens(parts.systemPrompt) + estimateTextTokens(parts.userPrompt) + REQUEST_OVERHEAD_TOKENS
  );
}

export function withSafetyMargin(rawEstimate: number): number {
  return Math.ceil(rawEstimate * INPUT_SAFETY_RATIO);
}

export interface CostRates {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** Model limits and prices, in USD per million tokens. */
export interface BudgetModel {
  contextWindow: number;
  maxTokens: number;
  /**
   * Smallest useful output cap for this request. Defaults to MIN_OUTPUT_TOKENS; higher when
   * reasoning shares the cap, so thinking cannot crowd out the answer.
   */
  minOutputTokens?: number;
  cost?: CostRates & { tiers?: CostRates[] };
}

function minOutput(model: BudgetModel): number {
  return positiveOr(model.minOutputTokens, MIN_OUTPUT_TOKENS);
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Maximum raw (pre-margin) input tokens the review context may occupy for budget B.
 * Leaves room for an output reserve and respects the model's context window.
 */
export function inputAllowance(authorizedTokens: number, model: BudgetModel): number {
  const modelMaxOutput = positiveOr(model.maxTokens, Number.MAX_SAFE_INTEGER);
  const reserve = Math.min(
    Math.max(minOutput(model), Math.floor(authorizedTokens * OUTPUT_SHARE)),
    modelMaxOutput,
  );
  const byBudget = authorizedTokens - reserve;
  const contextWindow = positiveOr(model.contextWindow, Number.MAX_SAFE_INTEGER);
  const byWindow = contextWindow - reserve - CONTEXT_WINDOW_MARGIN;
  const withMargin = Math.min(byBudget, byWindow);
  return Math.max(0, Math.floor(withMargin / INPUT_SAFETY_RATIO));
}

export type ReviewPlan =
  | {
      ok: true;
      authorizedTokens: number;
      /** Input estimate including the safety margin. */
      estimatedInputTokens: number;
      /** Hard provider-side output cap for the single review request. */
      outputCap: number;
      /** Upper-bound cost estimate (estimated input + full output cap), when prices are known. */
      estimatedMaxCostUsd?: number;
    }
  | { ok: false; reason: "budget-too-small" | "context-window-too-small"; detail: string };

export function planReview(
  authorizedTokens: number,
  rawInputEstimate: number,
  model: BudgetModel,
): ReviewPlan {
  const estimatedInputTokens = withSafetyMargin(rawInputEstimate);
  const contextWindow = positiveOr(model.contextWindow, Number.MAX_SAFE_INTEGER);
  const modelMaxOutput = positiveOr(model.maxTokens, Number.MAX_SAFE_INTEGER);

  const minOutputTokens = minOutput(model);
  const byWindow = contextWindow - estimatedInputTokens - CONTEXT_WINDOW_MARGIN;
  if (byWindow < minOutputTokens) {
    return {
      ok: false,
      reason: "context-window-too-small",
      detail: `The review context (~${estimatedInputTokens} tokens) does not fit the model's context window.`,
    };
  }
  const byBudget = authorizedTokens - estimatedInputTokens;
  const outputCap = Math.min(byBudget, modelMaxOutput, byWindow);
  if (outputCap < minOutputTokens) {
    return {
      ok: false,
      reason: "budget-too-small",
      detail: `A ${authorizedTokens}-token budget leaves fewer than ${minOutputTokens} output tokens after ~${estimatedInputTokens} input tokens.`,
    };
  }
  const plan: ReviewPlan = { ok: true, authorizedTokens, estimatedInputTokens, outputCap };
  const cost = estimateCostUsd(model.cost, estimatedInputTokens, outputCap);
  if (cost !== undefined) plan.estimatedMaxCostUsd = cost;
  return plan;
}

/**
 * Upper-bound cost for `input` uncached input tokens and `output` output tokens.
 * Uses the highest rate across pricing tiers. Returns undefined when prices are unknown
 * (all zero or missing), which callers must present as "cost could not be determined".
 */
export function estimateCostUsd(
  cost: BudgetModel["cost"] | undefined,
  input: number,
  output: number,
): number | undefined {
  if (!cost) return undefined;
  const tiers = [cost, ...(cost.tiers ?? [])];
  const rate = (pick: (r: CostRates) => number | undefined) =>
    Math.max(
      0,
      ...tiers.map((t) => pick(t)).filter((v): v is number => typeof v === "number" && Number.isFinite(v)),
    );
  const inputRate = rate((r) => r.input);
  const outputRate = rate((r) => r.output);
  if (inputRate === 0 && outputRate === 0) return undefined;
  return (inputRate * input + outputRate * output) / 1_000_000;
}

/**
 * The token budget a user approved. Permits exactly one inference request and records
 * actual consumption. It can never be increased.
 */
export class AuthorizedBudget {
  readonly authorizedTokens: number;
  private requestIssued = false;
  private consumed: number | undefined;

  constructor(authorizedTokens: number) {
    if (!Number.isInteger(authorizedTokens) || authorizedTokens <= 0) {
      throw new Error("Authorized budget must be a positive integer");
    }
    this.authorizedTokens = authorizedTokens;
  }

  /** Claim the single request this budget allows. Returns false if it was already claimed. */
  beginRequest(): boolean {
    if (this.requestIssued) return false;
    this.requestIssued = true;
    return true;
  }

  get exhausted(): boolean {
    return this.requestIssued;
  }

  /** Record actual consumption reported by the provider (undefined when not reported). */
  settle(actualTotalTokens: number | undefined): void {
    this.consumed = actualTotalTokens;
  }

  get actualTokens(): number | undefined {
    return this.consumed;
  }

  get unusedTokens(): number | undefined {
    return this.consumed === undefined ? undefined : Math.max(0, this.authorizedTokens - this.consumed);
  }

  get overBudgetTokens(): number | undefined {
    return this.consumed === undefined ? undefined : Math.max(0, this.consumed - this.authorizedTokens);
  }
}
