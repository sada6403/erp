import { useCallback, useRef, useState } from 'react';
import * as Location from 'expo-location';

/** Where the phone is now. `accuracy` is in metres (smaller is better). */
export type Fix = { lat: number; lng: number; accuracy: number | null };
export type LocateResult =
  | { ok: true; fix: Fix; fresh: boolean }
  | { ok: false; reason: 'denied' | 'blocked' | 'off' | 'timeout' | 'error' };

const toFix = (p: Location.LocationObject): Fix => ({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy == null ? null : Math.round(p.coords.accuracy * 10) / 10 });

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(null); });
  });
}

/**
 * Get the phone's position for a visit. Steps (each one is why a visit used to save without a location):
 * 1. ask permission and say WHY it failed (denied / blocked in system settings),
 * 2. say if the phone's location switch is off,
 * 3. use a recent known position straight away if there is one, then try a fresh high-accuracy fix for up to `timeoutMs` (a cold GPS fix takes 10-20 s),
 * 4. if the fresh fix does not arrive, fall back to the recent position instead of saving nothing.
 */
export async function locate(timeoutMs = 20000): Promise<LocateResult> {
  try {
    let perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted') perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') return { ok: false, reason: perm.canAskAgain === false ? 'blocked' : 'denied' };
    if (!(await Location.hasServicesEnabledAsync())) return { ok: false, reason: 'off' };
    const recent = await Location.getLastKnownPositionAsync({ maxAge: 2 * 60 * 1000, requiredAccuracy: 200 }).catch(() => null);
    const fresh = await withTimeout(Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }), timeoutMs);
    if (fresh) return { ok: true, fix: toFix(fresh), fresh: true };
    if (recent) return { ok: true, fix: toFix(recent), fresh: false };
    const any = await Location.getLastKnownPositionAsync().catch(() => null);
    return any ? { ok: true, fix: toFix(any), fresh: false } : { ok: false, reason: 'timeout' };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

/** A readable address for a position (street, town), or '' when the phone cannot look it up. Never throws. */
export async function addressOf(fix: Fix): Promise<string> {
  try {
    const r = await withTimeout(Location.reverseGeocodeAsync({ latitude: fix.lat, longitude: fix.lng }), 6000);
    const a = r?.[0];
    if (!a) return '';
    const street = [a.streetNumber, a.street ?? a.name].filter(Boolean).join(' ');
    return [street, a.district ?? a.subregion, a.city, a.region].filter((x, i, all) => !!x && all.indexOf(x) === i).join(', ').slice(0, 480);
  } catch {
    return '';
  }
}

export type LiveState = 'idle' | 'locating' | 'ready' | 'denied' | 'blocked' | 'off' | 'timeout' | 'error';

/** "Use my current location" for the visit form: tap, see the place and its accuracy, or a clear reason it failed. */
export function useLiveLocation() {
  const [state, setState] = useState<LiveState>('idle');
  const [fix, setFix] = useState<Fix | null>(null);
  const [address, setAddress] = useState('');
  const [fresh, setFresh] = useState(true);
  const run = useRef(0);
  const capture = useCallback(async () => {
    const id = ++run.current;
    setState('locating');
    const r = await locate();
    if (id !== run.current) return null;
    if (!r.ok) { setState(r.reason); return null; }
    setFix(r.fix); setFresh(r.fresh); setState('ready');
    const text = await addressOf(r.fix);
    if (id === run.current) setAddress(text);
    return { fix: r.fix, address: text };
  }, []);
  const clear = useCallback(() => { run.current++; setState('idle'); setFix(null); setAddress(''); }, []);
  return { state, fix, address, fresh, capture, clear };
}
