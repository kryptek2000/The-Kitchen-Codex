/**
 * Create with SHISO — deterministic message classification.
 *
 * A creation-mode conversation is not a structured-generation command channel.
 * The application must distinguish a recipe/refinement request from a question
 * BEFORE calling the recipe generator, or an explanatory question can silently
 * replace the owner's draft with an unrelated recipe.
 *
 * This classifier is intentionally bounded and conservative: ambiguous text is
 * treated as a question first (no write/generation), never as a new recipe.
 */

import { classifyImageGenerationIntent, classifyImageOperationRequest } from './imageGenerationAuthorization';

export type CreationMessageKind = 'create' | 'refine' | 'image_request' | 'question' | 'resume' | 'conversation';

export interface CreationMessageClassification {
  readonly kind: CreationMessageKind;
  /** True only when THIS message explicitly asks for an image. */
  readonly imageRequested: boolean;
}

const IMAGE_VERB = '(?:generate|create|make|produce|render|add|give me|show me|i (?:want|need|would like))';
const IMAGE_NOUN = '(?:image|photo|picture|photograph|illustration|visual)';

const IMAGE_ONLY_REQUEST = new RegExp(
  `^\\s*(?:please\\s+|can you\\s+|could you\\s+)?${IMAGE_VERB}\\b[^.!?]{0,50}\\b${IMAGE_NOUN}\\b[^.!?]{0,80}[.!?]?\\s*$`,
  'i',
);

const QUESTION_START = /^(?:why|what|when|where|who|which|how|explain|tell me|is|are|was|were|does|did|do you|have you|has|had)\b/i;
/** A standalone image status question, including "image???". */
const IMAGE_STATUS_QUESTION = /^(?:image|photo|picture|photograph)\s*[?!.]+$/i;
/** Resume/continue/retry are state inspection unless a new mutation is explicit. */
const RESUME_REQUEST = /^(?:please\s+)?(?:resume|continue|carry on|where were we|what happened|try again|retry|status)\b[\s?!.]*$/i;
const POLITE_INFORMATION_QUESTION = /^(?:can|could|would|will)\s+you\s+(?:tell|explain|show|describe|clarify|confirm|say|help me understand)\b/i;
const IMAGE_QUESTION = /\b(?:why|what happened|did(?:n['’]?t| not)?|was(?:n['’]?t| not)?|have(?:n['’]?t| not)?|is|are|does|do you think)\b[^.!?]{0,100}\b(?:image|photo|picture|photograph|image generation|generate)\b/i;
const REFINEMENT_HINT = /\b(?:spicier|sweeter|saltier|milder|thicker|thinner|lighter|heavier|healthier|change|replace|remove|swap|substitute|increase|decrease|reduce|double|halve|servings?|ingredients?|instructions?|steps?|add\s+\w+|use\s+\w+|make\s+it|bake|cook|roast|grill|fry|simmer|chill|rest)\b/i;
const NON_IMAGE_ACTION = /\b(?:add|make|change|use|replace|remove|increase|decrease|reduce|double|halve)\b[^.!?]{0,60}\b(?:spicier|sweeter|saltier|milder|servings?|ingredients?|steps?|beans?|salt|sugar|oil|butter|cream|cheese|chicken|beef|pork|tofu|rice|pasta|flour|lime|lemon|garlic|onion)\b/i;

/** Explicit recipe creation/refinement verbs; not every sentence is a command. */
const CREATE_VERB = /^(?:please\s+)?(?:create|make|generate|write|build|cook|prepare)\b/i;
const RECIPE_REQUEST = /\b(?:recipe\s+(?:for|called|named)|new\s+recipe|another\s+recipe)\b/i;
/** Ordinary acknowledgments, greetings and reactions; there is no mutation here. */
const GREETING = /^(?:hi|hiya|hello|hey|howdy|yo|good\s+(?:morning|afternoon|evening))\b[\s!,.?]*$/i;
const ACKNOWLEDGMENT = /^(?:thanks|thank\s+you|many\s+thanks|cheers|great|perfect|awesome|excellent|amazing|nice|cool|good|okay|ok|got\s+it|sounds\s+good|looks\s+good|i\s+appreciate|i\s+love\s+it|love\s+it|yum|wonderful|brilliant|no\s+problem|you'?re\s+welcome)\b/i;
const PERSONAL_CONVERSATION = /\b(?:i|we)\s+(?:love|like|enjoy|appreciate|can'?t\s+wait|will\s+try|tried|made|ate|am\s+happy|am\s+glad)\b/i;

/** User advice/permission questions are conversational, not mutation commands. */
const ADVICE_QUESTION = /^(?:(?:can|could|should|would|will|may|might)\s+(?:i|we)\b|(?:would|will)\s+it\s+(?:work|be)\b|what\s+if\s+(?:i|we)\b|(?:is|are)\s+it\s+(?:okay|ok|fine|possible)\b)/i;

function normalized(message: string): string {
  return message
    .normalize('NFKC')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const NUTRITION_OPERATION_LEAD = /^(?:please\s+|shiso[,\s]+)?(generate|create|make|write|build|produce|cook|prepare|calculate|compute|analy[sz]e|estimate|complete|finish|resolve|fix|correct|update|apply|save|review|inspect|read|show|get|check|fill|work\s+out|figure\s+out)\b/i;
const NUTRITION_OPERATION_DIRECT_OBJECT = /^(?:(?:me|us)\s+)?(?:(?:a|an|the|my|this|our|its|recipe'?s?|full|complete|entire|estimated|remaining|missing|current|updated|latest)\s+){0,5}(?:nutrition(?:al)?(?:\s+(?:information|facts?|values?|data|review|analysis|breakdown|totals?))?|nutrients?|macros?|calories?|protein|carbohydrates?|carbs?|fat|fiber|fibre|sodium|dietary\s+(?:information|facts?|values?|macros?))\b/i;
const NUTRITION_OPERATION_DOMAIN = /\b(?:nutrition(?:al)?|nutrients?|macros?|calories?|protein|carbohydrates?|carbs?|fiber|fibre|sodium|dietary\s+(?:information|facts?|values?|macros?))\b/i;

/**
 * Application-owned request kind for the existing explicit nutrition operation
 * vocabulary. It refines isNutritionOperationRequest without adding new
 * phrases: the same accepted leading verb determines the bounded operation
 * scope that must be granted before nutrition tools may execute.
 */
export type NutritionOperationRequestKind = 'read' | 'analyze' | 'complete' | 'correct' | 'update' | 'apply';

function nutritionOperationKindForVerb(verb: string): NutritionOperationRequestKind {
  const normalizedVerb = verb.toLowerCase().replace(/\s+/g, ' ');
  if (/^(?:review|inspect|read|show|get|check)$/.test(normalizedVerb)) return 'read';
  if (normalizedVerb === 'correct') return 'correct';
  if (normalizedVerb === 'apply' || normalizedVerb === 'save') return 'apply';
  if (/^(?:complete|finish|resolve|fix|estimate|fill|work out|figure out)$/.test(normalizedVerb)) return 'complete';
  if (normalizedVerb === 'update') return 'update';
  return 'analyze';
}

/**
 * Returns the application-owned operation kind when the message is an explicit
 * nutrition operation (read, analyse, complete, apply, save, correct) rather
 * than recipe creation. Returns null when the message does not establish a
 * trusted nutrition operation.
 */
export function classifyNutritionOperationRequest(message: string): NutritionOperationRequestKind | null {
  const text = normalized(message);
  if (text.length === 0) return null;
  const match = NUTRITION_OPERATION_LEAD.exec(text);
  if (!match) return null;
  const afterVerb = text.replace(NUTRITION_OPERATION_LEAD, '').trim();
  let accepted = NUTRITION_OPERATION_DIRECT_OBJECT.test(afterVerb);
  if (!accepted) {
    const creationVerb = /^(?:please\s+|shiso[,\s]+)?(?:generate|create|make|write|build|produce|cook|prepare)\b/i.test(text);
    if (creationVerb) {
      // A food/recipe creation request stays creation even when a nutrient word
      // appears as a descriptive modifier ("create a high-protein chicken dish",
      // "make a smoothie high in protein"). Only an explicit nutrition analysis
      // or review noun makes a creation-verb sentence a nutrition operation when
      // the nutrition object was not already the direct object above.
      if (/\b(?:analysis|review|breakdown|calculation|totals?)\s+of\s+(?:the\s+|this\s+|my\s+)?(?:recipe'?s?\s+)?(?:nutrition|nutrients?|macros?)\b/i.test(text)) {
        accepted = true;
      } else if (/\brecipe\b/i.test(text)) {
        accepted = false;
      } else {
        accepted = /\bnutrition(?:al)?\s+(?:analysis|review|breakdown|calculation|totals?)\b/i.test(text);
      }
    } else {
      accepted = NUTRITION_OPERATION_DOMAIN.test(text);
    }
  }
  return accepted ? nutritionOperationKindForVerb(match[1]!) : null;
}

/**
 * Returns true when the message is an application-owned nutrition operation
 * (read, analyse, complete, apply, save, correct) rather than recipe creation.
 * These requests belong to the existing SHISO nutrition capabilities and must
 * never be routed to structured recipe generation, even when an unrelated
 * "generate" verb appears at the start.
 */
export function isNutritionOperationRequest(message: string): boolean {
  return classifyNutritionOperationRequest(message) !== null;
}

/**
 * Classifies one creation-mode message. `hasDraft` determines whether a
 * non-question, non-image request creates a new draft or refines the existing
 * one. Save intent is classified separately by `classifySaveIntent`.
 */
export function classifyCreationMessage(message: string, hasDraft: boolean): CreationMessageClassification {
  const text = normalized(message);
  const imageIntent = classifyImageGenerationIntent(text);
  const operationIntent = classifyImageOperationRequest(text);
  if (text.length === 0) return { kind: 'question', imageRequested: false };

  if (IMAGE_STATUS_QUESTION.test(text)) return { kind: 'question', imageRequested: false };
  if (RESUME_REQUEST.test(text)) return { kind: 'resume', imageRequested: false };
  const imageQuestion = IMAGE_QUESTION.test(text) || (QUESTION_START.test(text) && /\b(?:image|photo|picture|photograph)\b/i.test(text));
  if (imageQuestion) return { kind: 'question', imageRequested: false };

  const informationQuestion = QUESTION_START.test(text) || POLITE_INFORMATION_QUESTION.test(text);
  if (informationQuestion) {
    // "Can you make it spicier?" is a request, not a question about the draft.
    const actionAfterPolitePrefix = /^(?:can|could|would|will)\s+you\s+(?:make|add|change|use|replace|remove|increase|decrease|reduce|adjust|refine|update|swap|substitute)\b/i.test(text);
    if (!actionAfterPolitePrefix) return { kind: 'question', imageRequested: false };
  }

  if (operationIntent.authorized || imageIntent.authorized) {
    // Without a draft, "Create Mango Habanero Wings with an image" is a new
    // recipe request that includes an image requirement. "Generate an image"
    // (image first) is still only an image instruction. Image operations on
    // existing/inventoried recipes ("generate them", "replace the image",
    // "localize the external images") are NEVER recipe creation.
    if (
      !hasDraft &&
      /^(?:create|make|generate)\b/i.test(text) &&
      !/^(?:create|make|generate)\s+(?:an?\s+)?(?:image|photo|picture|photograph|illustration)\b/i.test(text) &&
      !/\b(?:them|those|these|missing|broken|external|existing|selected|current)\b/i.test(text)
    ) {
      return { kind: 'create', imageRequested: true };
    }
    // "Generate a recipe ... with an image" is a recipe request that carries
    // an image requirement, not an image-only instruction.
    const recipeCreationRequest = /\b(?:generate|create|make|write)\b[^.!?]{0,60}\brecipe\b/i.test(text)
      && !/\b(?:generate|create|make|write)\b[^.!?]{0,40}\b(?:image|photo|picture|photograph)\b[^.!?]{0,20}\brecipe\b/i.test(text);
    if (recipeCreationRequest) {
      return { kind: hasDraft ? 'refine' : 'create', imageRequested: true };
    }
    const imageOnly = IMAGE_ONLY_REQUEST.test(text)
      || operationIntent.operations.includes('replace')
      || operationIntent.operations.includes('localize');
    const hasOtherAction = NON_IMAGE_ACTION.test(text) || (REFINEMENT_HINT.test(text) && !imageOnly);
    if (!hasOtherAction) return { kind: 'image_request', imageRequested: true };
    return { kind: hasDraft ? 'refine' : 'create', imageRequested: true };
  }

  if (ADVICE_QUESTION.test(text)) {
    return { kind: 'conversation', imageRequested: false };
  }
  if (isNutritionOperationRequest(text)) {
    return { kind: 'conversation', imageRequested: false };
  }

  const explicitCreate = CREATE_VERB.test(text) || RECIPE_REQUEST.test(text);
  const asksForNewRecipe = RECIPE_REQUEST.test(text);
  if (hasDraft && !asksForNewRecipe && REFINEMENT_HINT.test(text)) {
    return { kind: 'refine', imageRequested: false };
  }
  if (hasDraft && !asksForNewRecipe && /^(?:can|could|would|will)\s+you\s+(?:make|add|change|use|replace|remove|increase|decrease|reduce|adjust|refine|update|swap|substitute)\b/i.test(text)) {
    return { kind: 'refine', imageRequested: false };
  }
  if (explicitCreate) {
    return { kind: 'create', imageRequested: false };
  }
  if (GREETING.test(text) || ACKNOWLEDGMENT.test(text) || PERSONAL_CONVERSATION.test(text)) {
    return { kind: 'conversation', imageRequested: false };
  }
  if (hasDraft) {
    // A non-command message in draft review is conversation/discussion, not a
    // silent replacement of the draft with a newly generated recipe.
    return { kind: 'conversation', imageRequested: false };
  }
  // With no draft, an ambiguous non-command is ordinary conversation. A new
  // recipe requires an explicit creation request.
  return { kind: 'conversation', imageRequested: false };
}

export interface CreationQuestionContext {
  readonly title: string;
  readonly servings?: number;
  readonly ingredientNames: readonly string[];
  readonly stepCount: number;
  readonly imageRequested: boolean;
  readonly draftSaved: boolean;
  readonly imagePendingConfirmation: boolean;
  readonly imagePreviewReady: boolean;
  readonly imageSaved: boolean;
}

/** A truthful, bounded answer that never calls structured recipe generation. */
export function answerCreationQuestion(message: string, context: CreationQuestionContext): string {
  const text = normalized(message).toLowerCase();
  const asksAboutImage = /\b(?:image|photo|picture|photograph)\b/.test(text);
  if (asksAboutImage) {
    if (context.imageSaved) {
      return `The image for ${context.title} was generated and saved through the image approval workflow. The recipe and its image are both in the Vault.`;
    }
    if (context.imagePreviewReady) {
      return `The requested image for ${context.title} is staged as a preview in the working recipe. Nothing has been saved automatically; choose Save to Vault to commit the recipe and image together, or try the image again.`;
    }
    if (context.imagePendingConfirmation) {
      return `The requested image for ${context.title} is awaiting your explicit provider confirmation in the working recipe. No provider call has been made yet; confirm there or ask me to try the image again.`;
    }
    if (context.imageRequested && !context.draftSaved) {
      return `You did ask for an image, and I kept that request with this ${context.title} working recipe. This working recipe has not been saved yet, and no image has been generated or saved yet. Ask me to try the image again and I will prepare the image quote/confirmation before anything is saved.`;
    }
    if (context.draftSaved) {
      return `The recipe ${context.title} was saved without an image. I have not generated or saved one. You can ask me to try the image again for this exact saved recipe, and paid/variable providers will require your explicit confirmation first.`;
    }
    return `The current ${context.title} working recipe did not include a confirmed image request, so no image was generated. Your recipe is unchanged. If you want an image, ask for one and I will stage it in the working recipe before saving.`;
  }

  if (/\bhow many\b/.test(text) && /\b(?:servings?|people|portions?)\b/.test(text) && context.servings !== undefined) {
    return context.draftSaved
      ? `The saved ${context.title} recipe serves ${context.servings}.`
      : `The current ${context.title} draft serves ${context.servings}; it is still unsaved and I have not changed it.`;
  }
  if (/\bhow many\b/.test(text) && /\b(?:steps?|instructions?)\b/.test(text)) {
    return context.draftSaved
      ? `The saved ${context.title} recipe has ${context.stepCount} instruction step${context.stepCount === 1 ? '' : 's'}.`
      : `The current ${context.title} draft has ${context.stepCount} instruction step${context.stepCount === 1 ? '' : 's'}; it is still unsaved and unchanged.`;
  }
  if (/\bingredients?\b/.test(text) && context.ingredientNames.length > 0) {
    return context.draftSaved
      ? `The saved ${context.title} recipe uses ${context.ingredientNames.slice(0, 12).join(', ')}${context.ingredientNames.length > 12 ? ', and more' : ''}.`
      : `The current ${context.title} draft uses ${context.ingredientNames.slice(0, 12).join(', ')}${context.ingredientNames.length > 12 ? ', and more' : ''}. It remains unsaved and unchanged.`;
  }
  if (context.draftSaved) {
    return `The saved ${context.title} recipe is in the Vault. Ask me to create another recipe, or switch to Chat with SHISO for a broader cooking question.`;
  }
  return `I kept your ${context.title} draft unchanged. It has ${context.ingredientNames.length} ingredient${context.ingredientNames.length === 1 ? '' : 's'} and ${context.stepCount} step${context.stepCount === 1 ? '' : 's'}, and nothing has been saved. Tell me which part you want to change and I will refine this same draft.`;
}


/**
 * Answers ordinary Create-mode conversation without a provider call, task
 * creation, draft mutation, or image authorization. It is intentionally
 * context-aware: it reports the actual saved/draft state instead of pretending
 * every turn is a recipe command.
 */
export function answerCreationConversation(message: string, context: CreationQuestionContext): string {
  const text = normalized(message);
  const title = context.title || 'your recipe';
  const savedImage = context.imageSaved
    ? ' Its image is saved in the Vault.'
    : context.imagePendingConfirmation
      ? ' Its image is waiting for your confirmation in the working recipe.'
      : context.imagePreviewReady
        ? ' Its image preview is staged in the working recipe and is not saved yet.'
        : '';
  if (ACKNOWLEDGMENT.test(text)) {
    if (context.draftSaved) return `You're welcome. ${title} is saved in the Vault.${savedImage}`;
    if (context.title && context.title !== 'recipe') {
      return `You're welcome. Your ${title} draft is still unsaved and unchanged. Tell me if you want to refine it, or ask me to create another recipe.`;
    }
    return "You're welcome. Tell me what you'd like to cook, and I'll create or refine a recipe only when you ask.";
  }
  if (GREETING.test(text)) {
    if (context.draftSaved) return `Hello! ${title} is saved in the Vault.${savedImage} What would you like to cook next?`;
    if (context.title && context.title !== 'recipe') return `Hello! Your ${title} draft is ready for review and remains unsaved. What would you like to change?`;
    return "Hello! Tell me what you'd like to cook, or ask a question about a recipe.";
  }
  if (ADVICE_QUESTION.test(text)) {
    if (context.draftSaved) {
      return `I can help you think through that as advice. I have not changed the saved ${title} recipe. If you want the substitution applied, ask me explicitly to refine it or create a new draft.`;
    }
    if (context.title && context.title !== 'recipe') {
      return `I can answer that as advice. Your ${title} draft is unchanged; ask me explicitly if you want the substitution applied.`;
    }
    return "I can help you think through that as advice. I won't create or change a recipe unless you explicitly ask.";
  }
  if (context.draftSaved) {
    return `${title} is saved in the Vault.${savedImage} You can ask me to create another recipe, or use Chat with SHISO for a broader cooking question.`;
  }
  if (context.title && context.title !== 'recipe') {
    return `I kept your ${title} draft unchanged. Tell me what you'd like to refine, or ask a question about the draft.`;
  }
  return "I'm here. Tell me what you'd like to cook, and I'll only generate a recipe when you explicitly ask.";
}


/**
 * UI-04: a natural-language retry of the CURRENT working recipe's image step.
 * Bounded to an explicit image/photo/picture object so "try again" for an
 * unrelated failed provider turn is never hijacked. The caller still binds the
 * retry to the live working recipe identity/revision and existing authorization
 * boundaries (fresh quote; one explicit confirmation per provider call).
 */
export function isImageRetryRequest(message: string): boolean {
  const text = normalized(message).toLowerCase();
  if (text.length === 0 || text.length > 120) return false;
  return /^(?:please\s+|can you\s+|could you\s+)?(?:try|retry|attempt|generate|make|create|produce|render)\s+(?:the\s+|that\s+|this\s+|an?\s+)?(?:recipe\s+)?(?:image|photo|picture|photograph)(?:\s+again)?[.!?]?$/.test(text)
    || /^(?:please\s+)?(?:try|retry)\s+(?:it|that)\s+again[.!]?$/.test(text);
}
