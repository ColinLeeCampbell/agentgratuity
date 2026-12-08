import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A local HTTP server speaking enough of the Anthropic Messages streaming protocol for
 * Pi's real `anthropic-messages` adapter. Lets integration tests run a genuine Pi
 * AgentSession and real review requests without paid inference.
 */

export interface MockUsage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export type MockReply =
  | { kind: "text"; text: string; usage: MockUsage; stopReason?: "end_turn" | "max_tokens" }
  | { kind: "tool"; id: string; name: string; input: Record<string, unknown>; usage: MockUsage }
  | { kind: "http-error"; status: number; body?: string }
  /** Responds with text but never ends until the client disconnects. */
  | { kind: "hang" };

export interface RecordedRequest {
  body: {
    model: string;
    max_tokens: number;
    system?: unknown;
    messages: unknown[];
    tools?: unknown[];
    thinking?: unknown;
    stream?: boolean;
  };
}

export interface MockServer {
  baseUrl: string;
  requests: RecordedRequest[];
  /** Replies are consumed in order; a function picks one from the request. */
  enqueue(...replies: Array<MockReply | ((req: RecordedRequest) => MockReply)>): void;
  close(): Promise<void>;
}

function sse(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function messageStart(res: ServerResponse, model: string, usage: MockUsage): void {
  sse(res, "message_start", {
    type: "message_start",
    message: {
      id: `msg_${Math.random().toString(36).slice(2)}`,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: usage.input,
        output_tokens: 1,
        cache_read_input_tokens: usage.cacheRead ?? 0,
        cache_creation_input_tokens: usage.cacheWrite ?? 0,
      },
    },
  });
}

function finish(res: ServerResponse, stopReason: string, usage: MockUsage): void {
  sse(res, "message_delta", {
    type: "message_delta",
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: {
      input_tokens: usage.input,
      output_tokens: usage.output,
      cache_read_input_tokens: usage.cacheRead ?? 0,
      cache_creation_input_tokens: usage.cacheWrite ?? 0,
    },
  });
  sse(res, "message_stop", { type: "message_stop" });
  res.end();
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function startMockAnthropic(): Promise<MockServer> {
  const queue: Array<MockReply | ((req: RecordedRequest) => MockReply)> = [];
  const requests: RecordedRequest[] = [];

  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/messages")) {
      res.writeHead(404).end();
      return;
    }
    const recorded: RecordedRequest = { body: JSON.parse(await readBody(req)) };
    requests.push(recorded);
    const next = queue.shift();
    const reply: MockReply = !next
      ? { kind: "http-error", status: 500, body: "mock queue empty" }
      : typeof next === "function"
        ? next(recorded)
        : next;

    if (reply.kind === "http-error") {
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ type: "error", error: { type: "api_error", message: reply.body ?? "error" } }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const model = recorded.body.model;
    if (reply.kind === "hang") {
      messageStart(res, model, { input: 10, output: 0 });
      sse(res, "content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      });
      sse(res, "content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "Reviewing" },
      });
      req.on("close", () => res.end());
      return;
    }
    messageStart(res, model, reply.usage);
    if (reply.kind === "text") {
      sse(res, "content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      });
      sse(res, "content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: reply.text },
      });
      sse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
      finish(res, reply.stopReason ?? "end_turn", reply.usage);
    } else {
      sse(res, "content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: reply.id, name: reply.name, input: {} },
      });
      sse(res, "content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(reply.input) },
      });
      sse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
      finish(res, "tool_use", reply.usage);
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    enqueue: (...replies) => queue.push(...replies),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
