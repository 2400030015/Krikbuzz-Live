import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getGoogleConfig } from '../lib/queries';

interface GoogleId {
  initialize: (o: { client_id: string; callback: (r: { credential: string }) => void }) => void;
  renderButton: (el: HTMLElement, o: Record<string, string | number>) => void;
}
declare global {
  interface Window {
    google?: { accounts: { id: GoogleId } };
  }
}

let script: Promise<void> | undefined;
const loadGoogle = () =>
  (script ??= new Promise<void>((resolve, reject) => {
    const el = document.createElement('script');
    el.src = 'https://accounts.google.com/gsi/client';
    el.async = true;
    el.onload = () => {
      resolve();
    };
    el.onerror = () => {
      script = undefined;
      el.remove();
      reject(new Error('Google sign-in did not load'));
    };
    document.head.append(el);
  }));

/** Google's own button, as its rules require. Shows nothing when the server has no client id. */
export function GoogleButton({
  signup,
  onCredential,
}: {
  signup: boolean;
  onCredential: (credential: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const send = useRef(onCredential);
  const [failed, setFailed] = useState(false);
  const config = useQuery({
    queryKey: ['google-config'],
    queryFn: getGoogleConfig,
    staleTime: Infinity,
  });
  const clientId = config.data?.clientId ?? null;

  useEffect(() => {
    send.current = onCredential;
  });
  useEffect(() => {
    if (clientId === null) return;
    let gone = false;
    loadGoogle().then(
      () => {
        const id = window.google?.accounts.id;
        if (gone || box.current === null || id === undefined) return;
        id.initialize({
          client_id: clientId,
          callback: (r) => {
            send.current(r.credential);
          },
        });
        id.renderButton(box.current, {
          theme: 'outline',
          size: 'large',
          text: signup ? 'signup_with' : 'continue_with',
          logo_alignment: 'center',
          width: Math.min(400, Math.max(200, box.current.clientWidth)),
        });
      },
      () => {
        if (!gone) setFailed(true);
      },
    );
    return () => {
      gone = true;
    };
  }, [clientId, signup]);

  if (clientId === null) return null;
  return (
    <div className="mt-6">
      {failed ? (
        <p className="text-muted">Google sign-in did not load. Use your email instead.</p>
      ) : (
        <div ref={box} className="flex min-h-11 justify-center" style={{ colorScheme: 'light' }} />
      )}
      <p className="mt-5 flex items-center gap-3 text-sm text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
        or with your email
      </p>
    </div>
  );
}
