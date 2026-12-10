import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { PiRuntime } from "./adapter.ts";
import { firstUserEntryId } from "./transcript.ts";

/**
 * Pi lifecycle wiring (verified against @earendil-works/pi-coding-agent 1.8.0):
 *
 *   input               a prompt arrived; source tells person from extension
 *   before_agent_start  a run is starting; the user message is not yet appended, so the
 *                       current leaf marks where the task's transcript begins
 *   message_end         finalized messages; assistant (and tool-result) usage is counted here
 *   session_compact     compaction during a task contributes its summarization usage
 *   agent_end           NOT final: Pi may retry, compact-and-retry, or run queued messages
 *   agent_settled       final; Pi will not continue on its own. One task ends here.
 *
 * agent_settled handlers are awaited before Pi resolves its idle state, so the tip
 * prompt is scheduled after the handler returns instead of blocking inside it.
 */

function usageKey(message: Record<string, unknown>): string | undefined {
  const parts = [
    message.role,
    message.timestamp,
    message.responseId,
    message.provider,
    message.model,
    message.toolCallId,
  ];
  return parts.some((p) => p !== undefined) ? parts.map((p) => String(p ?? "")).join("|") : undefined;
}

export function registerLifecycle(pi: ExtensionAPI, runtime: PiRuntime): void {
  pi.on("session_start", async (_event, ctx) => {
    runtime.onSessionStart(ctx);
    await runtime.loadConfig();
    if (runtime.configWarnings.length > 0 && ctx.hasUI) {
      ctx.ui.notify(`AgentGratuity configuration: ${runtime.configWarnings.join(" ")}`, "warning");
    }
  });

  pi.on("session_shutdown", async () => {
    runtime.onSessionShutdown();
  });

  pi.on("input", async (event) => {
    runtime.tracker.noteInput(
      event.source === "extension" ? "extension" : "user",
      event.streamingBehavior === undefined,
    );
    return { action: "continue" };
  });

  pi.on("before_agent_start", async (_event, ctx) => {
    runtime.lastCtx = ctx;
    // A new task is starting, so the hint would point at the wrong one.
    runtime.clearNudge(ctx);
    runtime.tracker.runStarting(ctx.sessionManager.getLeafId() ?? undefined);
    runtime.perks.onRunStarting(ctx);
  });

  // Perks (see perks.ts): memory retention overrides Pi's cache-warming decision.
  pi.on("cache_warming_decision", async (event) => runtime.perks.onCacheWarmingDecision(event));

  pi.on("thinking_level_select", async (event) => {
    runtime.perks.onThinkingLevelSelect(event.level);
  });

  pi.on("message_end", async (event) => {
    const message = event.message as AgentMessage & Record<string, unknown>;
    if (message.role === "assistant") {
      const usage = message.usage as { cacheRead?: number; cacheWrite?: number } | undefined;
      runtime.perks.onAssistantMessage(
        usage ? { cacheRead: usage.cacheRead ?? 0, cacheWrite: usage.cacheWrite ?? 0 } : undefined,
      );
      runtime.tracker.recordUsage(message.usage, {
        identity: { object: message, key: usageKey(message) },
        source: "assistant",
        provider: typeof message.provider === "string" ? message.provider : undefined,
        model: typeof message.model === "string" ? message.model : undefined,
      });
      runtime.tracker.noteResponseOutcome(message.stopReason === "error");
    } else if (message.role === "toolResult" && message.usage) {
      // Usage of model calls made inside tools (codemode, subagents), merged by Pi.
      runtime.tracker.recordUsage(message.usage, {
        identity: { object: message, key: usageKey(message) },
        source: "nested-tool",
      });
    }
  });

  pi.on("session_compact", async (event) => {
    const entry = event.compactionEntry;
    if (entry.usage) {
      runtime.tracker.recordUsage(entry.usage, {
        identity: { object: entry, key: `compaction|${entry.id}` },
        source: "compaction",
      });
    }
  });

  pi.on("agent_settled", async (event, ctx) => {
    runtime.lastCtx = ctx;
    runtime.perks.onSettled(ctx);
    const marker = runtime.tracker.startMarker;
    let entryId: string | undefined;
    try {
      entryId = firstUserEntryId(ctx.sessionManager.getBranch(), marker);
    } catch {
      entryId = undefined;
    }
    const sessionId = runtime.sessionId;
    const taskId = entryId ? `${sessionId}:${entryId}` : undefined;
    const task = runtime.tracker.settle({ aborted: event.aborted, sessionId, ...(taskId ? { taskId } : {}) });
    if (!task) return;
    runtime.rememberTask(task, marker);

    if (!runtime.controller.autoPromptEligible(task).ok) return;
    if (!runtime.interactiveEnvironment(ctx).ok) return;
    if (!runtime.registry.claimAutoPrompt(task.taskId)) return;

    const generation = runtime.generation;
    // Defer: never block Pi's settle dispatch on user input.
    setTimeout(() => {
      if (generation !== runtime.generation) return;
      if (!isIdle(ctx)) return;
      void runtime.offer(ctx, task, "auto");
    }, 0);
  });
}

function isIdle(ctx: ExtensionContext): boolean {
  try {
    return ctx.isIdle() && !ctx.hasPendingMessages();
  } catch {
    return false;
  }
}
