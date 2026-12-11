// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

import type {
  ShisoDictationAdapter,
  ShisoDictationStartOptions,
} from '../../src/application/adapters/ShisoDictationAdapter';
import { useShisoDictation } from '../../src/application-ui/useShisoVoice';

function Probe({ adapter }: { readonly adapter?: ShisoDictationAdapter }) {
  const [text, setText] = useState('');
  const dictation = useShisoDictation(adapter, setText);
  return (
    <div>
      <button onClick={() => { if (dictation.listening) dictation.stop(); else dictation.start(); }}>dictate</button>
      <span data-testid="listening">{dictation.listening ? 'listening' : 'idle'}</span>
      <span data-testid="text">{text}</span>
      <span data-testid="error">{dictation.error ?? ''}</span>
    </div>
  );
}

describe('ACI-06-CI1 — platform-neutral SHISO dictation', () => {
  it('starts through the adapter, appends a final transcript and stops cleanly', async () => {
    let options: ShisoDictationStartOptions | null = null;
    const stop = vi.fn();
    const abort = vi.fn();
    const adapter: ShisoDictationAdapter = {
      available: true,
      start: (next) => {
        options = next;
        return { stop, abort };
      },
    };
    const { unmount } = render(<Probe adapter={adapter} />);
    fireEvent.click(screen.getByText('dictate'));
    await waitFor(() => expect(screen.getByTestId('listening').textContent).toBe('listening'));
    act(() => options!.onTranscript('two carrots'));
    await waitFor(() => expect(screen.getByTestId('text').textContent).toBe('two carrots'));
    act(() => options!.onEnd());
    await waitFor(() => expect(screen.getByTestId('listening').textContent).toBe('idle'));
    fireEvent.click(screen.getByText('dictate'));
    await waitFor(() => expect(screen.getByTestId('listening').textContent).toBe('listening'));
    fireEvent.click(screen.getByText('dictate'));
    expect(stop).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('dictate'));
    await waitFor(() => expect(screen.getByTestId('listening').textContent).toBe('listening'));
    unmount();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('reports adapter errors and unavailable shells without touching browser globals', async () => {
    let options: ShisoDictationStartOptions | null = null;
    const adapter: ShisoDictationAdapter = {
      available: true,
      start: (next) => {
        options = next;
        return { stop: () => {}, abort: () => {} };
      },
    };
    render(<Probe adapter={adapter} />);
    fireEvent.click(screen.getByText('dictate'));
    await waitFor(() => expect(screen.getByTestId('listening').textContent).toBe('listening'));
    act(() => options!.onError('Microphone permission was denied.'));
    await waitFor(() => expect(screen.getByTestId('error').textContent).toBe('Microphone permission was denied.'));

    render(<Probe />);
    fireEvent.click(screen.getAllByText('dictate')[1]!);
    await waitFor(() => {
      const errors = screen.getAllByTestId('error');
      expect(errors[errors.length - 1]!.textContent).toContain('not available');
    });
  });
});
