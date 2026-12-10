import { randomUUID } from "node:crypto";
import {
  AuthorizedBudget,
  type BudgetModel,
  estimateRequestTokens,
  estimateTextTokens,
  inputAllowance,
  planReview,
} from "./core/budget.ts";
import { type GratuityAmount, calculateGratuity, parseCustomGratuity } from "./core/gratuity.ts";
import { GratuityFlow, type TaskRegistry } from "./core/lifecycle.ts";
import {
  NO_PERKS,
  type PerkGrant,
  type PerkQuote,
  type PerkTier,
  effectivePercent,
  tierFor,
} from "./core/perks.ts";
import type {
  CompletedTask,
  GratuityConfig,
  GratuityReceipt,
  GratuitySelection,
  NormalizedUsage,
} from "./core/types.ts";
import { basisTokens } from "./core/usage.ts";
import { type TranscriptItem, buildReviewContext } from "./review/context.ts";
import {
  INSIDER_OPENERS,
  PERK_ONLY,
  TIP_SCREEN_SUBTITLES,
  type Random,
  declineReaction,
  largePartyNotice,
  pick,
  tipReaction,
} from "./reactions/lines.ts";
import { insiderTipSystemPrompt } from "./review/prompts.ts";
import { type InferencePort, type ReviewOutcome, runReview } from "./review/reviewer.ts";

/** One preset button on the tip screen. */
export interface TipOption {
  percent: number;
  amount: GratuityAmount;
  /** Upper-bound cost for this option, when prices are known and a plan fits. */
  estimatedMaxCostUsd?: number;
  /** False when the budget cannot fund an insider tip (shown disabled). */
  feasible: boolean;
  /** Perks this amount unlocks. */
  tier: PerkTier;
}

export interface TipOffer {
  task: CompletedTask;
  basis: GratuityConfig["gratuityBasis"];
  basisTokens: number;
  options: TipOption[];
  defaultIndex: number;
  provider: string;
  model: string;
  /** True when prices are unknown, so the UI must warn that charges may apply. */
  costUnknown: boolean;
  showEstimatedCost: boolean;
  /** Which perks are available on this model right now. */
  perks: PerkQuote;
  /** Deadpan line under the heading (reactions on). Never changes the options. */
  subtitle?: string;
  /** Cosmetic "large party" notice text (reactions on, threshold reached). */
  largeParty?: string;
}

export interface ConfirmationSummary {
  percentage?: number;
  amount: GratuityAmount;
  provider: string;
  model: string;
  outputCap: number;
  estimatedInputTokens: number;
  estimatedMaxCostUsd?: number;
  contextTruncated: boolean;
  tier: PerkTier;
  perks: PerkQuote;
  /** Reasoning level for the insider tip, counted inside the output cap. */
  reasoning?: string;
  /** Why configured reasoning stays off on this model. */
  reasoningUnavailable?: string;
}

/** A perk bought on its own (/gratuity warm, /gratuity boost). */
export type StandalonePerk = "memoryRetention" | "thinkingBoost";

export interface PerkConfirmation {
  perk: StandalonePerk;
  /** The current quote; `quote[perk]` is available when this is asked. */
  quote: PerkQuote;
}

/** How a receipt is presented: the agent's reaction and the insider-tip opener. */
export interface ReceiptPresentation {
  reaction?: string;
  opener?: string;
}

/** What the user did on the tip screen. "custom" asks the UI port for text next. */
export type TipChoice = { kind: "preset"; index: number } | { kind: "custom" } | { kind: "none" };

export interface GratuityUI {
  chooseTip(offer: TipOffer): Promise<TipChoice>;
  /** Ask for a custom amount; undefined when dismissed. */
  promptCustom(offer: TipOffer, error?: string): Promise<string | undefined>;
  confirm(summary: ConfirmationSummary): Promise<boolean>;
  /** Confirm a standalone perk and its cost. Always asked, whatever requireConfirmation says. */
  confirmPerk?(confirmation: PerkConfirmation): Promise<boolean>;
  /** Run cancellable work while showing progress. The signal aborts when the user cancels. */
  withProgress<T>(message: string, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  showReceipt(
    receipt: GratuityReceipt,
    outcome: ReviewOutcome | undefined,
    presentation: ReceiptPresentation,
  ): void;
  notify(message: string, level: "info" | "warning" | "error"): void;
  /**
   * Show a non-blocking hint that a tip is possible (autoPromptStyle "status"). Must not
   * wait for input. When omitted, the "status" style falls back to the tip screen.
   */
  nudge?(offer: TipOffer): void;
}

export type ReviewTarget =
  | {
      ok: true;
      provider: string;
      model: string;
      budgetModel: BudgetModel;
      port: InferencePort;
      /** Reasoning level the insider-tip request uses; absent when none is sent. */
      reasoning?: string;
      /** Why configured reasoning is not used on this model, when it is not. */
      reasoningUnavailable?: string;
    }
  | { ok: false; reason: string };

export interface ControllerDeps {
  config(): GratuityConfig;
  registry: TaskRegistry;
  ui: GratuityUI;
  resolveTarget(): ReviewTarget;
  /** Transcript items for a completed task (selected and bounded later). */
  transcript(task: CompletedTask): TranscriptItem[];
  persist: {
    /** Append to the local JSONL store (only called when persistReceipts is on). */
    receipt(receipt: GratuityReceipt): Promise<void>;
    /** Record the receipt in the harness session (TUI transcript, duplicate-spend memory). */
    session(
      receipt: GratuityReceipt,
      outcome: ReviewOutcome | undefined,
      presentation: ReceiptPresentation,
    ): void;
    /** Report the review's actual usage to the harness's own accounting. */
    usage?(provider: string, model: string, usage: NormalizedUsage, raw: unknown): void;
  };
  /** Perks a gratuity can buy beyond the insider tip. Omitted: no perks. */
  perks?: PerkPort;
  random?: Random;
  now?(): Date;
}

/** Harness-specific perks. Quoting is free; granting changes harness behaviour. */
export interface PerkPort {
  quote(): PerkQuote;
  /** Grant the perks in `tier`. Re-checks availability; returns what was actually granted. */
  grant(tier: PerkTier): PerkGrant;
}

const MAX_CUSTOM_ATTEMPTS = 3;

export function formatUsd(value: number): string {
  if (value === 0) return "$0.00";
  if (value < 0.01) return `<$0.01`;
  return `$${value.toFixed(2)}`;
}

/**
 * Orchestrates one gratuity: offer -> selection -> confirmation -> one bounded insider-tip
 * request -> perks -> receipt. No inference happens anywhere except inside runReview(), which
 * only runs after explicit approval. Perks are granted only after the insider tip completes.
 */
export class GratuityController {
  readonly flow = new GratuityFlow();
  private readonly deps: ControllerDeps;
  /** Consecutive gratuities / declines, for reactions. */
  private tipStreak = 0;
  private declineStreak = 0;

  constructor(deps: ControllerDeps) {
    this.deps = deps;
  }

  /** Whether a task qualifies for an automatic prompt under the current configuration. */
  autoPromptEligible(task: CompletedTask): { ok: true } | { ok: false; reason: string } {
    const config = this.deps.config();
    if (!config.enabled) return { ok: false, reason: "disabled" };
    if (!config.autoPrompt) return { ok: false, reason: "auto-prompt-off" };
    if (!task.userOriginated) return { ok: false, reason: "not-user-originated" };
    if (task.failed && !config.promptOnFailure) return { ok: false, reason: "task-failed" };
    if (basisTokens(task.usage, config.gratuityBasis) < config.minTaskTokens)
      return { ok: false, reason: "below-minimum" };
    if (this.flow.busy) return { ok: false, reason: "busy" };
    return { ok: true };
  }

  /**
   * Run the full gratuity flow for a task. `trigger: "manual"` explains refusals to the user;
   * "auto" stays silent. Resolves with the receipt, or undefined when nothing was offered.
   */
  async offer(task: CompletedTask, trigger: "auto" | "manual"): Promise<GratuityReceipt | undefined> {
    const { ui, registry } = this.deps;
    const config = this.deps.config();
    const say = (msg: string, level: "info" | "warning" | "error" = "info") => {
      if (trigger === "manual") ui.notify(msg, level);
    };

    if (this.flow.busy) {
      say("A gratuity is already in progress.", "warning");
      return undefined;
    }
    if (registry.status(task.taskId) === "spent") {
      say("This task has already received a gratuity. Generosity has limits.", "warning");
      return undefined;
    }
    const target = this.deps.resolveTarget();
    if (!target.ok) {
      say(`Gratuity unavailable: ${target.reason}`, "warning");
      return undefined;
    }
    const basis = basisTokens(task.usage, config.gratuityBasis);
    if (basis <= 0) {
      say("No token usage was reported for this task, so there is nothing to base a gratuity on.", "warning");
      return undefined;
    }

    this.flow.transition("AWAITING_GRATUITY");
    try {
      const transcript = this.deps.transcript(task);
      const offer = this.buildOffer(task, target, transcript, config, basis);
      // An automatic prompt with every preset disabled is all friction and no service.
      // Manual /gratuity still opens, so a custom amount and the reasons stay reachable.
      if (trigger === "auto" && !offer.options.some((o) => o.feasible)) return undefined;
      // Status style: hint and step aside. Nothing is recorded; /gratuity opens the tip screen.
      if (trigger === "auto" && config.autoPromptStyle === "status" && ui.nudge) {
        ui.nudge(offer);
        return undefined;
      }

      const plan = (selection: Exclude<GratuitySelection, { kind: "none" }>) =>
        this.planSelection(selection, basis, transcript, target.budgetModel, config);
      const selection = await this.select(offer, plan);
      // Ran out of custom attempts: the user never declined, so nothing is recorded.
      if (!selection) return undefined;
      if (selection.kind === "none") return await this.decline(task, target, config, basis);

      const planned = plan(selection);
      if (!planned.ok) {
        // Validated in select(), so this is a safety net. Trying to tip is not declining.
        ui.notify(`Gratuity not processed: ${planned.detail} No tokens were spent.`, "warning");
        return undefined;
      }
      const { amount, tier, prepared } = planned;

      if (config.requireConfirmation) {
        const summary: ConfirmationSummary = {
          amount,
          provider: target.provider,
          model: target.model,
          outputCap: prepared.plan.outputCap,
          estimatedInputTokens: prepared.plan.estimatedInputTokens,
          contextTruncated: prepared.truncated,
          tier,
          perks: offer.perks,
        };
        if (amount.percentage !== undefined) summary.percentage = amount.percentage;
        if (target.reasoning) summary.reasoning = target.reasoning;
        if (target.reasoningUnavailable) summary.reasoningUnavailable = target.reasoningUnavailable;
        if (prepared.plan.estimatedMaxCostUsd !== undefined)
          summary.estimatedMaxCostUsd = prepared.plan.estimatedMaxCostUsd;
        const approved = await ui.confirm(summary);
        if (!approved) return await this.decline(task, target, config, basis, amount);
      }

      this.flow.transition("GRATUITY_APPROVED");
      if (!registry.claimSpend(task.taskId)) {
        ui.notify("This task has already received a gratuity. No additional tokens were spent.", "warning");
        this.flow.transition("IDLE");
        return undefined;
      }

      this.flow.transition("REVIEWING");
      const budget = new AuthorizedBudget(amount.requestedTokens);
      let outcome: ReviewOutcome;
      try {
        outcome = await ui.withProgress(
          `Your agent is deciding what to tell you off the record (≤ ${amount.requestedTokens.toLocaleString("en-US")} tokens). Esc to cancel.`,
          (signal) =>
            runReview({
              port: target.port,
              budget,
              systemPrompt: prepared.systemPrompt,
              userPrompt: prepared.userPrompt,
              outputCap: prepared.plan.outputCap,
              timeoutMs: config.requestTimeoutMs,
              signal,
            }),
        );
      } catch (error) {
        // The progress UI failed. If no request went out, nothing was spent: release the claim.
        if (!budget.exhausted) registry.releaseSpend(task.taskId);
        throw error;
      }

      const receipt = this.receipt(task, target, config, basis, outcome.status, amount);
      receipt.outputTokenCap = prepared.plan.outputCap;
      receipt.estimatedInputTokens = prepared.plan.estimatedInputTokens;
      if (prepared.plan.estimatedMaxCostUsd !== undefined)
        receipt.estimatedCostUsd = prepared.plan.estimatedMaxCostUsd;
      if (outcome.failureReason) receipt.failureReason = outcome.failureReason;
      if (outcome.usage) {
        receipt.actualInputTokens = outcome.usage.input;
        receipt.actualOutputTokens = outcome.usage.output;
        receipt.actualCacheReadTokens = outcome.usage.cacheRead;
        receipt.actualCacheWriteTokens = outcome.usage.cacheWrite;
        receipt.actualTotalTokens = outcome.usage.total;
        if (outcome.usage.costUsd !== undefined) receipt.actualCostUsd = outcome.usage.costUsd;
        const over = budget.overBudgetTokens;
        if (over !== undefined && over > 0) receipt.overBudgetTokens = over;
        this.deps.persist.usage?.(target.provider, target.model, outcome.usage, outcome.rawUsage);
      }
      if (outcome.tips) receipt.insiderTips = outcome.tips.length;

      const presentation: ReceiptPresentation = {};
      if (outcome.status === "completed") {
        this.flow.transition("RECEIPT");
        const grant = this.grantPerks(tier);
        if (grant.memoryRetention) receipt.memoryRetentionMinutes = grant.memoryRetention.minutes;
        if (grant.thinkingBoost)
          receipt.thinkingBoost = `${grant.thinkingBoost.from}->${grant.thinkingBoost.to}`;
        for (const missed of grant.unavailable) {
          const name = missed.perk === "memoryRetention" ? "Memory retention" : "Extra thinking";
          ui.notify(`${name} not granted: ${missed.reason}.`, "info");
        }
        this.declineStreak = 0;
        this.tipStreak += 1;
        if (config.reactions) {
          presentation.reaction = tipReaction(
            {
              topTier: tier.thinkingBoost || tier.insiderTips > 1,
              absurd: amount.limitedBy === "max" || amount.requestedTokens * 2 >= basis,
              streak: this.tipStreak,
            },
            this.random,
          );
          presentation.opener = pick(INSIDER_OPENERS, this.random);
        }
      }
      await this.record(receipt, outcome, config, presentation);
      ui.showReceipt(receipt, outcome, presentation);
      return receipt;
    } finally {
      if (this.flow.state !== "IDLE") this.flow.transition("IDLE");
    }
  }

  /**
   * Buy one perk without an insider tip. No inference happens here: memory retention is billed
   * per refresh by the harness, and extra thinking applies to the user's own next task.
   * Resolves with what was granted, or undefined when nothing was.
   */
  async offerPerk(perk: StandalonePerk): Promise<PerkGrant | undefined> {
    const { ui } = this.deps;
    const config = this.deps.config();
    const name = perk === "memoryRetention" ? "Memory retention" : "Extra thinking";
    if (!config.enabled) {
      ui.notify("AgentGratuity is disabled. Enable it with /gratuity-config set enabled true.", "info");
      return undefined;
    }
    if (config.perks[perk] === false) {
      ui.notify(`${name} is turned off in settings (perks.${perk}).`, "info");
      return undefined;
    }
    if (this.flow.busy) {
      ui.notify("A gratuity is already in progress.", "warning");
      return undefined;
    }
    if (!this.deps.perks || !ui.confirmPerk) {
      ui.notify(`${name} is not supported here.`, "info");
      return undefined;
    }
    const quote = this.quotePerks();
    const availability = quote[perk];
    if (!availability.available) {
      ui.notify(`${name} unavailable: ${availability.reason}.`, "info");
      return undefined;
    }

    this.flow.transition("AWAITING_GRATUITY");
    try {
      if (!(await ui.confirmPerk({ perk, quote }))) return undefined;
      const grant = this.grantPerks({
        insiderTips: 0,
        memoryRetention: perk === "memoryRetention",
        thinkingBoost: perk === "thinkingBoost",
      });
      const granted = perk === "memoryRetention" ? grant.memoryRetention : grant.thinkingBoost;
      if (!granted) {
        const missed = grant.unavailable.find((u) => u.perk === perk);
        ui.notify(`${name} not granted${missed ? `: ${missed.reason}` : ""}. Nothing was charged.`, "info");
        return undefined;
      }
      if (config.reactions) ui.notify(pick(PERK_ONLY, this.random), "info");
      return grant;
    } finally {
      if (this.flow.state !== "IDLE") this.flow.transition("IDLE");
    }
  }

  private buildOffer(
    task: CompletedTask,
    target: Extract<ReviewTarget, { ok: true }>,
    transcript: TranscriptItem[],
    config: GratuityConfig,
    basis: number,
  ): TipOffer {
    let costUnknown = false;
    const options: TipOption[] = config.percentages.map((percent) => {
      const amount = calculateGratuity(basis, { kind: "percent", percent }, config) as GratuityAmount;
      const tier = tierFor(effectivePercent(amount.requestedTokens, basis, amount.percentage), config.perks);
      const prepared = this.prepare(amount.requestedTokens, transcript, target.budgetModel, tier);
      const option: TipOption = { percent, amount, feasible: prepared.ok, tier };
      if (prepared.ok) {
        if (prepared.plan.estimatedMaxCostUsd !== undefined)
          option.estimatedMaxCostUsd = prepared.plan.estimatedMaxCostUsd;
        else costUnknown = true;
      }
      return option;
    });
    let defaultIndex = options.findIndex((o) => o.percent === config.defaultPercentage);
    if (defaultIndex < 0) defaultIndex = 0;
    const offer: TipOffer = {
      task,
      basis: config.gratuityBasis,
      basisTokens: basis,
      options,
      defaultIndex,
      provider: target.provider,
      model: target.model,
      costUnknown,
      showEstimatedCost: config.showEstimatedCost,
      perks: this.quotePerks(),
    };
    if (config.reactions) {
      offer.subtitle = pick(TIP_SCREEN_SUBTITLES, this.random);
      const toolCalls = transcript.filter((item) => item.kind === "tool").length;
      if (config.largePartyToolCalls !== false && toolCalls >= config.largePartyToolCalls)
        offer.largeParty = largePartyNotice(toolCalls);
    }
    return offer;
  }

  private get random(): Random {
    return this.deps.random ?? Math.random;
  }

  private quotePerks(): PerkQuote {
    try {
      return this.deps.perks?.quote() ?? NO_PERKS;
    } catch {
      return NO_PERKS;
    }
  }

  private grantPerks(tier: PerkTier): PerkGrant {
    if (!this.deps.perks || (!tier.memoryRetention && !tier.thinkingBoost)) return { unavailable: [] };
    try {
      return this.deps.perks.grant(tier);
    } catch (error) {
      this.deps.ui.notify(
        `Perks could not be granted: ${error instanceof Error ? error.message : String(error)}`,
        "warning",
      );
      return { unavailable: [] };
    }
  }

  /** Turn a selection into an amount, perk tier, and request plan. Pure; no inference. */
  private planSelection(
    selection: Exclude<GratuitySelection, { kind: "none" }>,
    basis: number,
    transcript: TranscriptItem[],
    model: BudgetModel,
    config: GratuityConfig,
  ):
    | {
        ok: true;
        amount: GratuityAmount;
        tier: PerkTier;
        prepared: Extract<ReturnType<GratuityController["prepare"]>, { ok: true }>;
      }
    | { ok: false; detail: string } {
    const amount = calculateGratuity(basis, selection, config);
    if (!amount) return { ok: false, detail: "That amount is not a valid gratuity." };
    const tier = tierFor(effectivePercent(amount.requestedTokens, basis, amount.percentage), config.perks);
    const prepared = this.prepare(amount.requestedTokens, transcript, model, tier);
    if (!prepared.ok) return prepared;
    return { ok: true, amount, tier, prepared };
  }

  /** Select context for a budget and plan the insider-tip request. Pure; no inference. */
  prepare(
    authorizedTokens: number,
    transcript: TranscriptItem[],
    model: BudgetModel,
    tier: Pick<PerkTier, "insiderTips"> = { insiderTips: 1 },
  ):
    | {
        ok: true;
        systemPrompt: string;
        userPrompt: string;
        truncated: boolean;
        plan: Extract<ReturnType<typeof planReview>, { ok: true }>;
      }
    | { ok: false; detail: string } {
    const systemPrompt = insiderTipSystemPrompt(tier.insiderTips);
    const systemTokens = estimateTextTokens(systemPrompt);
    const allowance = inputAllowance(authorizedTokens, model) - systemTokens;
    const context = buildReviewContext(transcript, allowance);
    if (!context) {
      return {
        ok: false,
        detail: `${authorizedTokens.toLocaleString("en-US")} tokens is too small to fit an insider tip.`,
      };
    }
    // Same estimate the context builder budgeted against, request overhead included.
    const raw = estimateRequestTokens({ systemPrompt, userPrompt: context.userPrompt });
    const plan = planReview(authorizedTokens, raw, model);
    if (!plan.ok) return { ok: false, detail: plan.detail };
    return { ok: true, systemPrompt, userPrompt: context.userPrompt, truncated: context.truncated, plan };
  }

  /**
   * Ask for a selection. Custom amounts are checked with `plan` so an amount too small for an
   * insider tip is explained and re-asked rather than treated as a decline. Resolves undefined
   * when the attempts run out: the user tried to tip, so that is not a decline either.
   */
  private async select(
    offer: TipOffer,
    plan: (
      selection: Exclude<GratuitySelection, { kind: "none" }>,
    ) => { ok: true } | { ok: false; detail: string },
  ): Promise<GratuitySelection | undefined> {
    const { ui } = this.deps;
    const choice = await ui.chooseTip(offer);
    if (choice.kind === "none") return { kind: "none" };
    if (choice.kind === "preset") {
      const option = offer.options[choice.index];
      if (!option || !option.feasible) return { kind: "none" };
      return { kind: "percent", percent: option.percent };
    }
    let error: string | undefined;
    for (let attempt = 0; attempt < MAX_CUSTOM_ATTEMPTS; attempt += 1) {
      const text = await ui.promptCustom(offer, error);
      if (text === undefined) return { kind: "none" };
      const parsed = parseCustomGratuity(text);
      if (!parsed.ok) {
        error = parsed.error;
        continue;
      }
      if (parsed.selection.kind === "none") return parsed.selection;
      const planned = plan(parsed.selection);
      if (planned.ok) return parsed.selection;
      error = `${planned.detail} Enter a larger amount, or press Esc for no tip.`;
    }
    ui.notify("No valid custom gratuity entered. No tokens were spent, and no decline was recorded.", "info");
    return undefined;
  }

  private async decline(
    task: CompletedTask,
    target: Extract<ReviewTarget, { ok: true }>,
    config: GratuityConfig,
    basis: number,
    amount?: GratuityAmount,
  ): Promise<GratuityReceipt> {
    this.deps.registry.markDeclined(task.taskId);
    const receipt = this.receipt(task, target, config, basis, "declined", amount, true);
    this.flow.transition("IDLE");
    this.tipStreak = 0;
    this.declineStreak += 1;
    await this.record(receipt, undefined, config, {});
    if (config.reactions) this.deps.ui.notify(declineReaction(this.declineStreak, this.random), "info");
    return receipt;
  }

  private receipt(
    task: CompletedTask,
    target: Extract<ReviewTarget, { ok: true }>,
    config: GratuityConfig,
    basis: number,
    status: GratuityReceipt["status"],
    amount?: GratuityAmount,
    declined = false,
  ): GratuityReceipt {
    const receipt: GratuityReceipt = {
      id: randomUUID(),
      timestamp: (this.deps.now?.() ?? new Date()).toISOString(),
      sessionId: task.sessionId,
      taskId: task.taskId,
      provider: target.provider,
      model: target.model,
      originalTaskTokens: basis,
      gratuityBasis: config.gratuityBasis,
      requestedTokens: declined || !amount ? 0 : amount.requestedTokens,
      status,
    };
    if (!declined && amount?.percentage !== undefined) receipt.gratuityPercentage = amount.percentage;
    return receipt;
  }

  private async record(
    receipt: GratuityReceipt,
    outcome: ReviewOutcome | undefined,
    config: GratuityConfig,
    presentation: ReceiptPresentation,
  ): Promise<void> {
    try {
      this.deps.persist.session(receipt, outcome, presentation);
    } catch {
      // The session may have been replaced during the request; the JSONL copy still lands.
    }
    if (!config.persistReceipts) return;
    try {
      await this.deps.persist.receipt(receipt);
    } catch (error) {
      this.deps.ui.notify(
        `Could not save the gratuity receipt: ${error instanceof Error ? error.message : String(error)}`,
        "warning",
      );
    }
  }
}
