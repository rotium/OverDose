/**
 * The gateway's profile list, shared by every picker for as long as the skin
 * runs, so opening one is instant: it shows the list already here and checks
 * the gateway quietly behind it. The skin fetches it once at start
 * (`prefetchProfiles`), so even the first open finds it waiting.
 *
 * A refresh that returns the same profiles (same ids and content, in the same
 * order) keeps the list it has, so nothing on screen is redrawn.
 */
import { createSignal } from 'solid-js';
import { api, type ProfileRecord } from '../api';
import { log } from '../debugLog';
import { loadProfileUse } from './profileUse';
import { PROFILE_USE_ENABLED } from './profileUseSwitch';

const [list, setList] = createSignal<ProfileRecord[] | null>(null);

/** The last list the gateway gave; null until the first one arrives. */
export const profileList = list;

const sameList = (a: readonly ProfileRecord[] | null, b: readonly ProfileRecord[]): boolean =>
  !!a &&
  a.length === b.length &&
  a.every(
    (r, i) =>
      r.id === b[i]!.id &&
      r.compoundHash === b[i]!.compoundHash &&
      r.visibility === b[i]!.visibility &&
      r.isDefault === b[i]!.isDefault,
  );

let inFlight: Promise<ProfileRecord[]> | null = null;

/** Ask the gateway for the list; overlapping calls share one request.
 *  Rejects on a gateway error (the list already here stays). */
export const refreshProfiles = (
  fetch: () => Promise<ProfileRecord[]> = () => api.profiles({}),
): Promise<ProfileRecord[]> => {
  inFlight ??= fetch()
    .then((next) => {
      if (!sameList(list(), next)) setList(next);
      return list()!;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
};

/** At skin start: the profile list and (while they're on) the shot counts,
 *  in the background. */
export const prefetchProfiles = (): void => {
  refreshProfiles().catch((e) => log.warn('profile', 'profile prefetch failed', e));
  if (PROFILE_USE_ENABLED) void loadProfileUse();
};

/** Tests: forget the list. */
export const resetProfileStore = (): void => {
  setList(null);
  inFlight = null;
};
