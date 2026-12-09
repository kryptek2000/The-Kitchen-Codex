/**
 * The Kitchen Codex — Gemini AiProvider adapter (v0.6.0 Phase 1).
 *
 * Wraps the existing server-side Gemini client behind `AiProvider`. It preserves
 * the exact current behavior: key availability via `server/geminiClient.ts`
 * (returns null when GEMINI_API_KEY is absent/placeholder), the shared timeout,
 * model selection passed by the caller, structured-output via Gemini schema,
 * and Google-Search grounding when `webSearch` is requested. It does NOT change
 * any model ID, thinking level, or the grounding-only URL contract.
 */

import { ProviderOperationError, callerCancellationError, throwIfCallerCancelled } from "./providerErrors.js";
import { ThinkingLevel, Type } from "@google/genai";
import type { GoogleGenAI } from "@google/genai";
import { createGeminiClientWithKey, getGemini } from "../geminiClient.js";
import { extractWebResultsFromGrounding } from "../../src/utils/kitchenDiscovery.js";
import type {
  AiCapabilities,
  AiGenerateOptions,
  AiJsonSchema,
  AiProvider,
  AiResearchOptions,
  AiResearchResult,
  AiSearchOptions,
  AiSearchResult,
  AiStructuredOptions,
} from "./types.js";

const UNAVAILABLE_MSG = "AI provider is not available.";

/** Safe, allowlisted Gemini provider-option keys (never a blind pass-through). */
const GEMINI_THINKING_LEVELS: Record<string, ThinkingLevel> = {
  MINIMAL: ThinkingLevel.MINIMAL,
  LOW: ThinkingLevel.LOW,
  MEDIUM: ThinkingLevel.MEDIUM,
  HIGH: ThinkingLevel.HIGH,
};

/** Extracts ONLY the allowlisted Gemini provider options into a request fragment. */
function geminiProviderOptions(options: { providerOptions?: Record<string, unknown> }): Record<string, unknown> {
  const po = options.providerOptions;
  if (!po || typeof po !== "object" || Array.isArray(po)) return {};
  const out: Record<string, unknown> = {};
  const thinkingConfig = (po as Record<string, unknown>)["thinkingConfig"];
  if (thinkingConfig && typeof thinkingConfig === "object" && !Array.isArray(thinkingConfig)) {
    const level = (thinkingConfig as Record<string, unknown>)["thinkingLevel"];
    if (typeof level === "string" && GEMINI_THINKING_LEVELS[level]) {
      out["thinkingConfig"] = { thinkingLevel: GEMINI_THINKING_LEVELS[level] };
    }
  }
  // SHISO's explicitly authorized controlled nutrition call must not be
  // repeated by the Google SDK after a transient/HTTP failure.
  if ((po as Record<string, unknown>)["singleRequest"] === true) {
    out["httpOptions"] = { retryOptions: { attempts: 1 } };
  }
  return out;
}

/** Maps a provider-agnostic JSON-Schema-lite node onto a Gemini schema node. */
function toGeminiSchema(schema: AiJsonSchema): Record<string, unknown> {
  const withDescription = (node: Record<string, unknown>): Record<string, unknown> =>
    typeof schema.description === "string" && schema.description.trim()
      ? { ...node, description: schema.description.trim() }
      : node;

  switch (schema.type) {
    case "string": {
      const node = schema.enum
        ? { type: Type.STRING, enum: schema.enum }
        : { type: Type.STRING };
      return withDescription(node);
    }
    case "boolean":
      return withDescription({ type: Type.BOOLEAN });
    case "number":
      return withDescription({ type: Type.NUMBER });
    case "integer":
      return withDescription({ type: Type.INTEGER });
    case "array":
      return withDescription({ type: Type.ARRAY, items: toGeminiSchema(schema.items) });
    case "object": {
      const properties: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(schema.properties)) {
        properties[key] = toGeminiSchema(value);
      }
      const node: Record<string, unknown> = { type: Type.OBJECT, properties };
      if (Array.isArray(schema.required) && schema.required.length) {
        node["required"] = schema.required;
      }
      return withDescription(node);
    }
    default:
      return { type: Type.STRING };
  }
}

/** BYOK-5C: request-scoped credential injection (session-only BYOK). */
export interface GeminiProviderOptions {
  /**
   * An EXPLICIT session credential. When present, the provider builds a
   * REQUEST-SCOPED client from it and NEVER falls back to the operator env key.
   * The instance is owned by one request; no global cache retains it.
   */
  credential?: string;
}

/** The one implemented provider: Google Gemini. */
export class GeminiProvider implements AiProvider {
  readonly id = "gemini";
  readonly name = "Google Gemini";
  readonly capabilities: AiCapabilities = {
    reasoning: true,
    structuredOutput: true,
    recipeGeneration: true,
    webSearch: true,
    webResearch: true,
  };
  private readonly credential?: string;
  private sessionClient: GoogleGenAI | null = null;

  constructor(options: GeminiProviderOptions = {}) {
    this.credential = options.credential;
  }

  isAvailable(): boolean {
    // A session credential is availability by presence (never env fallback).
    if (this.credential) return true;
    return getGemini() !== null;
  }

  async testConnection(): Promise<boolean> {
    return this.isAvailable();
  }

  private client(): GoogleGenAI {
    if (this.credential) {
      if (!this.sessionClient) {
        this.sessionClient = createGeminiClientWithKey(this.credential);
      }
      return this.sessionClient;
    }
    const gemini = getGemini();
    if (!gemini) throw new Error(UNAVAILABLE_MSG);
    return gemini;
  }

  async generate(prompt: string, options: AiGenerateOptions): Promise<string> {
    throwIfCallerCancelled(options.signal, { providerId: this.id, model: options.model });
    const gemini = this.client();
    const response = await gemini.models.generateContent({
      model: options.model,
      contents: prompt,
      config: {
        ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
        ...(options.signal ? { abortSignal: options.signal } : {}),
        ...geminiProviderOptions(options),
      },
    }).catch((error: unknown) => {
      if (options.signal?.aborted) throw callerCancellationError({ providerId: this.id, model: options.model }, error);
      throw error;
    });
    throwIfCallerCancelled(options.signal, { providerId: this.id, model: options.model });
    const text = response.text?.trim();
    if (!text) throw new Error("Empty response returned from AI provider.");
    return text;
  }

  async generateStructured<T = unknown>(
    prompt: string,
    schema: AiJsonSchema,
    options: AiStructuredOptions
  ): Promise<T> {
    throwIfCallerCancelled(options.signal, { providerId: this.id, model: options.model });
    const gemini = this.client();
    const response = await gemini.models.generateContent({
      model: options.model,
      contents: prompt,
      config: {
        ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
        ...(options.signal ? { abortSignal: options.signal } : {}),
        responseMimeType: "application/json",
        responseSchema: toGeminiSchema(schema),
        // Server-owned operation-specific deadline. The SDK merges this with the
        // client's default httpOptions and applies it to the ACTUAL HTTP attempt.
        ...(typeof options.timeoutMs === "number" &&
        Number.isFinite(options.timeoutMs) &&
        options.timeoutMs > 0 &&
        options.timeoutMs <= 120_000
          ? { httpOptions: { timeout: options.timeoutMs } }
          : {}),
        ...(options.webSearch === true ? { tools: [{ googleSearch: {} }] } : {}),
        ...geminiProviderOptions(options),
      },
    }).catch((error: unknown) => {
      if (options.signal?.aborted) throw callerCancellationError({ providerId: this.id, model: options.model }, error);
      throw error;
    });
    throwIfCallerCancelled(options.signal, { providerId: this.id, model: options.model });
    const text = response.text?.trim();
    if (response.candidates?.some(candidate => candidate.finishReason === 'MAX_TOKENS')) {
      throw new ProviderOperationError('INVALID_RESPONSE', 'Gemini output was truncated.', { responseFailure: 'output_truncated' });
    }
    if (!text) throw new ProviderOperationError('INVALID_RESPONSE', 'Gemini returned no structured content.', { responseFailure: 'empty_response' });
    try { return JSON.parse(text) as T; } catch {
      throw new ProviderOperationError('INVALID_RESPONSE', 'Gemini returned invalid JSON.', { responseFailure: 'malformed_json' });
    }
  }

  /**
   * Provider-backed web search. Returns ONLY sources from Google-Search grounding
   * metadata (never model prose). When the provider yields no grounding chunk, an
   * empty array is returned so the caller can try a fallback or report
   * unavailable. Trust is preserved: no URL is synthesized or parsed from text.
   */
  async searchWeb(prompt: string, options: AiSearchOptions): Promise<AiSearchResult[]> {
    const gemini = this.client();
    const response = await gemini.models.generateContent({
      model: options.model,
      contents: prompt,
      config: {
        ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
        tools: [{ googleSearch: {} }],
        ...(options.signal ? { abortSignal: options.signal } : {}),
      },
    });
    const candidates = extractWebResultsFromGrounding(response);
    return candidates.map((c) => {
      const url = typeof c["url"] === "string" ? c["url"] : "";
      if (!url) return null;
      const title = typeof c["title"] === "string" && c["title"] ? c["title"] : undefined;
      const sourceName = typeof c["sourceName"] === "string" && c["sourceName"] ? c["sourceName"] : undefined;
      return {
        url,
        ...(title ? { title } : {}),
        ...(sourceName ? { sourceName } : {}),
      };
    }).filter((s): s is AiSearchResult => s !== null);
  }

  /**
   * ACI-04 bounded research turn. Uses Google-Search grounding and returns both
   * the synthesized text and the provider-backed grounding URLs. The caller
   * remains responsible for retrieving those pages and validating each claim:
   * this method is a research transport, never evidence by itself.
   */
  async researchWeb(prompt: string, options: AiResearchOptions): Promise<AiResearchResult> {
    throwIfCallerCancelled(options.signal, { providerId: this.id, model: options.model });
    const gemini = this.client();
    const response = await gemini.models.generateContent({
      model: options.model,
      contents: prompt,
      config: {
        ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
        tools: [{ googleSearch: {} }],
        ...(options.signal ? { abortSignal: options.signal } : {}),
        ...(typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 && options.timeoutMs <= 120_000
          ? { httpOptions: { timeout: options.timeoutMs } }
          : {}),
      },
    }).catch((error: unknown) => {
      if (options.signal?.aborted) throw callerCancellationError({ providerId: this.id, model: options.model }, error);
      throw error;
    });
    throwIfCallerCancelled(options.signal, { providerId: this.id, model: options.model });
    const text = response.text?.trim() ?? "";
    if (!text) {
      throw new ProviderOperationError("INVALID_RESPONSE", "Gemini returned no research content.", {
        providerId: this.id,
        model: options.model,
      });
    }
    const citations = extractWebResultsFromGrounding(response)
      .map((entry) => {
        const url = typeof entry["url"] === "string" ? entry["url"] : "";
        if (!url) return null;
        const title = typeof entry["title"] === "string" && entry["title"] ? entry["title"] : undefined;
        return { url, ...(title ? { title } : {}) };
      })
      .filter((entry): entry is { url: string; title?: string } => entry !== null);
    const metadata = (response as unknown as {
      candidates?: ReadonlyArray<{ groundingMetadata?: { webSearchQueries?: unknown } }>;
    }).candidates?.[0]?.groundingMetadata;
    const queries = Array.isArray(metadata?.webSearchQueries)
      ? metadata.webSearchQueries
          .filter((query): query is string => typeof query === "string" && query.trim().length > 0)
          .slice(0, 8)
          .map((query) => query.trim().slice(0, 300))
      : [];
    return {
      text: text.slice(0, 32_000),
      citations: citations.slice(0, 20),
      queries,
      searchRequests: queries.length > 0 ? 1 : 0,
    };
  }
}
