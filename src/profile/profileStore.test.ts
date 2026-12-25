import { afterEach, describe, expect, it } from 'vitest';
import type { ProfileRecord } from '../api';
import { profileList, refreshProfiles, resetProfileStore } from './profileStore';

const rec = (id: string, hash = id): ProfileRecord =>
  ({ id, compoundHash: hash, visibility: 'visible', isDefault: false, profile: { title: id } }) as unknown as ProfileRecord;

afterEach(() => resetProfileStore());

describe('profileStore', () => {
  it('starts empty and holds the first list', async () => {
    expect(profileList()).toBeNull();
    await refreshProfiles(() => Promise.resolve([rec('a'), rec('b')]));
    expect(profileList()!.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('keeps the same list when the gateway answers the same', async () => {
    await refreshProfiles(() => Promise.resolve([rec('a'), rec('b')]));
    const first = profileList();
    await refreshProfiles(() => Promise.resolve([rec('a'), rec('b')]));
    expect(profileList()).toBe(first);
  });

  it('takes a changed list: an edit, an addition, a reorder', async () => {
    await refreshProfiles(() => Promise.resolve([rec('a'), rec('b')]));
    const first = profileList();
    await refreshProfiles(() => Promise.resolve([rec('a'), rec('b', 'b2')]));
    expect(profileList()).not.toBe(first);
    await refreshProfiles(() => Promise.resolve([rec('a'), rec('b', 'b2'), rec('c')]));
    expect(profileList()).toHaveLength(3);
    await refreshProfiles(() => Promise.resolve([rec('c'), rec('a'), rec('b', 'b2')]));
    expect(profileList()![0]!.id).toBe('c');
  });

  it('overlapping refreshes share one request', async () => {
    let calls = 0;
    const fetch = () => {
      calls++;
      return Promise.resolve([rec('a')]);
    };
    await Promise.all([refreshProfiles(fetch), refreshProfiles(fetch)]);
    expect(calls).toBe(1);
  });

  it('a failed refresh rejects and keeps the list it had', async () => {
    await refreshProfiles(() => Promise.resolve([rec('a')]));
    await expect(refreshProfiles(() => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
    expect(profileList()!.map((r) => r.id)).toEqual(['a']);
  });
});
