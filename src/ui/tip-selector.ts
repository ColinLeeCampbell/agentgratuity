import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { TipChoice, TipOffer } from "../controller.ts";
import type { PerkTier } from "../core/perks.ts";
import { formatUsd } from "../controller.ts";
import { formatTokens } from "../core/usage.ts";
import { type Style, box, center, row, wrapPlain } from "./style.ts";

export const MAX_BOX_WIDTH = 62;
const BUTTON_WIDTH = 12;

/** Focus positions: presets 0..n-1, then Custom (n), then No tip (n+1). */
export function focusCount(offer: TipOffer): number {
  return offer.options.length + 2;
}

export function isFocusable(offer: TipOffer, index: number): boolean {
  if (index < offer.options.length) return offer.options[index]?.feasible ?? false;
  return index < focusCount(offer);
}

export function initialFocus(offer: TipOffer): number {
  if (isFocusable(offer, offer.defaultIndex)) return offer.defaultIndex;
  const firstFeasible = offer.options.findIndex((o) => o.feasible);
  return firstFeasible >= 0 ? firstFeasible : offer.options.length + 1;
}

export function moveFocus(offer: TipOffer, from: number, delta: 1 | -1): number {
  const n = focusCount(offer);
  let next = from;
  for (let i = 0; i < n; i += 1) {
    next = (next + delta + n) % n;
    if (isFocusable(offer, next)) return next;
  }
  return from;
}

function presetButton(
  label: string,
  tokens: string,
  focused: boolean,
  enabled: boolean,
  style: Style,
): string[] {
  const w = BUTTON_WIDTH - 2;
  const [tl, tr, bl, br, h, v] = focused ? ["┏", "┓", "┗", "┛", "━", "┃"] : ["┌", "┐", "└", "┘", "─", "│"];
  const paint = (s: string) => (!enabled ? style.dim(s) : focused ? style.selected(s) : s);
  return [
    paint(`${tl}${h.repeat(w)}${tr}`),
    paint(`${v}${center(label, w)}${v}`),
    paint(`${v}${center(tokens, w)}${v}`),
    paint(`${v}${center(enabled ? "tokens" : "too small", w)}${v}`),
    paint(`${bl}${h.repeat(w)}${br}`),
  ];
}

function textButton(label: string, focused: boolean, style: Style): string {
  return focused ? style.selected(`[ ${label} ]`) : `[ ${label} ]`;
}

/** "1 insider tip · memory retention · extra thinking", marking perks unavailable on this model. */
export function describeTier(offer: TipOffer, tier: PerkTier): string {
  const parts = [tier.insiderTips > 1 ? `up to ${tier.insiderTips} insider tips` : "1 insider tip"];
  if (tier.memoryRetention)
    parts.push(offer.perks.memoryRetention.available ? "memory retention" : "memory retention (n/a)");
  if (tier.thinkingBoost)
    parts.push(offer.perks.thinkingBoost.available ? "extra thinking" : "extra thinking (n/a)");
  return parts.join(" · ");
}

/** Render the tip screen. Pure: same inputs, same lines. Every line fits `width`. */
export function renderTipScreen(offer: TipOffer, focus: number, width: number, style: Style): string[] {
  const boxWidth = Math.max(12, Math.min(width, MAX_BOX_WIDTH));
  const inner = boxWidth - 4;
  const u = offer.task.usage;
  const lines: string[] = [];

  lines.push(center(style.bold(style.accent("AgentGratuity")), inner));
  lines.push("");
  lines.push(center("Your agent has provided a service.", inner));
  if (offer.subtitle) lines.push(...wrapPlain(offer.subtitle, inner).map((l) => style.dim(center(l, inner))));
  lines.push("");
  lines.push(row("Input tokens:", formatTokens(u.input), inner));
  lines.push(row("Output tokens:", formatTokens(u.output), inner));
  if (u.cacheRead > 0) lines.push(row("Cache-read tokens:", formatTokens(u.cacheRead), inner));
  if (u.cacheWrite > 0) lines.push(row("Cache-write tokens:", formatTokens(u.cacheWrite), inner));
  lines.push(row("Total tokens:", formatTokens(u.total), inner));
  if (offer.basisTokens !== u.total) {
    lines.push(style.dim(row("Gratuity basis (excl. cache reads):", formatTokens(offer.basisTokens), inner)));
  }
  if (u.recordsMissingUsage > 0) {
    lines.push(
      ...wrapPlain(`${u.recordsMissingUsage} response(s) reported no usage and are not counted.`, inner).map(
        style.warning,
      ),
    );
  }
  if (offer.largeParty) {
    lines.push("");
    lines.push(...wrapPlain(offer.largeParty, inner).map(style.dim));
  }
  lines.push("");
  lines.push(center("How was your service today?", inner));
  lines.push("");

  const n = offer.options.length;
  const horizontal = n * BUTTON_WIDTH + (n - 1) <= inner;
  if (horizontal) {
    const buttons = offer.options.map((o, i) =>
      presetButton(`${o.percent}%`, formatTokens(o.amount.requestedTokens), focus === i, o.feasible, style),
    );
    for (let line = 0; line < 5; line += 1) {
      lines.push(center(buttons.map((b) => b[line]).join(" "), inner));
    }
  } else {
    offer.options.forEach((o, i) => {
      const text = `${o.percent}%  ${formatTokens(o.amount.requestedTokens)} tokens${o.feasible ? "" : " (too small)"}`;
      const marker = focus === i ? "› " : "  ";
      const painted = !o.feasible ? style.dim(text) : focus === i ? style.selected(text) : text;
      lines.push(truncateToWidth(marker + painted, inner));
    });
  }
  lines.push("");
  lines.push(
    center(
      `${textButton("Custom", focus === n, style)}    ${textButton("No tip", focus === n + 1, style)}`,
      inner,
    ),
  );
  lines.push("");

  const focused = focus < n ? offer.options[focus] : undefined;
  if (focused?.amount.limitedBy === "min") {
    lines.push(
      ...wrapPlain(`Raised to the ${formatTokens(focused.amount.requestedTokens)}-token minimum.`, inner).map(
        style.dim,
      ),
    );
  } else if (focused?.amount.limitedBy === "max") {
    lines.push(
      ...wrapPlain(`Capped at the ${formatTokens(focused.amount.requestedTokens)}-token maximum.`, inner).map(
        style.dim,
      ),
    );
  }
  if (focused) {
    lines.push(...wrapPlain(`Includes: ${describeTier(offer, focused.tier)}`, inner).map(style.accent));
  }
  if (offer.showEstimatedCost) {
    if (focused?.estimatedMaxCostUsd !== undefined) {
      lines.push(row("Estimated cost (upper bound):", formatUsd(focused.estimatedMaxCostUsd), inner));
    } else if (offer.costUnknown || focused) {
      lines.push(
        ...wrapPlain("Cost could not be determined. Additional provider usage may incur charges.", inner).map(
          style.warning,
        ),
      );
    }
  }
  lines.push(
    ...wrapPlain(
      `Insider tip from ${offer.provider}/${offer.model}. Output is capped by the provider; input size is estimated.`,
      inner,
    ).map(style.dim),
  );
  lines.push("");
  lines.push(...wrapPlain("100% of gratuities fund additional inference.", inner).map(style.dim));

  const hint = "←/→ choose · Enter tip · Esc no tip";
  return [...box(lines, boxWidth, style), style.dim(truncateToWidth(hint, width))];
}

export interface KeyMatchers {
  confirm(data: string): boolean;
  cancel(data: string): boolean;
}

export const defaultKeyMatchers: KeyMatchers = {
  confirm: (d) => matchesKey(d, "enter") || matchesKey(d, "space"),
  cancel: (d) => matchesKey(d, "escape"),
};

/** Interactive tip selector. Keyboard only; works identically in regular and fullscreen modes. */
export class TipSelector {
  private focus: number;
  private cache: { width: number; lines: string[] } | undefined;

  constructor(
    private readonly offer: TipOffer,
    private readonly style: Style,
    private readonly done: (choice: TipChoice) => void,
    private readonly requestRender: () => void = () => {},
    private readonly keys: KeyMatchers = defaultKeyMatchers,
  ) {
    this.focus = initialFocus(offer);
  }

  /** Pi's TUI assigns `focused` (Focusable); keep it a plain writable field. */
  focused = false;

  get focusIndex(): number {
    return this.focus;
  }

  render(width: number): string[] {
    if (this.cache?.width === width) return this.cache.lines;
    const lines = renderTipScreen(this.offer, this.focus, width, this.style);
    this.cache = { width, lines };
    return lines;
  }

  invalidate(): void {
    this.cache = undefined;
  }

  handleInput(data: string): void {
    const n = this.offer.options.length;
    if (this.keys.cancel(data) || data === "n" || data === "N") {
      this.done({ kind: "none" });
      return;
    }
    if (this.keys.confirm(data)) {
      if (this.focus < n) this.done({ kind: "preset", index: this.focus });
      else if (this.focus === n) this.done({ kind: "custom" });
      else this.done({ kind: "none" });
      return;
    }
    let next = this.focus;
    if (matchesKey(data, "left") || matchesKey(data, "up") || matchesKey(data, "shift+tab"))
      next = moveFocus(this.offer, this.focus, -1);
    else if (matchesKey(data, "right") || matchesKey(data, "down") || matchesKey(data, "tab"))
      next = moveFocus(this.offer, this.focus, 1);
    else if (data === "c" || data === "C") next = n;
    else if (/^[1-9]$/.test(data)) {
      const idx = Number(data) - 1;
      if (isFocusable(this.offer, idx) && idx < n) next = idx;
    } else return;
    if (next !== this.focus) {
      this.focus = next;
      this.invalidate();
      this.requestRender();
    }
  }
}
