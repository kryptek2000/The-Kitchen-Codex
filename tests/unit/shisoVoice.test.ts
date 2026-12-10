import { describe, expect, it } from 'vitest';

import {
  SHISO_SPEECH_MAX_CHARS,
  SHISO_SPEECH_MAX_CHUNKS,
  splitShisoSpeechText,
} from '../../src/application-ui/useShisoVoice';

describe('ACI-06 — Heart narration chunking', () => {
  it('normalizes Markdown and keeps every request within the route limit', () => {
    const chunks = splitShisoSpeechText(
      '## Sear the chicken\n\nUse **1/2 teaspoon** of salt. [See the note](https://example.com).\n\nThen rest it for 5 minutes.',
    );
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.join(' ')).toContain('one half teaspoon');
    expect(chunks.join(' ')).not.toContain('https://example.com');
    expect(chunks.join(' ')).not.toContain('**');
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(SHISO_SPEECH_MAX_CHARS);
  });

  it('splits long prose at sentence or word boundaries', () => {
    const text = `${'A practical sentence about heat and texture. '.repeat(20)}${'sizzling '.repeat(80)}`;
    const chunks = splitShisoSpeechText(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.length).toBeLessThanOrEqual(SHISO_SPEECH_MAX_CHUNKS);
    for (const chunk of chunks) {
      expect(chunk.length).toBeGreaterThan(0);
      expect(chunk.length).toBeLessThanOrEqual(SHISO_SPEECH_MAX_CHARS);
    }
  });

  it('returns no narration for empty or formatting-only text', () => {
    expect(splitShisoSpeechText('')).toEqual([]);
    expect(splitShisoSpeechText('   \n\n  ')).toEqual([]);
    expect(splitShisoSpeechText('---')).toEqual([]);
  });

  it('bounds a very long reply instead of reading the whole transcript', () => {
    const chunks = splitShisoSpeechText('word '.repeat(20_000));
    expect(chunks).toHaveLength(SHISO_SPEECH_MAX_CHUNKS);
  });
});
