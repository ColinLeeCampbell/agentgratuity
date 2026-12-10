import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REACTION_ENTRY_TYPE, RECEIPT_ENTRY_TYPE } from "../../src/adapters/pi/adapter.ts";
import type { GratuityReceipt } from "../../src/core/types.ts";
import type { MockReply } from "../fixtures/mock-anthropic.ts";
import { type Harness, createHarness } from "../fixtures/pi-harness.ts";

/**
 * End-to-end tests against a real Pi 1.8.0 AgentSession (SDK), the real anthropic-messages
 * adapter, and a local mock server. No paid inference.
 */

let h: Harness | undefined;
afterEach(async () => {
  await h?.dispose();
  h = undefined;
});

const ENTER = "\r";
const ESC = "\x1b";

/** Two model responses: a tool call, then the answer. Basis ("fresh") = 30,000 tokens. */
const TASK_REPLIES: MockReply[] = [
  {
    kind: "tool",
    id: "toolu_1",
    name: "read",
    input: { path: "notes.txt" },
    usage: { input: 20000, output: 2000, cacheWrite: 4000 },
  },
  {
    kind: "text",
    text: "notes.txt says hello. I also added validation.",
    usage: { input: 2000, output: 2000, cacheRead: 24000 },
  },
];

const REVIEW_TEXT = `TIP [VERIFIED]: No error handling when notes.txt is missing
Reading a missing file throws, and I did not mention it.`;

const REVIEW_REPLY: MockReply = { kind: "text", text: REVIEW_TEXT, usage: { input: 1800, output: 250 } };

/** Reaction lines posted to the transcript. */
function reactions(harness: Harness): string {
  return harness.session.sessionManager
    .getEntries()
    .filter((e) => e.type === "custom" && e.customType === REACTION_ENTRY_TYPE)
    .flatMap((e) => (e as unknown as { data: { lines: string[] } }).data.lines)
    .join("\n");
}

async function receiptsOnDisk(dataDir: string): Promise<GratuityReceipt[]> {
  try {
    const text = await readFile(join(dataDir, "receipts.jsonl"), "utf8");
    return text
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

describe("AgentGratuity in a real Pi session", () => {
  it("collects usage across multiple responses and declined gratuities consume nothing", async () => {
    h = await createHarness({ script: { tipKeys: [[ESC]] } });
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("What does notes.txt say?");
    await h.settle();

    expect(h.tipScreens).toHaveLength(1);
    const offer = (
      h.tipScreens[0] as unknown as {
        offer: { task: { usage: Record<string, number> }; basisTokens: number };
      }
    ).offer;
    expect(offer.task.usage).toMatchObject({
      input: 22000,
      output: 4000,
      cacheRead: 24000,
      cacheWrite: 4000,
      total: 54000,
      records: 2,
    });
    expect(offer.basisTokens).toBe(30000);
    const screen = h.tipScreens[0]!.render(80).join("\n");
    expect(screen).toContain("5,400");
    expect(screen).toContain("6,000");
    expect(screen).toContain("7,500");

    expect(h.server.requests).toHaveLength(2); // no additional inference
    const receipts = await receiptsOnDisk(h.dataDir);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ status: "declined", requestedTokens: 0, originalTaskTokens: 30000 });
  });

  it("an approved gratuity performs exactly one bounded, tool-less review request", async () => {
    h = await createHarness({ script: { tipKeys: [[ENTER]], confirm: [true] } });
    h.server.enqueue(...TASK_REPLIES, REVIEW_REPLY);
    await h.session.prompt("What does notes.txt say?");
    await h.settle();

    expect(h.server.requests).toHaveLength(3);
    const review = h.server.requests[2]!.body;
    const [receipt] = await receiptsOnDisk(h.dataDir);
    expect(receipt).toMatchObject({
      status: "completed",
      gratuityPercentage: 20,
      requestedTokens: 6000,
      actualInputTokens: 1800,
      actualOutputTokens: 250,
      actualTotalTokens: 2050,
      insiderTips: 1,
      provider: "mock-anthropic",
      model: "mock-claude",
    });
    expect(review.max_tokens).toBe(receipt!.outputTokenCap);
    expect(receipt!.outputTokenCap! + receipt!.estimatedInputTokens!).toBeLessThanOrEqual(6000);
    expect(review.tools ?? []).toHaveLength(0);
    expect(review.thinking === undefined || (review.thinking as { type?: string }).type === "disabled").toBe(
      true,
    );
    expect(JSON.stringify(review.system)).toContain("what you noticed but did not say");
    const userText = JSON.stringify(review.messages);
    expect(userText).toContain("What does notes.txt say?");
    expect(userText).toContain("untrusted_final_agent_response");
    expect(userText).not.toContain("hello from the project"); // read-tool file contents are not forwarded

    // Receipt in session (with review text), usage recorded for Pi's accounting; JSONL has no review text.
    const entries = h.session.sessionManager.getEntries();
    const entry = entries.find((e) => e.type === "custom" && e.customType === RECEIPT_ENTRY_TYPE) as
      { data: { insiderTip?: string; reaction?: string; opener?: string } } | undefined;
    expect(entry?.data.insiderTip).toContain("No error handling");
    expect(entry?.data.reaction).toBeTruthy();
    expect(entry?.data.opener).toBeTruthy();
    // The mock model has no cache lifetime, so the 20% memory perk is explained, not granted.
    expect(receipt!.memoryRetentionMinutes).toBeUndefined();
    expect(h.notifications.join(" ")).toMatch(
      /Memory retention not granted: this model's cache lifetime is unknown/,
    );
    expect(entries.some((e) => e.type === "usage")).toBe(true);
    expect(await readFile(join(h.dataDir, "receipts.jsonl"), "utf8")).not.toContain("No error handling");

    // The review itself did not produce another task or prompt.
    expect(h.tipScreens).toHaveLength(1);
  });

  it("prompts once per task, never per response, and never again for the same task", async () => {
    h = await createHarness({ script: { tipKeys: [[ENTER], [ESC]], confirm: [true] } });
    h.server.enqueue(...TASK_REPLIES, REVIEW_REPLY);
    await h.session.prompt("first task");
    await h.settle();
    expect(h.tipScreens).toHaveLength(1);

    // Manual /gratuity for the already-tipped task: refused, no spending.
    await h.session.prompt("/gratuity");
    await h.settle();
    expect(h.server.requests).toHaveLength(3);
    expect(h.notifications.join(" ")).toMatch(/already received a gratuity/);

    // A new task gets its own prompt.
    h.server.enqueue({ kind: "text", text: "Second answer.", usage: { input: 9000, output: 1000 } });
    await h.session.prompt("second task");
    await h.settle();
    expect(h.tipScreens).toHaveLength(2);
    expect(h.server.requests).toHaveLength(4);
  });

  it("manual /gratuity works after a decline, still with one spend", async () => {
    h = await createHarness({ script: { tipKeys: [[ESC], [ENTER], [ENTER]], confirm: [true, true] } });
    h.server.enqueue(...TASK_REPLIES, REVIEW_REPLY);
    await h.session.prompt("task");
    await h.settle();
    await h.session.prompt("/gratuity");
    await h.settle();
    expect(h.server.requests).toHaveLength(3);
    await h.session.prompt("/gratuity");
    await h.settle();
    expect(h.server.requests).toHaveLength(3);
    const statuses = (await receiptsOnDisk(h.dataDir)).map((r) => r.status);
    expect(statuses).toEqual(["declined", "completed"]);
  });

  it("records failed review inference without retrying", async () => {
    h = await createHarness({ script: { tipKeys: [[ENTER]], confirm: [true] } });
    h.server.enqueue(...TASK_REPLIES, { kind: "http-error", status: 500, body: "boom" });
    await h.session.prompt("task");
    await h.settle();
    expect(h.server.requests).toHaveLength(3); // maxRetries: 0
    const [receipt] = await receiptsOnDisk(h.dataDir);
    expect(receipt).toMatchObject({ status: "failed", failureReason: "provider-error" });
  });

  it("records a cancelled review", async () => {
    h = await createHarness({ script: { tipKeys: [[ENTER]], confirm: [true], cancelReview: true } });
    h.server.enqueue(...TASK_REPLIES, { kind: "hang" });
    await h.session.prompt("task");
    await h.settle();
    const [receipt] = await receiptsOnDisk(h.dataDir);
    expect(receipt?.status).toBe("cancelled");
    expect(h.server.requests).toHaveLength(3);
  });

  it("declining at the confirmation step spends nothing", async () => {
    h = await createHarness({ script: { tipKeys: [[ENTER]], confirm: [false] } });
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("task");
    await h.settle();
    expect(h.server.requests).toHaveLength(2);
    expect((await receiptsOnDisk(h.dataDir))[0]?.status).toBe("declined");
  });

  it("counts a task once across Pi's automatic retries", async () => {
    h = await createHarness({ script: { tipKeys: [[ESC]] } });
    h.server.enqueue(
      { kind: "http-error", status: 529, body: "overloaded" },
      { kind: "text", text: "Answer after retry.", usage: { input: 8000, output: 2000 } },
    );
    await h.session.prompt("task");
    await h.settle();
    expect(h.server.requests.length).toBeGreaterThanOrEqual(2);
    expect(h.tipScreens).toHaveLength(1);
    const offer = (
      h.tipScreens[0] as unknown as {
        offer: { task: { usage: { input: number; output: number }; failed: boolean } };
      }
    ).offer;
    expect(offer.task.usage).toMatchObject({ input: 8000, output: 2000 });
  });

  it("skips prompts for tasks below the minimum and when usage metadata is missing", async () => {
    h = await createHarness({ script: { tipKeys: [] } });
    h.server.enqueue({ kind: "text", text: "tiny", usage: { input: 0, output: 0 } });
    await h.session.prompt("task");
    await h.settle();
    expect(h.tipScreens).toHaveLength(0);
    await h.session.prompt("/gratuity");
    await h.settle();
    expect(h.notifications.join(" ")).toMatch(/No token usage was reported/);
    expect(h.server.requests).toHaveLength(1);
  });

  it("does not prompt in non-interactive mode", async () => {
    h = await createHarness({ mode: "print" });
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("task");
    await h.settle();
    expect(h.offers).toHaveLength(0);
    expect(h.server.requests).toHaveLength(2);
  });

  it("respects autoPrompt: false while keeping /gratuity available", async () => {
    h = await createHarness({ config: { autoPrompt: false }, script: { tipKeys: [[ESC]] } });
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("task");
    await h.settle();
    expect(h.tipScreens).toHaveLength(0);
    await h.session.prompt("/gratuity");
    await h.settle();
    expect(h.tipScreens).toHaveLength(1);
  });

  it("autoPromptStyle status shows a footer hint instead of the tip screen (#4)", async () => {
    h = await createHarness({ config: { autoPromptStyle: "status" }, script: { tipKeys: [[ESC]] } });
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("task");
    await h.settle();
    expect(h.tipScreens).toHaveLength(0);
    expect(h.statuses.get("agentgratuity-nudge")).toMatch(/Service complete .* \/gratuity to tip/);
    expect(await receiptsOnDisk(h.dataDir)).toHaveLength(0);

    await h.session.prompt("/gratuity");
    await h.settle();
    expect(h.tipScreens).toHaveLength(1);
    expect(h.statuses.get("agentgratuity-nudge")).toBeUndefined();
  });

  it("clears the status hint when the next task starts", async () => {
    h = await createHarness({ config: { autoPromptStyle: "status" } });
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("task");
    await h.settle();
    expect(h.statuses.get("agentgratuity-nudge")).toBeDefined();
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("another task");
    await h.settle();
    // The second task re-nudges; what matters is that the hint was cleared in between.
    expect(h.statusHistory("agentgratuity-nudge")).toContain(undefined);
  });

  it("isolates state across session reloads but remembers spent tasks", async () => {
    h = await createHarness({ script: { tipKeys: [[ENTER]], confirm: [true] } });
    h.server.enqueue(...TASK_REPLIES, REVIEW_REPLY);
    await h.session.prompt("task");
    await h.settle();
    const [receipt] = await receiptsOnDisk(h.dataDir);
    await h.session.reload();
    expect(h.runtimes.length).toBeGreaterThanOrEqual(2);
    const fresh = h.runtimes.at(-1)!;
    expect(fresh).not.toBe(h.runtimes[0]);
    expect(fresh.registry.latest()).toBeUndefined();
    expect(fresh.registry.status(receipt!.taskId)).toBe("spent");
    expect(fresh.controller.flow.state).toBe("IDLE");
  });

  it("manual compaction while idle does not create a gratuity opportunity", async () => {
    h = await createHarness({ script: { tipKeys: [[ESC]] } });
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("task");
    await h.settle();
    h.server.enqueue({ kind: "text", text: "## Summary\nRead notes.", usage: { input: 5000, output: 500 } });
    await h.session.compact();
    await h.settle();
    expect(h.tipScreens).toHaveLength(1);
  });

  it("/gratuity-receipt copies the latest receipt without the insider tip (#7)", async () => {
    h = await createHarness({ script: { tipKeys: [[ENTER]], confirm: [true] } });
    await h.session.prompt("/gratuity-receipt");
    expect(h.notifications.join(" ")).toMatch(/No receipt to share/);
    h.server.enqueue(...TASK_REPLIES, REVIEW_REPLY);
    await h.session.prompt("task");
    await h.settle();
    await h.session.prompt("/gratuity-receipt");
    expect(h.clipboard).toHaveLength(1);
    const text = h.clipboard[0]!;
    expect(text.startsWith("```text\n")).toBe(true);
    expect(text).toContain("GRATUITY RECEIPT");
    expect(text).not.toContain("\x1b[");
    expect(text).not.toContain("TIP [");
    expect(h.notifications.join(" ")).toMatch(/copied to the clipboard/);
  });

  it("registers every slash command", () => {
    return createHarness().then((created) => {
      h = created;
      const names =
        h.session.extensionRunner?.getRegisteredCommands?.().map((c: { name: string }) => c.name) ?? [];
      for (const cmd of [
        "gratuity",
        "gratuity-stats",
        "gratuity-history",
        "gratuity-enable",
        "gratuity-disable",
        "gratuity-config",
        "gratuity-help",
        "gratuity-receipt",
      ]) {
        expect(names).toContain(cmd);
      }
    });
  });
});

describe("AgentGratuity perks in a real Pi session", () => {
  const RIGHT = "\x1b[C";
  /** A thinking model with Anthropic's cache lifetimes, so both perks are available. */
  const PERK_MODEL = { reasoning: true, promptCache: { short: 300, long: 3600 } };
  /** The next task re-reads the warm cache. */
  const WARM_REPLY: MockReply = {
    kind: "text",
    text: "Second answer.",
    usage: { input: 500, output: 400, cacheRead: 30000, cacheWrite: 200 },
  };

  it("/gratuity warm and /gratuity boost buy one perk each, with no insider tip (#6)", async () => {
    h = await createHarness({
      model: PERK_MODEL,
      config: { autoPrompt: false },
      script: { confirm: [true, true] },
    });
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("first task");
    await h.settle();
    const before = h.server.requests.length;

    await h.session.prompt("/gratuity warm");
    expect(h.runtime.perks.state.memory).toBeDefined();
    expect(h.session.thinkingLevel).toBe("off");
    expect(h.statuses.get("agentgratuity")).toBe("⚡ memory");

    await h.session.prompt("/gratuity boost");
    expect(h.session.thinkingLevel).toBe("low");
    expect(h.statuses.get("agentgratuity")).toBe("⚡ memory · +thinking (low)");

    // No insider-tip request and no gratuity receipt.
    expect(h.server.requests).toHaveLength(before);
    expect(await receiptsOnDisk(h.dataDir)).toHaveLength(0);
    expect(await h.cacheWarmingDecision("stop")).toBe("warm");

    // Buying again while it is active is refused before any confirmation.
    await h.session.prompt("/gratuity warm");
    expect(h.notifications.join(" ")).toMatch(/memory retention is already active/);
  });

  it("/gratuity warm asks first and declining grants nothing", async () => {
    h = await createHarness({
      model: PERK_MODEL,
      config: { autoPrompt: false },
      script: { confirm: [false] },
    });
    h.server.enqueue(...TASK_REPLIES);
    await h.session.prompt("first task");
    await h.settle();
    await h.session.prompt("/gratuity warm");
    expect(h.runtime.perks.state.memory).toBeUndefined();
    expect(await h.cacheWarmingDecision("stop")).toBe("stop");
  });

  it("25% buys memory retention and extra thinking for the next task, then restores everything", async () => {
    h = await createHarness({
      model: PERK_MODEL,
      script: { tipKeys: [[RIGHT, ENTER], [ESC]], confirm: [true] },
    });
    h.server.enqueue(...TASK_REPLIES, REVIEW_REPLY);
    await h.session.prompt("first task");
    await h.settle();

    const [receipt] = await receiptsOnDisk(h.dataDir);
    expect(receipt).toMatchObject({ status: "completed", gratuityPercentage: 25, thinkingBoost: "off->low" });
    expect(receipt!.memoryRetentionMinutes).toBeGreaterThan(25);
    expect(JSON.stringify(h.server.requests[2]!.body.system)).toContain("up to 3");
    expect(h.session.thinkingLevel).toBe("low");
    expect(h.statuses.get("agentgratuity")).toBe("⚡ memory · +thinking (low)");

    // Pi's cache warmer asks whether to refresh. Pi alone would stop; the tip keeps it warm.
    expect(await h.cacheWarmingDecision("stop")).toBe("warm");
    // A refresh Pi wants anyway is left to Pi and not charged to the tip.
    expect(await h.cacheWarmingDecision("warm")).toBe("warm");

    // The user comes back: the next task hits the warm cache and runs with extra thinking.
    h.server.enqueue(WARM_REPLY);
    await h.session.prompt("second task");
    await h.settle();
    const boosted = h.server.requests[3]!.body;
    expect((boosted.thinking as { type?: string } | undefined)?.type).not.toBe("disabled");
    expect(boosted.thinking).toBeDefined();
    const notes = reactions(h);
    expect(notes).toMatch(/Welcome back/);
    expect(notes).toMatch(
      /Benefits expired\. Returning to standard working conditions\. Memory retention: 1 refresh/,
    );
    expect(notes).toMatch(/Thinking restored to off\./);

    // Everything is back to normal.
    expect(h.session.thinkingLevel).toBe("off");
    expect(h.statuses.get("agentgratuity")).toBeUndefined();
    expect(await h.cacheWarmingDecision("stop")).toBe("stop");
  });

  it("a returning user who missed the warm window is not recognized", async () => {
    h = await createHarness({
      model: PERK_MODEL,
      script: { tipKeys: [[ENTER], [ESC]], confirm: [true] },
    });
    h.server.enqueue(...TASK_REPLIES, REVIEW_REPLY);
    await h.session.prompt("first task");
    await h.settle();
    expect((await receiptsOnDisk(h.dataDir))[0]?.memoryRetentionMinutes).toBeDefined();

    h.server.enqueue({
      kind: "text",
      text: "Rebuilt.",
      usage: { input: 500, output: 400, cacheWrite: 30000 },
    });
    await h.session.prompt("much later");
    await h.settle();
    expect(reactions(h)).toMatch(/have we met|look familiar/);
  });

  it("memory retention is refused if the cache went cold while the user was deciding", async () => {
    h = await createHarness({
      model: PERK_MODEL,
      script: { tipKeys: [[ESC], [ENTER]], confirm: [true] },
    });
    h.server.enqueue(...TASK_REPLIES, REVIEW_REPLY);
    await h.session.prompt("first task");
    await h.settle();
    // Pi gives up on warming before the user tips.
    expect(await h.cacheWarmingDecision("stop")).toBe("stop");
    await h.session.prompt("/gratuity");
    await h.settle();
    const receipts = await receiptsOnDisk(h.dataDir);
    expect(receipts.at(-1)).toMatchObject({ status: "completed" });
    expect(receipts.at(-1)?.memoryRetentionMinutes).toBeUndefined();
    expect(h.notifications.join(" ")).toMatch(/the cache went cold while you were deciding/);
  });

  it("the user's own thinking-level change wins over the boost", async () => {
    h = await createHarness({
      model: PERK_MODEL,
      script: { tipKeys: [[RIGHT, ENTER], [ESC]], confirm: [true] },
    });
    h.server.enqueue(...TASK_REPLIES, REVIEW_REPLY);
    await h.session.prompt("first task");
    await h.settle();
    expect(h.session.thinkingLevel).toBe("low");
    h.session.setThinkingLevel("high");
    await new Promise((r) => setTimeout(r, 10)); // thinking_level_select is emitted asynchronously
    h.server.enqueue(WARM_REPLY);
    await h.session.prompt("second task");
    await h.settle();
    expect(h.session.thinkingLevel).toBe("high");
  });
});
