import { useEffect, useRef, useState, type ReactNode } from 'react';

const SEEN = 'krikbuzz.intro';
/** Seconds: the board drops in, then the page behind takes over. */
const TITLE_AT = 5.95;
const END_AT = 9;
const LEAVE_MS = 650;
/** On a slow connection the board comes without the film. */
const GIVE_UP_MS = 6_000;

/** A fixed moment of the film for checking the picture; development only. */
const still = (): number | null => {
  if (!import.meta.env.DEV) return null;
  const at = new URLSearchParams(location.search).get('intro');
  return at === null ? null : Number(at);
};

/** Once for each time the site is opened. Not when offline: then the score is what matters. */
function wanted(): boolean {
  if (still() !== null) return true;
  try {
    return (
      navigator.onLine &&
      typeof matchMedia === 'function' &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches &&
      sessionStorage.getItem(SEEN) === null
    );
  } catch {
    return false;
  }
}

const NAME = 'KRIKBUZZ';

function Film({ onEnd }: { onEnd: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const end = useRef(onEnd);
  const [started, setStarted] = useState(false);
  const [title, setTitle] = useState(false);

  useEffect(() => {
    const el = canvas.current;
    if (el === null) return;
    let stopped = false;
    let frame = 0;
    let titleTimer: number | undefined;
    let cleanUp: (() => void) | undefined;
    const board = () => {
      setTitle(true);
      titleTimer = window.setTimeout(
        () => {
          end.current();
        },
        (END_AT - TITLE_AT) * 1_000,
      );
    };
    const giveUp = window.setTimeout(() => {
      stopped = true;
      board();
    }, GIVE_UP_MS);

    import('./scene')
      .then(({ createFilm }) => {
        if (stopped) return;
        const film = createFilm(el);
        window.addEventListener('resize', film.resize);
        cleanUp = () => {
          window.removeEventListener('resize', film.resize);
          film.dispose();
        };
        // Draw one picture of each shot now, so nothing stutters later.
        for (const t of [1.5, 3.4, 4.6, 0]) film.render(t);
        window.clearTimeout(giveUp);
        setStarted(true);
        const at = still();
        if (at !== null) {
          film.render(at);
          if (at >= TITLE_AT) setTitle(true);
          return;
        }
        let t = 0;
        let before = performance.now();
        let shown = false;
        const step = (now: number) => {
          // A slow frame slows the film a little rather than skipping the best part.
          t += Math.min(0.06, Math.max(0, now - before) / 1_000);
          before = now;
          film.render(t);
          if (t >= TITLE_AT && !shown) {
            shown = true;
            board();
          }
          frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
      })
      .catch(() => {
        // No 3D on this device: the board alone is still a good opening.
        window.clearTimeout(giveUp);
        if (!stopped) board();
      });
    return () => {
      stopped = true;
      window.clearTimeout(giveUp);
      window.clearTimeout(titleTimer);
      cancelAnimationFrame(frame);
      cleanUp?.();
    };
  }, []);

  return (
    <>
      <canvas
        ref={canvas}
        aria-hidden="true"
        className={`absolute inset-0 size-full transition-opacity duration-500 ${started ? '' : 'opacity-0'}`}
      />
      <div aria-hidden="true" className="intro-frame" />
      {title && (
        <div aria-hidden="true" className="absolute inset-0 grid place-items-center">
          <div className="intro-board">
            <div className="board px-[0.9rem] pt-4 pb-3 sm:px-7 sm:pt-7 sm:pb-5">
              <div className="score flex gap-[0.05em] text-[min(9rem,14.4vw)] leading-none font-semibold">
                {Array.from(NAME, (letter, i) => (
                  <span
                    key={i}
                    className={`plate intro-plate ${i === 0 ? 'plate-out' : ''}`}
                    style={{ animationDelay: `${String(420 + i * 85)}ms` }}
                  >
                    {letter}
                  </span>
                ))}
              </div>
              <p className="intro-line mt-3 text-center text-lg sm:mt-4 sm:text-2xl">
                Every ball, the moment it lands
              </p>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function Intro({ children }: { children: ReactNode }) {
  const [stage, setStage] = useState<'on' | 'leaving' | 'off'>(() => (wanted() ? 'on' : 'off'));
  const leave = () => {
    try {
      sessionStorage.setItem(SEEN, '1');
    } catch {
      // It plays again after a reload, which does no harm.
    }
    setStage((s) => (s === 'on' ? 'leaving' : s));
  };

  useEffect(() => {
    if (stage !== 'leaving') return;
    const timer = window.setTimeout(() => {
      setStage('off');
    }, LEAVE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [stage]);
  useEffect(() => {
    if (stage !== 'on') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') leave();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [stage]);

  return (
    <>
      <div inert={stage === 'on'}>{children}</div>
      {stage !== 'off' && (
        <div className={`intro ${stage === 'leaving' ? 'intro-leaving' : ''}`} onClick={leave}>
          <Film onEnd={leave} />
          <button
            type="button"
            className="btn absolute right-4 bottom-[max(3.25vh_-_22px,env(safe-area-inset-bottom))] z-1 text-[#f6f3e6]"
          >
            Skip intro
          </button>
        </div>
      )}
    </>
  );
}
