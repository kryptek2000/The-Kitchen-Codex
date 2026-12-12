/**
 * ACI-LA2-G image continuation: the conversation's image status must agree
 * with the actual controller phase. A confirmation instruction is emitted only
 * while the panel is really awaiting confirmation.
 */
import { describe, expect, it } from 'vitest';

import { describeImageWorkflowStatus } from '../../src/core/shiso/imageWorkflowStatus';

describe('ACI-LA2-G image workflow status', () => {
  it('asks for confirmation only when the controller is confirming', () => {
    const status = describeImageWorkflowStatus({
      phase: 'confirming',
      costLabel: 'Estimated cost: $0.04',
      provider: 'openrouter-image',
      model: 'seedream-4.5',
    });
    expect(status.ok).toBe(true);
    expect(status.status).toBe('confirmation_required');
    expect(status.requiresConfirmation).toBe(true);
    expect(status.message).toContain('Confirm');
    expect(status.message).toContain('$0.04');
  });

  it('reports a failed or absent workflow as a failure with a retry path, never a confirmation', () => {
    for (const input of [
      { phase: 'idle' as const, message: 'The image provider rejected the request. Nothing was saved.' },
      { phase: 'idle' as const },
    ]) {
      const status = describeImageWorkflowStatus(input);
      expect(status.ok).toBe(false);
      expect(status.status).toBe('error');
      expect(status.message).not.toMatch(/confirm the image/i);
      expect(status.message).toMatch(/nothing was (generated|saved)/i);
    }
  });

  it('describes in-flight work as progress, not as a pending confirmation', () => {
    for (const phase of ['quoting', 'generating', 'saving'] as const) {
      const status = describeImageWorkflowStatus({ phase });
      expect(status.ok).toBe(true);
      expect(status.status).toBe('generating');
      expect(status.requiresConfirmation).not.toBe(true);
      expect(status.message).not.toMatch(/confirm the image/i);
    }
  });

  it('reports a ready preview and a saved image truthfully', () => {
    const preview = describeImageWorkflowStatus({ phase: 'preview', provider: 'openrouter-image' });
    expect(preview.status).toBe('preview');
    expect(preview.requiresConfirmation).toBe(false);
    expect(preview.message).toMatch(/nothing has been saved/i);
    const saved = describeImageWorkflowStatus({ phase: 'saved', message: 'Saved as Assets/wings.png' });
    expect(saved.status).toBe('saved');
    expect(saved.message).toContain('Assets/wings.png');
  });
});
