import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { BorderedLoader } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import {
  type ConfirmationSummary,
  type GratuityUI,
  type PerkConfirmation,
  type ReceiptPresentation,
  type TipChoice,
  type TipOffer,
  formatUsd,
} from "../../controller.ts";
import type { GratuityReceipt } from "../../core/types.ts";
import { formatTokens } from "../../core/usage.ts";
import { formatInsiderTip } from "../../review/prompts.ts";
import type { ReviewOutcome } from "../../review/reviewer.ts";
import { renderReceipt } from "../../ui/receipt.ts";
import { type Style, plainStyle } from "../../ui/style.ts";
import { TipSelector, describeTier } from "../../ui/tip-selector.ts";

export function themeStyle(theme: Theme): Style {
  return {
    accent: (t) => theme.fg("accent", t),
    dim: (t) => theme.fg("dim", t),
    bold: (t) => theme.bold(t),
    success: (t) => theme.fg("success", t),
    warning: (t) => theme.fg("warning", t),
    error: (t) => theme.fg("error", t),
    selected: (t) => theme.bold(theme.fg("accent", t)),
    border: (t) => theme.fg("borderAccent", t),
  };
}

function presetLabel(offer: TipOffer, index: number): string {
  const o = offer.options[index];
  if (!o) return "";
  const perks = describeTier(offer, o.tier);
  return `${o.percent}% — ${formatTokens(o.amount.requestedTokens)} tokens${o.feasible ? ` (${perks})` : " (too small)"}`;
}

/** "⚡ Tip received: 20% (6,000 tokens)" */
export function receiptHeadline(r: GratuityReceipt): string {
  const pct = r.gratuityPercentage !== undefined ? `${r.gratuityPercentage}% ` : "";
  return `⚡ Tip received: ${pct}(${formatTokens(r.requestedTokens)} tokens)`;
}

export function confirmationText(s: ConfirmationSummary, showCost: boolean): string {
  const lines = [
    `Gratuity: ${s.percentage !== undefined ? `${s.percentage}% = ` : ""}${formatTokens(s.amount.requestedTokens)} tokens`,
    `Insider tip${s.tier.insiderTips > 1 ? `s (up to ${s.tier.insiderTips})` : ""}: ${s.provider}/${s.model} (one request, read-only, no tools)`,
    `Output cap (enforced by provider): ${formatTokens(s.outputCap)} tokens`,
    `Input (estimated, not enforceable): ~${formatTokens(s.estimatedInputTokens)} tokens`,
  ];
  if (s.amount.limitedBy === "min") lines.push("Amount raised to the configured minimum.");
  if (s.amount.limitedBy === "max") lines.push("Amount capped at the configured maximum.");
  if (showCost) {
    lines.push(
      s.estimatedMaxCostUsd !== undefined
        ? `Estimated cost (upper bound): ${formatUsd(s.estimatedMaxCostUsd)}`
        : "Cost could not be determined. Additional provider usage may incur charges.",
    );
  }
  if (s.reasoning)
    lines.push(`Reasoning: ${s.reasoning} (counted inside the output cap, so the cap still holds)`);
  else if (s.reasoningUnavailable) lines.push(`Reasoning: off (${s.reasoningUnavailable})`);
  if (s.contextTruncated) lines.push("Some task context was trimmed to fit the budget.");
  const perkLines: string[] = [];
  if (s.tier.memoryRetention) {
    const m = s.perks.memoryRetention;
    perkLines.push(
      m.available
        ? `Memory retention: cache kept warm for ~${m.minutes} min, at most ${m.maxRefreshes} refresh${m.maxRefreshes === 1 ? "" : "es"}${
            m.estimatedMaxCostUsd !== undefined
              ? ` (est. ≤ ${formatUsd(m.estimatedMaxCostUsd)})`
              : " (cost unknown)"
          }, billed per refresh.`
        : `Memory retention: unavailable (${m.reason}).`,
    );
  }
  if (s.tier.thinkingBoost) {
    const t = s.perks.thinkingBoost;
    perkLines.push(
      t.available
        ? `Extra thinking: your next task runs at ${t.to} instead of ${t.from}. Its cost depends on the task and is not capped.`
        : `Extra thinking: unavailable (${t.reason}).`,
    );
  }
  if (perkLines.length > 0) lines.push("", "Perks (granted after the insider tip arrives):", ...perkLines);
  lines.push("", "Actual usage may differ slightly from the estimate and will be shown on the receipt.");
  return lines.join("\n");
}

/** Footer status key for the "status" auto-prompt style. */
export const NUDGE_STATUS_KEY = "agentgratuity-nudge";

export function nudgeText(offer: TipOffer): string {
  return `Service complete (${formatTokens(offer.basisTokens)} tokens) · /gratuity to tip`;
}

/** Confirmation text for a perk bought on its own. Says plainly what is and is not included. */
export function perkConfirmationText(c: PerkConfirmation, showCost: boolean): string {
  const lines: string[] = [];
  if (c.perk === "memoryRetention") {
    const m = c.quote.memoryRetention;
    if (!m.available) return `Memory retention: unavailable (${m.reason}).`;
    lines.push(
      `Memory retention: cache kept warm for ~${m.minutes} min, at most ${m.maxRefreshes} refresh${m.maxRefreshes === 1 ? "" : "es"}, billed per refresh.`,
    );
    if (showCost)
      lines.push(
        m.estimatedMaxCostUsd !== undefined
          ? `Estimated cost (upper bound): ${formatUsd(m.estimatedMaxCostUsd)}`
          : "Cost could not be determined. Refreshes may incur charges.",
      );
    lines.push("It ends when your next task starts. Refreshes you don't need are not made.");
  } else {
    const t = c.quote.thinkingBoost;
    if (!t.available) return `Extra thinking: unavailable (${t.reason}).`;
    lines.push(
      `Extra thinking: your next task runs at ${t.to} instead of ${t.from}, then the level is restored.`,
      "Its cost depends on the task and is not capped.",
    );
  }
  lines.push("", "No insider tip is included. Nothing is sent to the model now.");
  return lines.join("\n");
}

export interface PiUIOptions {
  showEstimatedCost: () => boolean;
  /** Aborted when the session shuts down. */
  shutdownSignal: () => AbortSignal;
}

/** GratuityUI backed by Pi's native UI. Custom components in TUI; dialogs in RPC. */
export class PiGratuityUI implements GratuityUI {
  constructor(
    private readonly ctx: ExtensionContext,
    private readonly options: PiUIOptions,
  ) {}

  private get tui(): boolean {
    return this.ctx.mode === "tui";
  }

  async chooseTip(offer: TipOffer): Promise<TipChoice> {
    if (this.tui) {
      const choice = await this.ctx.ui.custom<TipChoice>(
        (tui, theme, keybindings, done) =>
          new TipSelector(offer, themeStyle(theme), done, () => tui.requestRender(), {
            confirm: (d) => keybindings.matches(d, "tui.select.confirm") || matchesKey(d, "space"),
            cancel: (d) => keybindings.matches(d, "tui.select.cancel"),
          }),
        { blocked: { kind: "permission", message: "AgentGratuity: leave a tip?" } },
      );
      return choice ?? { kind: "none" };
    }
    const labels = offer.options.map((_, i) => presetLabel(offer, i));
    const picked = await this.ctx.ui.select(
      "AgentGratuity — How was your service today?",
      [...labels, "Custom", "No tip"],
      {
        blockedKind: "permission",
      },
    );
    if (picked === undefined || picked === "No tip") return { kind: "none" };
    if (picked === "Custom") return { kind: "custom" };
    const index = labels.indexOf(picked);
    return index >= 0 ? { kind: "preset", index } : { kind: "none" };
  }

  promptCustom(_offer: TipOffer, error?: string): Promise<string | undefined> {
    const title = error ? `Custom gratuity — ${error}` : "Custom gratuity (e.g. 15% or 4000 tokens)";
    return this.ctx.ui.input(title, "15%");
  }

  confirm(summary: ConfirmationSummary): Promise<boolean> {
    return this.ctx.ui.confirm(
      "Confirm gratuity",
      confirmationText(summary, this.options.showEstimatedCost()),
      {
        blockedKind: "permission",
      },
    );
  }

  confirmPerk(confirmation: PerkConfirmation): Promise<boolean> {
    return this.ctx.ui.confirm(
      confirmation.perk === "memoryRetention" ? "Buy memory retention?" : "Buy extra thinking?",
      perkConfirmationText(confirmation, this.options.showEstimatedCost()),
      { blockedKind: "permission" },
    );
  }

  async withProgress<T>(message: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const shutdown = this.options.shutdownSignal();
    if (!this.tui) {
      if (this.ctx.hasUI) this.ctx.ui.notify(message, "info");
      return work(shutdown);
    }
    let failure: unknown;
    let result: T | undefined;
    await this.ctx.ui.custom<void>((tui, theme, _kb, done) => {
      const loader = new BorderedLoader(tui, theme, message, { cancellable: true });
      work(AbortSignal.any([loader.signal, shutdown]))
        .then((value) => {
          result = value;
        })
        .catch((error: unknown) => {
          failure = error;
        })
        .finally(() => done(undefined));
      return loader;
    });
    if (failure !== undefined) throw failure;
    return result as T;
  }

  showReceipt(
    receipt: GratuityReceipt,
    outcome: ReviewOutcome | undefined,
    presentation: ReceiptPresentation,
  ): void {
    if (!this.ctx.hasUI) return;
    if (outcome?.errorMessage)
      this.ctx.ui.notify(`Insider tip error: ${truncateToWidth(outcome.errorMessage, 300)}`, "warning");
    // In TUI the receipt is rendered in the transcript by the entry renderer.
    if (this.tui) return;
    const lines = [receiptHeadline(receipt)];
    if (presentation.reaction) lines.push(presentation.reaction);
    if (outcome?.text) {
      lines.push("");
      if (presentation.opener) lines.push(presentation.opener);
      lines.push(formatInsiderTip(outcome.text));
    }
    lines.push("", ...renderReceipt(receipt, 44, plainStyle, { truncated: outcome?.truncated ?? false }));
    this.ctx.ui.notify(lines.join("\n"), "info");
  }

  notify(message: string, level: "info" | "warning" | "error"): void {
    if (this.ctx.hasUI) this.ctx.ui.notify(message, level);
  }

  nudge(offer: TipOffer): void {
    if (this.ctx.hasUI) this.ctx.ui.setStatus(NUDGE_STATUS_KEY, nudgeText(offer));
  }
}
