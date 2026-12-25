import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { alertsOn, pushSupported, turnOff, turnOn } from '../lib/push';
import { getPushKey, keys } from '../lib/queries';
import { BellIcon, InstallIcon } from './icons';

interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
}

function Alerts({ publicKey, hours }: { publicKey: string; hours: number }) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    void alertsOn(hours).then(setOn);
  }, [hours]);

  const toggle = async () => {
    setBusy(true);
    const problem = on ? await turnOff().then(() => null) : await turnOn(publicKey);
    setBusy(false);
    setOn(problem === null ? !on : on);
    setNote(
      problem ??
        (on
          ? 'Wicket alerts are off.'
          : `You will hear about every wicket for the next ${String(hours)} hours.`),
    );
  };
  return (
    <>
      <button
        type="button"
        aria-pressed={on}
        disabled={busy}
        onClick={() => void toggle()}
        className={`btn flex-1 border ${on ? 'border-gold text-gold-text' : 'border-line'}`}
      >
        <BellIcon />
        {busy && !on ? 'Turning on…' : on ? 'Wicket alerts on' : 'Wicket alerts'}
      </button>
      <p role="status" className="order-last basis-full text-sm text-muted empty:hidden">
        {note}
      </p>
    </>
  );
}

/** Ways to keep the match close. Each button appears only where the browser can do it. */
export function Extras() {
  const [install, setInstall] = useState<InstallEvent | null>(null);
  useEffect(() => {
    const offer = (e: Event) => {
      e.preventDefault();
      setInstall(e as InstallEvent);
    };
    window.addEventListener('beforeinstallprompt', offer);
    return () => {
      window.removeEventListener('beforeinstallprompt', offer);
    };
  }, []);
  const push = useQuery({
    queryKey: keys.pushKey,
    queryFn: getPushKey,
    enabled: pushSupported(),
    staleTime: Infinity,
  }).data;
  const key = push?.publicKey ?? null;
  if (install === null && key === null) return null;
  return (
    <section aria-label="Alerts and app" className="flex flex-wrap gap-2">
      {key !== null && push !== undefined && <Alerts publicKey={key} hours={push.hours} />}
      {install !== null && (
        <button
          type="button"
          onClick={() => {
            void install.prompt();
            setInstall(null);
          }}
          className="btn flex-1 border border-line"
        >
          <InstallIcon />
          Install app
        </button>
      )}
    </section>
  );
}
