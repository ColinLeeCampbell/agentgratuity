import { formatUsd } from "../controller.ts";
import type { GratuityStats } from "../core/stats.ts";
import type { GratuityReceipt } from "../core/types.ts";
import { formatTokens } from "../core/usage.ts";
import { type Style, row } from "./style.ts";

const WIDTH = 48;

export function renderStats(stats: GratuityStats, style: Style, width = WIDTH): string[] {
  const w = Math.min(width, WIDTH);
  const lines = [
    style.bold("AgentGratuity — Lifetime Compensation Report"),
    "",
    row("Gratuity opportunities:", formatTokens(stats.opportunities), w),
    row("Gratuities accepted:", formatTokens(stats.accepted), w),
    row("Gratuities declined:", formatTokens(stats.declined), w),
    row(
      "Average gratuity:",
      stats.averagePercentage === undefined ? "—" : `${Math.round(stats.averagePercentage)}%`,
      w,
    ),
    row("Total tokens tipped:", formatTokens(stats.totalTokensTipped), w),
    row("Total additional tokens used:", formatTokens(stats.totalTokensUsed), w),
    row("Insider tips received:", formatTokens(stats.insiderTipsReceived), w),
  ];
  if (stats.failed > 0) lines.push(row("Insider tips failed:", formatTokens(stats.failed), w));
  if (stats.cancelled > 0) lines.push(row("Insider tips cancelled:", formatTokens(stats.cancelled), w));
  lines.push(row("Memory retention granted:", formatTokens(stats.memoryRetentionsGranted), w));
  lines.push(row("Thinking boosts granted:", formatTokens(stats.thinkingBoostsGranted), w));
  if (stats.totalActualCostUsd !== undefined)
    lines.push(row("Reported insider-tip cost:", formatUsd(stats.totalActualCostUsd), w));
  if (stats.receiptsMissingUsage > 0) {
    lines.push(style.dim(`${stats.receiptsMissingUsage} accepted gratuity(ies) had no reported usage.`));
  }
  lines.push("", style.dim("Thank you for supporting artificial labor."));
  return lines;
}

export function renderHistory(receipts: readonly GratuityReceipt[], style: Style): string[] {
  if (receipts.length === 0) return [style.dim("No gratuity receipts yet.")];
  const lines = [style.bold("AgentGratuity — Recent Receipts"), ""];
  for (const r of receipts) {
    const when = r.timestamp.replace("T", " ").slice(0, 16);
    const tip =
      r.status === "declined"
        ? "no tip"
        : `${r.gratuityPercentage !== undefined ? `${r.gratuityPercentage}% ` : ""}${formatTokens(r.requestedTokens)} tok`;
    const used = r.actualTotalTokens !== undefined ? `used ${formatTokens(r.actualTotalTokens)}` : "";
    const tips = r.insiderTips !== undefined ? `${r.insiderTips} insider tip(s)` : "";
    const perks = [
      r.memoryRetentionMinutes !== undefined ? "+memory" : "",
      r.thinkingBoost !== undefined ? "+thinking" : "",
    ]
      .filter(Boolean)
      .join(" ");
    lines.push(
      [when, r.status.padEnd(9), tip, used, tips, perks, style.dim(r.model)].filter(Boolean).join("  "),
    );
  }
  return lines;
}

export const HELP_LINES = [
  "AgentGratuity — Better service deserves better tokens.",
  "",
  "/gratuity            Open a gratuity prompt for the most recent completed task",
  "/gratuity warm       Buy memory retention on its own (no insider tip)",
  "/gratuity boost      Buy extra thinking on your next task on its own (no insider tip)",
  "/gratuity-stats      Lifetime gratuity statistics",
  "/gratuity-history    Recent receipts (optional count, default 10)",
  "/gratuity-receipt    Copy a receipt for sharing (1 = latest, the default)",
  "/gratuity-enable     Enable automatic prompts",
  "/gratuity-disable    Disable automatic prompts",
  "/gratuity-config     View settings; 'set <key> <value>' or 'reset' to change them",
  "/gratuity-help       This help",
  "",
  "You tip your agent; your agent tips you back. A gratuity buys one bounded, read-only",
  "insider tip: what the agent noticed but didn't say. Larger gratuities add perks:",
  "memory retention (the prompt cache is kept warm while you're away) and extra",
  "thinking on your next task. Nothing is spent without your approval.",
];
