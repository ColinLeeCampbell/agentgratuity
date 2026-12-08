import type { NormalizedUsage, TaskUsage, UsageSource } from "./types.ts";

/**
 * Usage adapter.
 *
 * Normalizes provider-reported usage into {@link NormalizedUsage}. The input shape is
 * the pi-ai `Usage` object, which already splits cached tokens out of `input` for every
 * built-in provider (Anthropic reports them separately; the OpenAI adapters subtract
 * cached and cache-write tokens from `input_tokens`). Providers disagree on what
 * `totalTokens` means, though: Anthropic's is the sum of all four components, OpenAI
 * Responses passes through the provider's own total, and Bedrock may fall back to
 * input + output. This adapter therefore recomputes the total from components and only
 * falls back to the reported total when no component breakdown exists.
 *
 * `reasoning` is a subset of `output` and is never added to the total.
 */

function count(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Returns undefined when the value carries no usable usage metadata. */
export function normalizeUsage(raw: unknown): NormalizedUsage | undefined {
  if (!isRecord(raw)) return undefined;
  const input = count(raw.input);
  const output = count(raw.output);
  const cacheRead = count(raw.cacheRead);
  const cacheWrite = count(raw.cacheWrite);
  const reportedTotal = count(raw.totalTokens);

  const hasBreakdown = [input, output, cacheRead, cacheWrite].some((v) => v !== undefined);
  if (!hasBreakdown && reportedTotal === undefined) return undefined;

  const usage: NormalizedUsage = {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheWrite: cacheWrite ?? 0,
    total: 0,
  };
  const componentTotal = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  // Prefer components. Only use the reported total when the breakdown is entirely zero/missing,
  // which happens with providers that report just a total.
  usage.total = componentTotal > 0 ? componentTotal : (reportedTotal ?? 0);

  const reasoning = count(raw.reasoning);
  if (reasoning !== undefined) usage.reasoning = Math.min(reasoning, usage.output);

  if (isRecord(raw.cost)) {
    const total = raw.cost.total;
    if (typeof total === "number" && Number.isFinite(total) && total >= 0) {
      usage.costUsd = total;
      usage.costFromProvider = raw.cost.totalFromProvider === true;
    }
  }
  return usage;
}

export function emptyTaskUsage(): TaskUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    total: 0,
    records: 0,
    recordsMissingUsage: 0,
    models: [],
  };
}

/** Tokens that form the gratuity basis. See GratuityConfig.gratuityBasis. */
export function basisTokens(usage: TaskUsage, basis: "fresh" | "all"): number {
  return basis === "all" ? usage.total : usage.input + usage.output + usage.cacheWrite;
}

/** Identity of a usage-bearing record, used to reject duplicates. */
export interface UsageRecordIdentity {
  /** The exact object delivered by the harness. Same object twice is always a duplicate. */
  object?: object;
  /**
   * A stable content key such as "timestamp:responseId:model". The same key twice is a
   * duplicate even when the harness re-delivers a copy of the object.
   */
  key?: string;
}

/**
 * Accumulates usage for one task and rejects duplicate deliveries of the same record.
 *
 * Only finalized records should be fed in (e.g. message_end, never streaming updates).
 */
export class TaskUsageLedger {
  private readonly seenObjects = new WeakSet<object>();
  private readonly seenKeys = new Set<string>();
  private readonly models = new Set<string>();
  private usage: TaskUsage = emptyTaskUsage();

  /**
   * Record one finalized usage record. Returns false when it was a duplicate.
   * A record with no usage metadata is still counted in `recordsMissingUsage`.
   */
  record(
    raw: unknown,
    meta: { identity: UsageRecordIdentity; source: UsageSource; provider?: string; model?: string },
  ): boolean {
    const { object, key } = meta.identity;
    if (object && this.seenObjects.has(object)) return false;
    if (key !== undefined && this.seenKeys.has(key)) return false;
    if (object) this.seenObjects.add(object);
    if (key !== undefined) this.seenKeys.add(key);

    const normalized = normalizeUsage(raw);
    this.usage.records += 1;
    if (!normalized) {
      this.usage.recordsMissingUsage += 1;
      return true;
    }
    this.usage.input += normalized.input;
    this.usage.output += normalized.output;
    this.usage.cacheRead += normalized.cacheRead;
    this.usage.cacheWrite += normalized.cacheWrite;
    this.usage.reasoning += normalized.reasoning ?? 0;
    this.usage.total += normalized.total;
    if (normalized.costUsd !== undefined) {
      this.usage.costUsd = (this.usage.costUsd ?? 0) + normalized.costUsd;
    }
    if (meta.provider || meta.model) {
      this.models.add(`${meta.provider ?? "unknown"}/${meta.model ?? "unknown"}`);
    }
    return true;
  }

  snapshot(): TaskUsage {
    return { ...this.usage, models: [...this.models] };
  }
}

export function formatTokens(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}
