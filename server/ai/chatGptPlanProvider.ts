/**
 * The Kitchen Codex — ChatGPT plan text provider (SHISO-C1.5).
 *
 * A narrow AiProvider adapter over the trusted native bridge. This provider:
 *   - exists ONLY when the desktop main process configured the loopback bridge;
 *   - uses ChatGPT plan OAuth usage through the Electron process;
 *   - advertises PLAIN TEXT only. Structured output is not claimed until the
 *     officially supported Responses contract is demonstrated compatible;
 *   - never reads an API key and never falls back to another provider.
 */

import { ProviderOperationError } from "./providerErrors.js";
import type {
  AiCapabilities,
  AiConversationRequest,
  AiGenerateOptions,
  AiJsonSchema,
  AiProvider,
  AiResearchOptions,
  AiResearchResult,
  AiStructuredOptions,
} from "./types.js";
import {
  CHATGPT_PLAN_MAX_INSTRUCTIONS_CHARS,
  CHATGPT_PLAN_PROVIDER_ID,
  inferWithChatGptPlan,
  isChatGptPlanAvailable,
  isChatGptPlanBridgeConfigured,
  isValidChatGptPlanAccountKey,
  researchWithChatGptPlan,
} from "./chatGptPlanBridge.js";

/**
 * Plain text reasoning only; no generic schema/tool contract is claimed.
 *
 * `nutritionTextAdapter` is an OPERATION-SPECIFIC, validated text capability. It
 * allows the supported Intelligent Nutrition stages to ask this provider for one
 * strict JSON object over the existing plain-text transport and then run the
 * EXISTING inert-data/schema validators. It never changes `structuredOutput`,
 * never authorizes an unrelated structured operation, and never implements a
 * fake `generateStructured`.
 */
const CHATGPT_PLAN_CAPABILITIES: AiCapabilities = {
  reasoning: true,
  structuredOutput: false,
  recipeGeneration: false,
  webSearch: false,
  // ACI-04: the native plan bridge now owns a narrow, documented Responses
  // web_search research turn. This is separate from generic webSearch.
  webResearch: true,
  nutritionTextAdapter: true,
};

export interface ChatGptPlanProviderOptions {
  /** Exact native account selected by the user. Non-secret metadata. */
  readonly accountKey?: string;
  /** Test-only request seam; production uses the loopback bridge. */
  readonly inferFn?: (options: {
    accountKey?: string;
    model: string;
    prompt?: string;
    instructions?: string;
    input?: ReadonlyArray<{ role: "user" | "assistant"; content: string }>;
    signal?: AbortSignal;
    timeoutMs?: number;
  }) => Promise<string>;
}

export class ChatGptPlanProvider implements AiProvider {
  readonly id = CHATGPT_PLAN_PROVIDER_ID;
  readonly name = "ChatGPT plan";
  readonly capabilities = CHATGPT_PLAN_CAPABILITIES;
  private readonly accountKey?: string;
  private readonly inferFn: NonNullable<ChatGptPlanProviderOptions["inferFn"]>;

  constructor(options: ChatGptPlanProviderOptions = {}) {
    this.accountKey = isValidChatGptPlanAccountKey(options.accountKey)
      ? options.accountKey
      : undefined;
    this.inferFn = options.inferFn ?? inferWithChatGptPlan;
  }

  isAvailable(): boolean {
    if (!isChatGptPlanBridgeConfigured()) return false;
    return isChatGptPlanAvailable(this.accountKey);
  }

  async testConnection(): Promise<boolean> {
    return this.isAvailable();
  }

  async generateConversation(request: AiConversationRequest, options: AiGenerateOptions = { model: "" }): Promise<string> {
    if (!this.isAvailable()) {
      throw new ProviderOperationError(
        "AUTH",
        "ChatGPT plan is not connected or its plan usage is unavailable. Reconnect it in AI Studio.",
        { providerId: this.id, model: options.model },
      );
    }
    if (request.instructions.length > CHATGPT_PLAN_MAX_INSTRUCTIONS_CHARS) {
      throw new ProviderOperationError(
        "PROVIDER_ERROR",
        "The SHISO instructions exceed the native ChatGPT transport limit. Nothing was sent.",
        {
          providerId: this.id,
          model: options.model,
          stage: "preflight",
          domainCode: "REQUEST_INVALID",
          retryable: false,
          submitted: false,
          completion: "not_started",
          terminal: true,
        },
      );
    }
    return this.inferFn({
      ...(this.accountKey ? { accountKey: this.accountKey } : {}),
      model: options.model,
      instructions: request.instructions,
      input: request.messages,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
  }

  async generate(prompt: string, options: AiGenerateOptions = { model: "" }): Promise<string> {
    if (!this.isAvailable()) {
      throw new ProviderOperationError(
        "AUTH",
        "ChatGPT plan is not connected or its plan usage is unavailable. Reconnect it in AI Studio.",
        { providerId: this.id, model: options.model },
      );
    }
    return this.inferFn({
      ...(this.accountKey ? { accountKey: this.accountKey } : {}),
      model: options.model,
      prompt,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
  }

  async generateStructured<T = unknown>(
    _prompt: string,
    _schema: AiJsonSchema,
    options: AiStructuredOptions = { model: "" },
  ): Promise<T> {
    throw new ProviderOperationError(
      "UNSUPPORTED_CAPABILITY",
      "ChatGPT plan does not yet have a verified structured-output contract in The Kitchen Codex.",
      { providerId: this.id, model: options.model },
    );
  }

  /**
   * ACI-04 bounded research turn through the trusted native bridge. The bridge
   * owns the Responses `web_search` tool, entitlement revalidation, cancellation
   * and citation extraction. It never exposes OAuth tokens to the server.
   */
  async researchWeb(prompt: string, options: AiResearchOptions): Promise<AiResearchResult> {
    if (!this.isAvailable()) {
      throw new ProviderOperationError(
        "AUTH",
        "ChatGPT plan is not connected or its plan usage is unavailable. Reconnect it in AI Studio.",
        { providerId: this.id, model: options.model },
      );
    }
    return researchWithChatGptPlan({
      ...(this.accountKey ? { accountKey: this.accountKey } : {}),
      model: options.model,
      prompt,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
  }
}

/** Builds a request-scoped provider bound to one exact native account. */
export function createChatGptPlanProvider(
  accountKey?: string,
): ChatGptPlanProvider | null {
  if (!isChatGptPlanBridgeConfigured()) return null;
  if (!isValidChatGptPlanAccountKey(accountKey)) return null;
  return new ChatGptPlanProvider({ accountKey });
}
