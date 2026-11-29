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
  // A "how do I generate..." question is not an execution request.
  if (HOW_TO_QUESTION.test(text)) return { authorized: false, reason: 'how_to_question' };
  // Read-only inventory/information intent WINS over broad request phrasings.
  // "Show me which recipes..." / "I want to know which..." / "Please list..."
  // must never authorize generation merely because they mention a photo.
  if (INVENTORY_OR_INFORMATION.test(text)) return { authorized: false, reason: 'inventory_or_information' };
  if (EXPLICIT_REQUEST.test(text)) return { authorized: true, reason: 'explicit_image_request' };
  return { authorized: false, reason: 'no_explicit_request' };
}
