import type { CompletedTask, UsageSource } from "./types.ts";
import { TaskUsageLedger, type UsageRecordIdentity } from "./usage.ts";

/**
 * Two cooperating state machines:
 *
 *   TaskTracker     IDLE <-> TRACKING   follows the agent; one task per user request
 *   GratuityFlow    IDLE -> AWAITING_GRATUITY -> GRATUITY_APPROVED -> REVIEWING -> RECEIPT -> IDLE
 *                         \-> (declined) IDLE        REVIEWING -> (failed | cancelled) IDLE
 *
 * They are separate because the harness can start new work (an RPC client, another
 * extension) while a tip prompt or review is open; tracking must keep counting that work
 * without disturbing the gratuity in progress.
 */

export type FlowState = "IDLE" | "AWAITING_GRATUITY" | "GRATUITY_APPROVED" | "REVIEWING" | "RECEIPT";

const FLOW_TRANSITIONS: Record<FlowState, readonly FlowState[]> = {
  IDLE: ["AWAITING_GRATUITY"],
  // -> IDLE is "declined"
  AWAITING_GRATUITY: ["GRATUITY_APPROVED", "IDLE"],
  // -> IDLE when the approved gratuity cannot run (e.g. budget too small); no inference happened.
  GRATUITY_APPROVED: ["REVIEWING", "IDLE"],
  // -> IDLE is "failed" or "cancelled"
  REVIEWING: ["RECEIPT", "IDLE"],
  RECEIPT: ["IDLE"],
};

export class InvalidTransitionError extends Error {
  constructor(from: FlowState, to: FlowState) {
    super(`Invalid gratuity flow transition ${from} -> ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export class GratuityFlow {
  private current: FlowState = "IDLE";
  private readonly listeners: Array<(from: FlowState, to: FlowState) => void> = [];

  get state(): FlowState {
    return this.current;
  }

  get busy(): boolean {
    return this.current !== "IDLE";
  }

  canTransition(to: FlowState): boolean {
    return FLOW_TRANSITIONS[this.current].includes(to);
  }

  transition(to: FlowState): void {
    if (!this.canTransition(to)) throw new InvalidTransitionError(this.current, to);
    const from = this.current;
    this.current = to;
    for (const listener of this.listeners) listener(from, to);
  }

  /** Force back to IDLE (session shutdown). Bypasses the table on purpose. */
  reset(): void {
    this.current = "IDLE";
  }

  onTransition(listener: (from: FlowState, to: FlowState) => void): void {
    this.listeners.push(listener);
  }
}

interface ActiveTask {
  ledger: TaskUsageLedger;
  userOriginated: boolean;
  failed: boolean;
  startedAt: number;
  startMarker?: string;
}

/**
 * Groups every model response between a user request and the moment the harness settles
 * into a single task. Retries, tool calls, compaction, and queued follow-ups all land in
 * the task that is already active.
 */
export class TaskTracker {
  private active: ActiveTask | undefined;
  private pendingUserOrigin = false;
  private sequence = 0;

  get tracking(): boolean {
    return this.active !== undefined;
  }

  /** A prompt arrived. Only idle, person-originated input marks the next run as user-originated. */
  noteInput(origin: "user" | "extension", agentIdle: boolean): void {
    if (agentIdle && origin === "user") this.pendingUserOrigin = true;
  }

  /** A run is starting. Returns true when this begins a new task. */
  runStarting(startMarker?: string): boolean {
    if (this.active) return false;
    this.active = {
      ledger: new TaskUsageLedger(),
      userOriginated: this.pendingUserOrigin,
      failed: false,
      startedAt: Date.now(),
    };
    if (startMarker !== undefined) this.active.startMarker = startMarker;
    this.pendingUserOrigin = false;
    return true;
  }

  get startMarker(): string | undefined {
    return this.active?.startMarker;
  }

  /** Record a finalized usage record. Ignored when no task is active. */
  recordUsage(
    raw: unknown,
    meta: { identity: UsageRecordIdentity; source: UsageSource; provider?: string; model?: string },
  ): boolean {
    if (!this.active) return false;
    return this.active.ledger.record(raw, meta);
  }

  /**
   * Record whether the latest finalized response failed. The last response wins, so an
   * error that Pi retries successfully does not mark the task as failed.
   */
  noteResponseOutcome(failed: boolean): void {
    if (this.active) this.active.failed = failed;
  }

  /**
   * The harness settled. Returns the completed task, or undefined when no task was active
   * (duplicate or recursive settle notifications).
   */
  settle(info: { aborted: boolean; sessionId: string; taskId?: string }): CompletedTask | undefined {
    const task = this.active;
    if (!task) return undefined;
    this.active = undefined;
    this.sequence += 1;
    return {
      taskId: info.taskId ?? `${info.sessionId}:task-${task.startedAt}-${this.sequence}`,
      sessionId: info.sessionId,
      usage: task.ledger.snapshot(),
      userOriginated: task.userOriginated,
      failed: task.failed || info.aborted,
      completedAt: Date.now(),
    };
  }

  reset(): void {
    this.active = undefined;
    this.pendingUserOrigin = false;
  }
}

export type TaskGratuityStatus = "eligible" | "declined" | "spent";

/**
 * Remembers completed tasks and their gratuity status. Enforces:
 *  - at most one automatic prompt per task
 *  - at most one paid review per task (claimed atomically before any inference)
 */
export class TaskRegistry {
  private readonly tasks = new Map<
    string,
    { task: CompletedTask; status: TaskGratuityStatus; autoPrompted: boolean }
  >();
  private readonly spentIds = new Set<string>();
  private latestId: string | undefined;

  constructor(private readonly capacity = 50) {}

  remember(task: CompletedTask): void {
    if (!this.tasks.has(task.taskId)) {
      this.tasks.set(task.taskId, { task, status: "eligible", autoPrompted: false });
    }
    this.latestId = task.taskId;
    while (this.tasks.size > this.capacity) {
      const oldest = this.tasks.keys().next().value;
      if (oldest === undefined) break;
      this.tasks.delete(oldest);
    }
  }

  /** Mark a task as already tipped (e.g. restored from persisted session receipts). */
  markSpentById(taskId: string): void {
    const entry = this.tasks.get(taskId);
    if (entry) entry.status = "spent";
    else this.spentIds.add(taskId);
  }

  latest(): CompletedTask | undefined {
    return this.latestId ? this.tasks.get(this.latestId)?.task : undefined;
  }

  status(taskId: string): TaskGratuityStatus | undefined {
    if (this.spentIds.has(taskId)) return "spent";
    return this.tasks.get(taskId)?.status;
  }

  /** Claim the single automatic prompt for a task. */
  claimAutoPrompt(taskId: string): boolean {
    const entry = this.tasks.get(taskId);
    if (!entry || entry.autoPrompted || this.status(taskId) === "spent") return false;
    entry.autoPrompted = true;
    return true;
  }

  markDeclined(taskId: string): void {
    const entry = this.tasks.get(taskId);
    if (entry && entry.status === "eligible") entry.status = "declined";
  }

  /** Atomically claim the right to spend on a task. False when it was already spent. */
  claimSpend(taskId: string): boolean {
    if (this.status(taskId) === "spent") return false;
    const entry = this.tasks.get(taskId);
    if (!entry) return false;
    entry.status = "spent";
    return true;
  }

  /** Undo a spend claim when no inference was issued (e.g. the budget was too small). */
  releaseSpend(taskId: string): void {
    const entry = this.tasks.get(taskId);
    if (entry && entry.status === "spent") entry.status = "eligible";
  }

  clear(): void {
    this.tasks.clear();
    this.spentIds.clear();
    this.latestId = undefined;
  }
}
