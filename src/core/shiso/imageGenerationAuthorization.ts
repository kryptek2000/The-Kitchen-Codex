/**
 * Application-boundary authorization for SHISO image generation.
 *
 * The model may decide that an image would be useful; that is NOT a user
 * request. Generation is allowed only when the CURRENT user message explicitly
 * asks for an image. The trusted conversation surface classifies the exact
 * user-authored message before the turn loop starts and binds the grant to the
 * selected canonical recipe. The model cannot create or widen this grant.
 */

export type ImageGenerationIntentReason =
  | 'explicit_image_request'
  | 'how_to_question'
  | 'inventory_or_information'
  | 'no_explicit_request';

export interface ImageGenerationIntent {
  readonly authorized: boolean;
  readonly reason: ImageGenerationIntentReason;
}

const IMAGE_NOUN = '(?:image|photo|picture|photograph|illustration|visual)';
const IMAGE_VERB = '(?:generate|create|make|produce|render|add|give|get|take|shoot|illustrate)';

const HOW_TO_QUESTION = new RegExp(
  `\\b(?:how|what|explain|tell me how)\\b[^.!?]{0,60}\\b${IMAGE_VERB}\\b[^.!?]{0,40}\\b${IMAGE_NOUN}\\b`,
  'i',
);

/**
 * A question ABOUT image work ("why didn't you create the image?", "what
 * happened to the photo?") is not an execution request, even though it
 * contains an image verb. Explicit polite requests ("can you make a picture")
 * are intentionally excluded from this question shape.
 */
const IMAGE_PROCESS_QUESTION = new RegExp(
  `^(?:why|what happened|did|didn't|did not|was|wasn't|were|have|haven't|has|is|are|does|do you)\\b[^.!?]{0,120}\\b(?:${IMAGE_VERB}|${IMAGE_NOUN}|generation)\\b`,
  'i',
);

/** A bare follow-up that refers to an already-established target. */
const FOLLOW_UP_REQUEST = /\b(?:generate|create|make|produce|render|add)\s+(?:one|it|that(?: one)?)\b|\bdo\s+it\b|\bgo\s+ahead\s+(?:and\s+)?(?:generate|create|make)\b/i;

/** A pronoun reference that cannot identify a target by itself. */
const FOLLOW_UP_REFERENCE = /\b(?:for|of|to)\s+(?:it|that(?: one)?|the (?:missing|first|selected) one)\b|\b(?:one|that)\s+for\s+(?:it|that|this)\b/i;

/**
 * ASA-04: plural/contextual target references over an authoritative inventory
 * ("generate them", "generate the missing images", "localize the external
 * images"). These never identify targets by themselves; the application binds
 * the exact canonical recipe set from its own inventory evidence.
 */
const SET_IMAGE_TARGET = new RegExp(
  [
    `\\b(?:generate|create|make|produce|render|replace|localize|localise|download|save)\\b[^.!?]{0,70}\\b(?:them|those|these|all(?:\\s+of\\s+them)?)\\b`,
    `\\b(?:generate|create|make|produce|render|replace|localize|localise|download|save)\\b[^.!?]{0,50}\\b(?:the\\s+)?(?:missing|broken|external|unverified|unknown|valid|selected|bad|old)\\s+${IMAGE_NOUN}s?\\b`,
    `\\b(?:generate|create|make|produce|render|replace|localize|localise|download|save)\\b[^.!?]{0,50}\\b(?:all|every)\\s+(?:the\\s+)?(?:missing\\s+|broken\\s+|external\\s+)?${IMAGE_NOUN}s?\\b`,
  ].join('|'),
  'i',
);

const ACTION_IMAGE_START = /^(?:please\s+|can you\s+|could you\s+|would you\s+|will you\s+|go ahead and\s+|help me\s+|shiso[,\s]+)?(?:generate|create|make|produce|render|replace|localize|localise|download|save)\b/i;
const INVENTORY_QUESTIONISH = /\b(?:which|what|list|show|find|tell me|how many)\b/i;

const REPLACE_IMAGE_REFERENCE = new RegExp(
  `\\b(?:replace|swap)\\b[^.!?]{0,70}\\b(?:${IMAGE_NOUN}s?|it|them|these|those)\\b|\\bchange\\b[^.!?]{0,70}\\b${IMAGE_NOUN}s?\\b`,
  'i',
);

const LOCALIZE_IMAGE_REFERENCE = new RegExp(
  `\\b(?:localize|localise|download)\\b[^.!?]{0,70}\\b(?:${IMAGE_NOUN}s?|it|them|these|those)\\b|\\bsave\\b[^.!?]{0,50}\\b(?:external|remote|linked|online)\\b[^.!?]{0,30}\\b(?:${IMAGE_NOUN}s?|them|these|those)\\b|\\bsave\\b[^.!?]{0,40}\\b${IMAGE_NOUN}s?\\b[^.!?]{0,30}\\blocally\\b`,
  'i',
);

export type ShisoImageRequestedOperation = 'generate' | 'replace' | 'localize';
export type ShisoImageTargetScope = 'single' | 'set' | 'unspecified';

export interface ShisoImageOperationIntent {
  readonly authorized: boolean;
  readonly operations: readonly ShisoImageRequestedOperation[];
  readonly scope: ShisoImageTargetScope;
  readonly reason:
    | 'explicit_image_request'
    | 'contextual_image_request'
    | 'how_to_question'
    | 'inventory_or_information'
    | 'no_explicit_request';
}

const EXPLICIT_REQUEST = new RegExp(
  [
    // "generate an image", "make a photo", "add a picture"
    `\\b${IMAGE_VERB}\\b[^.!?]{0,70}\\b${IMAGE_NOUN}\\b`,
    // "I want/need an image", "please create a photo", "can you generate a picture"
    `\\b(?:i (?:want|need|would like|'d love|would love)|please|can you|could you|would you|will you|go ahead and|help me|show me)\\b[^.!?]{0,70}\\b${IMAGE_NOUN}\\b`,
    // "a photo for this recipe", "an image of this dish"
    `\\b${IMAGE_NOUN}\\b[^.!?]{0,30}\\b(?:for|of)\\b[^.!?]{0,30}\\b(?:this|current|selected|the)\\b[^.!?]{0,20}\\b(?:recipe|dish)\\b`,
    // "illustrate this recipe"
    `\\billustrate\\b[^.!?]{0,40}\\b(?:this|the|current|selected|recipe|dish)\\b`,
  ].join('|'),
  'i',
);

const INVENTORY_OR_INFORMATION = new RegExp(
  [
    `\\b(?:which|what|list|show|find|tell me)\\b[^.!?]{0,90}\\b(?:recipes?|dishes?)\\b[^.!?]{0,90}\\b(?:missing|broken|invalid|valid|unverified|without|no|${IMAGE_NOUN})\\b`,
    `\\b(?:missing|broken|invalid|valid|unverified|without|no)\\s+(?:images?|photos?|pictures?|photographs?)\\b`,
  ].join('|'),
  'i',
);

export function classifyImageGenerationIntent(message: string): ImageGenerationIntent {
  if (typeof message !== 'string') return { authorized: false, reason: 'no_explicit_request' };
  const text = message
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length === 0) return { authorized: false, reason: 'no_explicit_request' };
  // Questions about image work are not execution requests.
  if (HOW_TO_QUESTION.test(text) || IMAGE_PROCESS_QUESTION.test(text)) {
    return { authorized: false, reason: 'how_to_question' };
  }
  // Read-only inventory/information intent WINS over broad request phrasings.
  // "Show me which recipes..." / "I want to know which..." / "Please list..."
  // must never authorize generation merely because they mention a photo.
  // An explicit action imperative over an already-inventoried target set
  // ("generate the missing images") is an execution request, not a question.
  if (INVENTORY_OR_INFORMATION.test(text)) {
    const actionOverInventory = ACTION_IMAGE_START.test(text) && !INVENTORY_QUESTIONISH.test(text);
    if (!actionOverInventory) return { authorized: false, reason: 'inventory_or_information' };
  }
  if (EXPLICIT_REQUEST.test(text)) return { authorized: true, reason: 'explicit_image_request' };
  return { authorized: false, reason: 'no_explicit_request' };
}

/**
 * ASA-04 application-boundary image operation intent.
 *
 * Bounded interpretation of whether the owner explicitly requested image work
 * and which operation family (generate/replace/localize) plus whether they
 * referred to a single target or an inventoried target set. It never resolves
 * recipe identities and never authorizes contacting a host or a paid provider by
 * itself: the application resolves exact canonical targets, and paid/batch/
 * localization approvals remain mandatory.
 */
export function classifyImageOperationRequest(message: string): ShisoImageOperationIntent {
  if (typeof message !== 'string') return { authorized: false, operations: [], scope: 'unspecified', reason: 'no_explicit_request' };
  const text = message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (text.length === 0) return { authorized: false, operations: [], scope: 'unspecified', reason: 'no_explicit_request' };
  if (HOW_TO_QUESTION.test(text) || IMAGE_PROCESS_QUESTION.test(text)) {
    return { authorized: false, operations: [], scope: 'unspecified', reason: 'how_to_question' };
  }
  const actionOverInventory = ACTION_IMAGE_START.test(text) && !INVENTORY_QUESTIONISH.test(text);
  if (INVENTORY_OR_INFORMATION.test(text) && !actionOverInventory) {
    return { authorized: false, operations: [], scope: 'unspecified', reason: 'inventory_or_information' };
  }
  const set = SET_IMAGE_TARGET.test(text);
  const explicitImage = EXPLICIT_REQUEST.test(text);
  const refinementHint = new RegExp(
    '\\b(?:spicier|sweeter|saltier|milder|thicker|thinner|lighter|heavier|healthier|servings?|serve|ingredients?|instructions?|steps?|garlic|salt|sugar|oil|butter|cream|cheese|chicken|beef|pork|tofu|rice|pasta|flour|lime|lemon|onion|bake|cook|roast|grill|fry|simmer)\\b',
    'i',
  ).test(text);
  const rawFollowUp = FOLLOW_UP_REQUEST.test(text) || FOLLOW_UP_REFERENCE.test(text);
  // "Make it a recipe" / "Make it for six" use a creation or serving object,
  // not an image operation. Keep ambiguous image follow-ups ("make that one",
  // "generate one for it") while refusing to label recipe work as image work.
  const recipeOrYieldHint = /\b(?:recipe|servings?|portions?|people|persons?)\b/i.test(text)
    || /\bfor\s+(?:\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i.test(text);
  const strongImageCommand = /\b(?:generate|produce|render)\b/i.test(text);
  const imageFollowUp = rawFollowUp && (
    explicitImage
    || strongImageCommand
    || (!refinementHint && !recipeOrYieldHint)
  );
  const selected = /\b(?:this|current|selected)\s+(?:recipe|dish)\b/i.test(text);
  const scope: ShisoImageTargetScope = set
    ? 'set'
    : (selected || imageFollowUp)
      ? 'single'
      : 'unspecified';
  if (LOCALIZE_IMAGE_REFERENCE.test(text)) {
    return { authorized: true, operations: Object.freeze(['localize'] as const), scope, reason: 'contextual_image_request' };
  }
  if (REPLACE_IMAGE_REFERENCE.test(text)) {
    return { authorized: true, operations: Object.freeze(['replace'] as const), scope, reason: 'contextual_image_request' };
  }
  if (explicitImage) {
    return { authorized: true, operations: Object.freeze(['generate'] as const), scope, reason: 'explicit_image_request' };
  }
  if (imageFollowUp || set) {
    return { authorized: true, operations: Object.freeze(['generate'] as const), scope, reason: 'contextual_image_request' };
  }
  return { authorized: false, operations: [], scope: 'unspecified', reason: 'no_explicit_request' };
}


/**
 * Detects a natural follow-up such as "generate one for it" or "make that one".
 * This NEVER authorizes by itself: the conversation surface must resolve a
 * UNIQUE authoritative target (for example one confirmed missing-image result)
 * before issuing a generation grant.
 */
export function classifyImageFollowUpRequest(message: string): boolean {
  if (typeof message !== 'string') return false;
  const text = message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (text.length === 0) return false;
  if (HOW_TO_QUESTION.test(text) || IMAGE_PROCESS_QUESTION.test(text)) return false;
  const actionOverInventory = ACTION_IMAGE_START.test(text) && !INVENTORY_QUESTIONISH.test(text);
  if (INVENTORY_OR_INFORMATION.test(text) && !actionOverInventory) return false;
  if (/\bhow\b[^.!?]{0,60}\b(?:generate|create|make|produce|render)\b/i.test(text)) return false;
  return FOLLOW_UP_REQUEST.test(text) || SET_IMAGE_TARGET.test(text);
}

/** Classifies a follow-up target reference as a single target or target set. */
export function classifyImageFollowUpScope(message: string): 'single' | 'set' | null {
  if (typeof message !== 'string') return null;
  const text = message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (text.length === 0) return null;
  if (HOW_TO_QUESTION.test(text) || IMAGE_PROCESS_QUESTION.test(text)) return null;
  const actionOverInventory = ACTION_IMAGE_START.test(text) && !INVENTORY_QUESTIONISH.test(text);
  if (INVENTORY_OR_INFORMATION.test(text) && !actionOverInventory) return null;
  if (/\bhow\b[^.!?]{0,60}\b(?:generate|create|make|produce|render)\b/i.test(text)) return null;
  if (SET_IMAGE_TARGET.test(text)) return 'set';
  const refinementHint = new RegExp(
    '\\b(?:spicier|sweeter|saltier|milder|thicker|thinner|lighter|heavier|healthier|servings?|serve|ingredients?|instructions?|steps?|garlic|salt|sugar|oil|butter|cream|cheese|chicken|beef|pork|tofu|rice|pasta|flour|lime|lemon|onion|bake|cook|roast|grill|fry|simmer)\\b',
    'i',
  ).test(text);
  if ((FOLLOW_UP_REQUEST.test(text) || FOLLOW_UP_REFERENCE.test(text)) && (!refinementHint || /\b(?:image|photo|picture|photograph|illustration)\b/i.test(text))) return 'single';
  return null;
}

/** True when the message refers to an already-established target, not "this recipe". */
export function referencesImageFollowUpTarget(message: string): boolean {
  if (typeof message !== 'string') return false;
  const text = message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  return FOLLOW_UP_REFERENCE.test(text);
}
