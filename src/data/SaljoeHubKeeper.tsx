/**
 * Tells SALJOE TECH this copy is alive, and which version it runs.
 *
 * Fire and forget, like LicenceKeeper: the module itself only actually goes out
 * twice a day, so mounting this costs nothing and a hub that is down or
 * switched off costs the till nothing at all — not a delay, not a message, not
 * a failed request anybody ever sees.
 *
 * Whatever is queued (a registration made offline, a marketing switch flipped
 * with no signal) is delivered on the same pass, so a shop that comes back into
 * coverage catches up without anybody doing anything.
 */
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as hub from './saljoeHub';

/** At most this often when the app comes back to the front. */
const MIN_GAP_MS = 15 * 60 * 1000;

export default function SaljoeHubKeeper() {
  const last = useRef(0);

  useEffect(() => {
    const go = async (force = false) => {
      if (!force && Date.now() - last.current < MIN_GAP_MS) return;
      last.current = Date.now();
      try {
        await hub.checkin(null);
        await hub.flush();
      } catch { /* a shop out of signal must not be bothered about it */ }
    };

    go(true);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') go(); });
    return () => sub.remove();
  }, []);

  return null;
}
