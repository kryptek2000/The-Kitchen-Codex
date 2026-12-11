/**
 * ACI-06 — SHISO voice presence.
 *
 * Reuses the existing Heart voice route (`/api/voice/speak`) and the existing
 * speech normalization. It is deliberately small: no second provider route, no
 * silent fallback, no model call. Browser dictation is a separate, clearly
 * labeled input aid and never claims provider availability.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import type {
  ShisoDictationAdapter,
  ShisoDictationSession,
} from '../application/adapters/ShisoDictationAdapter';
import { normalizeSpeechText } from '../application/speechText';

export const SHISO_SPEECH_MAX_CHARS = 480;
export const SHISO_SPEECH_MAX_CHUNKS = 8;

/** Split a reply into bounded, sentence-aware narration chunks. */
export function splitShisoSpeechText(
  text: string,
  maxChars = SHISO_SPEECH_MAX_CHARS,
  maxChunks = SHISO_SPEECH_MAX_CHUNKS,
): string[] {
  const normalized = normalizeSpeechText(text)
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length === 0) return [];
  const limit = Math.max(80, maxChars);
  const sentences = normalized.match(/[^.!?]+[.!?]+(?:["')\]]+)?|\S[^.!?]*$/g) ?? [normalized];
  const chunks: string[] = [];
  let current = '';
  const push = () => {
    const value = current.trim();
    if (value.length > 0) chunks.push(value);
    current = '';
  };
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (sentence.length === 0) continue;
    if (sentence.length > limit) {
      for (const word of sentence.split(/\s+/)) {
        if (word.length === 0) continue;
        const candidate = current.length === 0 ? word : `${current} ${word}`;
        if (candidate.length > limit) {
          push();
          current = word;
        } else {
          current = candidate;
        }
      }
      continue;
    }
    const candidate = current.length === 0 ? sentence : `${current} ${sentence}`;
    if (candidate.length > limit) {
      push();
      current = sentence;
    } else {
      current = candidate;
    }
  }
  push();
  return chunks.slice(0, Math.max(1, maxChunks));
}

export type ShisoHeartVoiceState =
  | 'idle'
  | 'checking'
  | 'preparing'
  | 'speaking'
  | 'unavailable'
  | 'error';

export interface ShisoHeartVoice {
  readonly state: ShisoHeartVoiceState;
  readonly available: boolean;
  readonly reason: string | null;
  readonly speak: (text: string) => Promise<void>;
  readonly stop: () => void;
}

/**
 * The single SHISO narration controller. It uses the same Heart endpoint and
 * voice as Cooking Mode, but keeps its own short-lived playback state so it can
 * be interrupted without disturbing the cooking-step cache.
 */
export function useShisoHeartVoice(
  network: NetworkAdapter | undefined,
  enabled: boolean,
): ShisoHeartVoice {
  const [state, setState] = useState<ShisoHeartVoiceState>('idle');
  const [available, setAvailable] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  const releasePlayback = useCallback(() => {
    try { audioRef.current?.pause(); } catch { /* best effort */ }
    audioRef.current = null;
    if (urlRef.current !== null) {
      try { URL.revokeObjectURL(urlRef.current); } catch { /* best effort */ }
      urlRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    generationRef.current += 1;
    try { abortRef.current?.abort(); } catch { /* best effort */ }
    abortRef.current = null;
    releasePlayback();
    if (!mountedRef.current) return;
    setState((current) => (available ? 'idle' : current === 'checking' ? 'checking' : 'unavailable'));
  }, [available, releasePlayback]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      try { abortRef.current?.abort(); } catch { /* best effort */ }
      abortRef.current = null;
      releasePlayback();
    };
  }, [releasePlayback]);

  useEffect(() => {
    if (enabled) return undefined;
    generationRef.current += 1;
    try { abortRef.current?.abort(); } catch { /* best effort */ }
    abortRef.current = null;
    releasePlayback();
    if (mountedRef.current) setState('idle');
    return undefined;
  }, [enabled, releasePlayback]);

  useEffect(() => {
    if (!enabled) return undefined;
    if (network === undefined) {
      setAvailable(false);
      setReason('The Heart voice service is not reachable from this surface.');
      setState('unavailable');
      return undefined;
    }
    let cancelled = false;
    setState('checking');
    setReason(null);
    network.get<{ enabled?: boolean; available?: boolean; reason?: string }>('/api/voice/status')
      .then((response) => {
        if (cancelled || !mountedRef.current) return;
        const data = response.data;
        const isAvailable = response.ok && Boolean(data?.enabled ?? data?.available);
        setAvailable(isAvailable);
        setReason(isAvailable ? null : (data?.reason || 'Heart is not available on this system.'));
        setState(isAvailable ? 'idle' : 'unavailable');
      })
      .catch(() => {
        if (cancelled || !mountedRef.current) return;
        setAvailable(false);
        setReason('The Heart voice service could not be reached.');
        setState('unavailable');
      });
    return () => { cancelled = true; };
  }, [enabled, network]);

  const speak = useCallback(async (text: string) => {
    if (!enabled || !available || network?.postBytes === undefined) {
      if (mountedRef.current) {
        setReason(available ? null : (reason ?? 'Heart is not available on this system.'));
        setState(available ? 'error' : 'unavailable');
      }
      return;
    }
    const chunks = splitShisoSpeechText(text);
    if (chunks.length === 0) return;
    generationRef.current += 1;
    const generation = generationRef.current;
    try { abortRef.current?.abort(); } catch { /* best effort */ }
    releasePlayback();
    const controller = new AbortController();
    abortRef.current = controller;
    setState('preparing');
    setReason(null);
    try {
      for (let index = 0; index < chunks.length; index += 1) {
        if (!mountedRef.current || generation !== generationRef.current || controller.signal.aborted) return;
        const response = await network.postBytes('/api/voice/speak', {
          text: chunks[index],
          voice: 'af_heart',
        }, {
          headers: {
            'X-TKC-Voice-Request': `shiso-${Date.now()}-${index}`,
            'X-TKC-Voice-Kind': 'foreground',
          },
          signal: controller.signal,
        });
        if (!mountedRef.current || generation !== generationRef.current || controller.signal.aborted) return;
        if (!response.ok || response.bytes === undefined) {
          throw new Error('Heart did not return narration audio.');
        }
        const blob = new Blob(
          [new Uint8Array(response.bytes) as unknown as BlobPart],
          { type: response.contentType || 'audio/wav' },
        );
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        const audio = new Audio(url);
        audioRef.current = audio;
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            audio.pause();
            reject(new DOMException('Narration stopped', 'AbortError'));
          };
          controller.signal.addEventListener('abort', onAbort, { once: true });
          audio.onended = () => {
            controller.signal.removeEventListener('abort', onAbort);
            resolve();
          };
          audio.onerror = () => {
            controller.signal.removeEventListener('abort', onAbort);
            reject(new Error('Narration playback failed.'));
          };
          audio.play().catch((error) => {
            controller.signal.removeEventListener('abort', onAbort);
            reject(error);
          });
          if (generation !== generationRef.current) onAbort();
          setState('speaking');
        });
        if (urlRef.current === url) {
          try { URL.revokeObjectURL(url); } catch { /* best effort */ }
          urlRef.current = null;
        }
        audioRef.current = null;
      }
      if (mountedRef.current && generation === generationRef.current) setState('idle');
    } catch (error) {
      if (!mountedRef.current || generation !== generationRef.current) return;
      if ((error as { name?: string })?.name === 'AbortError') {
        setState('idle');
        return;
      }
      releasePlayback();
      setReason('Heart could not narrate that reply. The text is unchanged.');
      setState('error');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [available, enabled, network, reason, releasePlayback]);

  return { state, available, reason, speak, stop };
}

export interface ShisoDictation {
  readonly available: boolean;
  readonly listening: boolean;
  readonly error: string | null;
  readonly start: () => void;
  readonly stop: () => void;
}

/**
 * Dictation is an explicit input aid. The browser speech API lives behind the
 * platform adapter; this hook remains platform-neutral.
 */
export function useShisoDictation(
  adapter: ShisoDictationAdapter | undefined,
  onText: (text: string) => void,
): ShisoDictation {
  const [available, setAvailable] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionRef = useRef<ShisoDictationSession | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  useEffect(() => {
    setAvailable(adapter?.available === true);
    return () => {
      try { sessionRef.current?.abort(); } catch { /* best effort */ }
      sessionRef.current = null;
    };
  }, [adapter]);

  const stop = useCallback(() => {
    try { sessionRef.current?.stop(); } catch { /* best effort */ }
    sessionRef.current = null;
    setListening(false);
  }, []);

  const start = useCallback(() => {
    if (sessionRef.current !== null) {
      stop();
      return;
    }
    if (adapter === undefined || !adapter.available) {
      setError('Voice input is not available in this app shell.');
      return;
    }
    setError(null);
    let session: ShisoDictationSession | null = null;
    session = adapter.start({
      onTranscript: (text) => onTextRef.current(text),
      onError: (message) => setError(message),
      onEnd: () => {
        if (sessionRef.current === session) sessionRef.current = null;
        setListening(false);
      },
    });
    if (session === null) {
      setListening(false);
      setError('Voice input could not start in this app shell.');
      return;
    }
    sessionRef.current = session;
    setListening(true);
  }, [adapter, stop]);

  return { available, listening, error, start, stop };
}
