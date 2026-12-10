import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir, getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { GratuityController, type ReceiptPresentation, type StandalonePerk } from "../../controller.ts";
import type { PerkGrant } from "../../core/perks.ts";
import { TaskRegistry, TaskTracker } from "../../core/lifecycle.ts";
import type { CompletedTask, GratuityConfig, GratuityReceipt } from "../../core/types.ts";
import type { ReviewOutcome } from "../../review/reviewer.ts";
import { formatInsiderTip } from "../../review/prompts.ts";
import { ConfigStore, DEFAULT_CONFIG } from "../../storage/config.ts";
import { ReceiptStore } from "../../storage/receipts.ts";
import { renderReceipt } from "../../ui/receipt.ts";
import { registerCommands } from "./commands.ts";
import { resolveReviewTarget } from "./inference.ts";
import { registerLifecycle } from "./lifecycle.ts";
import { PiPerks } from "./perks.ts";
import { transcriptFromEntries } from "./transcript.ts";
import { NUDGE_STATUS_KEY, PiGratuityUI, receiptHeadline, themeStyle } from "./ui.ts";

export const RECEIPT_ENTRY_TYPE = "agentgratuity-receipt";
/** Reactions that should stay visible (perk expiry, welcome back). Never sent to the model. */
export const REACTION_ENTRY_TYPE = "agentgratuity-reaction";

export interface ReactionEntryData {
  lines: string[];
}
export const EXTENSION_DIR_NAME = "agentgratuity";

/** Data stored in the session for a receipt. The insider-tip text lives here, never in the JSONL store. */
export interface ReceiptEntryData extends ReceiptPresentation {
  receipt: GratuityReceipt;
  insiderTip?: string;
  truncated?: boolean;
}

export interface AgentGratuityOptions {
  /** Directory for config.json and receipts.jsonl. Defaults to <Pi agent dir>/agentgratuity. */
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Override the stdout TTY check (tests). */
  isTTY?: () => boolean;
  /** Random source for reactions (tests). */
  random?: () => number;
  /** Clipboard writer for /gratuity-receipt (tests). Defaults to Pi's copyToClipboard. */
  copy?: (text: string) => Promise<void>;
}

/** Per-extension-instance state. Pi creates a fresh instance per session runtime. */
export class PiRuntime {
  readonly tracker = new TaskTracker();
  readonly registry = new TaskRegistry();
  readonly configStore: ConfigStore;
  readonly receiptStore: ReceiptStore;
  readonly controller: GratuityController;
  readonly perks: PiPerks;
  config: GratuityConfig = {
    ...DEFAULT_CONFIG,
    percentages: [...DEFAULT_CONFIG.percentages],
    perks: { ...DEFAULT_CONFIG.perks },
  };
  configWarnings: string[] = [];
  sessionId = "unknown";
  /** Bumped on every session start/shutdown; stale async work checks it. */
  generation = 0;
  private shutdown = new AbortController();
  /** Context used by the flow in progress. Only replaced while the flow is idle. */
  private flowCtx: ExtensionContext | undefined;

  constructor(
    readonly pi: ExtensionAPI,
    readonly options: AgentGratuityOptions,
  ) {
    const dir = options.dataDir ?? join(getAgentDir(), EXTENSION_DIR_NAME);
    this.configStore = new ConfigStore(join(dir, "config.json"));
    this.receiptStore = new ReceiptStore(join(dir, "receipts.jsonl"));
    this.perks = new PiPerks(pi, {
      ctx: () => this.flowCtx ?? this.lastCtx,
      reactions: () => this.config.reactions,
      post: (lines) => pi.appendEntry<ReactionEntryData>(REACTION_ENTRY_TYPE, { lines }),
      ...(options.random ? { random: options.random } : {}),
    });
    this.controller = new GratuityController({
      config: () => this.config,
      registry: this.registry,
      ui: {
        chooseTip: (offer) => this.ui().chooseTip(offer),
        promptCustom: (offer, error) => this.ui().promptCustom(offer, error),
        confirm: (summary) => this.ui().confirm(summary),
        confirmPerk: (confirmation) => this.ui().confirmPerk(confirmation),
        withProgress: (message, work) => this.ui().withProgress(message, work),
        showReceipt: (receipt, outcome, presentation) =>
          this.ui().showReceipt(receipt, outcome, presentation),
        notify: (message, level) => this.ui().notify(message, level),
        nudge: (offer) => this.ui().nudge(offer),
      },
      resolveTarget: () => {
        const ctx = this.flowCtx;
        return ctx
          ? resolveReviewTarget(ctx, this.config.insiderTipReasoning)
          : { ok: false, reason: "no active session." };
      },
      transcript: (task) => this.transcript(task),
      persist: {
        receipt: (receipt) => this.receiptStore.append(receipt),
        session: (receipt, outcome, presentation) => this.recordInSession(receipt, outcome, presentation),
        usage: (provider, model, _usage, raw) => {
          if (raw && typeof raw === "object") {
            pi.appendUsage({
              kind: "agentgratuity-insider-tip",
              provider,
              model,
              usage: raw as never,
              note: "insider tip",
            });
          }
        },
      },
      perks: this.perks,
      ...(options.random ? { random: options.random } : {}),
    });
  }

  /** Most recent context seen by an event handler (for perk events outside a flow). */
  lastCtx: ExtensionContext | undefined;

  private ui(): PiGratuityUI {
    const ctx = this.flowCtx;
    if (!ctx) throw new Error("AgentGratuity: no UI context");
    return new PiGratuityUI(ctx, {
      showEstimatedCost: () => this.config.showEstimatedCost,
      shutdownSignal: () => this.shutdown.signal,
    });
  }

  /** Task start markers by task id, for transcript extraction. */
  private readonly markers = new Map<string, string | undefined>();

  rememberTask(task: CompletedTask, marker: string | undefined): void {
    this.markers.set(task.taskId, marker);
    if (this.markers.size > 100) {
      const first = this.markers.keys().next().value;
      if (first !== undefined) this.markers.delete(first);
    }
    this.registry.remember(task);
  }

  private transcript(task: CompletedTask) {
    const ctx = this.flowCtx;
    if (!ctx) return [];
    return transcriptFromEntries(ctx.sessionManager.getBranch(), this.markers.get(task.taskId));
  }

  private recordInSession(
    receipt: GratuityReceipt,
    outcome: ReviewOutcome | undefined,
    presentation: ReceiptPresentation,
  ): void {
    if (receipt.status === "declined") return;
    const data: ReceiptEntryData = { receipt, ...presentation };
    if (outcome?.text) data.insiderTip = outcome.text;
    if (outcome?.truncated) data.truncated = true;
    this.pi.appendEntry<ReceiptEntryData>(RECEIPT_ENTRY_TYPE, data);
  }

  /** Whether automatic prompts may be shown in this environment. */
  interactiveEnvironment(ctx: ExtensionContext): { ok: true } | { ok: false; reason: string } {
    const env = this.options.env ?? process.env;
    if (ctx.mode !== "tui" || !ctx.hasUI)
      return { ok: false, reason: `mode "${ctx.mode}" is not interactive` };
    if (env.CI && env.CI !== "0" && env.CI.toLowerCase() !== "false")
      return { ok: false, reason: "running in CI" };
    if (env.AGENTGRATUITY_DISABLE === "1") return { ok: false, reason: "AGENTGRATUITY_DISABLE=1" };
    const tty = this.options.isTTY?.() ?? Boolean(process.stdout.isTTY);
    if (!tty) return { ok: false, reason: "stdout is not a terminal" };
    return { ok: true };
  }

  /** Remove the footer hint left by the "status" auto-prompt style. Never throws. */
  clearNudge(ctx: ExtensionContext | undefined = this.lastCtx): void {
    try {
      if (ctx?.hasUI) ctx.ui.setStatus(NUDGE_STATUS_KEY, undefined);
    } catch {
      // Context went stale with the session; the footer goes with it.
    }
  }

  /** Start a gratuity flow with this context. Refuses quietly if a flow is already running. */
  async offer(
    ctx: ExtensionContext,
    task: CompletedTask,
    trigger: "auto" | "manual",
  ): Promise<GratuityReceipt | undefined> {
    if (this.controller.flow.busy) {
      if (trigger === "manual" && ctx.hasUI) ctx.ui.notify("A gratuity is already in progress.", "warning");
      return undefined;
    }
    this.flowCtx = ctx;
    // A tip screen is opening, or a new hint replaces the old one.
    this.clearNudge(ctx);
    const generation = this.generation;
    try {
      return await this.controller.offer(task, trigger);
    } catch (error) {
      if (generation === this.generation && ctx.hasUI) {
        try {
          ctx.ui.notify(
            `AgentGratuity error: ${error instanceof Error ? error.message : String(error)}`,
            "error",
          );
        } catch {
          // Context went stale with the session; nothing more to report.
        }
      }
      return undefined;
    }
  }

  /** Buy one perk on its own (/gratuity warm, /gratuity boost). */
  async offerPerk(ctx: ExtensionContext, perk: StandalonePerk): Promise<PerkGrant | undefined> {
    if (this.controller.flow.busy) {
      if (ctx.hasUI) ctx.ui.notify("A gratuity is already in progress.", "warning");
      return undefined;
    }
    this.flowCtx = ctx;
    try {
      return await this.controller.offerPerk(perk);
    } catch (error) {
      if (ctx.hasUI)
        ctx.ui.notify(
          `AgentGratuity error: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      return undefined;
    }
  }

  async loadConfig(): Promise<void> {
    const { config, warnings } = await this.configStore.load();
    this.config = config;
    this.configWarnings = warnings;
  }

  onSessionStart(ctx: ExtensionContext): void {
    this.generation += 1;
    this.shutdown = new AbortController();
    this.tracker.reset();
    this.registry.clear();
    this.controller.flow.reset();
    this.perks.reset();
    this.flowCtx = undefined;
    this.lastCtx = ctx;
    this.sessionId = ctx.sessionManager.getSessionId();
    // Tokens already spent on a task stay spent across reloads, on every branch.
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type !== "custom" || entry.customType !== RECEIPT_ENTRY_TYPE) continue;
      const taskId = (entry.data as Partial<ReceiptEntryData> | undefined)?.receipt?.taskId;
      if (typeof taskId === "string") this.registry.markSpentById(taskId);
    }
  }

  onSessionShutdown(): void {
    this.clearNudge();
    this.generation += 1;
    this.shutdown.abort(new Error("session shutdown"));
    this.perks.onShutdown();
    this.lastCtx = undefined;
    this.tracker.reset();
    this.controller.flow.reset();
    this.flowCtx = undefined;
  }
}

/** Register the AgentGratuity extension on a Pi ExtensionAPI. */
export function createAgentGratuity(pi: ExtensionAPI, options: AgentGratuityOptions = {}): PiRuntime {
  const runtime = new PiRuntime(pi, options);

  pi.registerEntryRenderer<ReceiptEntryData>(RECEIPT_ENTRY_TYPE, (entry, _options, theme) => {
    const data = entry.data;
    const container = new Container();
    if (!data?.receipt) return container;
    const style = themeStyle(theme);
    container.addChild(new Text(style.bold(style.accent(receiptHeadline(data.receipt))), 1, 0));
    if (data.reaction) container.addChild(new Text(style.dim(data.reaction), 1, 0));
    if (data.insiderTip) {
      container.addChild(new Spacer(1));
      if (data.opener) container.addChild(new Text(style.bold(data.opener), 1, 0));
      container.addChild(new Markdown(formatInsiderTip(data.insiderTip), 1, 0, getMarkdownTheme()));
    }
    container.addChild(new Spacer(1));
    container.addChild({
      render: (width: number) =>
        renderReceipt(data.receipt, width, style, { truncated: data.truncated ?? false }),
      invalidate: () => {},
    });
    return container;
  });

  pi.registerEntryRenderer<ReactionEntryData>(REACTION_ENTRY_TYPE, (entry, _options, theme) => {
    const container = new Container();
    const lines = entry.data?.lines ?? [];
    if (lines.length === 0) return container;
    const style = themeStyle(theme);
    container.addChild(new Text(lines.map((l) => style.accent(`⚡ ${l}`)).join("\n"), 1, 0));
    return container;
  });

  registerLifecycle(pi, runtime);
  registerCommands(pi, runtime);
  return runtime;
}
