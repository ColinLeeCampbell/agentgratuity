import {
  type Api,
  type Model,
  evaluateCacheWarming,
  getPromptCacheTtlMs,
  getSupportedThinkingLevels,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { PerkPort } from "../../controller.ts";
import { formatUsd } from "../../controller.ts";
import {
  type Availability,
  type PerkGrant,
  type PerkQuote,
  type PerkTier,
  type ThinkingBoostQuote,
  cacheWasWarm,
  nextThinkingLevel,
  planMemoryRetention,
} from "../../core/perks.ts";
import {
  BENEFITS_EXPIRED,
  COLD_WHILE_DECIDING,
  FORGOTTEN,
  type Random,
  THINKING_LABEL,
  WELCOME_BACK,
  pick,
} from "../../reactions/lines.ts";

export const STATUS_KEY = "agentgratuity";

interface MemoryState {
  maxRefreshes: number;
  refreshes: number;
  spentUsd: number;
}

interface BoostState extends ThinkingBoostQuote {
  phase: "pending" | "active";
}

/**
 * Perks on Pi 1.8.0.
 *
 * Memory retention: Pi already refreshes the prompt cache while idle, but only when it expects
 * a 15% chance you'll return (CACHE_WARMING_IDLE_CONTINUATION_PROBABILITY). A gratuity says
 * you're coming back, so the `cache_warming_decision` handler turns Pi's "stop" into "warm",
 * up to the refreshes the user approved. Pi itself enforces its 30-minute idle limit and logs
 * every refresh's usage.
 *
 * Thinking boost: `pi.setThinkingLevel()` one level up for the next task (not persisted to
 * settings), restored when that task settles unless the user changed the level meanwhile.
 */
export class PiPerks implements PerkPort {
  private memory: MemoryState | undefined;
  private boost: BoostState | undefined;
  /** Pi decided to stop warming and nobody overrode it: the cache will expire. */
  private warmingStopped = false;
  /** Memory retention ended with a new task; check whether its first response hit the cache. */
  private awaitingReturn = false;
  /** Perks were used during the current task; announce expiry when it settles. */
  private expiring: string[] = [];
  /** Reaction lines collected during a task, posted together when it settles. */
  private reactionLines: string[] = [];

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly options: {
      ctx: () => ExtensionContext | undefined;
      reactions: () => boolean;
      /**
       * Post lines to the transcript. Pi's TUI shows info notifications in one status slot
       * that the next notification replaces, so lasting reactions go into the transcript.
       */
      post: (lines: string[]) => void;
      random?: Random;
      now?: () => number;
    },
  ) {}

  private get now(): number {
    return this.options.now?.() ?? Date.now();
  }

  // --- PerkPort -----------------------------------------------------------------------

  quote(): PerkQuote {
    const ctx = this.options.ctx();
    return {
      memoryRetention: ctx ? this.quoteMemory(ctx) : { available: false, reason: "no active session" },
      thinkingBoost: ctx ? this.quoteBoost(ctx) : { available: false, reason: "no active session" },
    };
  }

  grant(tier: PerkTier): PerkGrant {
    const ctx = this.options.ctx();
    const grant: PerkGrant = { unavailable: [] };
    if (!ctx) return grant;
    if (tier.memoryRetention) {
      const quote = this.quoteMemory(ctx);
      if (quote.available) {
        this.memory = { maxRefreshes: quote.maxRefreshes, refreshes: 0, spentUsd: 0 };
        const { available: _a, ...memory } = quote;
        grant.memoryRetention = memory;
      } else grant.unavailable.push({ perk: "memoryRetention", reason: quote.reason });
    }
    if (tier.thinkingBoost) {
      const quote = this.quoteBoost(ctx);
      if (quote.available) {
        this.pi.setThinkingLevel(quote.to as never);
        const actual = this.pi.getThinkingLevel();
        if (actual === quote.to) {
          this.boost = { from: quote.from, to: quote.to, phase: "pending" };
          grant.thinkingBoost = { from: quote.from, to: quote.to };
        } else {
          if (actual !== quote.from) this.pi.setThinkingLevel(quote.from as never);
          grant.unavailable.push({ perk: "thinkingBoost", reason: "the model refused the higher level" });
        }
      } else grant.unavailable.push({ perk: "thinkingBoost", reason: quote.reason });
    }
    this.updateStatus(ctx);
    return grant;
  }

  private quoteMemory(ctx: ExtensionContext): Availability<{
    minutes: number;
    maxRefreshes: number;
    estimatedMaxCostUsd?: number;
  }> {
    const model = ctx.model as Model<Api> | undefined;
    if (!model) return { available: false, reason: "no model selected" };
    const mode = this.pi.getSettings().cacheWarming ?? "idle";
    if (mode !== "idle") return { available: false, reason: `Pi's cacheWarming setting is "${mode}"` };
    if (this.memory) return { available: false, reason: "memory retention is already active" };
    if (this.warmingStopped) return { available: false, reason: COLD_WHILE_DECIDING };
    const last = lastAssistant(ctx);
    let warmCostUsd: number | undefined;
    if (last) {
      const promptTokens = last.usage.input + last.usage.cacheRead + last.usage.cacheWrite;
      const economics = evaluateCacheWarming(model, promptTokens, "idle");
      if (economics.economicsAvailable) warmCostUsd = economics.warmCost;
    }
    return planMemoryRetention({
      ttlMs: getPromptCacheTtlMs(model, undefined),
      lastRequestAt: last?.timestamp,
      now: this.now,
      ...(warmCostUsd !== undefined ? { warmCostUsd } : {}),
    });
  }

  private quoteBoost(ctx: ExtensionContext): Availability<ThinkingBoostQuote> {
    const model = ctx.model as Model<Api> | undefined;
    if (!model) return { available: false, reason: "no model selected" };
    if (!model.reasoning) return { available: false, reason: "this model does not think" };
    if (this.boost) return { available: false, reason: "a thinking boost is already pending" };
    const from = this.pi.getThinkingLevel();
    const to = nextThinkingLevel(from, getSupportedThinkingLevels(model));
    if (!to) return { available: false, reason: "already thinking as hard as this model can" };
    return { available: true, from, to };
  }

  // --- Pi events ----------------------------------------------------------------------

  /** cache_warming_decision: keep the cache warm while memory retention is paid for. */
  onCacheWarmingDecision(event: {
    action: "warm" | "stop";
    warmCost: number;
  }): { action: "warm" } | undefined {
    const memory = this.memory;
    if (memory && memory.refreshes < memory.maxRefreshes) {
      if (event.action === "warm") return undefined; // Pi pays for this one on its own judgment.
      memory.refreshes += 1;
      memory.spentUsd += event.warmCost;
      return { action: "warm" };
    }
    if (event.action === "stop") this.warmingStopped = true;
    return undefined;
  }

  /** before_agent_start: a new task begins, so idle perks end and pending ones start. */
  onRunStarting(ctx: ExtensionContext): void {
    if (this.memory) {
      const m = this.memory;
      this.memory = undefined;
      this.awaitingReturn = true;
      this.expiring.push(
        m.refreshes === 0
          ? "Memory retention: you came back before it was needed."
          : `Memory retention: ${m.refreshes} refresh${m.refreshes === 1 ? "" : "es"} (~${formatUsd(m.spentUsd)}).`,
      );
    }
    if (this.boost?.phase === "pending") {
      this.boost.phase = "active";
      if (ctx.hasUI) {
        ctx.ui.setWorkingMessage(THINKING_LABEL);
        ctx.ui.setHiddenThinkingLabel(THINKING_LABEL);
      }
    }
    this.updateStatus(ctx);
  }

  /** message_end for an assistant message: a real request reached the provider. */
  onAssistantMessage(usage: { cacheRead: number; cacheWrite: number } | undefined): void {
    this.warmingStopped = false;
    if (!this.awaitingReturn || !usage) return;
    this.awaitingReturn = false;
    if (!this.options.reactions()) return;
    this.reactionLines.push(pick(cacheWasWarm(usage) ? WELCOME_BACK : FORGOTTEN, this.options.random));
  }

  /** thinking_level_select: the user changing the level cancels a boost; their choice wins. */
  onThinkingLevelSelect(level: string): void {
    if (this.boost && level !== this.boost.to) {
      this.boost = undefined;
      const ctx = this.options.ctx();
      if (ctx) this.clearThinkingLabels(ctx);
    }
  }

  /** agent_settled: the boosted task is over. Restore and announce expiry. */
  onSettled(ctx: ExtensionContext): void {
    if (this.boost?.phase === "active") {
      const { from, to } = this.boost;
      this.boost = undefined;
      if (this.pi.getThinkingLevel() === to) this.pi.setThinkingLevel(from as never);
      this.clearThinkingLabels(ctx);
      this.expiring.push(`Thinking restored to ${from}.`);
    }
    if (this.expiring.length > 0) {
      const detail = this.expiring.join(" ");
      this.expiring = [];
      this.reactionLines.push(this.options.reactions() ? `${BENEFITS_EXPIRED} ${detail}` : detail);
    }
    if (this.reactionLines.length > 0) {
      const lines = this.reactionLines;
      this.reactionLines = [];
      this.options.post(lines);
    }
    this.updateStatus(ctx);
  }

  /** Session ending: give the thinking level back and drop everything. */
  onShutdown(): void {
    if (this.boost && this.pi.getThinkingLevel() === this.boost.to) {
      try {
        this.pi.setThinkingLevel(this.boost.from as never);
      } catch {
        // The session is already gone.
      }
    }
    this.reset();
  }

  reset(): void {
    this.memory = undefined;
    this.boost = undefined;
    this.warmingStopped = false;
    this.awaitingReturn = false;
    this.expiring = [];
    this.reactionLines = [];
  }

  /** For tests and /gratuity-stats. */
  get state(): { memory?: Readonly<MemoryState>; boost?: Readonly<BoostState>; warmingStopped: boolean } {
    return {
      ...(this.memory ? { memory: this.memory } : {}),
      ...(this.boost ? { boost: this.boost } : {}),
      warmingStopped: this.warmingStopped,
    };
  }

  private clearThinkingLabels(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return;
    try {
      ctx.ui.setWorkingMessage();
      ctx.ui.setHiddenThinkingLabel();
    } catch {
      // Stale context.
    }
  }

  private updateStatus(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return;
    const parts: string[] = [];
    if (this.memory) parts.push("memory");
    if (this.boost) parts.push(`+thinking (${this.boost.to})`);
    try {
      ctx.ui.setStatus(STATUS_KEY, parts.length > 0 ? `⚡ ${parts.join(" · ")}` : undefined);
    } catch {
      // Stale context.
    }
  }
}

function lastAssistant(
  ctx: ExtensionContext,
): { timestamp: number; usage: { input: number; cacheRead: number; cacheWrite: number } } | undefined {
  const entries = ctx.sessionManager.getBranch();
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry?.type !== "message") continue;
    const message = entry.message as { role?: string; timestamp?: number; usage?: Record<string, number> };
    if (message.role !== "assistant" || !message.usage) continue;
    const { input = 0, cacheRead = 0, cacheWrite = 0 } = message.usage;
    return {
      timestamp: message.timestamp ?? Date.parse(entry.timestamp),
      usage: { input, cacheRead, cacheWrite },
    };
  }
  return undefined;
}
