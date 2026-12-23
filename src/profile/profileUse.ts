/**
 * How often, and how lately, each profile was brewed — for the picker's
 * "684 shots · today", its Last/Most brewed sorts and its Brewed filter.
 *
 * Counted from the gateway's shot history. Each shot records the id of the
 * profile it ran (`workflow.profileHash`) and its title. A profile's id
 * changes whenever its content does (an edit, or an update to a bundled
 * profile), so most past shots point at an id no current profile has: those
 * count by title instead. Two current profiles with the same title (a copy
 * of a bundled one, say) both get the title's count.
 *
 * The whole history is heavy to fetch (about 1,200 shots on a busy machine is
 * 13 pages and several MB), so the tally is cached on the device and topped up
 * from the newest shots on each open. A one-shot request first checks whether
 * anything changed at all.
 */
import { api, type GatewayShotSummary, type ProfileRecord } from '../api';
import { log } from '../debugLog';
import { profileTitle } from './profileFacts';

export interface UseEntry {
  /** Shots brewed with it. */
  n: number;
  /** Newest shot's time, epoch ms; 0 when never brewed. */
  last: number;
}

/** Shots counted by profile id + title. The key is `${id}\n${title}`. */
export type UseTally = Record<string, UseEntry>;

const SEP = '\n';

/** Count a run of shots into `into` (mutated and returned). */
export const tallyShots = (
  shots: readonly GatewayShotSummary[],
  into: UseTally = {},
): UseTally => {
  for (const s of shots) {
    const w = s.workflow as { profileHash?: string; profile?: { title?: string } } | undefined;
    const id = (w?.profileHash ?? '').trim();
    const title = (w?.profile?.title ?? '').trim();
    if (!id && !title) continue;
    const key = id + SEP + title;
    const at = Date.parse(s.timestamp) || 0;
    const e = into[key] ?? (into[key] = { n: 0, last: 0 });
    e.n += 1;
    if (at > e.last) e.last = at;
  }
  return into;
};

const add = (a: UseEntry | undefined, b: UseEntry): UseEntry => ({
  n: (a?.n ?? 0) + b.n,
  last: Math.max(a?.last ?? 0, b.last),
});

/** Each profile's use: shots that ran its id, plus shots by its title whose id
 *  no current profile has. */
export const useByProfile = (
  records: readonly ProfileRecord[],
  tally: UseTally,
): Map<string, UseEntry> => {
  const ids = new Set(records.map((r) => r.id));
  const byId = new Map<string, UseEntry>();
  const byTitle = new Map<string, UseEntry>();
  for (const [key, e] of Object.entries(tally)) {
    const cut = key.indexOf(SEP);
    const id = key.slice(0, cut);
    const title = key.slice(cut + 1);
    if (ids.has(id)) byId.set(id, add(byId.get(id), e));
    else if (title) byTitle.set(title, add(byTitle.get(title), e));
  }
  const out = new Map<string, UseEntry>();
  for (const r of records) {
    const a = byId.get(r.id);
    const b = byTitle.get(profileTitle(r));
    if (a || b) out.set(r.id, add(a, b ?? { n: 0, last: 0 }));
  }
  return out;
};

// ── Syncing with the gateway ──

/** A page of the shot history, newest first. */
export type FetchShots = (
  offset: number,
  limit: number,
) => Promise<{ items: GatewayShotSummary[]; total: number }>;

/** What the device keeps between opens. */
export interface UseCache {
  /** Shots in the history when the tally was made. */
  total: number;
  /** The newest shot counted. */
  newestId: string;
  tally: UseTally;
}

const PAGE = 100;

/**
 * Bring `cache` up to date. Asks for the newest shot first: when the count and
 * the newest shot match the cache, nothing changed. Otherwise reads pages,
 * newest first, until it reaches the cached newest shot; if the new shots
 * account for the change in count it adds them, else (shots were deleted, or
 * there's no cache) it reads the rest and counts everything afresh.
 */
export const syncUse = async (
  cache: UseCache | null,
  fetchShots: FetchShots,
): Promise<UseCache> => {
  const head = await fetchShots(0, 1);
  const newest = head.items[0]?.id ?? '';
  if (cache && cache.total === head.total && cache.newestId === newest) return cache;
  if (head.total === 0) return { total: 0, newestId: '', tally: {} };

  const fresh: GatewayShotSummary[] = [];
  let total = head.total;
  // The cache to top up; dropped once shots turn out to have been deleted.
  let base = cache;
  for (let offset = 0; ; offset += PAGE) {
    const page = await fetchShots(offset, PAGE);
    total = page.total;
    const from = base;
    const hit = from ? page.items.findIndex((s) => s.id === from.newestId) : -1;
    if (from && hit >= 0) {
      fresh.push(...page.items.slice(0, hit));
      if (from.total + fresh.length === total) {
        const copy = Object.fromEntries(
          Object.entries(from.tally).map(([k, e]) => [k, { ...e }]),
        );
        return { total, newestId: fresh[0]?.id ?? from.newestId, tally: tallyShots(fresh, copy) };
      }
      // Some were deleted: count the whole history again.
      fresh.push(...page.items.slice(hit));
      base = null;
    } else {
      fresh.push(...page.items);
    }
    if (page.items.length < PAGE) break;
  }
  return { total, newestId: fresh[0]?.id ?? '', tally: tallyShots(fresh) };
};

const STORAGE_KEY = 'overdose.profileUse.v1';

const readCache = (storage: Storage | undefined): UseCache | null => {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as UseCache;
    return c && typeof c.total === 'number' && c.tally && typeof c.tally === 'object' ? c : null;
  } catch {
    return null;
  }
};

let memo: UseCache | null = null;
let inFlight: Promise<UseTally> | null = null;

/** The device's last known tally, without asking the gateway; {} when none. */
export const cachedUse = (storage: Storage | undefined = globalThis.localStorage): UseTally =>
  (memo ??= readCache(storage))?.tally ?? {};

/**
 * The up-to-date tally. Opens of the picker share one request while it runs.
 * Never rejects: on a gateway error it keeps the last known tally.
 */
export const loadProfileUse = (
  fetchShots: FetchShots = (offset, limit) => api.shotsList({ offset, limit }),
  storage: Storage | undefined = globalThis.localStorage,
): Promise<UseTally> => {
  inFlight ??= (async () => {
    const before = (memo ??= readCache(storage));
    try {
      const next = await syncUse(before, fetchShots);
      if (next !== before) {
        memo = next;
        try {
          storage?.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch (e) {
          log.warn('profile', 'profile use: could not save the cache', e);
        }
      }
      return next.tally;
    } catch (e) {
      log.warn('profile', 'profile use: shot history load failed', e);
      return before?.tally ?? {};
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
};

/** Tests: forget the in-memory copy. */
export const resetProfileUseMemo = (): void => {
  memo = null;
  inFlight = null;
};
