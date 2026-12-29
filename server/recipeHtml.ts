/**
 * Lightweight deterministic helpers for recipe HTML extraction.
 *
 * This is intentionally not a browser/DOM dependency: it provides only the
 * tolerant tree walk and text boundaries needed to read recipe cards that
 * publish their recipe as microdata or common plugin markup (Jetpack, WP
 * Recipe Maker, Tasty Recipes / Mediavine Create), while preserving authored
 * ingredient lines, paragraphs, sections and notes.
 */

export interface HtmlNode {
  type: "element" | "text";
  tag?: string;
  attrs?: Record<string, string>;
  children: HtmlNode[];
  text?: string;
}

export interface RecipeCardIngredientGroup {
  name: string;
  ingredients: string[];
}

export interface RecipeCardInstructionGroup {
  name: string;
  steps: string[];
}

export interface RecipeCardData {
  kind: "wprm" | "jetpack" | "microdata" | "tasty-recipes" | "semantic";
  title?: string;
  description?: string;
  attribution?: string;
  image?: string;
  prepTime?: string;
  cookTime?: string;
  totalTime?: string;
  yieldRaw?: string;
  ingredients: string[];
  ingredientGroups: RecipeCardIngredientGroup[];
  instructions: string[];
  instructionGroups: RecipeCardInstructionGroup[];
  notes?: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  zwnj: "",
  zwj: "",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  sbquo: "‚",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  bull: "•",
  middot: "·",
  prime: "′",
  Prime: "″",
  permil: "‰",
  dagger: "†",
  Dagger: "‡",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  frac13: "⅓",
  frac23: "⅔",
  frac18: "⅛",
  frac38: "⅜",
  frac58: "⅝",
  frac78: "⅞",
  sup1: "¹",
  sup2: "²",
  sup3: "³",
  half: "½",
  larr: "←",
  rarr: "→",
  harr: "↔",
  hearts: "♥",
  check: "✓",
  aacute: "á",
  Aacute: "Á",
  agrave: "à",
  Agrave: "À",
  acirc: "â",
  Acirc: "Â",
  auml: "ä",
  Auml: "Ä",
  aring: "å",
  Aring: "Å",
  aelig: "æ",
  AElig: "Æ",
  ccedil: "ç",
  Ccedil: "Ç",
  eacute: "é",
  Eacute: "É",
  egrave: "è",
  Egrave: "È",
  ecirc: "ê",
  Ecirc: "Ê",
  euml: "ë",
  Euml: "Ë",
  iacute: "í",
  Iacute: "Í",
  igrave: "ì",
  Igrave: "Ì",
  icirc: "î",
  Icirc: "Î",
  iuml: "ï",
  Iuml: "Ï",
  ntilde: "ñ",
  Ntilde: "Ñ",
  oacute: "ó",
  Oacute: "Ó",
  ograve: "ò",
  Ograve: "Ò",
  ocirc: "ô",
  Ocirc: "Ô",
  otilde: "õ",
  Otilde: "Õ",
  ouml: "ö",
  Ouml: "Ö",
  oslash: "ø",
  Oslash: "Ø",
  oelig: "œ",
  OElig: "Œ",
  scaron: "š",
  Scaron: "Š",
  szlig: "ß",
  uacute: "ú",
  Uacute: "Ú",
  ugrave: "ù",
  Ugrave: "Ù",
  ucirc: "û",
  Ucirc: "Û",
  uuml: "ü",
  Uuml: "Ü",
  yacute: "ý",
  Yacute: "Ý",
  yuml: "ÿ",
  Yuml: "Ÿ",
};

const CP1252_NUMERIC: Record<number, string> = {
  128: "€", 130: "‚", 131: "ƒ", 132: "„", 133: "…", 134: "†", 135: "‡",
  136: "ˆ", 137: "‰", 138: "Š", 139: "‹", 140: "Œ", 142: "Ž", 145: "‘",
  146: "’", 147: "“", 148: "”", 149: "•", 150: "–", 151: "—", 152: "˜",
  153: "™", 154: "š", 155: "›", 156: "œ", 158: "ž", 159: "Ÿ",
};

function decodeEntityBody(body: string): string | null {
  if (body.startsWith("#")) {
    const hex = body[1] === "x" || body[1] === "X";
    const codePoint = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return null;
    if (codePoint >= 128 && codePoint <= 159) return CP1252_NUMERIC[codePoint] ?? String.fromCodePoint(codePoint);
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return null;
    }
  }
  return NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()] ?? null;
}

/** Decodes numeric and common named HTML entities, including double-encoded text. */
export function decodeHtmlEntities(value: string): string {
  if (!value) return "";
  let current = String(value);
  // Bounded passes handle source text like `&amp;#39;` without unbounded rewriting.
  for (let pass = 0; pass < 3; pass += 1) {
    const next = current.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, body) => {
      const decoded = decodeEntityBody(body);
      return decoded === null ? match : decoded;
    });
    if (next === current) break;
    current = next;
  }
  return current;
}

/** Normalizes whitespace, including NBSP and source line wrapping, into clean single spaces. */
export function normalizeWhitespace(value: string): string {
  return decodeHtmlEntities(value).replace(/[\s\u00a0]+/g, " ").trim();
}

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "param", "source", "track", "wbr",
]);

const RAW_SKIP_TAGS = new Set(["script", "style", "noscript", "svg", "template"]);

const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "div", "dl", "dd", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3",
  "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre",
  "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);

function parseAttributes(input: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    const name = match[1].toLowerCase();
    if (!name) continue;
    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeHtmlEntities(rawValue);
  }
  return attrs;
}

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start + 1; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function appendText(parent: HtmlNode, raw: string): void {
  if (!raw) return;
  const text = decodeHtmlEntities(raw);
  if (!text) return;
  const last = parent.children[parent.children.length - 1];
  if (last?.type === "text") {
    last.text = (last.text ?? "") + text;
  } else {
    parent.children.push({ type: "text", children: [], text });
  }
}

function closeIfTop(stack: HtmlNode[], tags: Set<string>): void {
  while (stack.length > 1 && stack[stack.length - 1].tag && tags.has(stack[stack.length - 1].tag!)) {
    stack.pop();
  }
}

/**
 * Tolerant lightweight HTML parser. It ignores unmatched closing tags so
 * malformed recipe cards never truncate at a stray `</p>`, and it auto-closes
 * paragraphs before block elements the way browsers do.
 */
export function parseHtmlDocument(html: string): HtmlNode {
  const root: HtmlNode = { type: "element", tag: "#root", attrs: {}, children: [] };
  const stack: HtmlNode[] = [root];
  const appendNode = (node: HtmlNode) => {
    stack[stack.length - 1].children.push(node);
  };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      appendText(stack[stack.length - 1], html.slice(i));
      break;
    }
    if (lt > i) appendText(stack[stack.length - 1], html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("<![CDATA[", lt)) {
      const end = html.indexOf("]]>", lt + 9);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const end = findTagEnd(html, lt);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    const end = findTagEnd(html, lt);
    if (end < 0) {
      appendText(stack[stack.length - 1], html.slice(lt));
      break;
    }
    const rawTag = html.slice(lt + 1, end).trim();
    const closing = rawTag.startsWith("/");
    let content = closing ? rawTag.slice(1).trim() : rawTag;
    const selfClosing = !closing && /\/\s*$/.test(content);
    if (selfClosing) content = content.replace(/\/\s*$/, "").trim();
    const nameMatch = content.match(/^([a-zA-Z][^\s/>]*)/);
    if (!nameMatch) {
      appendText(stack[stack.length - 1], html.slice(lt, end + 1));
      i = end + 1;
      continue;
    }
    const tag = nameMatch[1].toLowerCase();
    if (closing) {
      // Pop only when a matching open element exists; unmatched closing tags
      // (common in plugin/WordPress markup) are ignored instead of popping an
      // enclosing recipe container.
      for (let idx = stack.length - 1; idx > 0; idx -= 1) {
        if (stack[idx].tag === tag) {
          stack.length = idx;
          break;
        }
      }
      i = end + 1;
      continue;
    }

    const attrText = content.slice(nameMatch[0].length);
    const attrs = parseAttributes(attrText);
    if (RAW_SKIP_TAGS.has(tag)) {
      const closeRegex = new RegExp(`</${tag}\\s*>`, "ig");
      closeRegex.lastIndex = end + 1;
      const closeMatch = closeRegex.exec(html);
      appendNode({ type: "element", tag, attrs, children: [] });
      i = closeMatch ? closeMatch.index + closeMatch[0].length : html.length;
      continue;
    }

    if (tag === "p" || BLOCK_TAGS.has(tag)) closeIfTop(stack, new Set(["p"]));
    if (tag === "li") closeIfTop(stack, new Set(["li"]));
    if (tag === "dt" || tag === "dd") closeIfTop(stack, new Set(["dt", "dd"]));
    if (tag === "tr") closeIfTop(stack, new Set(["tr"]));
    if (tag === "td" || tag === "th") closeIfTop(stack, new Set(["td", "th"]));

    const node: HtmlNode = { type: "element", tag, attrs, children: [] };
    appendNode(node);
    if (!VOID_TAGS.has(tag) && !selfClosing) stack.push(node);
    i = end + 1;
  }
  return root;
}

export function getAttr(node: HtmlNode | null | undefined, name: string): string | undefined {
  if (!node || node.type !== "element" || !node.attrs) return undefined;
  return node.attrs[name.toLowerCase()];
}

export function classList(node: HtmlNode | null | undefined): string[] {
  const raw = getAttr(node, "class");
  return raw ? raw.split(/\s+/).filter(Boolean) : [];
}

export function hasClass(node: HtmlNode | null | undefined, name: string): boolean {
  return classList(node).includes(name);
}

export function hasClassContaining(node: HtmlNode | null | undefined, fragment: string): boolean {
  const lower = fragment.toLowerCase();
  return classList(node).some((entry) => entry.toLowerCase().includes(lower));
}

export function findAll(
  root: HtmlNode,
  predicate: (node: HtmlNode) => boolean,
): HtmlNode[] {
  const results: HtmlNode[] = [];
  const stack: HtmlNode[] = [...root.children].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "element" && predicate(node)) results.push(node);
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i]);
  }
  return results;
}

export function findFirst(
  root: HtmlNode,
  predicate: (node: HtmlNode) => boolean,
): HtmlNode | null {
  const stack: HtmlNode[] = [...root.children].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "element" && predicate(node)) return node;
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i]);
  }
  return null;
}

function isHiddenTextNode(node: HtmlNode): boolean {
  if (node.type !== "element") return false;
  const tag = node.tag ?? "";
  if (RAW_SKIP_TAGS.has(tag) || tag === "iframe" || tag === "object" || tag === "embed" || tag === "canvas" || tag === "input" || tag === "select" || tag === "option" || tag === "button") {
    return true;
  }
  if (getAttr(node, "aria-hidden") === "true") return true;
  const cls = classList(node).map((entry) => entry.toLowerCase());
  if (cls.some((entry) => entry === "sr-only" || entry === "screen-reader-text" || entry === "wprm-screen-reader-text" || entry === "wprm-checkbox-container" || entry === "wprm-checkbox-label")) {
    return true;
  }
  if (getAttr(node, "data-nosnippet") !== undefined) return true;
  return false;
}

function createsTextBoundary(node: HtmlNode): boolean {
  if (node.tag === "br") return true;
  if (node.tag && BLOCK_TAGS.has(node.tag)) return true;
  const style = getAttr(node, "style");
  return Boolean(style && /display\s*:\s*(?:block|flex|grid|list-item|table)/i.test(style));
}

function renderNode(node: HtmlNode, skip?: (node: HtmlNode) => boolean): string {
  if (node.type === "text") {
    return (node.text ?? "").replace(/[\s\u00a0]+/g, " ");
  }
  if (isHiddenTextNode(node)) return "";
  if (skip?.(node)) return "";
  if (node.tag === "br") return "\n";
  const inner = node.children.map((child) => renderNode(child, skip)).join("");
  if (createsTextBoundary(node)) return `\n${inner}\n`;
  return inner;
}

function normalizeRenderedLines(raw: string): string[] {
  return raw
    .replace(/\u00a0/g, " ")
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter(Boolean);
}

/** Returns meaningful text lines, preserving paragraph/list-boundary boundaries. */
export function textLines(node: HtmlNode | null | undefined): string[] {
  if (!node) return [];
  return normalizeRenderedLines(renderNode(node));
}

/** Returns normalized plain text, one authored block per line. */
export function textOf(node: HtmlNode | null | undefined): string {
  return textLines(node).join("\n");
}

function cleanLine(value: string): string {
  return normalizeWhitespace(value);
}

function cleanLabeledValue(text: string, labelPattern: RegExp): string {
  return cleanLine(text.replace(labelPattern, ""));
}

function firstNodeWithClass(root: HtmlNode, className: string): HtmlNode | null {
  return findFirst(root, (n) => hasClass(n, className));
}

function allNodesWithClass(root: HtmlNode, className: string): HtmlNode[] {
  return findAll(root, (n) => hasClass(n, className));
}

function cleanIngredientText(text: string): string {
  return cleanLine(text)
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();
}

function extractWprmIngredient(li: HtmlNode): string {
  const checkbox = findFirst(li, (n) => n.tag === "input" && hasClass(n, "wprm-checkbox"));
  const ariaLabel = getAttr(checkbox, "aria-label");
  if (ariaLabel && cleanIngredientText(ariaLabel)) return cleanIngredientText(ariaLabel);
  const amount = cleanLine(textOf(firstNodeWithClass(li, "wprm-recipe-ingredient-amount")));
  const unit = cleanLine(textOf(firstNodeWithClass(li, "wprm-recipe-ingredient-unit")));
  const name = cleanLine(textOf(firstNodeWithClass(li, "wprm-recipe-ingredient-name")));
  const notes = cleanLine(textOf(firstNodeWithClass(li, "wprm-recipe-ingredient-notes")));
  const joined = [amount, unit, name, notes].filter(Boolean).join(" ");
  return cleanIngredientText(joined || textOf(li));
}

function extractWprm(root: HtmlNode): RecipeCardData | null {
  const candidates = findAll(
    root,
    (n) =>
      (hasClass(n, "wprm-recipe") || hasClass(n, "wprm-recipe-container")) &&
      Boolean(findFirst(n, (child) => hasClass(child, "wprm-recipe-ingredients-container") || hasClass(child, "wprm-recipe-ingredients"))),
  );
  if (candidates.length === 0) return null;
  const container = candidates[0];

  const title = cleanLine(textOf(firstNodeWithClass(container, "wprm-recipe-name"))) || undefined;
  const description = cleanLine(textOf(firstNodeWithClass(container, "wprm-recipe-summary"))) || undefined;

  const imageContainer = firstNodeWithClass(container, "wprm-recipe-image");
  const imageNode =
    (imageContainer ? findFirst(imageContainer, (n) => n.tag === "img") : null) ??
    findFirst(container, (n) => n.tag === "img" && hasClass(n, "wprm-recipe-image"));
  const image = imageNode
    ? getAttr(imageNode, "src") || getAttr(imageNode, "data-src") || getAttr(imageNode, "data-lazy-src")
    : undefined;

  const ingredientsContainer =
    firstNodeWithClass(container, "wprm-recipe-ingredients-container") ??
    firstNodeWithClass(container, "wprm-recipe-ingredients");
  const ingredientGroups: RecipeCardIngredientGroup[] = [];
  if (ingredientsContainer) {
    const groups = allNodesWithClass(ingredientsContainer, "wprm-recipe-ingredient-group");
    if (groups.length > 0) {
      for (const group of groups) {
        const name = cleanLine(textOf(firstNodeWithClass(group, "wprm-recipe-group-name")));
        const ingredients = findAll(group, (n) => n.tag === "li" && hasClass(n, "wprm-recipe-ingredient"))
          .map(extractWprmIngredient)
          .filter(Boolean);
        if (ingredients.length > 0) ingredientGroups.push({ name, ingredients });
      }
    } else {
      const ingredients = findAll(ingredientsContainer, (n) => n.tag === "li" && hasClass(n, "wprm-recipe-ingredient"))
        .map(extractWprmIngredient)
        .filter(Boolean);
      if (ingredients.length > 0) ingredientGroups.push({ name: "", ingredients });
    }
  }

  const instructionsContainer =
    firstNodeWithClass(container, "wprm-recipe-instructions-container") ??
    firstNodeWithClass(container, "wprm-recipe-instructions");
  const instructionGroups: RecipeCardInstructionGroup[] = [];
  if (instructionsContainer) {
    const groups = allNodesWithClass(instructionsContainer, "wprm-recipe-instruction-group");
    if (groups.length > 0) {
      for (const group of groups) {
        const name = cleanLine(textOf(firstNodeWithClass(group, "wprm-recipe-group-name")));
        let stepNodes = allNodesWithClass(group, "wprm-recipe-instruction-text");
        if (stepNodes.length === 0) {
          stepNodes = findAll(group, (n) => n.tag === "li" && hasClass(n, "wprm-recipe-instruction"));
        }
        const steps = stepNodes.map((n) => cleanLine(textOf(n))).filter(Boolean);
        if (steps.length > 0) instructionGroups.push({ name, steps });
      }
    } else {
      let stepNodes = allNodesWithClass(instructionsContainer, "wprm-recipe-instruction-text");
      if (stepNodes.length === 0) {
        stepNodes = findAll(instructionsContainer, (n) => n.tag === "li" && hasClass(n, "wprm-recipe-instruction"));
      }
      const steps = stepNodes.map((n) => cleanLine(textOf(n))).filter(Boolean);
      if (steps.length > 0) instructionGroups.push({ name: "", steps });
    }
  }

  const notesNode = firstNodeWithClass(container, "wprm-recipe-notes");
  const notes = notesNode ? textLines(notesNode).join("\n") : undefined;

  const timeValue = (className: string, label: RegExp) => {
    const node = firstNodeWithClass(container, className);
    if (!node) return undefined;
    return cleanLabeledValue(textOf(node), label) || undefined;
  };
  const prepTime = timeValue("wprm-recipe-prep-time-container", /^\s*prep(?:aration)?\s*time\s*[:\-]?\s*/i);
  const cookTime = timeValue("wprm-recipe-cook-time-container", /^\s*cook(?:ing)?\s*time\s*[:\-]?\s*/i);
  const totalTime = timeValue("wprm-recipe-total-time-container", /^\s*total\s*time\s*[:\-]?\s*/i);

  let yieldRaw: string | undefined;
  const servingsNode = firstNodeWithClass(container, "wprm-recipe-servings");
  if (servingsNode) {
    yieldRaw = cleanLabeledValue(textOf(servingsNode), /^\s*servings?\s*[:\-]?\s*/i) || undefined;
  }
  if (!yieldRaw && ingredientsContainer) {
    yieldRaw = getAttr(ingredientsContainer, "data-servings") || undefined;
  }

  const ingredientGroupsOut = ingredientGroups;
  const instructionGroupsOut = instructionGroups;
  const ingredients = ingredientGroupsOut.flatMap((g) => g.ingredients);
  const instructions = instructionGroupsOut.flatMap((g) => g.steps);
  if (ingredients.length === 0 && instructions.length === 0) return null;

  return {
    kind: "wprm",
    title,
    description,
    image: image ? cleanLine(image) : undefined,
    prepTime,
    cookTime,
    totalTime,
    yieldRaw,
    ingredients,
    ingredientGroups: ingredientGroupsOut,
    instructions,
    instructionGroups: instructionGroupsOut,
    notes,
  };
}

function extractTimeFromNode(node: HtmlNode): { key?: "prepTime" | "cookTime" | "totalTime"; value: string } {
  const itemprop = (getAttr(node, "itemprop") || "").toLowerCase();
  let key: "prepTime" | "cookTime" | "totalTime" | undefined;
  if (itemprop === "preptime") key = "prepTime";
  else if (itemprop === "cooktime") key = "cookTime";
  else if (itemprop === "totaltime") key = "totalTime";

  const attrValue = getAttr(node, "datetime") || getAttr(node, "content") || "";
  const text = cleanLine(textOf(node));
  if (!key && text) {
    if (/(?:^|\b)prep(?:aration)?(?:\s*time)?\s*[:\-]/i.test(text)) key = "prepTime";
    else if (/(?:^|\b)cook(?:ing)?(?:\s*time)?\s*[:\-]/i.test(text)) key = "cookTime";
    else if (/\btotal\s*time\b|^\s*time\s*[:\-]/i.test(text)) key = "totalTime";
  }
  const value = cleanLine(attrValue || text.replace(/^[^:]+:\s*/, ""));
  return { key, value };
}

function extractJetpack(root: HtmlNode): RecipeCardData | null {
  const candidates = findAll(
    root,
    (n) =>
      (hasClass(n, "jetpack-recipe") || hasClass(n, "hrecipe")) &&
      Boolean(
        findFirst(n, (child) => hasClass(child, "jetpack-recipe-ingredient") || getAttr(child, "itemprop") === "recipeIngredient"),
      ),
  );
  if (candidates.length === 0) return null;
  const container = candidates[0];

  const titleNode =
    firstNodeWithClass(container, "jetpack-recipe-title") ??
    findFirst(container, (n) => getAttr(n, "itemprop") === "name");
  const title = cleanLine(textOf(titleNode)) || undefined;

  const descriptionNode = firstNodeWithClass(container, "jetpack-recipe-notes");
  const description = descriptionNode ? cleanLine(textOf(descriptionNode)) || undefined : undefined;

  const servingsNode =
    firstNodeWithClass(container, "jetpack-recipe-servings") ??
    findFirst(container, (n) => getAttr(n, "itemprop") === "recipeYield");
  const yieldRaw = servingsNode
    ? cleanLabeledValue(textOf(servingsNode), /^\s*servings?\s*[:\-]?\s*/i) || undefined
    : undefined;

  const timeNodes = findAll(
    container,
    (n) =>
      n.tag === "time" ||
      Boolean(getAttr(n, "itemprop") && /(prep|cook|total)time/i.test(getAttr(n, "itemprop") || "")) ||
      hasClass(n, "jetpack-recipe-time"),
  );
  let prepTime: string | undefined;
  let cookTime: string | undefined;
  let totalTime: string | undefined;
  for (const node of timeNodes) {
    const { key, value } = extractTimeFromNode(node);
    if (!value) continue;
    if (key === "prepTime" && !prepTime) prepTime = value;
    else if (key === "cookTime" && !cookTime) cookTime = value;
    else if (key === "totalTime" && !totalTime) totalTime = value;
  }
  if (!totalTime && !prepTime && !cookTime) {
    // A generic time container is only a total when no separately labelled
    // prep/cook time was found anywhere in the card.
    const genericTime = firstNodeWithClass(container, "jetpack-recipe-time");
    if (genericTime) {
      const { key, value } = extractTimeFromNode(genericTime);
      if (key === "prepTime") prepTime = value;
      else if (key === "cookTime") cookTime = value;
      else if (!key && value) totalTime = value;
    }
  }

  const sourceNode = firstNodeWithClass(container, "jetpack-recipe-source");
  const attribution = sourceNode
    ? cleanLabeledValue(textOf(sourceNode), /^\s*source\s*[:\-]?\s*/i) || undefined
    : undefined;

  const ingredients = findAll(
    container,
    (n) =>
      hasClass(n, "jetpack-recipe-ingredient") ||
      (getAttr(n, "itemprop") === "recipeIngredient" && n.tag !== "ul" && n.tag !== "ol"),
  )
    .map((n) => cleanLine(textOf(n)))
    .filter(Boolean);

  const directionsNode =
    firstNodeWithClass(container, "jetpack-recipe-directions") ??
    firstNodeWithClass(container, "e-instructions");
  const instructionLines = textLines(directionsNode);
  const instructionSteps: string[] = [];
  const noteLines: string[] = [];
  for (const line of instructionLines) {
    if (/^\s*[*•-]?\s*note\s*[:\-]/i.test(line)) {
      noteLines.push(line.replace(/^\s*[*•-]?\s*/, ""));
    } else {
      instructionSteps.push(line.replace(/^\s*[*•-]\s*/, ""));
    }
  }

  const instructionGroups: RecipeCardInstructionGroup[] = instructionSteps.length > 0
    ? [{ name: "", steps: instructionSteps }]
    : [];
  const notes = noteLines.length > 0 ? noteLines.join("\n") : undefined;
  if (ingredients.length === 0 && instructionSteps.length === 0) return null;

  return {
    kind: "jetpack",
    title,
    description,
    attribution,
    prepTime,
    cookTime,
    totalTime,
    yieldRaw,
    ingredients,
    ingredientGroups: ingredients.length > 0 ? [{ name: "", ingredients }] : [],
    instructions: instructionSteps,
    instructionGroups,
    notes,
  };
}

function nodeInContainerText(node: HtmlNode): string {
  return cleanLine(textOf(node));
}

function extractGenericCard(root: HtmlNode): { kind: "microdata" | "tasty-recipes"; data: RecipeCardData } | null {
  // Prefer explicit Recipe itemtype, then common recipe plugin containers.
  let container: HtmlNode | null = null;
  const itemtypeContainers = findAll(
    root,
    (n) => /schema\.org\/recipe/i.test(getAttr(n, "itemtype") || "") && Boolean(findAll(n, (child) => getAttr(child, "itemprop") === "recipeIngredient").length > 0),
  );
  if (itemtypeContainers.length > 0) container = itemtypeContainers[0];
  if (!container) {
    const pluginContainers = findAll(root, (n) => {
      const cls = classList(n);
      return (
        (cls.includes("tasty-recipes") || cls.includes("tasty-recipes-card") || cls.includes("mv-create-card") || cls.includes("mv-create-recipe-card")) &&
        Boolean(findAll(n, (child) => child.tag === "li").length > 0)
      );
    });
    if (pluginContainers.length > 0) container = pluginContainers[0];
  }
  if (!container) return null;

  const isTasty = hasClass(container, "tasty-recipes") || hasClass(container, "tasty-recipes-card") || hasClass(container, "mv-create-card") || hasClass(container, "mv-create-recipe-card");
  const titleNode =
    findFirst(container, (n) => getAttr(n, "itemprop") === "name") ??
    findFirst(container, (n) => n.tag === "h1" || n.tag === "h2" || hasClass(n, "tasty-recipes-title") || hasClass(n, "mv-create-title"));
  const title = cleanLine(textOf(titleNode)) || undefined;

  let ingredients = findAll(
    container,
    (n) => getAttr(n, "itemprop") === "recipeIngredient" && n.tag !== "ul" && n.tag !== "ol"
  )
    .map((n) => cleanLine(textOf(n)))
    .filter(Boolean);
  if (ingredients.length === 0) {
    const ingredientGroup =
      firstNodeWithClass(container, "tasty-recipes-ingredients") ??
      firstNodeWithClass(container, "mv-create-ingredients") ??
      firstNodeWithClass(container, "recipe-ingredients");
    if (ingredientGroup) {
      ingredients = findAll(ingredientGroup, (n) => n.tag === "li")
        .map((n) => cleanLine(textOf(n)))
        .filter(Boolean);
    }
  }

  const instructionNodes: string[] = [];
  const instructionContainers = findAll(
    container,
    (n) =>
      getAttr(n, "itemprop") === "recipeInstructions" ||
      hasClass(n, "tasty-recipes-instructions") ||
      hasClass(n, "mv-create-instructions") ||
      hasClass(n, "recipe-instructions"),
  );
  for (const group of instructionContainers) {
    const listItems = findAll(group, (n) => n.tag === "li").map((n) => cleanLine(textOf(n))).filter(Boolean);
    if (listItems.length > 0) {
      instructionNodes.push(...listItems);
    } else {
      const lines = textLines(group).map((line) => line.replace(/^\d+[.)]\s*/, "").trim()).filter(Boolean);
      instructionNodes.push(...lines);
    }
  }
  const instructions = instructionNodes.filter((line, index, arr) => arr.indexOf(line) === index);

  const yieldNode =
    findFirst(container, (n) => getAttr(n, "itemprop") === "recipeYield") ??
    firstNodeWithClass(container, "tasty-recipes-yield");
  const yieldRaw = yieldNode
    ? cleanLabeledValue(textOf(yieldNode), /^\s*(?:yield|servings?|makes)\s*[:\-]?\s*/i) || undefined
    : undefined;

  const metaTime = (prop: string) => {
    const node = findFirst(container, (n) => getAttr(n, "itemprop") === prop);
    if (!node) return undefined;
    return cleanLine(getAttr(node, "datetime") || getAttr(node, "content") || textOf(node)) || undefined;
  };

  const notesGroup =
    firstNodeWithClass(container, "tasty-recipes-notes") ??
    firstNodeWithClass(container, "mv-create-notes") ??
    firstNodeWithClass(container, "recipe-notes");
  const notes = notesGroup ? textLines(notesGroup).join("\n") : undefined;

  const imageNode = findFirst(container, (n) => n.tag === "img");
  const image = imageNode ? getAttr(imageNode, "src") || getAttr(imageNode, "data-src") : undefined;

  if (ingredients.length === 0 && instructions.length === 0) return null;

  return {
    kind: isTasty ? "tasty-recipes" : "microdata",
    data: {
      kind: isTasty ? "tasty-recipes" : "microdata",
      title,
      image,
      prepTime: metaTime("prepTime"),
      cookTime: metaTime("cookTime"),
      totalTime: metaTime("totalTime"),
      yieldRaw,
      ingredients,
      ingredientGroups: ingredients.length > 0 ? [{ name: "", ingredients }] : [],
      instructions,
      instructionGroups: instructions.length > 0 ? [{ name: "", steps: instructions }] : [],
      notes,
    },
  };
}

const SEMANTIC_SKIP_TAGS = new Set([
  "script", "style", "noscript", "svg", "template", "iframe", "nav", "footer",
  "form", "button", "input", "select", "textarea",
]);

function semanticDescriptor(node: HtmlNode): string {
  return `${getAttr(node, "class") || ""} ${getAttr(node, "id") || ""}`.trim();
}

function isSemanticElement(node: HtmlNode): boolean {
  return node.type === "element" && Boolean(node.tag) && !isHiddenTextNode(node);
}

function isSemanticSkipped(node: HtmlNode): boolean {
  if (node.type !== "element") return false;
  if (node.tag && SEMANTIC_SKIP_TAGS.has(node.tag)) return true;
  if (isHiddenTextNode(node)) return true;
  const descriptor = semanticDescriptor(node);
  return /\b(?:comments?|commentlist|respond|sidebar|site-nav|menu|navbar|breadcrumb|related|sharedaddy|advert|ad-|newsletter|cookie|popup|modal|screen-reader-text|sr-only)\b/i.test(descriptor);
}

function semanticText(node: HtmlNode): string {
  return cleanLine(textOf(node));
}

function isSemanticHeading(node: HtmlNode): boolean {
  return node.type === "element" && /^h[1-6]$/i.test(node.tag || "");
}

function isStrongHeadingParagraph(node: HtmlNode): boolean {
  if (node.type !== "element" || node.tag !== "p") return false;
  const text = semanticText(node);
  if (!text || text.length > 100) return false;
  if (!/\d/.test(text) && !/^(?:ingredients?|method|instructions?|directions?|steps?|preparation)$/i.test(text)) {
    // A short standalone strong/em label (for example "For the marinade")
    // behaves like a section heading in authored recipe markup.
    const strong = findFirst(node, (child) => child.tag === "strong" || child.tag === "b" || child.tag === "em");
    if (strong && semanticText(strong).toLowerCase() === text.toLowerCase()) return true;
  }
  return false;
}

function isGenericSectionHeading(text: string): boolean {
  return /^(?:ingredients?|what you(?:'|’)ll need|you will need|method|instructions?|directions?|steps?|preparation|how to make(?: it)?)$/i.test(text);
}

function directListItems(list: HtmlNode): HtmlNode[] {
  return list.children.filter((child) => child.type === "element" && child.tag === "li");
}

function extractSemanticIngredientGroups(container: HtmlNode): RecipeCardIngredientGroup[] {
  const groups: RecipeCardIngredientGroup[] = [];
  let currentName = "";
  let lines: string[] = [];
  const flush = () => {
    const ingredients = lines.filter(Boolean);
    if (ingredients.length > 0) groups.push({ name: currentName, ingredients });
    lines = [];
  };
  const walk = (node: HtmlNode): void => {
    if (node.type === "text") return;
    if (isSemanticSkipped(node)) return;
    if (node !== container && (isSemanticHeading(node) || isStrongHeadingParagraph(node))) {
      const label = semanticText(node);
      if (label && !/^ingredients?$/i.test(label)) {
        flush();
        currentName = label;
      }
      return;
    }
    if (node.tag === "ul" || node.tag === "ol") {
      for (const item of directListItems(node)) {
        const line = semanticText(item);
        if (line) lines.push(line);
      }
      return;
    }
    for (const child of node.children) walk(child);
  };
  for (const child of container.children) walk(child);
  flush();
  return groups;
}

function extractSemanticInstructionGroups(container: HtmlNode): RecipeCardInstructionGroup[] {
  const groups: RecipeCardInstructionGroup[] = [];
  let currentName = "";
  let listSteps: string[] = [];
  let paragraphSteps: string[] = [];
  const flush = () => {
    const steps = listSteps.length > 0
      // Authored list steps are authoritative; paragraphs outside the list
      // (yield labels, book/attribution lines, social copy) are not steps.
      ? listSteps.filter(Boolean)
      : paragraphSteps
        .filter((step) => step.length >= 3 && !isGenericSectionHeading(step));
    if (steps.length > 0) groups.push({ name: currentName, steps });
    listSteps = [];
    paragraphSteps = [];
  };
  const walk = (node: HtmlNode): void => {
    if (node.type === "text") return;
    if (isSemanticSkipped(node)) return;
    if (node !== container && (isSemanticHeading(node) || isStrongHeadingParagraph(node))) {
      const label = semanticText(node);
      if (label && !isGenericSectionHeading(label)) {
        flush();
        currentName = label;
      }
      return;
    }
    if (node.tag === "ul" || node.tag === "ol") {
      for (const item of directListItems(node)) {
        const line = semanticText(item).replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "").trim();
        if (line) listSteps.push(line);
      }
      return;
    }
    if ((node.tag === "p" || node.tag === "div") && !findFirst(node, (child) => child.tag === "ul" || child.tag === "ol")) {
      // Paragraph blocks are only a fallback when the method has no authored
      // ordered/unordered steps. Skip yield labels and attribution lines.
      const text = semanticText(node).replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "").trim();
      if (
        text
        && !/^(?:serves?|servings?|yield|makes)\s*[:.\-]?\s*\d/iu.test(text)
        && !/(?:©|copyright|photograph|photo by|recipe from|adapted from|all rights reserved|ultimate cookery course)/iu.test(text)
        && text.length <= 1200
      ) {
        paragraphSteps.push(text);
      }
      return;
    }
    for (const child of node.children) walk(child);
  };
  for (const child of container.children) walk(child);
  flush();
  return groups;
}

function extractSemanticHeadingSections(container: HtmlNode): {
  ingredientGroups: RecipeCardIngredientGroup[];
  instructionGroups: RecipeCardInstructionGroup[];
} {
  const ingredientGroups: RecipeCardIngredientGroup[] = [];
  const instructionGroups: RecipeCardInstructionGroup[] = [];
  let section: "ingredients" | "instructions" | null = null;
  let currentName = "";
  let ingredientLines: string[] = [];
  let instructionLines: string[] = [];
  let instructionParagraphs: string[] = [];
  const flush = () => {
    if (section === "ingredients") {
      if (ingredientLines.length > 0) ingredientGroups.push({ name: currentName, ingredients: ingredientLines });
      ingredientLines = [];
    } else if (section === "instructions") {
      const steps = (instructionLines.length > 0 ? instructionLines : instructionParagraphs).filter(Boolean);
      if (steps.length > 0) instructionGroups.push({ name: currentName, steps });
      instructionLines = [];
      instructionParagraphs = [];
    }
  };
  const walk = (node: HtmlNode): void => {
    if (node.type === "text") return;
    if (isSemanticSkipped(node)) return;
    if (isSemanticHeading(node)) {
      const label = semanticText(node);
      if (/^ingredients?$|what you(?:'|’)ll need|you will need/i.test(label)) {
        flush();
        section = "ingredients";
        currentName = "";
        return;
      }
      if (/^(?:method|instructions?|directions?|steps?|preparation|how to make(?: it)?)$/i.test(label)) {
        flush();
        section = "instructions";
        currentName = "";
        return;
      }
      if (section !== null) {
        flush();
        currentName = label;
      }
      return;
    }
    if (section === null) return;
    if (isStrongHeadingParagraph(node)) {
      const label = semanticText(node);
      if (label && !isGenericSectionHeading(label)) {
        flush();
        currentName = label;
      }
      return;
    }
    if (node.tag === "ul" || node.tag === "ol") {
      for (const item of directListItems(node)) {
        const raw = semanticText(item).replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "").trim();
        if (!raw) continue;
        if (section === "ingredients") ingredientLines.push(raw);
        else instructionLines.push(raw);
      }
      return;
    }
    if (section === "instructions" && node.tag === "p") {
      const text = semanticText(node).replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "").trim();
      if (
        text
        && text.length >= 3
        && text.length <= 1200
        && !/^(?:serves?|servings?|yield|makes)\s*[:.\-]?\s*\d/iu.test(text)
        && !/(?:©|copyright|photograph|photo by|recipe from|adapted from|all rights reserved)/iu.test(text)
      ) {
        instructionParagraphs.push(text);
      }
      return;
    }
    for (const child of node.children) walk(child);
  };
  for (const child of container.children) walk(child);
  flush();
  return { ingredientGroups, instructionGroups };
}

function extractSemanticYield(container: HtmlNode | null, text: string): string | undefined {
  const lines = textLines(container).map((line) => line.replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "").trim());
  for (const line of lines) {
    const match = line.match(/^(?:serves?|servings?|yield|makes)\s*[:\-]?\s*(.+)$/i);
    if (match?.[1]) {
      const value = cleanLine(match[1]);
      if (value && value.length <= 120 && !/^\d+(?:\s+\d+\/\d+)?\s*(?:minutes?|mins?|hours?|hrs?)/i.test(value)) {
        return value;
      }
    }
  }
  const inline = text.match(/\b(?:serves?|servings?|yield|makes)\s*[:\-]\s*([^.\n]{1,80})/i);
  return inline?.[1] ? cleanLine(inline[1]) : undefined;
}

function extractSemanticCard(root: HtmlNode): RecipeCardData | null {
  const ingredientPattern = /\b(?:recipe[-_ ]?ingredients?|ingredients?[-_ ]?(?:list|section|container))\b/i;
  const instructionPattern = /\b(?:recipe[-_ ]?(?:instructions?|method|directions?|steps?|preparation)|method[-_ ]?(?:list|section|container))\b/i;
  const ingredientContainers = findAll(root, (node) =>
    isSemanticElement(node) && !isSemanticSkipped(node) && ingredientPattern.test(semanticDescriptor(node))
  );
  const instructionContainers = findAll(root, (node) =>
    isSemanticElement(node) && !isSemanticSkipped(node) && instructionPattern.test(semanticDescriptor(node))
  );
  let ingredientContainer: HtmlNode | null = ingredientContainers[0] ?? null;
  let instructionContainer: HtmlNode | null = instructionContainers[0] ?? null;

  // Heading-section fallback for accessible recipe pages without plugin-specific
  // class names: identify a section/article/main containing authored
  // "Ingredients" and "Method/Instructions/Directions" headings.
  if (!ingredientContainer || !instructionContainer) {
    const sectionCandidates = findAll(root, (node) => {
      if (!isSemanticElement(node) || isSemanticSkipped(node)) return false;
      if (!["section", "article", "main", "div"].includes(node.tag || "")) return false;
      const headings = findAll(node, (child) => isSemanticHeading(child)).map(semanticText);
      const hasIngredients = headings.some((heading) => /^ingredients?$|what you(?:'|’)ll need/i.test(heading));
      const hasInstructions = headings.some((heading) => /^(?:method|instructions?|directions?|steps?|preparation)$/i.test(heading));
      return hasIngredients && hasInstructions;
    });
    if (sectionCandidates.length > 0) {
      const container = sectionCandidates.sort((a, b) => semanticText(a).length - semanticText(b).length)[0]!;
      ingredientContainer = ingredientContainer ?? container;
      instructionContainer = instructionContainer ?? container;
    }
  }
  if (!ingredientContainer && !instructionContainer) return null;

  let ingredientGroups: RecipeCardIngredientGroup[] = [];
  let instructionGroups: RecipeCardInstructionGroup[] = [];
  if (ingredientContainer && ingredientContainer === instructionContainer) {
    const sections = extractSemanticHeadingSections(ingredientContainer);
    ingredientGroups = sections.ingredientGroups;
    instructionGroups = sections.instructionGroups;
  } else {
    ingredientGroups = ingredientContainer ? extractSemanticIngredientGroups(ingredientContainer) : [];
    instructionGroups = instructionContainer ? extractSemanticInstructionGroups(instructionContainer) : [];
  }
  const ingredients = ingredientGroups.flatMap((group) => group.ingredients);
  const instructions = instructionGroups.flatMap((group) => group.steps);
  if (ingredients.length === 0 && instructions.length === 0) return null;

  const container = ingredientContainer ?? instructionContainer!;
  const titleNodes = findAll(root, (node) => node.tag === "h1");
  const title = titleNodes.length > 0 ? semanticText(titleNodes[0]!) || undefined : undefined;
  const imageNode = findFirst(container, (node) => node.tag === "img");
  const image = imageNode ? getAttr(imageNode, "src") || getAttr(imageNode, "data-src") : undefined;
  const yieldRaw = extractSemanticYield(instructionContainer, semanticText(container));

  return {
    kind: "semantic",
    title,
    image,
    yieldRaw,
    ingredients,
    ingredientGroups: ingredientGroups.length > 0 ? ingredientGroups : [{ name: "", ingredients }],
    instructions,
    instructionGroups: instructionGroups.length > 0 ? instructionGroups : [{ name: "", steps: instructions }],
  };
}

/** Extracts structured recipe-card data from common recipe markup, if present. */
export function extractRecipeCard(html: string): RecipeCardData | null {
  if (!html) return null;
  const root = parseHtmlDocument(html);
  return extractWprm(root) ?? extractJetpack(root) ?? extractGenericCard(root)?.data ?? extractSemanticCard(root);
}

const PAGE_SKIP_TAGS = new Set([
  "script", "style", "noscript", "svg", "template", "iframe", "nav", "footer",
  "form", "button", "input", "select", "textarea",
]);

function shouldSkipPageNode(node: HtmlNode): boolean {
  if (node.tag && PAGE_SKIP_TAGS.has(node.tag)) return true;
  const clsAndId = `${getAttr(node, "class") || ""} ${getAttr(node, "id") || ""}`;
  return /\b(?:comments?|commentlist|respond|sidebar|site-nav|menu|nav|navbar|breadcrumb|related|sharedaddy|advert|ad-|newsletter|cookie|popup|modal|screen-reader-text|sr-only)\b/i.test(
    clsAndId,
  );
}

/** Extracts readable page text while isolating content from navigation, ads and comments. */
export function extractReadablePageText(html: string, maxLength = 30000): string {
  if (!html) return "";
  const root = parseHtmlDocument(html);
  const raw = renderNode(root, shouldSkipPageNode);
  const text = normalizeRenderedLines(raw).join("\n");
  return text.slice(0, maxLength);
}

// Only inspect the recipe masthead. Stop before ingredients, related cards
// and discussion, even when their authors have their own bylines.
export function visibleRecipeBylines(html: string): string[] {
  const names = new Set<string>();
  let remaining = 0;
  let started = false;
  function skipCredit(node: HtmlNode): boolean {
    return isHiddenTextNode(node)
      || getAttr(node, "hidden") !== undefined
      || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(getAttr(node, "style") ?? "")
      || /^(aside|footer|nav|figure|figcaption)$/.test(node.tag ?? "")
      || /related|comment|photo|editor|credit|recommend/i.test(classList(node).join(" "));
  }
  function visit(node: HtmlNode): void {
    if (node.type !== "element" || skipCredit(node)) return;
    const classes = classList(node).join(" ");
    if (!started && node.tag === "h1") {
      started = true;
      remaining = 40;
      return;
    }
    if (started && (isSemanticHeading(node) || node.tag === "ul" || node.tag === "ol")) remaining = 0;
    if (remaining > 0) {
      remaining--;
      const marked = /byline|recipe-author/i.test(classes) || getAttr(node, "rel") === "author";
      const simpleLine = /^(p|span|a|small|div)$/.test(node.tag ?? "")
        && node.children.every(child => child.type === "text" || /^(a|span|strong|em|b)$/.test(child.tag ?? ""));
      if (marked || simpleLine) {
        const text = cleanLine(renderNode(node, skipCredit));
        const match = /^(?:recipe\s+)?by\s*:?\s+(.+)$/i.exec(text);
        const name = (match?.[1] ?? (marked ? text : ""))
          // Visible bylines commonly append a date ("by Jane Doe on Nov 10, 2016").
          .replace(/\s+(?:on|at|published|updated)\s+.*$/i, "")
          .replace(/[,\s]+$/, "")
          .trim();
        if (/^[\p{L}.'’-]+(?: +[\p{L}.'’-]+){1,5}$/u.test(name)
          && !/\b(by|photo|photography|edited|editor|updated|published)\b/i.test(name)) {
          names.add(name);
          return;
        }
      }
    }
    for (const child of node.children) visit(child);
  }
  visit(parseHtmlDocument(html));
  return [...names];
}
