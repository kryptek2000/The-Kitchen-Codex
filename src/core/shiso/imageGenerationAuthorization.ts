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

/**
 * Natural continuation/retry of an already-established image task. These are
 * never generic authorization: the surface must still resolve an exact active
 * target before opening the quote. A retry may reopen the confirmation flow; it
 * must never silently dispatch a paid provider call.
 */
const RETRY_REQUEST = /\b(?:try\s+again|retry|finish(?:\s+the)?\s+(?:image|photo|picture)|finish\s+it|continue(?:\s+the)?\s+(?:image|photo|picture)|resume(?:\s+the)?\s+(?:image|photo|picture)|do\s+the\s+(?:image|photo|picture))\b/i;

/** A pronoun reference that cannot identify a target by itself. */
const FOLLOW_UP_REFERENCE = /\b(?:for|of|to)\s+(?:it|that(?: one)?|the (?:missing|first|selected) one)\b|\b(?:one|that)\s+for\s+(?:it|that|this)\b/i;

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
  if (INVENTORY_OR_INFORMATION.test(text)) return { authorized: false, reason: 'inventory_or_information' };
  if (EXPLICIT_REQUEST.test(text)) return { authorized: true, reason: 'explicit_image_request' };
  return { authorized: false, reason: 'no_explicit_request' };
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
  if (HOW_TO_QUESTION.test(text) || IMAGE_PROCESS_QUESTION.test(text) || INVENTORY_OR_INFORMATION.test(text)) return false;
  if (/\bhow\b[^.!?]{0,60}\b(?:generate|create|make|produce|render)\b/i.test(text)) return false;
  return FOLLOW_UP_REQUEST.test(text);
}

/** True for a natural retry/continuation of an already-established image task. */
export function classifyImageRetryRequest(message: string): boolean {
  if (typeof message !== 'string') return false;
  const text = message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (text.length === 0) return false;
  if (/\?/.test(text) || /^(?:how|why|what|did|does|is|are|was|were)\b/.test(text)) return false;
  if (HOW_TO_QUESTION.test(text) || IMAGE_PROCESS_QUESTION.test(text) || INVENTORY_OR_INFORMATION.test(text)) return false;
  return RETRY_REQUEST.test(text);
}

/** True when the message refers to an already-established target, not "this recipe". */
export function referencesImageFollowUpTarget(message: string): boolean {
  if (typeof message !== 'string') return false;
  const text = message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  return FOLLOW_UP_REFERENCE.test(text);
}
