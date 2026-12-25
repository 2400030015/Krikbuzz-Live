import { putPush } from './queries';

const SINCE = 'krikbuzz.alerts-since';
/** A new browser can need half a minute; on networks that block push it never answers. */
const GIVE_UP_MS = 45_000;

export const pushSupported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const subscription = async () =>
  (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) ?? null;

/** On only while the server still sends: alerts end by themselves after some hours. */
export async function alertsOn(hours: number): Promise<boolean> {
  const since = Number(localStorage.getItem(SINCE) ?? 0);
  return Date.now() - since < hours * 3_600_000 && (await subscription()) !== null;
}

/** Asks the browser, then tells the server. Returns what went wrong in plain words, or null. */
export async function turnOn(publicKey: string): Promise<string | null> {
  if ((await Notification.requestPermission()) !== 'granted') {
    return 'Notifications are blocked for this site. Allow them in your browser settings.';
  }
  const registration = await navigator.serviceWorker.ready;
  try {
    const sub = await Promise.race([
      registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: publicKey,
      }),
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new Error('no answer from the push service'));
        }, GIVE_UP_MS);
      }),
    ]);
    await putPush('POST', sub.toJSON());
  } catch {
    return 'Alerts could not be turned on. Check your connection and try again.';
  }
  localStorage.setItem(SINCE, String(Date.now()));
  return null;
}

export async function turnOff(): Promise<void> {
  localStorage.removeItem(SINCE);
  const sub = await subscription();
  if (sub === null) return;
  await sub.unsubscribe();
  await putPush('DELETE', { endpoint: sub.endpoint }).catch(() => undefined);
}
