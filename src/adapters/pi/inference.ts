import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ReviewTarget } from "../../controller.ts";
import type { BudgetModel } from "../../core/budget.ts";
import type { InsiderTipReasoning } from "../../core/types.ts";
import type { InferencePort, InferenceRequest, InferenceResponse } from "../../review/reviewer.ts";

/**
 * pi-ai APIs whose adapters forward `maxTokens` to a provider-side output cap
 * (verified against @earendil-works/pi-ai 1.8.0 sources). Reasoning is not requested,
 * so for Anthropic/Bedrock no thinking budget is added on top of the cap, and for
 * OpenAI-family reasoning models `max_output_tokens` already includes reasoning tokens.
 *
 * Anything else (custom provider APIs, virtual models, pi-messages) cannot be verified
 * to enforce the cap, so paid review is disabled for it.
 */
export const BUDGET_ENFORCEABLE_APIS: ReadonlySet<string> = new Set([
  "anthropic-messages",
  "openai-completions",
  "openai-responses",
  "azure-openai-responses",
  "openai-codex-responses",
  "google-generative-ai",
  "google-vertex",
  "mistral-conversations",
  "bedrock-converse-stream",
]);

const RESPONSES_APIS = new Set(["openai-responses", "azure-openai-responses", "openai-codex-responses"]);

/**
 * APIs where `max_output_tokens` already includes reasoning tokens, so requesting reasoning
 * cannot raise what the provider may produce (verified against @earendil-works/pi-ai 1.8.0:
 * these adapters forward maxTokens unchanged whatever the reasoning effort). Anthropic and
 * Bedrock add a thinking budget on top of the cap, so they are deliberately not listed.
 */
export const REASONING_WITHIN_CAP_APIS: ReadonlySet<string> = RESPONSES_APIS;

/** With reasoning sharing the cap, leave enough room for the answer itself. */
export const REASONING_MIN_OUTPUT_TOKENS = 1024;

/** The reasoning level to request, or why none will be. Pure. */
export function insiderTipReasoning(
  model: Model<Api>,
  configured: InsiderTipReasoning,
): { level: string } | { level?: undefined; unavailable?: string } {
  if (configured === "off") return {};
  if (!model.reasoning) return { unavailable: "this model does not think" };
  if (!REASONING_WITHIN_CAP_APIS.has(model.api))
    return { unavailable: `the "${model.api}" API would add thinking on top of the output cap` };
  const level = clampThinkingLevel(model, configured);
  if (level === "off") return { unavailable: "this model cannot reason at that level" };
  return { level };
}

export function checkBudgetSupport(model: Model<Api>): { ok: true } | { ok: false; reason: string } {
  if (!BUDGET_ENFORCEABLE_APIS.has(model.api)) {
    return {
      ok: false,
      reason: `the "${model.api}" API of ${model.provider}/${model.id} cannot be verified to enforce output token caps.`,
    };
  }
  const compat = model.compat as { supportsMaxOutputTokens?: boolean } | undefined;
  if (RESPONSES_APIS.has(model.api) && compat?.supportsMaxOutputTokens === false) {
    return { ok: false, reason: `${model.provider}/${model.id} is configured without output token caps.` };
  }
  if (!(model.contextWindow > 0) || !(model.maxTokens > 0)) {
    return { ok: false, reason: `${model.provider}/${model.id} does not declare its token limits.` };
  }
  return { ok: true };
}

export function toBudgetModel(model: Model<Api>, reasoning = false): BudgetModel {
  return {
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    cost: model.cost as BudgetModel["cost"],
    ...(reasoning ? { minOutputTokens: REASONING_MIN_OUTPUT_TOKENS } : {}),
  };
}

function textOf(message: AssistantMessage): string {
  return message.content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

type Registry = Pick<ExtensionContext["modelRegistry"], "streamSimple">;

/** One tool-less request through Pi's model registry (resolves auth, honours extension providers). */
export class PiInferencePort implements InferencePort {
  constructor(
    private readonly registry: Registry,
    private readonly model: Model<Api>,
    /** Only ever set for REASONING_WITHIN_CAP_APIS. */
    private readonly reasoning?: string,
  ) {}

  async complete(request: InferenceRequest): Promise<InferenceResponse> {
    const stream = this.registry.streamSimple(
      this.model,
      {
        systemPrompt: request.systemPrompt,
        messages: [
          { role: "user", content: [{ type: "text", text: request.userPrompt }], timestamp: Date.now() },
        ],
      },
      {
        maxTokens: request.maxTokens,
        signal: request.signal,
        timeoutMs: request.timeoutMs,
        // Retries could consume tokens beyond what the user approved.
        maxRetries: 0,
        // A one-off review gains nothing from writing a cache entry.
        cacheRetention: "none",
        // Reasoning is sent only where the cap already includes it (REASONING_WITHIN_CAP_APIS);
        // elsewhere requesting it lets the adapter raise the output cap.
        ...(this.reasoning ? { reasoning: this.reasoning as never } : {}),
      },
    );
    const message = await stream.result();
    const response: InferenceResponse = {
      text: textOf(message),
      usage: message.usage,
      stopReason: message.stopReason,
    };
    if (message.errorMessage) response.errorMessage = message.errorMessage;
    return response;
  }
}

/** Decide whether and how the active model can run a paid review. */
export function resolveReviewTarget(
  ctx: Pick<ExtensionContext, "model" | "modelRegistry">,
  reasoning: InsiderTipReasoning = "off",
): ReviewTarget {
  const model = ctx.model as Model<Api> | undefined;
  if (!model) return { ok: false, reason: "no model is selected." };
  const support = checkBudgetSupport(model);
  if (!support.ok) return support;
  if (!ctx.modelRegistry.hasConfiguredAuth(model)) {
    return { ok: false, reason: `no credentials are configured for ${model.provider}.` };
  }
  const r = insiderTipReasoning(model, reasoning);
  return {
    ok: true,
    provider: model.provider,
    model: model.id,
    budgetModel: toBudgetModel(model, r.level !== undefined),
    port: new PiInferencePort(ctx.modelRegistry, model, r.level),
    ...(r.level !== undefined ? { reasoning: r.level } : {}),
    ...("unavailable" in r && r.unavailable ? { reasoningUnavailable: r.unavailable } : {}),
  };
}
