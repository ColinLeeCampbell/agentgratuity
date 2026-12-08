import type { TranscriptItem } from "../../review/context.ts";

/**
 * Convert Pi session entries for one task into harness-neutral transcript items.
 * Types are read structurally so the adapter tolerates entry kinds it does not know.
 */

interface EntryLike {
  type: string;
  id: string;
  message?: unknown;
}

const CHANGE_TOOLS = new Set(["edit", "write", "multiedit", "apply_patch", "patch"]);
const COMMAND_TOOLS = new Set(["bash", "powershell", "shell"]);
const MAX_DETAIL = 20_000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function textFrom(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (b): b is { type: "text"; text: string } =>
        isRecord(b) && b.type === "text" && typeof b.text === "string",
    )
    .map((b) => b.text)
    .join("\n");
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function describeChange(name: string, args: Record<string, unknown>): { summary: string; detail?: string } {
  const path = str(args.path) ?? str(args.file_path) ?? str(args.filePath) ?? "(unknown path)";
  if (Array.isArray(args.edits)) {
    const parts = args.edits.filter(isRecord).map((e) => {
      const oldText = str(e.oldText) ?? "";
      const newText = str(e.newText) ?? "";
      const minus = oldText
        .split("\n")
        .map((l) => `- ${l}`)
        .join("\n");
      const plus = newText
        .split("\n")
        .map((l) => `+ ${l}`)
        .join("\n");
      return `${minus}\n${plus}`;
    });
    return {
      summary: `${path} (${parts.length} edit(s))`,
      detail: parts.join("\n@@\n").slice(0, MAX_DETAIL),
    };
  }
  if (typeof args.oldText === "string" || typeof args.newText === "string") {
    return {
      summary: path,
      detail: `- ${str(args.oldText) ?? ""}\n+ ${str(args.newText) ?? ""}`.slice(0, MAX_DETAIL),
    };
  }
  if (typeof args.content === "string") {
    return { summary: `${path} (full write)`, detail: args.content.slice(0, MAX_DETAIL) };
  }
  return { summary: `${name} ${path}`, detail: JSON.stringify(args).slice(0, MAX_DETAIL) };
}

/**
 * Build transcript items from entries. `afterEntryId` is the leaf before the task began;
 * entries up to and including it are excluded. When undefined, all entries are used.
 */
export function transcriptFromEntries(
  entries: readonly EntryLike[],
  afterEntryId?: string | null,
): TranscriptItem[] {
  let start = 0;
  if (afterEntryId) {
    const idx = entries.findIndex((e) => e.id === afterEntryId);
    if (idx >= 0) start = idx + 1;
  }
  const items: TranscriptItem[] = [];
  const toolIndex = new Map<string, number>();

  for (const entry of entries.slice(start)) {
    if (entry.type !== "message" || !isRecord(entry.message)) continue;
    const message = entry.message;
    const role = message.role;
    if (role === "user") {
      const text = textFrom(message.content).trim();
      if (text) items.push({ kind: "user", text });
    } else if (role === "assistant" && Array.isArray(message.content)) {
      const text = textFrom(message.content).trim();
      if (text) items.push({ kind: "assistant", text });
      for (const block of message.content) {
        if (!isRecord(block) || block.type !== "toolCall") continue;
        const name = str(block.name) ?? "tool";
        const args = isRecord(block.arguments) ? block.arguments : {};
        let item: TranscriptItem;
        if (CHANGE_TOOLS.has(name)) {
          const { summary, detail } = describeChange(name, args);
          item = { kind: "tool", name, category: "change", summary };
          if (detail !== undefined) item.detail = detail;
        } else if (COMMAND_TOOLS.has(name)) {
          const command = str(args.command) ?? JSON.stringify(args);
          item = {
            kind: "tool",
            name,
            category: "command",
            summary: command.split("\n")[0] ?? command,
            detail: command,
          };
        } else {
          const target = str(args.path) ?? str(args.pattern) ?? str(args.query) ?? "";
          item = { kind: "tool", name, category: "other", summary: target };
        }
        const id = str(block.id);
        if (id) toolIndex.set(id, items.length);
        items.push(item);
      }
    } else if (role === "toolResult") {
      const id = str(message.toolCallId);
      const idx = id ? toolIndex.get(id) : undefined;
      const target = idx !== undefined ? items[idx] : undefined;
      if (target?.kind === "tool") {
        if (message.isError === true) target.isError = true;
        // Command output (often test results) is useful; file contents from reads are not.
        if (target.category === "command") target.result = textFrom(message.content).slice(-MAX_DETAIL);
      }
    }
  }
  return items;
}

/** The id of the first user message after the marker: a stable task id across reloads. */
export function firstUserEntryId(
  entries: readonly EntryLike[],
  afterEntryId?: string | null,
): string | undefined {
  let start = 0;
  if (afterEntryId) {
    const idx = entries.findIndex((e) => e.id === afterEntryId);
    if (idx >= 0) start = idx + 1;
  }
  for (const entry of entries.slice(start)) {
    if (entry.type === "message" && isRecord(entry.message) && entry.message.role === "user") return entry.id;
  }
  return undefined;
}
