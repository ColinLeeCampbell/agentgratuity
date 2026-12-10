import { formatUsd } from "../controller.ts";
import type { GratuityReceipt } from "../core/types.ts";
import { formatTokens } from "../core/usage.ts";
import { type Style, box, center, row, wrapPlain } from "./style.ts";

const RECEIPT_WIDTH = 44;

const STATUS_LINE: Record<GratuityReceipt["status"], string> = {
  completed: "Insider tip delivered.",
  declined: "No tip was left. No tokens were spent.",
  cancelled: "Insider tip cancelled.",
  failed: "Insider tip failed.",
};

const FAILURE_TEXT: Record<string, string> = {
  timeout: "The request timed out.",
  "provider-error": "The provider returned an error.",
  "empty-response": "The model returned no text.",
  "duplicate-request": "Duplicate request refused; nothing was sent.",
};

/** "low->medium" as "low → medium". */
export function formatBoost(boost: string): string {
  return boost.replace("->", " → ");
}

/** A receipt as a fenced Markdown block, without colour, for pasting elsewhere. */
export function shareableReceipt(r: GratuityReceipt, plain: Style): string {
  return ["```text", ...renderReceipt(r, RECEIPT_WIDTH, plain), "```"].join("\n");
}

/** Render a receipt. Only recorded values are shown; missing data is labelled as such. */
export function renderReceipt(
  r: GratuityReceipt,
  width: number,
  style: Style,
  options: { truncated?: boolean } = {},
): string[] {
  const boxWidth = Math.max(12, Math.min(width, RECEIPT_WIDTH));
  const inner = boxWidth - 4;
  const lines: string[] = [];
  lines.push(center(style.bold("GRATUITY RECEIPT"), inner));
  lines.push(style.dim("─".repeat(inner)));
  lines.push(row("Original task:", `${formatTokens(r.originalTaskTokens)} tokens`, inner));

  if (r.status === "declined") {
    lines.push(row("Gratuity:", "none", inner));
  } else {
    lines.push(
      row("Gratuity:", r.gratuityPercentage !== undefined ? `${r.gratuityPercentage}%` : "custom", inner),
    );
    lines.push(row("Authorized budget:", `${formatTokens(r.requestedTokens)} tokens`, inner));
    if (r.actualTotalTokens !== undefined) {
      lines.push(row("Actual usage:", `${formatTokens(r.actualTotalTokens)} tokens`, inner));
      if (r.overBudgetTokens && r.overBudgetTokens > 0) {
        lines.push(style.warning(row("Over budget:", `${formatTokens(r.overBudgetTokens)} tokens`, inner)));
      } else {
        lines.push(
          row(
            "Unused allowance:",
            `${formatTokens(Math.max(0, r.requestedTokens - r.actualTotalTokens))} tokens`,
            inner,
          ),
        );
      }
      if (r.actualInputTokens !== undefined && r.actualOutputTokens !== undefined) {
        lines.push(
          style.dim(
            row(
              "  input / output:",
              `${formatTokens(r.actualInputTokens)} / ${formatTokens(r.actualOutputTokens)}`,
              inner,
            ),
          ),
        );
      }
    } else {
      lines.push(row("Actual usage:", "not reported", inner));
    }
    if (r.actualCostUsd !== undefined) lines.push(row("Cost:", formatUsd(r.actualCostUsd), inner));
    else if (r.estimatedCostUsd !== undefined)
      lines.push(row("Est. cost (upper bound):", formatUsd(r.estimatedCostUsd), inner));
  }
  lines.push("");
  const statusPaint =
    r.status === "completed" ? style.success : r.status === "failed" ? style.error : (t: string) => t;
  lines.push(statusPaint(STATUS_LINE[r.status]));
  if (r.failureReason && FAILURE_TEXT[r.failureReason])
    lines.push(...wrapPlain(FAILURE_TEXT[r.failureReason] ?? "", inner));
  if (options.truncated)
    lines.push(
      ...wrapPlain("The tip reached its output cap and may be incomplete.", inner).map(style.warning),
    );

  if (r.status === "completed") {
    lines.push("");
    if (r.insiderTips === 0) lines.push(row("Insider tips:", "nothing to add", inner));
    else if (r.insiderTips !== undefined) lines.push(row("Insider tips:", String(r.insiderTips), inner));
    else lines.push(...wrapPlain("Insider tips could not be counted; see the text.", inner).map(style.dim));
    if (r.memoryRetentionMinutes !== undefined)
      lines.push(row("Memory retention:", `~${r.memoryRetentionMinutes} min`, inner));
    if (r.thinkingBoost !== undefined)
      lines.push(row("Thinking (next task):", formatBoost(r.thinkingBoost), inner));
  }
  if (r.status !== "declined") {
    lines.push("");
    lines.push(...wrapPlain("Thank you for supporting artificial labor.", inner).map(style.dim));
  }
  return box(lines, boxWidth, style);
}
