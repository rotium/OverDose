import { describe, expect, it, vi } from 'vitest';
import type { GatewayShotSummary, ProfileRecord } from '../api';
import { syncUse, tallyShots, useByProfile, type FetchShots, type UseCache } from './profileUse';

const shot = (id: string, profileHash: string, title: string, day: number): GatewayShotSummary =>
  ({
    id,
    timestamp: new Date(Date.UTC(2026, 11, day)).toISOString(),
    workflow: { profileHash, profile: { title } },
  }) as unknown as GatewayShotSummary;

const rec = (id: string, title: string): ProfileRecord => ({
  id,
  profile: { title },
  metadataHash: '',
  compoundHash: '',
  visibility: 'visible',
  isDefault: false,
  createdAt: '',
  updatedAt: '',
});

describe('useByProfile', () => {
  it("counts a profile's own id, plus its title's shots whose id is gone", () => {
    const tally = tallyShots([
      shot('1', 'p:new', 'Gentle', 20),
      shot('2', 'p:old', 'Gentle', 10),
      shot('3', 'p:old', 'Gentle', 11),
      shot('4', 'p:other', 'Other', 5),
    ]);
    const use = useByProfile([rec('p:new', 'Gentle'), rec('p:x', 'Lonely')], tally);
    expect(use.get('p:new')).toEqual({ n: 3, last: Date.UTC(2026, 11, 20) });
    expect(use.has('p:x')).toBe(false);
  });

  it('gives two profiles with one title each the title-only shots', () => {
    const tally = tallyShots([
      shot('1', 'p:a', 'Same', 3),
      shot('2', 'p:gone', 'Same', 4),
      shot('3', 'p:gone', 'Same', 5),
    ]);
    const use = useByProfile([rec('p:a', 'Same'), rec('p:b', 'Same')], tally);
    expect(use.get('p:a')?.n).toBe(3);
    expect(use.get('p:b')?.n).toBe(2);
  });
});

/** A fake shot history, newest first. */
const history = (shots: GatewayShotSummary[]) => {
  const fetch = vi.fn<FetchShots>(async (offset, limit) => ({
    items: shots.slice(offset, offset + limit),
    total: shots.length,
  }));
  return fetch;
};

const many = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => shot(`s${from + n - i}`, 'p:a', 'A', 1 + ((from + n - i) % 28)));

describe('syncUse', () => {
  it('counts the whole history when there is no cache', async () => {
    const fetch = history(many(250));
    const c = await syncUse(null, fetch);
    expect(c.total).toBe(250);
    expect(c.newestId).toBe('s250');
    expect(Object.values(c.tally)[0]!.n).toBe(250);
    // The check, then three pages.
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('asks once and keeps the cache when nothing changed', async () => {
    const shots = many(250);
    const cache = await syncUse(null, history(shots));
    const fetch = history(shots);
    expect(await syncUse(cache, fetch)).toBe(cache);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('adds only the new shots', async () => {
    const old = many(250);
    const cache = await syncUse(null, history(old));
    const fetch = history([...many(3, 250), ...old]);
    const c = await syncUse(cache, fetch);
    expect(c.total).toBe(253);
    expect(c.newestId).toBe('s253');
    expect(Object.values(c.tally)[0]!.n).toBe(253);
    expect(fetch).toHaveBeenCalledTimes(2);
    // The cache it started from is untouched.
    expect(Object.values(cache.tally)[0]!.n).toBe(250);
  });

  it('counts afresh when shots were deleted', async () => {
    const old = many(250);
    const cache: UseCache = await syncUse(null, history(old));
    const fetch = history([...many(1, 250), ...old.slice(0, 100), ...old.slice(102)]);
    const c = await syncUse(cache, fetch);
    expect(c.total).toBe(249);
    expect(Object.values(c.tally)[0]!.n).toBe(249);
  });
});
