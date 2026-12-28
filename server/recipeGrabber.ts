import { visibleRecipeBylines } from "./recipeHtml.js";
import dotenv from "dotenv";
import { dump as yamlDump } from "js-yaml";
import { safeFetchHtml } from "./ssrfGuard.js";
import { renderIngredientLine, parseIngredientLine } from "../src/utils/markdownParser.js";
import { runWithAiFallback, resolveRoleCandidates } from "./ai/provider.js";
import type { ProviderDiagnostic } from "./ai/providerErrors.js";
import type { AiJsonSchema } from "./ai/types.js";
import type { SelectionInput } from "./ai/effectiveSelection.js";
import type { ShisoAuthorEvidence } from "../src/core/shiso/recipeAuthorIdentity.js";
import { logFallbackAttempt, logModelAttempt } from "./providerDiagnostics.js";
import { culinaryExpertiseBlock } from "./ai/culinaryExpertise.js";
import {
  decodeHtmlEntities,
  extractReadablePageText,
  extractRecipeCard,
  normalizeWhitespace,
  parseHtmlDocument,
  textLines,
  type RecipeCardData,
} from "./recipeHtml.js";


dotenv.config();

export type ExtractionStatus = "complete" | "incomplete";

export interface RecipeIngredientChoiceOption {
  label: string;
  ingredients: GrabbedRecipeResult["ingredients"];
}

export interface RecipeIngredientChoice {
  label: string;
  options: RecipeIngredientChoiceOption[];
}

export interface GrabbedRecipeResult {
  title: string;
  description: string;
  cuisine: string;
  category: string;
  difficulty: "Easy" | "Medium" | "Hard";
  prepTime: string;
  cookTime: string;
  totalTime: string;
  /** Number of servings/yield; undefined when the source provides no valid exact yield. ZERO-FABRICATION. */
  servings?: number;
  /** Source-authored yield text, preserving ranges and units (e.g. "3 to 6 servings"). */
  yieldLabel?: string;
  calories?: string | number;
  rating: number;
  ratingSource?: 'imported' | 'personal';
  source: string;
  sourceUrl?: string;
  /** Source-authored author/chef attribution when the page provides it. */
  author?: string;
  /**
   * Reliable source-authored authorship evidence only (structured JSON-LD
   * author / page meta author). Model prose, page mentions and publisher names
   * are never evidence. Used by KCI-01-F1 requested-author validation.
   */
  authorEvidence?: ShisoAuthorEvidence[];
  /**
   * Metadata fields whose values are display fallbacks, not source-authored
   * facts. The existing Recipe Grabber UI may still show defaults; KCI import
   * must not persist those defaults as canonical recipe data.
   */
  defaultedMetadata?: Array<"category" | "cuisine" | "difficulty">;
  image?: string;
  tags: string[];
  ingredients: Array<{
    original: string;
    amount?: number | null;
    unit?: string;
    name: string;
    wikilink?: string;
    note?: string;
  }>;
  instructions: Array<{
    stepNumber: number;
    text: string;
    timerMinutes?: number | null;
  }>;
  callouts: Array<{
    type: "tip" | "warning" | "info" | "note" | "important";
    title?: string;
    content: string;
  }>;
  notes?: string;
  rawMarkdown: string;
  extractionStatus?: ExtractionStatus;
  extractionIssues?: string[];
  extractionMethod?: string;
  /** True when an AI provider was attempted and failed; used only for error classification. */
  providerFailure?: boolean;
  /** Alternative ingredient combinations that must be chosen explicitly in review. */
  ingredientChoices?: RecipeIngredientChoice[];
}

function cleanPlainText(value: unknown): string {
  if (value === undefined || value === null) return "";
  const withoutTags = String(value).replace(/<[a-z/][^>]*>/gi, " ");
  return normalizeWhitespace(withoutTags);
}

function cleanMultilineText(value: unknown): string {
  if (value === undefined || value === null) return "";
  const text = decodeHtmlEntities(String(value)).replace(/\r\n?/g, "\n");
  return text
    .split("\n")
    .map((line) => line.replace(/[\s\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/**
 * Extracts readable page text while stripping scripts, styles, navigation,
 * advertisements, comments and other non-recipe page chrome. Meaningful
 * paragraph and list boundaries are preserved for the AI prompt and fallback.
 */
export function cleanHtmlToText(html: string): string {
  return extractReadablePageText(html, 30000);
}

/**
 * Extract JSON-LD scripts from HTML, handling nested @graph, arrays, @type
 * arrays and nested entities (mainEntity, itemListElement, etc.).
 */
export function extractJsonLd(html: string): any[] {
  const jsonLdBlocks: any[] = [];
  const scriptRegex = /<script\s+[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let match;

  const seen = new Set<object>();
  const collect = (item: any) => {
    if (!item) return;
    if (Array.isArray(item)) {
      item.forEach(collect);
    } else if (typeof item === "object") {
      if (seen.has(item)) return;
      seen.add(item);
      jsonLdBlocks.push(item);
      for (const value of Object.values(item)) {
        if (value && typeof value === "object") collect(value);
      }
    }
  };

  while ((match = scriptRegex.exec(html)) !== null) {
    try {
      let raw = match[1].trim();
      if (raw.startsWith("<!--")) {
        raw = raw.slice(4);
        // HTML comments may end with the standard `-->` delimiter or the
        // alternate `--!>` HTML-spec closing delimiter.
        raw = raw.replace(/(?:-->|--!>)$/, "");
      } else if (raw.startsWith("<![CDATA[")) {
        raw = raw.slice(9).replace(/\]\]>$/, "");
      }
      raw = raw.trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        collect(parsed);
      }
    } catch {
      // Ignore JSON parse errors in malformed inline scripts
    }
  }

  return jsonLdBlocks;
}

/**
 * Extract OpenGraph and standard meta tags from HTML.
 */
export function extractMetaTags(html: string): Record<string, string> {
  const meta: Record<string, string> = {};
  const cleanMeta = (value: string) => normalizeWhitespace(value);

  // Title
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) meta.title = cleanMeta(titleMatch[1]);

  const findMeta = (attr: "property" | "name", key: string): string | undefined => {
    const pattern = new RegExp(
      `<meta[^>]+${attr}=["']${key}["'][^>]+content=["']([^"']+)["'][^>]*>|<meta[^>]+content=["']([^"']+)["'][^>]+${attr}=["']${key}["'][^>]*>`,
      "i"
    );
    const match = html.match(pattern);
    const raw = match?.[1] ?? match?.[2];
    return raw ? cleanMeta(raw) : undefined;
  };

  const image = findMeta("property", "og:image") || findMeta("name", "og:image");
  if (image) meta.image = image;
  const description = findMeta("property", "og:description") || findMeta("name", "description");
  if (description) meta.description = description;
  const siteName = findMeta("property", "og:site_name") || findMeta("name", "application-name");
  if (siteName) meta.siteName = siteName;
  const author = findMeta("name", "author");
  if (author) meta.author = author;

  return meta;
}

/**
 * Format ISO 8601 duration (e.g. PT20M, PT1H30M, P0DT0H45M0S) or human string into clean readable string.
 * ZERO-FABRICATION: returns "" if input is missing or empty.
 */
export function formatDuration(d?: string | number): string {
  if (d === undefined || d === null) return "";
  if (typeof d === "number") {
    if (isNaN(d) || d <= 0) return "";
    const hours = Math.floor(d / 60);
    const mins = Math.round(d % 60);
    if (hours === 0) return `${mins} mins`;
    if (mins === 0) return hours === 1 ? "1 hr" : `${hours} hrs`;
    return `${hours} hr${hours > 1 ? "s" : ""} ${mins} min${mins > 1 ? "s" : ""}`;
  }
  const str = cleanPlainText(d);
  if (!str) return "";

  // ISO 8601 duration: P0Y0M0DT0H45M0.000S, PT1H30M, P1D, etc.
  const isoRegex = /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i;
  const match = str.match(isoRegex);
  if (match && (match[1] || match[2] || match[3] || match[4] || match[5] || match[6] || match[7])) {
    const weeks = match[3] ? parseFloat(match[3]) : 0;
    const days = match[4] ? parseFloat(match[4]) : 0;
    const hours = match[5] ? parseFloat(match[5]) : 0;
    const mins = match[6] ? parseFloat(match[6]) : 0;
    const secs = match[7] ? parseFloat(match[7]) : 0;

    const totalMins = Math.round(weeks * 7 * 24 * 60 + days * 24 * 60 + hours * 60 + mins + secs / 60);
    if (totalMins > 0) {
      const h = Math.floor(totalMins / 60);
      const m = totalMins % 60;
      if (h === 0) return `${m} mins`;
      if (m === 0) return h === 1 ? "1 hr" : `${h} hrs`;
      return `${h} hr${h > 1 ? "s" : ""} ${m} min${m > 1 ? "s" : ""}`;
    }
  }

  // Pure digits
  if (/^\d+$/.test(str)) {
    const mins = parseInt(str, 10);
    if (!isNaN(mins) && mins > 0) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      if (h === 0) return `${m} mins`;
      if (m === 0) return h === 1 ? "1 hr" : `${h} hrs`;
      return `${h} hr${h > 1 ? "s" : ""} ${m} min${m > 1 ? "s" : ""}`;
    }
  }

  return str;
}

/**
 * Preserves authored yield metadata. Ranges ("3 to 6 servings") and item/
 * descriptive yields ("12 cheese balls", "about 30 cookies") stay as a label
 * without inventing a person-serving count. Only explicit person-serving
 * yields ("4 servings", "Serves 4", "6 people") become numeric `servings`.
 * Existing parseRecipeYield remains available for callers that need a numeric
 * minimum; extraction uses this richer result.
 */
export interface ParsedRecipeYield {
  servings?: number;
  yieldLabel?: string;
}

function parsePersonServingCount(value: string): number | undefined {
  const cleaned = normalizeWhitespace(value);
  if (!cleaned) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const numeric = Number(cleaned);
    return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric) : undefined;
  }
  // Ranges never collapse to an exact serving count.
  if (/(?:^|\D)\d+(?:\.\d+)?\s*(?:-|–|—|to)\s*\d+(?:\.\d+)?(?=\s|$|[^\d])/i.test(cleaned)) {
    return undefined;
  }
  const personPatterns = [
    /^\s*serves\s+(\d+(?:\.\d+)?)\b/i,
    /\b(\d+(?:\.\d+)?)\s*(?:servings?|portions?|people|persons?)\b/i,
    /\b(?:servings?|portions?)\s*[:\-]?\s*(\d+(?:\.\d+)?)\b/i,
  ];
  for (const pattern of personPatterns) {
    const match = cleaned.match(pattern);
    if (match?.[1]) {
      const numeric = Number(match[1]);
      if (Number.isFinite(numeric) && numeric > 0) return Math.round(numeric);
    }
  }
  return undefined;
}

export function parseRecipeYieldInfo(recipeYield: any): ParsedRecipeYield {
  if (recipeYield === undefined || recipeYield === null) return {};
  if (typeof recipeYield === "number") {
    if (isNaN(recipeYield) || recipeYield <= 0) return {};
    return { servings: Math.round(recipeYield) };
  }

  const rawList = Array.isArray(recipeYield) ? recipeYield : [recipeYield];
  const labels: string[] = [];
  for (const item of rawList) {
    if (typeof item === "number" && Number.isFinite(item) && item > 0) {
      return { servings: Math.round(item) };
    }
    if (typeof item !== "string") continue;
    const cleaned = normalizeWhitespace(item);
    if (cleaned) labels.push(cleaned);
  }
  if (labels.length === 0) return {};

  // An authored range is meaningful source metadata; never collapse it to one
  // exact count, even when the range is measured in servings.
  const rangeLabel = labels.find((label) =>
    /(?:^|\D)\d+(?:\.\d+)?\s*(?:-|–|—|to)\s*\d+(?:\.\d+)?(?=\s|$|[^\d])/i.test(label)
  );
  if (rangeLabel) return { yieldLabel: rangeLabel };

  const descriptiveLabels = labels.filter((label) => !/^\d+(?:\.\d+)?$/.test(label));
  if (descriptiveLabels.length > 0) {
    // Explicit person-serving counts may be represented numerically. Item
    // yields such as cheese balls, cookies, loaves or pancakes are descriptive
    // labels, never a fabricated count of people/servings.
    for (const label of descriptiveLabels) {
      const personCount = parsePersonServingCount(label);
      if (personCount !== undefined) return { servings: personCount };
    }
    return { yieldLabel: descriptiveLabels[0] };
  }

  const numeric = Number(labels[0]);
  if (Number.isFinite(numeric) && numeric > 0) return { servings: Math.round(numeric) };
  return {};
}

/**
 * Parses recipe yield or servings field into a positive integer without defaulting blindly to 4.
 */
export function parseRecipeYield(recipeYield: any): number | undefined {
  if (recipeYield === undefined || recipeYield === null) return undefined;
  if (typeof recipeYield === "number") {
    return isNaN(recipeYield) || recipeYield <= 0 ? undefined : Math.round(recipeYield);
  }

  const rawList = Array.isArray(recipeYield) ? recipeYield : [recipeYield];
  for (const item of rawList) {
    if (typeof item === "number" && item > 0) return Math.round(item);
    if (typeof item !== "string") continue;
    const str = item.trim();
    if (!str) continue;

    // Check for "4 to 6 servings", "4-6 servings", "serves 4 to 6"
    const rangeMatch = str.match(/(\d+)\s*(?:-|to)\s*(\d+)/i);
    if (rangeMatch) {
      const min = parseInt(rangeMatch[1], 10);
      if (!isNaN(min) && min > 0) return min;
    }

    // Check for "1 loaf (8 slices)" or "8 slices" or "24 cookies" or "4 servings"
    const specificUnitMatch = str.match(/(\d+)\s*(?:servings?|portions?|people|slices?|pieces?|cookies?|muffins?|biscuits?|bars?|cups?|items?)\b/i);
    if (specificUnitMatch) {
      const num = parseInt(specificUnitMatch[1], 10);
      if (!isNaN(num) && num > 0) return num;
    }

    // First integer in string e.g. "Makes 12"
    const anyIntMatch = str.match(/\b(\d+)\b/);
    if (anyIntMatch) {
      const num = parseInt(anyIntMatch[1], 10);
      if (!isNaN(num) && num > 0) return num;
    }
  }

  return undefined;
}

/**
 * Checks if a Schema.org @type represents a Recipe
 */
function isRecipeType(type: any): boolean {
  if (!type) return false;
  if (typeof type === "string") return type.toLowerCase().includes("recipe");
  if (Array.isArray(type)) return type.some((t) => typeof t === "string" && t.toLowerCase().includes("recipe"));
  return false;
}

/**
 * Extracts only explicitly labelled timing lines from visible page text. Used
 * as a narrow fallback when valid JSON-LD omits timings. Never guesses.
 */
export function extractVisibleTimings(text: string): {
  prepTime: string;
  cookTime: string;
  totalTime: string;
} {
  const result = { prepTime: "", cookTime: "", totalTime: "" };
  if (!text) return result;
  const normalized = text.replace(/\r?\n/g, " ").replace(/\s+/g, " ");
  const duration = String.raw`(\d{1,4}(?:\s*[–-]\s*\d{1,4})?\s*(?:minutes?|mins?|hours?|hrs?))`;
  const patterns: Array<[keyof typeof result, RegExp]> = [
    ["prepTime", new RegExp(String.raw`\bprep(?:aration)?\s*time\s*[:\-–]?\s*` + duration, "i")],
    ["cookTime", new RegExp(String.raw`\bcook(?:ing)?\s*time\s*[:\-–]?\s*` + duration, "i")],
    ["totalTime", new RegExp(String.raw`\btotal\s*time\s*[:\-–]?\s*` + duration, "i")],
  ];
  for (const [key, pattern] of patterns) {
    const match = normalized.match(pattern);
    if (match?.[1]) {
      const formatted = formatDuration(match[1]);
      if (formatted) result[key] = formatted;
    }
  }
  return result;
}

interface InstructionSection {
  name: string;
  steps: string[];
}

function stripInstructionListMarker(text: string): string {
  return text.replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "").trim();
}

function expandInstructionText(raw: string): string[] {
  const decoded = decodeHtmlEntities(String(raw ?? ""));
  if (!decoded.trim()) return [];
  const lines = /<[a-z/][^>]*>/i.test(decoded)
    ? textLines(parseHtmlDocument(decoded))
    : decoded
        .replace(/\r\n?/g, "\n")
        .split(/\n{1,}/)
        .map((line) => normalizeWhitespace(line))
        .filter(Boolean);
  if (lines.length === 0) return [];
  return lines.map(stripInstructionListMarker).filter(Boolean);
}

function extractInstructionSections(raw: any): InstructionSection[] {
  const sections: InstructionSection[] = [];
  const add = (name: string, rawText: string) => {
    const steps = expandInstructionText(rawText);
    if (steps.length > 0) sections.push({ name: cleanPlainText(name), steps });
  };
  const walk = (value: any, currentName: string) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((entry) => walk(entry, currentName));
      return;
    }
    if (typeof value === "string") {
      add(currentName, value);
      return;
    }
    if (typeof value !== "object") return;
    const rawType = value["@type"];
    const type = (Array.isArray(rawType) ? rawType.join(" ") : String(rawType || "")).toLowerCase();
    const name = cleanPlainText(value.name || "");
    const items = value.itemListElement ?? value.steps;
    if (type.includes("howtosection") || items !== undefined) {
      const nextName = name || currentName;
      if (items !== undefined) walk(items, nextName);
      if ((items === undefined || (Array.isArray(items) && items.length === 0)) && value.text) {
        add(nextName, String(value.text));
      }
      return;
    }
    const text = value.text || value.description || value.name;
    if (typeof text === "string") add(currentName, text);
  };
  walk(raw, "");
  return sections;
}

function isAbbreviatedInstructionSection(name: string): boolean {
  return /\b(?:abbreviated|short version|quick summary|summary|at a glance|overview|quick recipe)\b/i.test(name);
}

/**
 * Flattens structured instruction sections, dropping an introductory
 * "abbreviated recipe" summary whenever the full authored method is present.
 */
function selectInstructionSteps(sections: InstructionSection[]): string[] {
  const nonEmpty = sections.filter((section) => section.steps.length > 0);
  const abbreviated = nonEmpty.filter((section) => isAbbreviatedInstructionSection(section.name));
  const detailed = nonEmpty.filter((section) => !isAbbreviatedInstructionSection(section.name));
  const selected = abbreviated.length > 0 && detailed.length > 0 ? detailed : nonEmpty;
  const steps: string[] = [];
  const seen = new Set<string>();
  for (const section of selected) {
    for (const rawStep of section.steps) {
      const step = cleanPlainText(rawStep);
      if (!step) continue;
      const key = step.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      steps.push(step);
    }
  }
  return steps;
}

function parseIngredientsFromValues(raw: any): GrabbedRecipeResult["ingredients"] {
  const entries: any[] = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\r?\n/) : [];
  const ingredients: GrabbedRecipeResult["ingredients"] = [];
  for (const entry of entries) {
    let text = "";
    if (typeof entry === "string") text = entry;
    else if (entry && typeof entry === "object") {
      text = entry.text ?? entry.name ?? entry["@value"] ?? "";
    }
    if (typeof text !== "string") continue;
    const lines = /<[a-z/][^>]*>/i.test(text) ? textLines(parseHtmlDocument(text)) : text.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = decodeHtmlEntities(String(rawLine)).replace(/[\s\u00a0]+/g, " ").trim();
      if (!line || /^ingredients?$/i.test(line)) continue;
      const parsed = parseIngredientLine(line);
      ingredients.push({
        original: line,
        amount: parsed.amount,
        unit: parsed.unit,
        name: parsed.name || line,
      });
    }
  }
  return ingredients;
}

function extractAuthorName(author: any): string {
  if (!author) return "";
  if (typeof author === "string") return cleanPlainText(author);
  if (Array.isArray(author)) {
    for (const entry of author) {
      const name = extractAuthorName(entry);
      if (name) return name;
    }
    return "";
  }
  if (typeof author === "object") {
    const name = author.name || [author.givenName, author.familyName].filter(Boolean).join(" ");
    return cleanPlainText(name);
  }
  return "";
}

/**
 * KCI-01-F1: structured JSON-LD authors are reliable evidence only when the
 * source schema actually names an author. Publisher/organization entities are
 * not personal recipe authorship evidence. Collects EVERY named author so an
 * inconsistent multi-author source is treated as ambiguous, never collapsed to
 * a convenient match.
 */
function normalizeCreditName(name: string): string {
  return cleanPlainText(name).toLowerCase().replace(/[^a-z0-9+&]+/g, " ").replace(/\s+/g, " ").trim();
}

export function extractRecipeAuthorNames(text: string): string[] {
  const names = new Set<string>();
  const patterns = [
    /(?:recipe|developed|created|written|authored)\s+by\s+([^\n.!?]{1,160})/gi,
  ];
  for (const pattern of patterns) {
    for (const match of String(text || '').matchAll(pattern)) {
      const segment = cleanPlainText(match[1] || '');
      if (!segment) continue;
      for (const part of segment.split(/\s*,\s*|\s+\band\b\s+/i)) {
        const cleaned = cleanPlainText(part);
        if (cleaned && cleaned.length <= 240) names.add(cleaned);
      }
    }
  }
  return Array.from(names);
}

export function extractPhotographerNames(text: string): string[] {
  const names = new Set<string>();
  const patterns = [
    /(?:photograph(?:y|er|ed)?|photos?|images?|pictured?)\s+by\s+([^\n.!?]{1,160})/gi,
  ];
  for (const pattern of patterns) {
    for (const match of String(text || "").matchAll(pattern)) {
      const segment = cleanPlainText(match[1] || "");
      if (!segment) continue;
      // Preserve studio credits such as "Peden + Munk"; split only on commas
      // and explicit "and" conjunctions between separate credits.
      for (const part of segment.split(/\s*,\s*|\s+\band\b\s+/i)) {
        const cleaned = cleanPlainText(part);
        if (cleaned && cleaned.length <= 240) names.add(cleaned);
      }
    }
  }
  return Array.from(names);
}

function extractJsonLdAuthorNames(
  author: any,
  photographerNames: readonly string[] = [],
  metaAuthor: string = "",
  recipeAuthorNames: readonly string[] = [],
): string[] {
  const photographerSet = new Set(photographerNames.map(normalizeCreditName).filter(Boolean));
  const recipeAuthorSet = new Set(recipeAuthorNames.map(normalizeCreditName).filter(Boolean));
  const collected: string[] = [];
  const orgTypes = new Set([
    "organization",
    "newsmediaorganization",
    "corporation",
    "localbusiness",
    "website",
    "onlinestore",
    "educationalorganization",
    "governmentorganization",
    "ngo",
    "performinggroup",
  ]);
  const collect = (value: any): void => {
    if (!value) return;
    if (typeof value === "string") {
      const name = cleanPlainText(value);
      if (!name || name.length > 240) return;
      collected.push(name);
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) collect(entry);
      return;
    }
    if (typeof value === "object") {
      const rawType = value["@type"];
      const types = (Array.isArray(rawType) ? rawType : [rawType])
        .filter((entry: unknown): entry is string => typeof entry === "string")
        .map((entry: string) => entry.toLowerCase());
      if (types.some((entry: string) => orgTypes.has(entry))) return;
      const rawName = value.name || [value.givenName, value.familyName].filter(Boolean).join(" ");
      const name = cleanPlainText(rawName);
      if (!name || name.length > 240) return;
      collected.push(name);
    }
  };
  collect(author);
  const metaNorm = normalizeCreditName(metaAuthor);
  const nonPhotographerAuthors = collected.filter((name) => !photographerSet.has(normalizeCreditName(name)));
  const filtered = collected.filter((name) => {
    const norm = normalizeCreditName(name);
    if (!photographerSet.has(norm)) return true;
    // Preserve genuine authors who also serve as photographers: if the name
    // matches the meta author or is the only collected author, keep it.
    if (metaNorm && norm === metaNorm) return true;
    if (recipeAuthorSet.has(norm)) return true; // genuine author even if also photographer
    if (collected.length <= 1) return true;
    if (nonPhotographerAuthors.length > 0) return false;
    return true;
  });
  return Array.from(new Set(filtered));
}

function extractJsonLdImage(image: any): string {
  if (!image) return "";
  if (typeof image === "string") return decodeHtmlEntities(image).trim();
  if (Array.isArray(image)) {
    for (const entry of image) {
      const value = extractJsonLdImage(entry);
      if (value) return value;
    }
    return "";
  }
  if (typeof image === "object") {
    return extractJsonLdImage(image.url || image.contentUrl || image["@id"] || image.thumbnailUrl);
  }
  return "";
}

function scoreRecipeCandidate(candidate: any): number {
  const ingredients = Array.isArray(candidate.recipeIngredient)
    ? candidate.recipeIngredient.length
    : candidate.recipeIngredient || candidate.ingredients
    ? 1
    : 0;
  const instructions = Array.isArray(candidate.recipeInstructions)
    ? candidate.recipeInstructions.length
    : candidate.recipeInstructions
    ? 1
    : 0;
  return ingredients * 10 + instructions * 10 + (candidate.name ? 2 : 0);
}

/**
 * Parser for Schema.org Recipe JSON-LD (supports nested @graph, arrays,
 * HowToStep/HowToSection, multi-type arrays and nested entities).
 * STRICT ZERO-FABRICATION: missing metadata stays empty/undefined; description
 * is never copied into notes or callouts.
 */
export function parseRecipeFromJsonLd(
  jsonLdList: any[],
  url?: string,
  siteName?: string,
  photographerNames: readonly string[] = [],
  metaAuthor: string = "",
  recipeAuthorNames: readonly string[] = [],
): GrabbedRecipeResult | null {
  const recipeCandidates = jsonLdList.filter((item) => isRecipeType(item?.["@type"]));
  if (recipeCandidates.length === 0) return null;
  const recipeObj = recipeCandidates
    .slice()
    .sort((a, b) => scoreRecipeCandidate(b) - scoreRecipeCandidate(a))[0];

  const title = cleanPlainText(recipeObj.name) || "Imported Web Recipe";
  const description = cleanPlainText(recipeObj.description);
  const rawCuisine = cleanPlainText(
    Array.isArray(recipeObj.recipeCuisine) ? recipeObj.recipeCuisine[0] : recipeObj.recipeCuisine
  );
  const rawCategory = cleanPlainText(
    Array.isArray(recipeObj.recipeCategory) ? recipeObj.recipeCategory[0] : recipeObj.recipeCategory
  );
  const cuisine = rawCuisine || "General";
  const category = rawCategory || "Main Course";
  const defaultedMetadata: Array<"category" | "cuisine" | "difficulty"> = [];
  if (!rawCuisine) defaultedMetadata.push("cuisine");
  if (!rawCategory) defaultedMetadata.push("category");
  // Schema.org Recipe has no reliable difficulty field in this extractor.
  defaultedMetadata.push("difficulty");

  // Zero-fabrication: do NOT default to "15 mins", "30 mins", "45 mins"
  const prepTime = formatDuration(recipeObj.prepTime);
  const cookTime = formatDuration(recipeObj.cookTime);
  const totalTime = formatDuration(recipeObj.totalTime);

  const yieldInfo = parseRecipeYieldInfo(recipeObj.recipeYield ?? recipeObj.yield);

  const image = extractJsonLdImage(recipeObj.image);

  // Rating (imported source metadata only; no fabrication when absent)
  let rating = 0;
  let ratingSource: 'imported' | undefined;
  if (recipeObj.aggregateRating?.ratingValue !== undefined) {
    const r = parseFloat(String(recipeObj.aggregateRating.ratingValue));
    const best = parseFloat(String(recipeObj.aggregateRating.bestRating ?? "5"));
    if (!isNaN(r) && Number.isFinite(best) && best > 0) {
      const scaled = (r / best) * 5;
      const normalized = Math.min(5, Math.max(0, Math.round(scaled * 10) / 10));
      if (normalized > 0) {
        rating = normalized;
        ratingSource = 'imported';
      }
    }
  }

  let calories: string | undefined;
  if (recipeObj.nutrition?.calories) {
    const cleanedCalories = cleanPlainText(recipeObj.nutrition.calories).replace(/calories/i, "").trim();
    if (cleanedCalories) calories = cleanedCalories;
  }

  const ingredients = parseIngredientsFromValues(recipeObj.recipeIngredient ?? recipeObj.ingredients);
  const instructionSections = extractInstructionSections(recipeObj.recipeInstructions ?? []);
  const instructionTexts = selectInstructionSteps(instructionSections);
  const instructions: GrabbedRecipeResult["instructions"] = instructionTexts.map((text, index) => ({
    stepNumber: index + 1,
    text,
  }));

  const authorName = extractAuthorName(recipeObj.author);
  const jsonLdAuthorNames = extractJsonLdAuthorNames(recipeObj.author, photographerNames, metaAuthor, recipeAuthorNames);
  let sourceHost = "";
  if (url) {
    try {
      sourceHost = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      sourceHost = "";
    }
  }
  const source = authorName || cleanPlainText(siteName) || sourceHost || "Web Grabber";

  const tags = Array.from(
    new Set(
      [
        "food/recipes",
        ...(rawCuisine
          ? [`cuisine/${rawCuisine.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`]
          : []),
        ...(rawCategory
          ? [rawCategory.toLowerCase().replace(/[^a-z0-9]+/g, "-")]
          : []),
      ].filter(Boolean)
    )
  );

  return finalizeExtractionResult({
    title,
    description,
    cuisine,
    category,
    difficulty: "Medium",
    prepTime,
    cookTime,
    totalTime,
    servings: yieldInfo.servings,
    yieldLabel: yieldInfo.yieldLabel,
    calories,
    rating,
    ratingSource,
    source,
    sourceUrl: url,
    ...(authorName ? { author: authorName } : {}),
    ...(jsonLdAuthorNames.length > 0
      ? {
          authorEvidence: jsonLdAuthorNames.map((name) => ({
            name,
            source: "json_ld_author" as const,
          })),
        }
      : {}),
    defaultedMetadata,
    image,
    tags,
    ingredients,
    instructions,
    callouts: [],
    notes: "",
    rawMarkdown: "",
  });
}

function formatIngredientLine(line: string): GrabbedRecipeResult["ingredients"][number] {
  const cleaned = decodeHtmlEntities(String(line ?? "")).replace(/[\s\u00a0]+/g, " ").trim();
  const parsed = parseIngredientLine(cleaned);
  return {
    original: cleaned,
    amount: parsed.amount,
    unit: parsed.unit,
    name: parsed.name || cleaned,
  };
}

function isAlternativeGroupName(name: string): boolean {
  return /\b(?:option|choice|variation|alternative)\s*(?:\d+|[a-z])\b/i.test(name);
}

function deriveChoiceLabel(groupNames: string[]): string {
  const prefixes = groupNames.map((name) =>
    name
      .replace(/\b(?:option|choice|variation|alternative)\s*(?:\d+|[a-z])\b[\s\S]*$/i, "")
      .replace(/[\s:–—-]+$/g, "")
      .trim()
  );
  if (prefixes[0] && prefixes.every((prefix) => prefix.toLowerCase() === prefixes[0].toLowerCase())) {
    return prefixes[0];
  }
  const tokenLists = groupNames.map((name) => name.split(/\s+/).filter(Boolean));
  const common: string[] = [];
  const shortest = Math.min(...tokenLists.map((tokens) => tokens.length));
  for (let i = 0; i < shortest; i += 1) {
    const token = tokenLists[0][i];
    if (tokenLists.every((tokens) => tokens[i].toLowerCase() === token.toLowerCase())) common.push(token);
    else break;
  }
  return common.join(" ").trim() || "Ingredient choice";
}

function convertCardIngredients(card: RecipeCardData): {
  ingredients: GrabbedRecipeResult["ingredients"];
  ingredientChoices?: RecipeIngredientChoice[];
} {
  const groups = card.ingredientGroups
    .map((group) => ({
      name: cleanPlainText(group.name),
      ingredients: group.ingredients.map(formatIngredientLine).filter((ing) => Boolean(ing.original)),
    }))
    .filter((group) => group.ingredients.length > 0);

  if (groups.length === 0) {
    return { ingredients: card.ingredients.map(formatIngredientLine).filter((ing) => Boolean(ing.original)) };
  }

  const alternativeGroups = groups.filter((group) => group.name && isAlternativeGroupName(group.name));
  if (alternativeGroups.length >= 2) {
    const placeholderPatterns = [
      /\beither\s+(?:option|choice)s?\s*\d+/i,
      /\b(?:option|choice)s?\s+\d+\s+(?:below|above)\b/i,
    ];
    const baseIngredients = groups
      .filter((group) => !alternativeGroups.includes(group))
      .flatMap((group) => group.ingredients)
      .filter((ing) => !placeholderPatterns.some((pattern) => pattern.test(ing.original)));
    return {
      ingredients: baseIngredients,
      ingredientChoices: [
        {
          label: deriveChoiceLabel(alternativeGroups.map((group) => group.name)),
          options: alternativeGroups.map((group) => ({
            label: group.name,
            ingredients: group.ingredients,
          })),
        },
      ],
    };
  }

  return { ingredients: groups.flatMap((group) => group.ingredients) };
}

function buildResultFromCard(
  card: RecipeCardData,
  metaTags: Record<string, string>,
  siteName: string,
  url?: string
): GrabbedRecipeResult {
  const title = cleanPlainText(card.title) || cleanPlainText(metaTags.title) || "Imported Recipe";
  const description = cleanPlainText(card.description) || cleanPlainText(metaTags.description);
  const source = cleanPlainText(siteName) || cleanPlainText(metaTags.siteName) || "Imported Recipe";
  const image = cleanPlainText(card.image) || cleanPlainText(metaTags.image);

  let yieldRaw = card.yieldRaw ? cleanPlainText(card.yieldRaw) : "";
  if (yieldRaw && /^\d+(?:\.\d+)?\s*(?:-|–|—|to)\s*\d+(?:\.\d+)?$/i.test(yieldRaw)) {
    yieldRaw = `${yieldRaw} servings`;
  }
  const yieldInfo = parseRecipeYieldInfo(yieldRaw);

  const { ingredients, ingredientChoices } = convertCardIngredients(card);
  const instructionSteps = selectInstructionSteps(
    card.instructionGroups.length > 0
      ? card.instructionGroups
      : [{ name: "", steps: card.instructions }]
  );

  const cleanedNotes = cleanMultilineText(card.notes);
  const notes = cleanedNotes && cleanedNotes !== description ? cleanedNotes : "";
  const callouts: GrabbedRecipeResult["callouts"] = [];
  const attribution = cleanPlainText(card.attribution);
  if (attribution && attribution.toLowerCase() !== source.toLowerCase()) {
    callouts.push({ type: "note", title: "Source attribution", content: attribution });
  }
  const metaAuthor = cleanPlainText(metaTags.author);

  return finalizeExtractionResult({
    title,
    description,
    cuisine: "General",
    category: "Main Course",
    difficulty: "Medium",
    defaultedMetadata: ["category", "cuisine", "difficulty"],
    prepTime: formatDuration(card.prepTime),
    cookTime: formatDuration(card.cookTime),
    totalTime: formatDuration(card.totalTime),
    servings: yieldInfo.servings,
    yieldLabel: yieldInfo.yieldLabel,
    calories: undefined,
    rating: 0,
    source,
    sourceUrl: url,
    ...(metaAuthor ? { author: metaAuthor } : {}),
    ...(metaAuthor ? { authorEvidence: [{ name: metaAuthor, source: "meta_author" as const }] } : {}),
    image,
    tags: ["food/recipes", "imported"],
    ingredients,
    instructions: instructionSteps.map((text, index) => ({ stepNumber: index + 1, text })),
    callouts,
    notes,
    rawMarkdown: "",
    ingredientChoices,
    extractionMethod: `recipe-card:${card.kind}`,
  });
}

function mergeCardIntoResult(
  result: GrabbedRecipeResult,
  card: RecipeCardData | null,
  metaTags: Record<string, string>,
  photographerNames: readonly string[] = [],
): GrabbedRecipeResult {
  if (!card) return result;
  const merged: GrabbedRecipeResult = { ...result };

  const cardIngredients = convertCardIngredients(card);
  if (cardIngredients.ingredientChoices && cardIngredients.ingredientChoices.length > 0) {
    merged.ingredients = cardIngredients.ingredients;
    merged.ingredientChoices = cardIngredients.ingredientChoices;
    merged.extractionMethod = `${result.extractionMethod || "json-ld"}+recipe-card:${card.kind}`;
  } else if (
    cardIngredients.ingredients.length > 0
    && (
      merged.ingredients.length === 0
      // A visible semantic recipe section can carry authored quantities,
      // preparation and section notes that a sparse JSON-LD ingredient list
      // omits. Prefer those authored lines when no structured alternative
      // choices were declared.
      || card.kind === "semantic"
    )
  ) {
    merged.ingredients = cardIngredients.ingredients;
    merged.ingredientChoices = undefined;
    if (!String(merged.extractionMethod || "").includes(`recipe-card:${card.kind}`)) {
      merged.extractionMethod = `${result.extractionMethod || "json-ld"}+recipe-card:${card.kind}`;
    }
  }

  const cardSteps = selectInstructionSteps(
    card.instructionGroups.length > 0
      ? card.instructionGroups
      : [{ name: "", steps: card.instructions }]
  );
  if (merged.instructions.length === 0 && cardSteps.length > 0) {
    merged.instructions = cardSteps.map((text, index) => ({ stepNumber: index + 1, text }));
    if (!String(merged.extractionMethod || "").includes(`recipe-card:${card.kind}`)) {
      merged.extractionMethod = `${result.extractionMethod || "json-ld"}+recipe-card:${card.kind}`;
    }
  }

  if (!merged.description) {
    merged.description = cleanPlainText(card.description) || cleanPlainText(metaTags.description);
  }
  if (!merged.image) {
    merged.image = cleanPlainText(card.image) || cleanPlainText(metaTags.image);
  }
  if (!merged.prepTime) merged.prepTime = formatDuration(card.prepTime);
  if (!merged.cookTime) merged.cookTime = formatDuration(card.cookTime);
  if (!merged.totalTime) merged.totalTime = formatDuration(card.totalTime);
  if (merged.servings === undefined && !merged.yieldLabel && card.yieldRaw) {
    let yieldRaw = cleanPlainText(card.yieldRaw);
    if (/^\d+(?:\.\d+)?\s*(?:-|–|—|to)\s*\d+(?:\.\d+)?$/i.test(yieldRaw)) yieldRaw = `${yieldRaw} servings`;
    const yieldInfo = parseRecipeYieldInfo(yieldRaw);
    if (yieldInfo.servings !== undefined) merged.servings = yieldInfo.servings;
    if (yieldInfo.yieldLabel) merged.yieldLabel = yieldInfo.yieldLabel;
  }

  const cardNotes = cleanMultilineText(card.notes);
  if (cardNotes && cardNotes !== merged.description) {
    if (!merged.notes) merged.notes = cardNotes;
    else if (!merged.notes.includes(cardNotes)) merged.notes = `${merged.notes}\n\n${cardNotes}`;
  }
  const attribution = cleanPlainText(card.attribution);
  if (
    attribution &&
    attribution.toLowerCase() !== (merged.source || "").toLowerCase() &&
    !merged.callouts.some((callout) => callout.content === attribution)
  ) {
    merged.callouts = [...merged.callouts, { type: "note", title: "Source attribution", content: attribution }];
  }

  return merged;
}

function yamlScalarString(value: unknown, fallback: string, forceQuotes = true): string {
  const text =
    value === undefined || value === null || value === "" ? fallback : String(value);
  return yamlDump(text, {
    forceQuotes,
    quoteStyle: "double",
    lineWidth: -1,
  }).trim();
}

function yamlInlineScalarString(value: unknown, fallback: string): string {
  const text =
    value === undefined || value === null || value === "" ? fallback : String(value);
  const plain = yamlDump(text, {
    quoteStyle: "double",
    lineWidth: -1,
  }).trim();
  // js-yaml may emit a block scalar for multiline text. Embedded in a manually
  // assembled key/list line, force an escaped single-line double-quoted scalar
  // so continuation lines can never break YAML indentation.
  return plain.includes("\n")
    ? yamlScalarString(text, fallback, true)
    : plain;
}

function safeMarkdownHeading(value: unknown, fallback: string): string {
  const text =
    value === undefined || value === null || value === ""
      ? fallback
      : String(value);
  return (
    text
      .replace(/[\r\n]+/g, " ")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim() || fallback
  );
}

/**
 * Generate Obsidian Markdown with YAML frontmatter.
 * Frontmatter string scalars are serialized with js-yaml (the same YAML
 * serializer used by the canonical Markdown path), so quotes, backslashes,
 * control characters and multiline input round-trip safely.
 * ZERO-FABRICATION: Only outputs optional timing fields if they exist and are non-empty.
 */
export function generateMarkdown(recipe: Partial<GrabbedRecipeResult>): string {
  const rawTitle =
    recipe.title !== undefined && recipe.title !== null && recipe.title !== ""
      ? String(recipe.title)
      : "Untitled Recipe";
  const tags =
    Array.isArray(recipe.tags) && recipe.tags.length > 0
      ? recipe.tags
      : ["food/recipes"];
  const tagsStr = tags
    .map((tag) => `\n  - ${yamlInlineScalarString(tag, "food/recipes")}`)
    .join("");
  const rating =
    typeof recipe.rating === "number" && Number.isFinite(recipe.rating)
      ? recipe.rating
      : 0;
  let md = `---
title: ${yamlScalarString(rawTitle, "Untitled Recipe")}
tags:${tagsStr}
cuisine: ${yamlScalarString(recipe.cuisine, "General")}
category: ${yamlScalarString(recipe.category, "Main Course")}
difficulty: ${yamlScalarString(recipe.difficulty, "Medium")}
rating: ${rating}
${recipe.ratingSource ? `rating_source: ${yamlInlineScalarString(recipe.ratingSource, "")}` : ""}
`;

  if (recipe.prepTime) {
    md += `prep_time: ${yamlScalarString(recipe.prepTime, "")}\n`;
  }
  if (recipe.cookTime) {
    md += `cook_time: ${yamlScalarString(recipe.cookTime, "")}\n`;
  }
  if (recipe.totalTime) {
    md += `total_time: ${yamlScalarString(recipe.totalTime, "")}\n`;
  }
  if (
    typeof recipe.servings === "number" &&
    Number.isFinite(recipe.servings) &&
    !recipe.yieldLabel
  ) {
    md += `servings: ${recipe.servings}\n`;
  }
  if (recipe.yieldLabel) {
    md += `yield: ${yamlScalarString(recipe.yieldLabel, "")}\n`;
  }
  if (recipe.calories) {
    md += `calories: ${yamlScalarString(recipe.calories, "")}\n`;
  }

  md += `source: ${yamlScalarString(recipe.source, "Web Recipe Grabber")}\n`;
  if (recipe.image && recipe.image.trim()) {
    md += `image: ${yamlScalarString(recipe.image.trim(), "")}\n`;
  }
  md += `created: ${yamlScalarString(new Date().toISOString().split("T")[0], "")}
---

# ${safeMarkdownHeading(rawTitle, "Untitled Recipe")}

`;

  if (recipe.callouts && recipe.callouts.length > 0) {
    recipe.callouts.forEach((c) => {
      md += `> [!${c.type || "tip"}] ${c.title || "Chef Note"}\n> ${c.content}\n\n`;
    });
  }

  // ZERO-FABRICATION: only emit sections that actually contain source data.
  if (recipe.ingredients && recipe.ingredients.length > 0) {
    md += `## 🥘 Ingredients\n`;
    recipe.ingredients.forEach((ing) => {
      md += `${renderIngredientLine(ing, "[ ]")}\n`;
    });
    md += `\n`;
  }

  if (recipe.instructions && recipe.instructions.length > 0) {
    md += `## 🍳 Instructions\n`;
    recipe.instructions.forEach((inst, idx) => {
      md += `${idx + 1}. ${inst.text}\n`;
    });
    md += `\n`;
  }

  if (recipe.notes) {
    md += `## 💡 Notes & Chef Tips\n${recipe.notes}\n\n`;
  }

  return md;
}

/**
 * Finalizes normalization, completeness status and raw Markdown. A recipe is
 * complete only when it has usable ingredients and cooking instructions (and
 * no obviously page-contaminated ingredient blob). Missing source metadata is
 * never fabricated.
 */
function finalizeExtractionResult(
  result: GrabbedRecipeResult,
  metaTags: Record<string, string> = {},
  photographerNames: readonly string[] = [],
  recipeAuthorNames: readonly string[] = [],
  bylines: readonly string[] = [],
): GrabbedRecipeResult {
  const cleanIngredient = (ing: GrabbedRecipeResult["ingredients"][number]) => {
    const original = cleanPlainText(ing.original || ing.name || "");
    if (!original) return null;
    const parsed = parseIngredientLine(original);
    return {
      ...ing,
      original,
      amount: ing.amount !== undefined ? ing.amount : parsed.amount,
      unit: ing.unit !== undefined ? ing.unit : parsed.unit,
      name: cleanPlainText(ing.name) || parsed.name || original,
    };
  };

  const ingredients = (result.ingredients || [])
    .map(cleanIngredient)
    .filter((ing) => Boolean(ing)) as GrabbedRecipeResult["ingredients"];

  const rawChoices = Array.isArray(result.ingredientChoices) ? result.ingredientChoices : [];
  const ingredientChoices = rawChoices
    .map((choice) => ({
      label: cleanPlainText(choice.label) || "Ingredient choice",
      options: (Array.isArray(choice.options) ? choice.options : [])
        .map((option) => ({
          label: cleanPlainText(option.label) || "Option",
          ingredients: (Array.isArray(option.ingredients) ? option.ingredients : [])
            .map(cleanIngredient)
            .filter((ing) => Boolean(ing)) as GrabbedRecipeResult["ingredients"],
        }))
        .filter((option) => option.ingredients.length > 0 && option.label),
    }))
    .filter((choice) => choice.options.length >= 2);

  const instructions = (result.instructions || [])
    .map((step, index) => ({
      ...step,
      stepNumber: index + 1,
      text: cleanPlainText(step.text),
    }))
    .filter((step) => Boolean(step.text));

  let description = cleanPlainText(result.description || metaTags.description || "");
  let notes = cleanMultilineText(result.notes);
  if (notes && notes === description) notes = "";
  if (!description && metaTags.description) description = cleanPlainText(metaTags.description);

  const callouts = (result.callouts || [])
    .map((callout) => ({
      type: callout.type || "note",
      ...(callout.title ? { title: cleanPlainText(callout.title) } : {}),
      content: cleanMultilineText(callout.content),
    }))
    .filter(
      (callout): callout is GrabbedRecipeResult["callouts"][number] =>
        Boolean(callout.content) && callout.content !== description
    );

  const title = cleanPlainText(result.title) || cleanPlainText(metaTags.title) || "Imported Recipe";
  const source = cleanPlainText(result.source) || cleanPlainText(metaTags.siteName) || "Imported Recipe";
  const author = cleanPlainText(result.author) || cleanPlainText(metaTags.author);
  const authorEvidence: ShisoAuthorEvidence[] = [];
  const pushAuthorEvidence = (nameRaw: unknown, sourceKind: ShisoAuthorEvidence["source"]) => {
    const name = cleanPlainText(nameRaw);
    if (!name || name.length > 240) return;
    if (authorEvidence.some((entry) => entry.name.toLowerCase() === name.toLowerCase() && entry.source === sourceKind)) return;
    authorEvidence.push({ name, source: sourceKind });
  };
  for (const name of bylines) pushAuthorEvidence(name, "visible_byline");
  if (Array.isArray(result.authorEvidence)) {
    for (const entry of result.authorEvidence) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.source !== "json_ld_author" && entry.source !== "meta_author" && entry.source !== "visible_byline") continue;
      pushAuthorEvidence(entry.name, entry.source);
    }
  }
  const photographerSet = new Set(photographerNames.map((name) => normalizeCreditName(name)).filter(Boolean));
  const recipeAuthorSet = new Set(recipeAuthorNames.map((name) => normalizeCreditName(name)).filter(Boolean));
  const metaAuthorName = cleanPlainText(metaTags.author);
  if (metaAuthorName) {
    const metaNorm = normalizeCreditName(metaAuthorName);
    const isPhotographerCredit = photographerSet.has(metaNorm);
    const isDualRoleAuthor = recipeAuthorSet.has(metaNorm);
    const hasOtherRecipeAuthor = Array.isArray(result.authorEvidence) && result.authorEvidence.some((entry) => entry.source === "json_ld_author" && normalizeCreditName(entry.name) !== metaNorm);
    if (!(isPhotographerCredit && hasOtherRecipeAuthor && !isDualRoleAuthor)) {
      pushAuthorEvidence(metaTags.author, "meta_author");
    }
  }
  // A site credit matching the declared publisher is not a second person.
  const publisher = normalizeCreditName(metaTags.siteName || source);
  const personalEvidence = authorEvidence.filter(entry => !bylines.length
    || normalizeCreditName(entry.name) !== publisher || entry.source === "visible_byline");
  const orderedAuthorEvidence = [
    ...personalEvidence.filter((entry) => entry.source === "json_ld_author"),
    ...personalEvidence.filter((entry) => entry.source !== "json_ld_author"),
  ];
  const resolvedAuthor = orderedAuthorEvidence[0]?.name ?? (author || undefined);
  const rawDefaulted = Array.isArray(result.defaultedMetadata) ? result.defaultedMetadata : [];
  const defaultedMetadata = [...new Set(rawDefaulted.filter(
    (field): field is "category" | "cuisine" | "difficulty" =>
      field === "category" || field === "cuisine" || field === "difficulty",
  ))];
  const image = cleanPlainText(result.image) || cleanPlainText(metaTags.image);

  const hasChoiceIngredients = ingredientChoices.some((choice) =>
    choice.options.some((option) => option.ingredients.length > 0)
  );
  const issues: string[] = [];
  if (!title || /^untitled recipe$/i.test(title)) {
    issues.push("Recipe title could not be identified.");
  }
  if (ingredients.length === 0 && !hasChoiceIngredients) {
    issues.push("No ingredients were extracted.");
  }
  if (instructions.length === 0) {
    issues.push("No cooking instructions were extracted.");
  }
  if (
    ingredients.some(
      (ing) =>
        ing.original.length > 600 ||
        /\bskip to content\b|\ball rights reserved\b|\bprivacy policy\b/i.test(ing.original)
    )
  ) {
    issues.push("Some ingredient text appears to contain webpage text rather than recipe ingredients.");
  }
  if (instructions.some((step) => step.text.length > 5000)) {
    issues.push("Some instruction text appears unusually large and may include unrelated page content.");
  }

  const finalized: GrabbedRecipeResult = {
    ...result,
    title,
    description,
    source,
    ...(resolvedAuthor ? { author: resolvedAuthor } : {}),
    ...(orderedAuthorEvidence.length > 0 ? { authorEvidence: orderedAuthorEvidence } : {}),
    ...(defaultedMetadata.length > 0 ? { defaultedMetadata } : {}),
    image,
    ingredients,
    instructions,
    callouts,
    notes,
    extractionStatus: issues.length > 0 ? "incomplete" : "complete",
    extractionIssues: issues,
  };
  if (!resolvedAuthor) delete finalized.author;
  if (orderedAuthorEvidence.length === 0) delete finalized.authorEvidence;
  if (defaultedMetadata.length === 0) delete finalized.defaultedMetadata;
  if (ingredientChoices.length > 0) finalized.ingredientChoices = ingredientChoices;
  else delete finalized.ingredientChoices;
  finalized.rawMarkdown = generateMarkdown(finalized);
  return finalized;
}

function classifyTextSectionHeading(line: string): "ingredients" | "instructions" | "notes" | null {
  const cleaned = line
    .replace(/^#{1,6}\s*/, "")
    .replace(/^\*\*|\*\*$/g, "")
    .replace(/[:：]\s*$/, "")
    .replace(/[*_`]/g, "")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;
  if (/^(?:ingredients?|what you(?:'|’)ll need|you will need)$/.test(cleaned)) return "ingredients";
  if (/^(?:instructions?|directions?|method|steps?|preparation|how to make(?: it)?)$/.test(cleaned)) {
    return "instructions";
  }
  if (/^(?:notes?|tips?|recipe notes|chef'?s notes|cook'?s notes|variations?)$/.test(cleaned)) {
    return "notes";
  }
  return null;
}

function looksLikeIngredientLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^[-*+•]\s+/.test(trimmed)) return true;
  const withoutBullet = trimmed.replace(/^[-*+•]\s*/, "");
  if (/^(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞])(?:\s*[-–]\s*\d+(?:\.\d+)?)?\s*(?:cups?|tbsp|tablespoons?|tsp|teaspoons?|g\b|kg|oz|ounces?|lb|lbs|pounds?|cloves?|pinch|handfuls?|cans?|slices?|bunch(?:es)?|sprigs?|stalks?|packages?|pkg|ml|l\b)\b/i.test(withoutBullet)) {
    return true;
  }
  if (
    /^(?:\d+(?:\.\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞])\s+(?:large|medium|small|ripe|fresh|whole|dried)?\s*(?:eggs?|onions?|garlic|lemons?|limes?|chickens?|tomatoes?|potatoes?|bananas?)\b/i.test(
      withoutBullet
    )
  ) {
    return true;
  }
  return false;
}

function buildHeuristicRecipe(
  rawText: string | undefined,
  metaTags: Record<string, string>,
  siteName: string,
  url: string | undefined,
  htmlSource: boolean
): GrabbedRecipeResult {
  const text = decodeHtmlEntities(rawText || "").replace(/\r\n?/g, "\n");
  const rawLines = text.split("\n");
  let title = cleanPlainText(metaTags.title);
  let section: "intro" | "ingredients" | "instructions" | "notes" = "intro";
  const ingredients: GrabbedRecipeResult["ingredients"] = [];
  const instructionTexts: string[] = [];
  const noteLines: string[] = [];
  let instructedParagraph = "";

  const flushInstruction = () => {
    const cleaned = cleanPlainText(instructedParagraph);
    if (cleaned) instructionTexts.push(cleaned);
    instructedParagraph = "";
  };

  let titleConsumed = Boolean(title);
  for (const rawLine of rawLines) {
    const collapsed = rawLine.replace(/[\s\u00a0]+/g, " ").trim();
    if (!collapsed) {
      if (section === "instructions") flushInstruction();
      continue;
    }
    const heading = classifyTextSectionHeading(collapsed);
    if (heading) {
      flushInstruction();
      section = heading;
      continue;
    }
    const cleanedLine = collapsed.replace(/^#{1,6}\s*/, "").replace(/\*\*(.*?)\*\*/g, "$1").trim();
    if (!titleConsumed) {
      if (!looksLikeIngredientLine(cleanedLine) && !/^\d+[.)]\s+/.test(cleanedLine)) {
        title = cleanPlainText(cleanedLine);
        titleConsumed = true;
        continue;
      }
      titleConsumed = true;
    }

    if (section === "intro") {
      if (/^\d+[.)]\s+/.test(cleanedLine) && !looksLikeIngredientLine(cleanedLine)) {
        section = "instructions";
      } else if (looksLikeIngredientLine(cleanedLine)) {
        const cleaned = cleanedLine.replace(/^[-*+•]\s*(\[[ xX]\]\s*)?/, "").trim();
        if (cleaned) ingredients.push(formatIngredientLine(cleaned));
        continue;
      } else {
        continue;
      }
    }

    if (section === "ingredients") {
      const cleaned = cleanedLine.replace(/^[-*+•]\s*(\[[ xX]\]\s*)?/, "").trim();
      if (cleaned) ingredients.push(formatIngredientLine(cleaned));
    } else if (section === "instructions") {
      const numbered = cleanedLine.match(/^\d+[.)]\s*(.*)$/);
      const bullet = cleanedLine.match(/^[-*•]\s+(.*)$/);
      if (numbered) {
        flushInstruction();
        instructedParagraph = numbered[1].trim();
      } else if (bullet) {
        flushInstruction();
        instructedParagraph = bullet[1].trim();
      } else if (instructedParagraph) {
        // Preserve visible paragraph boundaries: a new capitalized sentence
        // after completed punctuation begins a separate authored step.
        if (/[.!?]["')\]]?$/.test(instructedParagraph) && /^[A-Z0-9]/.test(cleanedLine)) {
          flushInstruction();
          instructedParagraph = cleanedLine;
        } else {
          instructedParagraph = `${instructedParagraph} ${cleanedLine}`;
        }
      } else {
        instructedParagraph = cleanedLine;
      }
    } else if (section === "notes") {
      const cleaned = cleanedLine.replace(/^[-*•]\s*/, "").trim();
      if (cleaned) noteLines.push(cleaned);
    }
  }
  flushInstruction();

  const yieldLine = text.match(/^\s*(?:servings?|yield|serves|makes)\s*[:\-]\s*(.+)$/im);
  const yieldInfo = yieldLine ? parseRecipeYieldInfo(yieldLine[1].trim()) : {};
  const visibleTimings = extractVisibleTimings(text);

  const fallback: GrabbedRecipeResult = {
    title: title || "Custom Imported Recipe",
    description: cleanPlainText(metaTags.description),
    cuisine: "General",
    category: "Main Course",
    difficulty: "Medium",
    defaultedMetadata: ["category", "cuisine", "difficulty"],
    prepTime: visibleTimings.prepTime,
    cookTime: visibleTimings.cookTime,
    totalTime: visibleTimings.totalTime,
    servings: yieldInfo.servings,
    ...(yieldInfo.yieldLabel ? { yieldLabel: yieldInfo.yieldLabel } : {}),
    rating: 0,
    source: cleanPlainText(metaTags.siteName) || cleanPlainText(siteName) || "Imported Recipe",
    sourceUrl: url,
    image: cleanPlainText(metaTags.image),
    tags: ["food/recipes", "imported"],
    ingredients,
    instructions: instructionTexts.map((step, index) => ({ stepNumber: index + 1, text: step })),
    callouts: [],
    notes: noteLines.join("\n"),
    rawMarkdown: "",
    extractionMethod: htmlSource ? "heuristic:html" : "heuristic:text",
  };

  return finalizeExtractionResult(fallback, metaTags);
}

/**
 * Provider-neutral structured schema for web recipe extraction. Mirrors the prior
 * Gemini-native schema exactly: field names, types (including INTEGER for
 * `servings` and `stepNumber`), nested arrays/objects, enum constraints, and the
 * root + nested `required` sets.
 */
function buildSchema(): AiJsonSchema {
  return {
    type: "object",
    properties: {
      title: { type: "string" },
      description: { type: "string" },
      cuisine: { type: "string" },
      category: { type: "string" },
      difficulty: { type: "string", enum: ["Easy", "Medium", "Hard"] },
      prepTime: { type: "string" },
      cookTime: { type: "string" },
      totalTime: { type: "string" },
      servings: { type: "integer" },
      calories: { type: "string" },
      rating: { type: "number" },
      source: { type: "string" },
      image: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
      ingredients: {
        type: "array",
        items: {
          type: "object",
          properties: {
            original: { type: "string" },
            amount: { type: "number" },
            unit: { type: "string" },
            name: { type: "string" },
            note: { type: "string" },
          },
          required: ["original", "name"],
        },
      },
      instructions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            stepNumber: { type: "integer" },
            text: { type: "string" },
            timerMinutes: { type: "number" },
          },
          required: ["stepNumber", "text"],
        },
      },
      callouts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["tip", "warning", "info", "note", "important"] },
            title: { type: "string" },
            content: { type: "string" },
          },
          required: ["type", "content"],
        },
      },
      notes: { type: "string" },
    },
    required: ["title", "cuisine", "category", "ingredients", "instructions"],
  };
}

/**
 * Normalizes a provider-structured recipe object into a `GrabbedRecipeResult`,
 * applying the same zero-fabrication defaults the previous direct-Gemini path
 * used (image/source/tag fallback, empty-String for absent fields, `undefined`
 * for an invalid/absent servings yield, and the YAML Markdown generation).
 * This runs downstream of the (already validated) provider output; it never
 * invents source URLs or fabricates missing metadata.
 */
function buildAiRecipeResult(
  parsed: Record<string, any>,
  metaTags: Record<string, string>,
  siteName: string,
  url?: string,
  sourceUrl?: string
): GrabbedRecipeResult {
  const image = cleanPlainText(parsed.image) || cleanPlainText(metaTags.image);
  const source =
    cleanPlainText(parsed.source) ||
    cleanPlainText(metaTags.siteName) ||
    cleanPlainText(siteName) ||
    "Web Grabber";
  const rawTags = Array.isArray(parsed.tags) ? parsed.tags : [];
  const tags = Array.from(new Set(rawTags.map((tag: any) => cleanPlainText(tag)).filter(Boolean)));
  const ingredients = (Array.isArray(parsed.ingredients) ? parsed.ingredients : [])
    .map((ing: any) => {
      if (!ing || typeof ing !== "object") return null;
      const original = cleanPlainText(ing.original || ing.name || "");
      if (!original) return null;
      return {
        ...ing,
        original,
        ...(ing.name !== undefined ? { name: cleanPlainText(ing.name) || original } : { name: original }),
        ...(ing.unit !== undefined ? { unit: cleanPlainText(ing.unit) } : {}),
      };
    })
    .filter(Boolean);
  const instructions = (Array.isArray(parsed.instructions) ? parsed.instructions : [])
    .map((step: any, index: number) => ({
      ...(step && typeof step === "object" ? step : {}),
      stepNumber: index + 1,
      text: cleanPlainText(step?.text || ""),
    }))
    .filter((step: any) => Boolean(step.text));
  const callouts = (Array.isArray(parsed.callouts) ? parsed.callouts : [])
    .map((callout: any) => ({
      type: callout?.type || "note",
      ...(callout?.title ? { title: cleanPlainText(callout.title) } : {}),
      content: cleanMultilineText(callout?.content || ""),
    }))
    .filter((callout: any) => Boolean(callout.content));

  const aiCuisine = cleanPlainText(parsed.cuisine);
  const aiCategory = cleanPlainText(parsed.category);
  const aiDifficulty =
    parsed.difficulty === "Easy" || parsed.difficulty === "Medium" || parsed.difficulty === "Hard"
      ? parsed.difficulty as "Easy" | "Medium" | "Hard"
      : undefined;
  const defaultedMetadata: Array<"category" | "cuisine" | "difficulty"> = [];
  if (!aiCuisine) defaultedMetadata.push("cuisine");
  if (!aiCategory) defaultedMetadata.push("category");
  if (!aiDifficulty) defaultedMetadata.push("difficulty");
  // Model-extracted author text is NOT reliable authorship evidence. Only the
  // source page's own meta author is retained here.
  const metaAuthor = cleanPlainText(metaTags.author);
  return {
    title: cleanPlainText(parsed.title) || cleanPlainText(metaTags.title) || "Imported Recipe",
    description: cleanPlainText(parsed.description) || cleanPlainText(metaTags.description),
    cuisine: aiCuisine || "General",
    category: aiCategory || "Main Course",
    difficulty: aiDifficulty || "Medium",
    ...(defaultedMetadata.length > 0 ? { defaultedMetadata } : {}),
    prepTime: cleanPlainText(parsed.prepTime),
    cookTime: cleanPlainText(parsed.cookTime),
    totalTime: cleanPlainText(parsed.totalTime),
    servings:
      typeof parsed.servings === "number" && Number.isFinite(parsed.servings) && parsed.servings > 0
        ? Math.round(parsed.servings)
        : undefined,
    calories: cleanPlainText(parsed.calories),
    rating: typeof parsed.rating === "number" && Number.isFinite(parsed.rating) ? parsed.rating : 0,
    source,
    sourceUrl: sourceUrl ?? url,
    ...(metaAuthor
      ? { author: metaAuthor, authorEvidence: [{ name: metaAuthor, source: "meta_author" as const }] }
      : {}),
    image,
    tags: tags.length > 0 ? tags : ["food/recipes"],
    ingredients,
    instructions,
    callouts,
    notes: cleanMultilineText(parsed.notes),
    rawMarkdown: "",
    extractionMethod: "ai",
  };
}

function mergeDeterministicIntoAi(
  aiResult: GrabbedRecipeResult,
  deterministic: GrabbedRecipeResult
): GrabbedRecipeResult {
  const merged: GrabbedRecipeResult = { ...aiResult };

  if (deterministic.ingredientChoices && deterministic.ingredientChoices.length > 0) {
    merged.ingredients = deterministic.ingredients;
    merged.ingredientChoices = deterministic.ingredientChoices;
  } else if (merged.ingredients.length === 0 && deterministic.ingredients.length > 0) {
    merged.ingredients = deterministic.ingredients;
  }
  if (merged.instructions.length === 0 && deterministic.instructions.length > 0) {
    merged.instructions = deterministic.instructions;
  }
  if (!merged.description) merged.description = deterministic.description;
  if (!merged.prepTime) merged.prepTime = deterministic.prepTime;
  if (!merged.cookTime) merged.cookTime = deterministic.cookTime;
  if (!merged.totalTime) merged.totalTime = deterministic.totalTime;
  if (merged.servings === undefined && deterministic.servings !== undefined) merged.servings = deterministic.servings;
  if (!merged.yieldLabel && deterministic.yieldLabel) merged.yieldLabel = deterministic.yieldLabel;
  if (!merged.image) merged.image = deterministic.image;
  if (!merged.notes && deterministic.notes) merged.notes = deterministic.notes;
  if (merged.callouts.length === 0 && deterministic.callouts.length > 0) {
    merged.callouts = deterministic.callouts;
  } else if (deterministic.callouts.length > 0) {
    for (const callout of deterministic.callouts) {
      if (!merged.callouts.some((existing) => existing.content === callout.content)) {
        merged.callouts.push(callout);
      }
    }
  }
  if (!merged.source || /^web grabber$/i.test(merged.source)) {
    merged.source = deterministic.source || merged.source;
  }
  const defaulted = new Set(merged.defaultedMetadata ?? []);
  const deterministicDefaulted = new Set(deterministic.defaultedMetadata ?? []);
  if (defaulted.has("cuisine") && !deterministicDefaulted.has("cuisine") && deterministic.cuisine) {
    merged.cuisine = deterministic.cuisine;
    defaulted.delete("cuisine");
  }
  if (defaulted.has("category") && !deterministicDefaulted.has("category") && deterministic.category) {
    merged.category = deterministic.category;
    defaulted.delete("category");
  }
  if (defaulted.has("difficulty") && !deterministicDefaulted.has("difficulty") && deterministic.difficulty) {
    merged.difficulty = deterministic.difficulty;
    defaulted.delete("difficulty");
  }
  if (defaulted.size > 0) merged.defaultedMetadata = [...defaulted];
  else delete merged.defaultedMetadata;

  const evidence: ShisoAuthorEvidence[] = [];
  const pushEvidence = (entry: unknown) => {
    if (!entry || typeof entry !== "object") return;
    const row = entry as { name?: unknown; source?: unknown };
    const name = cleanPlainText(row.name);
    if (!name || name.length > 240) return;
    if (row.source !== "json_ld_author" && row.source !== "meta_author" && row.source !== "visible_byline") return;
    if (evidence.some((existing) => existing.name.toLowerCase() === name.toLowerCase() && existing.source === row.source)) return;
    evidence.push({ name, source: row.source });
  };
  for (const entry of merged.authorEvidence ?? []) pushEvidence(entry);
  for (const entry of deterministic.authorEvidence ?? []) pushEvidence(entry);
  if (evidence.length > 0) {
    const ordered = [
      ...evidence.filter((entry) => entry.source === "json_ld_author"),
      ...evidence.filter((entry) => entry.source !== "json_ld_author"),
    ];
    merged.authorEvidence = ordered;
    merged.author = ordered[0]!.name;
  } else {
    delete merged.authorEvidence;
  }
  return merged;
}

/** Fills only timing fields the structured result left empty, from explicit text labels. */
function applyVisibleTimingFallback(
  result: GrabbedRecipeResult,
  visibleText: string
): GrabbedRecipeResult {
  const timings = extractVisibleTimings(visibleText);
  let changed = false;
  const next = { ...result };
  for (const key of ["prepTime", "cookTime", "totalTime"] as const) {
    if (!next[key] && timings[key]) {
      next[key] = timings[key];
      changed = true;
    }
  }
  return changed ? next : result;
}

/**
 * Main grabber engine supporting { url, html, rawText } inputs.
 * Priority: deterministic JSON-LD + recipe-card markup -> AI provider (only
 * when deterministic extraction is incomplete) -> pasted-text/HTML fallback.
 */
export async function grabRecipeFromWeb(params: {
  url?: string;
  rawText?: string;
  html?: string;
}, userSelection?: SelectionInput): Promise<GrabbedRecipeResult> {
  const { url, rawText } = params;
  let htmlContent = params.html || "";
  let siteName = "";
  let effectiveSourceUrl = url;

  // 1. Fetch web page securely if URL provided and HTML not already supplied
  if (url && !htmlContent) {
    const fetchResult = await safeFetchHtml(url);
    htmlContent = fetchResult.html;
    effectiveSourceUrl = fetchResult.finalUrl;
  }
  if (effectiveSourceUrl) {
    try {
      siteName = new URL(effectiveSourceUrl).hostname.replace(/^www\./, "");
    } catch {
      siteName = "";
    }
  }

  // 2. Extract metadata and deterministic structured sources if HTML is present
  const jsonLdList = htmlContent ? extractJsonLd(htmlContent) : [];
  const metaTags = htmlContent ? extractMetaTags(htmlContent) : {};
  const preferredSiteName = cleanPlainText(metaTags.siteName) || siteName;
  const cleanedText = htmlContent ? cleanHtmlToText(htmlContent) : decodeHtmlEntities(rawText || "");
  const photographerNames = htmlContent ? extractPhotographerNames(cleanedText) : [];
  const bylines = htmlContent ? visibleRecipeBylines(htmlContent) : [];
  const recipeAuthorNames = htmlContent ? extractRecipeAuthorNames(cleanedText) : [];

  let deterministicResult: GrabbedRecipeResult | null = null;
  if (htmlContent) {
    const card = extractRecipeCard(htmlContent);
    if (jsonLdList.length > 0) {
      const jsonLdResult = parseRecipeFromJsonLd(jsonLdList, effectiveSourceUrl, preferredSiteName, photographerNames, metaTags.author || "", recipeAuthorNames);
      if (jsonLdResult) {
        jsonLdResult.extractionMethod = "json-ld";
        deterministicResult = mergeCardIntoResult(jsonLdResult, card, metaTags, photographerNames);
      }
    }
    if (!deterministicResult && card) {
      deterministicResult = buildResultFromCard(card, metaTags, preferredSiteName, effectiveSourceUrl);
    }
    if (deterministicResult) {
      deterministicResult = applyVisibleTimingFallback(deterministicResult, cleanedText);
      deterministicResult = finalizeExtractionResult(deterministicResult, metaTags, photographerNames, recipeAuthorNames, bylines);
      // Deterministic structured data is sufficient: avoid unnecessary AI calls.
      if (deterministicResult.extractionStatus === "complete") {
        return deterministicResult;
      }
    }
  }

  // Structured pasted text with explicit Ingredients and Instructions sections
  // is deterministically sufficient and does not need a provider call. Less
  // structured paste input still uses the existing AI path before heuristic
  // fallback.
  if (!htmlContent && rawText) {
    const explicitSections = new Set(
      rawText
        .split(/\r?\n/)
        .map((line) => classifyTextSectionHeading(line))
        .filter(Boolean)
    );
    if (explicitSections.has("ingredients") && explicitSections.has("instructions")) {
      const pasted = buildHeuristicRecipe(
        rawText,
        metaTags,
        preferredSiteName,
        effectiveSourceUrl,
        false
      );
      if (pasted.extractionStatus === "complete") return pasted;
    }
  }

  // 3. AI structured extraction is invoked only when source content exists and
  // deterministic extraction did not produce a complete recipe.
  let providerFailure = false;
  if (cleanedText.length > 0 || Object.keys(metaTags).length > 0) {
    const prompt = `${culinaryExpertiseBlock()}

You are an expert culinary chef and Recipe Markdown archivist for The Kitchen Codex.
Extract this recipe into an accurate, structured JSON recipe object tailored for a local recipe Vault.

Available Data:
- Source URL: ${effectiveSourceUrl || "None provided"}
- Page Meta: ${JSON.stringify(metaTags)}
- JSON-LD Schemas found: ${JSON.stringify(jsonLdList.slice(0, 3))}
- Page Text Content:
"""
${cleanedText.slice(0, 24000)}
"""

REQUIREMENTS:
1. Extract the true title of the recipe (clean of website prefixes like "Best Ever..." or "| Serious Eats").
2. Extract cuisine (e.g. Italian, Mexican, French, Thai, Japanese, American, Indian, etc.) and category (e.g. Dinner, Lunch, Breakfast, Dessert, Soup, Side Dish, Baking).
3. Extract prepTime, cookTime, and totalTime with clear units (e.g. "15 mins", "45 mins") ONLY if present in source text. Do NOT invent or guess timing if missing.
4. Extract servings as an integer number only when the source gives an exact count. Never invent servings.
5. Extract difficulty: "Easy", "Medium", or "Hard".
6. Extract ingredients: for each ingredient, preserve the original line, amount as number (or null), unit (e.g. "tbsp", "cups", "g", "cloves"), and clean name. Do NOT include brackets or wikilinks. Preserve authored alternatives and section notes instead of merging them silently.
7. Extract instructions: sequential steps with stepNumber and text. Preserve section structure and skip abbreviated summary repeats. If a step involves a specific timer duration, extract timerMinutes as number.
8. Extract callouts: culinary tips or warnings (type: "tip", "warning", "note", "important") only when present in source. Do not repeat the description.
9. Extract high-quality food image URL if present in meta or schema.
10. Generate tags like "food/recipes", "cuisine/italian", "dinner", etc.`;

    try {
      const { result } = await runWithAiFallback<GrabbedRecipeResult>({
        candidates: resolveRoleCandidates("recipeGrabber", undefined, userSelection),
        requiredCapabilities: ["structuredOutput"],
        retry: {
          maxAttemptsPerCandidate: 2,
          backoffMs: 600,
          retryableCodes: ["RATE_LIMIT", "UNAVAILABLE", "TIMEOUT", "INVALID_RESPONSE"],
        },
        run: (candidate) =>
          candidate.provider
            .generateStructured<Record<string, any>>(prompt, buildSchema(), {
              model: candidate.model,
              temperature: 0.1,
              providerOptions: { thinkingConfig: { thinkingLevel: "MINIMAL" } },
            })
            .then((parsed) => buildAiRecipeResult(parsed, metaTags, preferredSiteName, url, effectiveSourceUrl)),
      });
      let aiResult = result;
      if (deterministicResult) {
        aiResult = mergeDeterministicIntoAi(aiResult, deterministicResult);
        aiResult.extractionMethod = `${deterministicResult.extractionMethod || "deterministic"}+ai`;
      } else {
        aiResult.extractionMethod = htmlContent ? "ai:html" : "ai:text";
      }
      aiResult = applyVisibleTimingFallback(aiResult, cleanedText);
      return finalizeExtractionResult(aiResult, metaTags, photographerNames, recipeAuthorNames, bylines);
    } catch (err: any) {
      // Total AI-chain failure. Emit sanitized per-attempt diagnostics + terminal
      // (never the raw provider exception / key / prompt / body), then fall through
      // to deterministic/heuristic recovery (zero-fabrication).
      if (err?.code !== "UNSUPPORTED_CAPABILITY") {
        providerFailure = true;
        const diags: ProviderDiagnostic[] = Array.isArray(err?.diagnostics) ? err.diagnostics : [];
        for (const d of diags) logFallbackAttempt(d);
        logModelAttempt("grab", typeof err?.model === "string" ? err.model : "<unknown>", err);
      }
    }
  }

  // 4. Partial deterministic result: preserve useful recovered fields with an
  // honest incomplete status (never presented as a successfully complete recipe).
  if (deterministicResult) {
    const partial = finalizeExtractionResult(
      applyVisibleTimingFallback(deterministicResult, cleanedText),
      metaTags, photographerNames, recipeAuthorNames, bylines
    );
    if (providerFailure) partial.providerFailure = true;
    return partial;
  }

  // 5. Pasted-text / HTML heuristic fallback.
  if (rawText || cleanedText || metaTags.title) {
    const heuristic = buildHeuristicRecipe(
      rawText ?? cleanedText,
      metaTags,
      preferredSiteName,
      effectiveSourceUrl,
      Boolean(htmlContent && !rawText)
    );
    if (providerFailure) heuristic.providerFailure = true;
    return bylines.length ? finalizeExtractionResult(heuristic, metaTags, photographerNames, recipeAuthorNames, bylines) : heuristic;
  }

  throw new Error("Could not extract recipe content from the provided website or text. Please verify the URL or paste the recipe text directly.");
}
