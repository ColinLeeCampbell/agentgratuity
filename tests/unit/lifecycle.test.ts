import { describe, expect, it } from "vitest";
import { GratuityFlow, InvalidTransitionError, TaskRegistry, TaskTracker } from "../../src/core/lifecycle.ts";
import type { CompletedTask } from "../../src/core/types.ts";
import { emptyTaskUsage } from "../../src/core/usage.ts";

const u = (input: number, output: number) => ({
  input,
  output,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: input + output,
});

describe("GratuityFlow", () => {
  it("follows the happy path", () => {
    const flow = new GratuityFlow();
    const seen: string[] = [];
    flow.onTransition((from, to) => seen.push(`${from}->${to}`));
    for (const s of ["AWAITING_GRATUITY", "GRATUITY_APPROVED", "REVIEWING", "RECEIPT", "IDLE"] as const)
      flow.transition(s);
    expect(seen).toHaveLength(5);
    expect(flow.busy).toBe(false);
  });

  it("supports decline, failure, and cancellation back to IDLE", () => {
    const flow = new GratuityFlow();
    flow.transition("AWAITING_GRATUITY");
    flow.transition("IDLE");
    flow.transition("AWAITING_GRATUITY");
    flow.transition("GRATUITY_APPROVED");
    flow.transition("REVIEWING");
    flow.transition("IDLE");
    expect(flow.state).toBe("IDLE");
  });

  it.each([
    ["IDLE", "REVIEWING"],
    ["IDLE", "GRATUITY_APPROVED"],
    ["IDLE", "RECEIPT"],
  ] as const)("rejects %s -> %s", (from, to) => {
    const flow = new GratuityFlow();
    expect(flow.state).toBe(from);
    expect(() => flow.transition(to)).toThrow(InvalidTransitionError);
  });

  it("cannot re-enter AWAITING while busy (no recursive prompts)", () => {
    const flow = new GratuityFlow();
    flow.transition("AWAITING_GRATUITY");
    expect(flow.canTransition("AWAITING_GRATUITY")).toBe(false);
    flow.transition("GRATUITY_APPROVED");
    flow.transition("REVIEWING");
    expect(flow.canTransition("AWAITING_GRATUITY")).toBe(false);
  });
});

describe("TaskTracker", () => {
  it("groups multiple responses, retries and follow-ups into one task", () => {
    const t = new TaskTracker();
    t.noteInput("user", true);
    expect(t.runStarting("leaf-0")).toBe(true);
    t.recordUsage(u(100, 10), { identity: { key: "r1" }, source: "assistant" });
    t.recordUsage(u(0, 0), { identity: { key: "r2-error" }, source: "assistant" }); // retried error
    expect(t.runStarting("leaf-x")).toBe(false); // retry / queued follow-up run
    t.noteInput("user", false); // steering while busy does not start a new task
    t.recordUsage(u(200, 20), { identity: { key: "r3" }, source: "assistant" });
    t.recordUsage(u(200, 20), { identity: { key: "r3" }, source: "assistant" }); // duplicate delivery
    t.recordUsage(u(50, 5), { identity: { key: "c1" }, source: "compaction" });
    const task = t.settle({ aborted: false, sessionId: "s" });
    expect(task?.usage.total).toBe(385);
    expect(task?.usage.records).toBe(4);
    expect(task?.userOriginated).toBe(true);
    expect(t.startMarker).toBeUndefined();
  });

  it("returns nothing for a settle with no active task (recursive/duplicate settle)", () => {
    const t = new TaskTracker();
    expect(t.settle({ aborted: false, sessionId: "s" })).toBeUndefined();
    t.runStarting();
    expect(t.settle({ aborted: false, sessionId: "s" })).toBeDefined();
    expect(t.settle({ aborted: false, sessionId: "s" })).toBeUndefined();
  });

  it("marks extension-originated tasks", () => {
    const t = new TaskTracker();
    t.noteInput("extension", true);
    t.runStarting();
    expect(t.settle({ aborted: false, sessionId: "s" })?.userOriginated).toBe(false);
  });

  it("marks aborted and errored tasks as failed", () => {
    const t = new TaskTracker();
    t.runStarting();
    expect(t.settle({ aborted: true, sessionId: "s" })?.failed).toBe(true);
    t.runStarting();
    t.noteResponseOutcome(true);
    expect(t.settle({ aborted: false, sessionId: "s" })?.failed).toBe(true);
  });

  it("a successfully retried error does not fail the task", () => {
    const t = new TaskTracker();
    t.runStarting();
    t.noteResponseOutcome(true);
    t.noteResponseOutcome(false);
    expect(t.settle({ aborted: false, sessionId: "s" })?.failed).toBe(false);
  });

  it("ignores usage outside a task and resets cleanly", () => {
    const t = new TaskTracker();
    expect(t.recordUsage(u(1, 1), { identity: { key: "x" }, source: "compaction" })).toBe(false);
    t.noteInput("user", true);
    t.runStarting();
    t.reset();
    expect(t.tracking).toBe(false);
    t.runStarting();
    expect(t.settle({ aborted: false, sessionId: "s" })?.userOriginated).toBe(false);
  });

  it("uses a provided task id", () => {
    const t = new TaskTracker();
    t.runStarting();
    expect(t.settle({ aborted: false, sessionId: "s", taskId: "s:entry-1" })?.taskId).toBe("s:entry-1");
  });
});

describe("TaskRegistry", () => {
  const task = (taskId: string): CompletedTask => ({
    taskId,
    sessionId: "s",
    usage: emptyTaskUsage(),
    userOriginated: true,
    failed: false,
    completedAt: 0,
  });

  it("allows one automatic prompt per task", () => {
    const r = new TaskRegistry();
    r.remember(task("a"));
    expect(r.claimAutoPrompt("a")).toBe(true);
    expect(r.claimAutoPrompt("a")).toBe(false);
    expect(r.claimAutoPrompt("missing")).toBe(false);
  });

  it("allows one spend per task, even after decline", () => {
    const r = new TaskRegistry();
    r.remember(task("a"));
    r.markDeclined("a");
    expect(r.claimSpend("a")).toBe(true);
    expect(r.claimSpend("a")).toBe(false);
    r.remember(task("a")); // re-remembering does not reset status
    expect(r.claimSpend("a")).toBe(false);
  });

  it("can release a spend claim when nothing was spent", () => {
    const r = new TaskRegistry();
    r.remember(task("a"));
    r.claimSpend("a");
    r.releaseSpend("a");
    expect(r.claimSpend("a")).toBe(true);
  });

  it("honours persisted spends restored before the task is seen", () => {
    const r = new TaskRegistry();
    r.markSpentById("a");
    r.remember(task("a"));
    expect(r.status("a")).toBe("spent");
    expect(r.claimSpend("a")).toBe(false);
    expect(r.claimAutoPrompt("a")).toBe(false);
  });

  it("is bounded and tracks the latest task", () => {
    const r = new TaskRegistry(3);
    for (const id of ["a", "b", "c", "d"]) r.remember(task(id));
    expect(r.status("a")).toBeUndefined();
    expect(r.latest()?.taskId).toBe("d");
  });
});
