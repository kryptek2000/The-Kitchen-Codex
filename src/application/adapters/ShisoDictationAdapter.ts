/**
 * Platform-neutral dictation contract for SHISO.
 *
 * The application and presentation layers must not touch browser speech APIs
 * directly. The browser composition root supplies the concrete adapter.
 */
export interface ShisoDictationStartOptions {
  readonly onTranscript: (text: string) => void;
  readonly onError: (message: string) => void;
  readonly onEnd: () => void;
}

export interface ShisoDictationSession {
  /** Stops listening and lets the browser deliver any final transcript. */
  stop(): void;
  /** Cancels immediately without delivering a final transcript (unmount). */
  abort(): void;
}

export interface ShisoDictationAdapter {
  readonly available: boolean;
  start(options: ShisoDictationStartOptions): ShisoDictationSession | null;
}
