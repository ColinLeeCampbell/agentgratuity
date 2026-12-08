import type { AuthorizedBudget } from "../core/budget.ts";
import type { InsiderTip, NormalizedUsage } from "../core/types.ts";
import { normalizeUsage } from "../core/usage.ts";
import { parseInsiderTip } from "./prompts.ts";

/** One bounded, tool-less model request. Implemented per harness. */
export interface InferenceRequest {
  systemPrompt: string;
  userPrompt: string;
  /** Hard output cap passed to the provider. */
  maxTokens: number;
  signal: AbortSignal;
  timeoutMs: number;
}

export interface InferenceResponse {
  text: string;
  /** Raw provider usage (pi-ai Usage shape); normalized by the reviewer. */
  usage?: unknown;
  stopReason: string;
  errorMessage?: string;
}

export interface InferencePort {
  complete(request: InferenceRequest): Promise<InferenceResponse>;
}

export type ReviewStatus = "completed" | "cancelled" | "failed";

export interface ReviewOutcome {
  status: ReviewStatus;
  failureReason?: "timeout" | "provider-error" | "duplicate-request" | "empty-response";
  /** Shown to the user, never persisted to receipts. */
  errorMessage?: string;
  /** Insider-tip text. Shown to the user; persisted only in the session, never in receipts. */
  text?: string;
  /** Parsed tips. Undefined when the response could not be parsed. */
  tips?: InsiderTip[];
  nothingToSay?: boolean;
  /** Actual usage reported by the provider, when it reported any. */
  usage?: NormalizedUsage;
  /** The provider's usage object exactly as reported (for harness accounting). */
  rawUsage?: unknown;
  /** The provider stopped at the output cap; the text may be incomplete. */
  truncated: boolean;
}

/**
 * Execute exactly one insider-tip request against an approved budget.
 *
 * - Refuses to run if the budget's single request was already claimed.
 * - Combines user cancellation with a timeout; distinguishes the two in the outcome.
 * - Records actual usage, including partial usage from aborted or failed responses.
 * - Never retries.
 */
export async function runReview(options: {
  port: InferencePort;
  budget: AuthorizedBudget;
  systemPrompt: string;
  userPrompt: string;
  outputCap: number;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<ReviewOutcome> {
  const { port, budget } = options;
  if (!budget.beginRequest()) {
    return { status: "failed", failureReason: "duplicate-request", truncated: false };
  }
  if (options.signal.aborted) {
    budget.settle(undefined);
    return { status: "cancelled", truncated: false };
  }

  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error("timeout")), options.timeoutMs);
  timer.unref?.();
  const signal = AbortSignal.any([options.signal, timeout.signal]);

  let response: InferenceResponse;
  try {
    response = await port.complete({
      systemPrompt: options.systemPrompt,
      userPrompt: options.userPrompt,
      maxTokens: options.outputCap,
      signal,
      timeoutMs: options.timeoutMs,
    });
  } catch (error) {
    clearTimeout(timer);
    budget.settle(undefined);
    if (options.signal.aborted) return { status: "cancelled", truncated: false };
    if (timeout.signal.aborted) return { status: "failed", failureReason: "timeout", truncated: false };
    return {
      status: "failed",
      failureReason: "provider-error",
      errorMessage: error instanceof Error ? error.message : String(error),
      truncated: false,
    };
  } finally {
    clearTimeout(timer);
  }

  const usage = normalizeUsage(response.usage);
  budget.settle(usage?.total);
  const base: Pick<ReviewOutcome, "usage" | "rawUsage" | "truncated"> = {
    truncated: response.stopReason === "length",
  };
  if (usage) {
    base.usage = usage;
    base.rawUsage = response.usage;
  }

  if (response.stopReason === "aborted" || options.signal.aborted || timeout.signal.aborted) {
    if (options.signal.aborted) return { ...base, status: "cancelled" };
    if (timeout.signal.aborted) return { ...base, status: "failed", failureReason: "timeout" };
    return { ...base, status: "cancelled" };
  }
  if (response.stopReason === "error") {
    const outcome: ReviewOutcome = { ...base, status: "failed", failureReason: "provider-error" };
    if (response.errorMessage) outcome.errorMessage = response.errorMessage;
    return outcome;
  }
  const text = response.text.trim();
  if (!text) return { ...base, status: "failed", failureReason: "empty-response" };

  const parsed = parseInsiderTip(text);
  const outcome: ReviewOutcome = { ...base, status: "completed", text };
  if (parsed.tips) outcome.tips = parsed.tips;
  if (parsed.nothingToSay) outcome.nothingToSay = true;
  return outcome;
}
