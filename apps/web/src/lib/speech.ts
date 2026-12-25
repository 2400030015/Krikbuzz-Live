import { useCallback, useEffect, useRef, useState } from 'react';

/** The parts of the browser's SpeechRecognition we use; TypeScript has no types for it. */
interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionClass = new () => Recognition;

const recognitionClass = (): RecognitionClass | undefined => {
  const w = window as { SpeechRecognition?: RecognitionClass } & {
    webkitSpeechRecognition?: RecognitionClass;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

const PROBLEMS: Partial<Record<string, string>> = {
  'not-allowed': 'The microphone is blocked. Allow it in your browser settings, or type instead.',
  'service-not-allowed': 'Voice is turned off in this browser. Type your question instead.',
  'audio-capture': 'No microphone was found. Type your question instead.',
  'no-speech': 'Nothing was heard. Tap the microphone and try again.',
  network: 'Voice needs a connection. Try again, or type your question.',
};

/**
 * Turns speech into text. `onText` gets the words as they are heard, so they can be read and
 * corrected; nothing is ever sent from here.
 */
export function useSpeech(onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const current = useRef<Recognition | null>(null);
  const report = useRef(onText);
  useEffect(() => {
    report.current = onText;
  }, [onText]);

  const drop = useCallback(() => {
    const r = current.current;
    current.current = null;
    if (r !== null) {
      r.onresult = r.onerror = r.onend = null;
      r.abort();
    }
    setListening(false);
  }, []);
  useEffect(() => drop, [drop]);

  const start = () => {
    const Recognition = recognitionClass();
    if (Recognition === undefined) return;
    drop();
    setProblem(null);
    const r = new Recognition();
    r.lang = 'en-IN'; // also understands Hinglish and Indian names best
    r.interimResults = true;
    r.onresult = (e) => {
      const heard = Array.from(e.results, (x) => x[0]?.transcript ?? '').join('');
      report.current(heard.trim());
    };
    r.onerror = (e) => {
      if (e.error !== 'aborted') {
        setProblem(PROBLEMS[e.error] ?? 'Voice did not work. Type your question instead.');
      }
    };
    r.onend = () => {
      current.current = null;
      setListening(false);
    };
    current.current = r;
    try {
      r.start();
      setListening(true);
    } catch {
      drop();
      setProblem('Voice did not work. Type your question instead.');
    }
  };

  return {
    supported: recognitionClass() !== undefined,
    listening,
    problem,
    start,
    /** Finishes the sentence being heard. */
    stop: () => current.current?.stop(),
    /** Forgets it, for example because the question is already being sent. */
    cancel: () => {
      drop();
      setProblem(null);
    },
  };
}
