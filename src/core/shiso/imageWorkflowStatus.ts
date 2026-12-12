/**
 * One truthful mapping from the image controller's actual phase to what SHISO
 * is told. The conversation may only instruct the owner to confirm when the
 * controller is really awaiting confirmation; a failed or absent workflow is a
 * failure with a retry path, and an in-flight one is progress, not a prompt.
 *
 * Pure and application-owned: no provider, no spending, no UI state.
 */


/** Structurally matches the application's image-generation tool port. */
export interface ImageWorkflowOutcome {
  readonly ok: boolean;
  readonly status: 'preview' | 'confirmation_required' | 'generating' | 'saved' | 'error';
  readonly message: string;
  readonly provider?: string;
  readonly model?: string;
  readonly costLabel?: string;
  readonly requiresConfirmation?: boolean;
}

export type ImageWorkflowPhase =
  | 'idle'
  | 'quoting'
  | 'confirming'
  | 'generating'
  | 'preview'
  | 'saving'
  | 'saved';

export interface ImageWorkflowStatusInput {
  readonly phase: ImageWorkflowPhase;
  readonly message?: string;
  readonly costLabel?: string;
  readonly provider?: string;
  readonly model?: string;
}

export function describeImageWorkflowStatus(
  input: ImageWorkflowStatusInput,
): ImageWorkflowOutcome {
  const route = {
    ...(input.provider !== undefined ? { provider: input.provider } : {}),
    ...(input.model !== undefined ? { model: input.model } : {}),
  };
  switch (input.phase) {
    case 'confirming':
      return {
        ok: true,
        status: 'confirmation_required',
        message: `${input.costLabel ?? 'This image model requires confirmation.'} Confirm the image generation in the SHISO image panel; nothing is saved automatically.`,
        ...route,
        ...(input.costLabel !== undefined ? { costLabel: input.costLabel } : {}),
        requiresConfirmation: true,
      };
    case 'preview':
      return {
        ok: true,
        status: 'preview',
        message: 'The image preview is ready. Nothing has been saved; use Save Image or Cancel in the SHISO image panel.',
        ...route,
        requiresConfirmation: false,
      };
    case 'saved':
      return { ok: true, status: 'saved', message: input.message ?? 'The image was saved to the Vault.' };
    case 'idle':
      return {
        ok: false,
        status: 'error',
        message:
          input.message ??
          'No image workflow is active for this recipe. Nothing was generated. Ask me to generate an image and I will start the existing quote and confirmation flow.',
      };
    case 'quoting':
      return {
        ok: true,
        status: 'generating',
        message: 'Preparing the image provider quote. Nothing has been generated yet; the SHISO image panel shows the live status.',
      };
    case 'generating':
    case 'saving':
    default:
      return {
        ok: true,
        status: 'generating',
        message:
          input.phase === 'saving'
            ? 'The approved image is being saved. The SHISO image panel shows the live status.'
            : 'Image generation is running. The SHISO image panel shows its live status; wait for the preview or a truthful failure before taking any action.',
      };
  }
}
