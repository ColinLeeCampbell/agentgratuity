import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { aggregateStats } from "../../src/core/stats.ts";
import type { GratuityReceipt } from "../../src/core/types.ts";
import { ConfigStore, DEFAULT_CONFIG, parseConfigValue, validateConfig } from "../../src/storage/config.ts";
import {
  ReceiptStore,
  parseReceipts,
  sanitizeReceipt,
  serializeReceipt,
} from "../../src/storage/receipts.ts";

const tmp = () => mkdtemp(join(tmpdir(), "agentgratuity-"));

describe("validateConfig", () => {
  it("returns defaults for undefined", () => {
    expect(validateConfig(undefined)).toEqual({ config: DEFAULT_CONFIG, warnings: [] });
  });

  it("keeps valid fields and recovers invalid ones individually", () => {
    const { config, warnings } = validateConfig({
      autoPrompt: false,
      percentages: [25, 10, 10],
      minTaskTokens: "lots",
      requestTimeoutMs: 1,
      gratuityBasis: "all",
      mode: "refine",
      surprise: 1,
    });
    expect(config.autoPrompt).toBe(false);
    expect(config.percentages).toEqual([10, 25]);
    expect(config.gratuityBasis).toBe("all");
    expect(config.minTaskTokens).toBe(DEFAULT_CONFIG.minTaskTokens);
    expect(config.requestTimeoutMs).toBe(DEFAULT_CONFIG.requestTimeoutMs);
    expect(config.mode).toBe("insider-tip");
    expect(warnings).toHaveLength(4);
  });

  it("resets an inverted min/max pair", () => {
    const { config, warnings } = validateConfig({ minGratuityTokens: 5000, maxGratuityTokens: 100 });
    expect([config.minGratuityTokens, config.maxGratuityTokens]).toEqual([256, 16000]);
    expect(warnings).toHaveLength(1);
  });

  it("rejects non-objects and bad percentages", () => {
    expect(validateConfig([1, 2]).warnings).toHaveLength(1);
    expect(validateConfig({ percentages: [0, 200] }).config.percentages).toEqual([18, 20, 25]);
    expect(validateConfig({ percentages: [] }).config.percentages).toEqual([18, 20, 25]);
  });

  it("never treats the default percentage as authorization (it is only a number)", () => {
    expect(validateConfig({ defaultPercentage: 0 }).config.defaultPercentage).toBe(20);
  });
});

describe("perk thresholds", () => {
  it("accepts percentages or false per perk and recovers bad values individually", () => {
    const { config, warnings } = validateConfig({
      perks: { memoryRetention: false, thinkingBoost: 150, extraInsiderTips: 30, bogus: 1 },
      reactions: false,
    });
    expect(config.perks).toEqual({ memoryRetention: false, thinkingBoost: 25, extraInsiderTips: 30 });
    expect(config.reactions).toBe(false);
    expect(warnings.join(" ")).toMatch(/perks.thinkingBoost/);
    expect(warnings.join(" ")).toMatch(/Unknown perk "bogus"/);
    expect(validateConfig({ perks: 3 }).config.perks).toEqual(DEFAULT_CONFIG.perks);
  });

  it("validates insiderTipReasoning", () => {
    expect(validateConfig({}).config.insiderTipReasoning).toBe("off");
    expect(validateConfig({ insiderTipReasoning: "medium" }).config.insiderTipReasoning).toBe("medium");
    const bad = validateConfig({ insiderTipReasoning: "max" });
    expect(bad.config.insiderTipReasoning).toBe("off");
    expect(bad.warnings.join(" ")).toMatch(/insiderTipReasoning/);
  });

  it("validates autoPromptStyle", () => {
    expect(validateConfig({ autoPromptStyle: "status" }).config.autoPromptStyle).toBe("status");
    const bad = validateConfig({ autoPromptStyle: "popup" });
    expect(bad.config.autoPromptStyle).toBe("modal");
    expect(bad.warnings.join(" ")).toMatch(/"autoPromptStyle" must be "modal" or "status"/);
  });

  it("validates largePartyToolCalls", () => {
    expect(validateConfig({ largePartyToolCalls: false }).config.largePartyToolCalls).toBe(false);
    expect(validateConfig({ largePartyToolCalls: 40 }).config.largePartyToolCalls).toBe(40);
    const bad = validateConfig({ largePartyToolCalls: 0 });
    expect(bad.config.largePartyToolCalls).toBe(20);
    expect(bad.warnings.join(" ")).toMatch(/largePartyToolCalls/);
    expect(parseConfigValue("largePartyToolCalls", "off")).toBe(false);
  });

  it("never mutates the defaults", () => {
    validateConfig({ perks: { memoryRetention: false } });
    expect(DEFAULT_CONFIG.perks.memoryRetention).toBe(20);
  });

  it("updates one perk via a dotted key", async () => {
    const dir = await tmp();
    const store = new ConfigStore(join(dir, "config.json"));
    const result = await store.update({
      "perks.memoryRetention": parseConfigValue("perks.memoryRetention", "off"),
    });
    expect(result.config.perks).toEqual({ ...DEFAULT_CONFIG.perks, memoryRetention: false });
    expect(result.warnings).toEqual([]);
  });
});

describe("parseConfigValue", () => {
  it("parses scalars and percentage lists", () => {
    expect(parseConfigValue("autoPrompt", "false")).toBe(false);
    expect(parseConfigValue("maxGratuityTokens", "8000")).toBe(8000);
    expect(parseConfigValue("percentages", "15%, 20 30")).toEqual([15, 20, 30]);
    expect(parseConfigValue("gratuityBasis", "all")).toBe("all");
  });
});

describe("ConfigStore", () => {
  it("handles missing files, invalid JSON, and updates", async () => {
    const dir = await tmp();
    const store = new ConfigStore(join(dir, "nested", "config.json"));
    expect((await store.load()).config).toEqual(DEFAULT_CONFIG);
    const updated = await store.update({ autoPrompt: false, maxGratuityTokens: -1 });
    expect(updated.config.autoPrompt).toBe(false);
    expect(updated.config.maxGratuityTokens).toBe(16000);
    expect((await store.load()).config.autoPrompt).toBe(false);
    await writeFile(store.filePath, "{nope");
    const broken = await store.load();
    expect(broken.config).toEqual(DEFAULT_CONFIG);
    expect(broken.warnings[0]).toMatch(/not valid JSON/);
  });
});

const receipt = (over: Partial<GratuityReceipt> = {}): GratuityReceipt => ({
  id: "r1",
  timestamp: "2026-12-07T00:00:00.000Z",
  sessionId: "s",
  taskId: "s:e1",
  provider: "anthropic",
  model: "m",
  originalTaskTokens: 30000,
  gratuityBasis: "fresh",
  gratuityPercentage: 20,
  requestedTokens: 6000,
  actualTotalTokens: 5412,
  insiderTips: 1,
  memoryRetentionMinutes: 32,
  thinkingBoost: "low->medium",
  status: "completed",
  ...over,
});

describe("receipts", () => {
  it("serializes only allowlisted fields", () => {
    const dirty = {
      ...receipt(),
      review: "SECRET CODE",
      apiKey: "sk-123",
      headers: { authorization: "x" },
      prompt: "p",
    };
    const line = serializeReceipt(dirty as GratuityReceipt);
    expect(line).not.toMatch(/SECRET|sk-123|authorization|prompt/);
    expect(JSON.parse(line)).toEqual(receipt());
  });

  it("drops malformed thinking boost values", () => {
    expect(sanitizeReceipt(receipt({ thinkingBoost: "rm -rf /" }))?.thinkingBoost).toBeUndefined();
  });

  it("refuses incomplete receipts", () => {
    expect(sanitizeReceipt({ id: "x" })).toBeUndefined();
    expect(sanitizeReceipt({ ...receipt(), status: "pending" })).toBeUndefined();
    expect(() => serializeReceipt({} as GratuityReceipt)).toThrow();
  });

  it("skips corrupt lines", () => {
    const text = `${serializeReceipt(receipt())}\nnot json\n{"id":1}\n\n${serializeReceipt(receipt({ id: "r2" }))}\n`;
    const parsed = parseReceipts(text);
    expect(parsed.receipts.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(parsed.skipped).toBe(2);
  });

  it("appends and reads JSONL", async () => {
    const dir = await tmp();
    const store = new ReceiptStore(join(dir, "receipts.jsonl"));
    expect(await store.recent(5)).toEqual([]);
    await store.append(receipt({ id: "a" }));
    await store.append(receipt({ id: "b" }));
    expect((await store.recent(1)).map((r) => r.id)).toEqual(["b"]);
    expect((await readFile(store.filePath, "utf8")).trim().split("\n")).toHaveLength(2);
  });
});

describe("aggregateStats", () => {
  it("aggregates only recorded values", () => {
    const stats = aggregateStats([
      receipt({ gratuityPercentage: 18, actualTotalTokens: 5000, insiderTips: 2, actualCostUsd: 0.02 }),
      receipt({
        gratuityPercentage: 20,
        actualTotalTokens: undefined,
        insiderTips: undefined,
        memoryRetentionMinutes: undefined,
        thinkingBoost: undefined,
        status: "failed",
      }),
      receipt({ gratuityPercentage: undefined, requestedTokens: 0, status: "declined" }),
      receipt({
        gratuityPercentage: undefined,
        requestedTokens: 4000,
        actualTotalTokens: 3000,
        insiderTips: undefined,
        memoryRetentionMinutes: undefined,
        thinkingBoost: undefined,
        status: "cancelled",
      }),
    ]);
    expect(stats).toMatchObject({
      opportunities: 4,
      accepted: 3,
      declined: 1,
      delivered: 1,
      failed: 1,
      cancelled: 1,
      averagePercentage: 19,
      totalTokensTipped: 16000,
      totalTokensUsed: 8000,
      receiptsMissingUsage: 1,
      insiderTipsReceived: 2,
      memoryRetentionsGranted: 1,
      thinkingBoostsGranted: 1,
      totalActualCostUsd: 0.02,
    });
  });

  it("handles no receipts", () => {
    expect(aggregateStats([]).averagePercentage).toBeUndefined();
  });
});
