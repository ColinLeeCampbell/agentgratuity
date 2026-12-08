import type { GratuityReceipt } from "./types.ts";

export interface GratuityStats {
  /** Gratuity opportunities that reached a decision (one receipt each). */
  opportunities: number;
  accepted: number;
  declined: number;
  delivered: number;
  failed: number;
  cancelled: number;
  /** Mean percentage over accepted gratuities that were chosen as a percentage. */
  averagePercentage?: number;
  totalTokensTipped: number;
  /** Sum of actual insider-tip usage. Only receipts with reported usage contribute. */
  totalTokensUsed: number;
  /** Accepted receipts that lacked actual usage data. */
  receiptsMissingUsage: number;
  insiderTipsReceived: number;
  memoryRetentionsGranted: number;
  thinkingBoostsGranted: number;
  totalActualCostUsd?: number;
}

/** Aggregate statistics from receipts. Uses recorded values only; nothing is inferred. */
export function aggregateStats(receipts: readonly GratuityReceipt[]): GratuityStats {
  const stats: GratuityStats = {
    opportunities: receipts.length,
    accepted: 0,
    declined: 0,
    delivered: 0,
    failed: 0,
    cancelled: 0,
    totalTokensTipped: 0,
    totalTokensUsed: 0,
    receiptsMissingUsage: 0,
    insiderTipsReceived: 0,
    memoryRetentionsGranted: 0,
    thinkingBoostsGranted: 0,
  };
  let percentSum = 0;
  let percentCount = 0;
  for (const r of receipts) {
    if (r.status === "declined") {
      stats.declined += 1;
      continue;
    }
    stats.accepted += 1;
    stats.totalTokensTipped += r.requestedTokens;
    if (r.status === "completed") stats.delivered += 1;
    if (r.status === "failed") stats.failed += 1;
    if (r.status === "cancelled") stats.cancelled += 1;
    if (typeof r.gratuityPercentage === "number") {
      percentSum += r.gratuityPercentage;
      percentCount += 1;
    }
    if (typeof r.actualTotalTokens === "number") stats.totalTokensUsed += r.actualTotalTokens;
    else stats.receiptsMissingUsage += 1;
    if (typeof r.insiderTips === "number") stats.insiderTipsReceived += r.insiderTips;
    if (typeof r.memoryRetentionMinutes === "number") stats.memoryRetentionsGranted += 1;
    if (typeof r.thinkingBoost === "string") stats.thinkingBoostsGranted += 1;
    if (typeof r.actualCostUsd === "number")
      stats.totalActualCostUsd = (stats.totalActualCostUsd ?? 0) + r.actualCostUsd;
  }
  if (percentCount > 0) stats.averagePercentage = percentSum / percentCount;
  return stats;
}
