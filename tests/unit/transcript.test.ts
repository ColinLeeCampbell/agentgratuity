import { describe, expect, it } from "vitest";
import { firstUserEntryId, transcriptFromEntries } from "../../src/adapters/pi/transcript.ts";

const entries = [
  { type: "message", id: "e0", message: { role: "user", content: "old task" } },
  {
    type: "message",
    id: "e1",
    message: { role: "assistant", content: [{ type: "text", text: "old answer" }] },
  },
  { type: "model_change", id: "e2" },
  { type: "message", id: "e3", message: { role: "user", content: [{ type: "text", text: "Fix the bug" }] } },
  {
    type: "message",
    id: "e4",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "hmm" },
        {
          type: "toolCall",
          id: "t1",
          name: "edit",
          arguments: { path: "a.ts", edits: [{ oldText: "x = 1", newText: "x = 2" }] },
        },
        { type: "toolCall", id: "t2", name: "bash", arguments: { command: "npm test" } },
        { type: "toolCall", id: "t3", name: "read", arguments: { path: "b.ts" } },
        { type: "toolCall", id: "t4", name: "write", arguments: { path: "c.ts", content: "export {}" } },
      ],
    },
  },
  {
    type: "message",
    id: "e5",
    message: {
      role: "toolResult",
      toolCallId: "t2",
      toolName: "bash",
      content: [{ type: "text", text: "1 failed" }],
      isError: true,
    },
  },
  {
    type: "message",
    id: "e6",
    message: {
      role: "toolResult",
      toolCallId: "t3",
      toolName: "read",
      content: [{ type: "text", text: "SECRET FILE CONTENT" }],
    },
  },
  { type: "custom", id: "e7" },
  { type: "message", id: "e8", message: { role: "assistant", content: [{ type: "text", text: "Fixed." }] } },
];

describe("transcriptFromEntries", () => {
  it("extracts only the task after the marker", () => {
    const items = transcriptFromEntries(entries, "e2");
    expect(items[0]).toEqual({ kind: "user", text: "Fix the bug" });
    expect(items.some((i) => i.kind === "user" && i.text === "old task")).toBe(false);
    const edit = items.find((i) => i.kind === "tool" && i.name === "edit");
    expect(edit).toMatchObject({
      category: "change",
      summary: "a.ts (1 edit(s))",
      detail: "- x = 1\n+ x = 2",
    });
    expect(items.find((i) => i.kind === "tool" && i.name === "bash")).toMatchObject({
      category: "command",
      result: "1 failed",
      isError: true,
    });
    expect(items.find((i) => i.kind === "tool" && i.name === "write")).toMatchObject({
      category: "change",
      detail: "export {}",
    });
    expect(JSON.stringify(items)).not.toContain("SECRET FILE CONTENT"); // read results are not forwarded
    expect(items.at(-1)).toEqual({ kind: "assistant", text: "Fixed." });
  });

  it("uses everything when the marker is missing", () => {
    expect(transcriptFromEntries(entries, undefined)[0]).toEqual({ kind: "user", text: "old task" });
  });

  it("finds the task's first user entry", () => {
    expect(firstUserEntryId(entries, "e2")).toBe("e3");
    expect(firstUserEntryId(entries, "e8")).toBeUndefined();
  });
});
