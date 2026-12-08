import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { GratuityReceipt, ReceiptStatus } from "../core/types.ts";

const STATUSES: readonly ReceiptStatus[] = ["declined", "completed", "cancelled", "failed"];

/**
 * Field allowlist. Serialization copies only these keys, with type checks, so insider-tip text,
 * prompts, source code, credentials, or headers can never reach the receipts file even if
 * a caller attaches them to the object by mistake.
 */
const STRING_FIELDS = [
  "id",
  "timestamp",
  "sessionId",
  "taskId",
  "provider",
  "model",
  "gratuityBasis",
  "failureReason",
  "thinkingBoost",
] as const;
const NUMBER_FIELDS = [
  "originalTaskTokens",
  "gratuityPercentage",
  "requestedTokens",
  "outputTokenCap",
  "estimatedInputTokens",
  "actualInputTokens",
  "actualOutputTokens",
  "actualCacheReadTokens",
  "actualCacheWriteTokens",
  "actualTotalTokens",
  "overBudgetTokens",
  "estimatedCostUsd",
  "actualCostUsd",
  "insiderTips",
  "memoryRetentionMinutes",
] as const;
const REQUIRED_STRINGS = ["id", "timestamp", "sessionId", "taskId", "provider", "model"] as const;
const REQUIRED_NUMBERS = ["originalTaskTokens", "requestedTokens"] as const;
const MAX_STRING = 200;

/** Copy only allowlisted, well-typed fields. Returns undefined if required fields are missing. */
export function sanitizeReceipt(value: unknown): GratuityReceipt | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of STRING_FIELDS) {
    const v = source[key];
    if (typeof v === "string") out[key] = v.slice(0, MAX_STRING);
  }
  for (const key of NUMBER_FIELDS) {
    const v = source[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
  }
  if (typeof source.status === "string" && (STATUSES as readonly string[]).includes(source.status)) {
    out.status = source.status;
  }
  if (out.gratuityBasis !== "fresh" && out.gratuityBasis !== "all") out.gratuityBasis = "fresh";
  if (typeof out.thinkingBoost === "string" && !/^[a-z]+->[a-z]+$/.test(out.thinkingBoost)) {
    delete out.thinkingBoost;
  }
  if (!out.status) return undefined;
  for (const key of REQUIRED_STRINGS) if (typeof out[key] !== "string") return undefined;
  for (const key of REQUIRED_NUMBERS) if (typeof out[key] !== "number") return undefined;
  return out as unknown as GratuityReceipt;
}

export function serializeReceipt(receipt: GratuityReceipt): string {
  const clean = sanitizeReceipt(receipt);
  if (!clean) throw new Error("Refusing to serialize an incomplete receipt");
  return JSON.stringify(clean);
}

/** Parse JSONL text, skipping blank and corrupt lines. */
export function parseReceipts(text: string): { receipts: GratuityReceipt[]; skipped: number } {
  const receipts: GratuityReceipt[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const receipt = sanitizeReceipt(JSON.parse(line));
      if (receipt) receipts.push(receipt);
      else skipped += 1;
    } catch {
      skipped += 1;
    }
  }
  return { receipts, skipped };
}

export class ReceiptStore {
  constructor(private readonly path: string) {}

  get filePath(): string {
    return this.path;
  }

  async append(receipt: GratuityReceipt): Promise<void> {
    const line = serializeReceipt(receipt);
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${line}\n`, { encoding: "utf8", mode: 0o600 });
  }

  async readAll(): Promise<{ receipts: GratuityReceipt[]; skipped: number }> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { receipts: [], skipped: 0 };
      throw error;
    }
    return parseReceipts(text);
  }

  async recent(limit: number): Promise<GratuityReceipt[]> {
    const { receipts } = await this.readAll();
    return receipts.slice(-limit).reverse();
  }
}
