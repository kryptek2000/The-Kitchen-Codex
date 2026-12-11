/**
 * Browser implementation of the SHISO dictation contract.
 *
 * This is the only place that touches the Web Speech API. It is constructed by
 * the application composition root and passed into the platform-neutral hook.
 * It makes no provider or model call.
 */
import type {
  ShisoDictationAdapter,
  ShisoDictationSession,
  ShisoDictationStartOptions,
} from '../../application/adapters/ShisoDictationAdapter';

type RecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type RecognitionConstructor = new () => RecognitionLike;

function recognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  });
  return candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition ?? null;
}

function dictationErrorMessage(code: string): string {
  if (code === 'not-allowed' || code === 'service-not-allowed') {
    return 'Microphone permission was denied.';
  }
  if (code === 'no-speech') return 'No speech was detected. Try again when you are ready.';
  if (code === 'network') return 'The browser voice-input service is unavailable.';
  return 'Voice input stopped before a transcript was available.';
}

export class BrowserShisoDictationAdapter implements ShisoDictationAdapter {
  get available(): boolean {
    return recognitionConstructor() !== null;
  }

  start(options: ShisoDictationStartOptions): ShisoDictationSession | null {
    const Recognition = recognitionConstructor();
    if (Recognition === null) return null;
    let recognition: RecognitionLike;
    try {
      recognition = new Recognition();
    } catch {
      return null;
    }
    recognition.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event: any) => {
      const results = event?.results;
      if (!results) return;
      const pieces: string[] = [];
      for (let index = event.resultIndex ?? 0; index < results.length; index += 1) {
        const result = results[index];
        if (result?.isFinal !== true) continue;
        const text = String(result[0]?.transcript ?? '').trim();
        if (text.length > 0) pieces.push(text);
      }
      if (pieces.length > 0) options.onTranscript(pieces.join(' '));
    };
    recognition.onerror = (event: any) => {
      options.onError(dictationErrorMessage(String(event?.error ?? '')));
    };
    recognition.onend = () => {
      options.onEnd();
    };
    try {
      recognition.start();
    } catch {
      return null;
    }
    return {
      stop: () => {
        try { recognition.stop(); } catch { /* best effort */ }
      },
      abort: () => {
        try { recognition.abort(); } catch { /* best effort */ }
      },
    };
  }
}
