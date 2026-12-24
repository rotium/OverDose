import { describe, expect, it, vi } from 'vitest';
import {
  render as solidRender,
  screen,
  fireEvent,
  waitFor,
} from '@solidjs/testing-library';
import { within } from '@solidjs/testing-library';
import type { JSX } from 'solid-js';
import { api } from '../../../../api';
import { profileList, refreshProfiles, resetProfileStore } from '../../../../profile/profileStore';
import { ProfilePicker } from './ProfilePicker';
import type { ProfileRecord } from '../../../../api';
import { UserPrefsProvider } from '../../../../UserPrefsContext';
import { MemoryStorage } from '../../../../test/memoryStorage';

// No shot history in these tests unless one passes `loadUse`.
vi.mock('../../../../profile/profileUse', async (orig) => ({
  ...(await orig<typeof import('../../../../profile/profileUse')>()),
  loadProfileUse: () => Promise.resolve({}),
  cachedUse: () => ({}),
}));

// The picker reads its settings from the prefs; wrap every render in a
// provider, optionally seeded with stored prefs.
const render = (
  factory: () => JSX.Element,
  stored?: Record<string, unknown>,
  storage = new MemoryStorage(),
) => {
  if (stored) {
    // Over what's already stored, so a reopen keeps what the last one saved.
    const had = JSON.parse(storage.getItem('starter-skin.prefs.v1') ?? '{}');
    storage.setItem('starter-skin.prefs.v1', JSON.stringify({ ...had, ...stored }));
  }
  return solidRender(() => (
    <UserPrefsProvider storage={storage}>{factory()}</UserPrefsProvider>
  ));
};

const mkProfile = (over: Partial<ProfileRecord> = {}): ProfileRecord => ({
  id: over.id ?? 'profile:abc123',
  profile: over.profile ?? { title: 'Best Practice C+', author: 'Decent' },
  metadataHash: 'meta-hash',
  compoundHash: 'compound-hash',
  parentId: null,
  visibility: 'visible',
  isDefault: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

const defaultProfile = mkProfile({
  id: 'profile:default-1',
  profile: {
    title: 'Adaptive Decent Default',
    author: 'Decent',
    notes: 'A flexible profile for most beans.',
    beverage_type: 'espresso',
    target_weight: 36,
    tank_temperature: 90,
    steps: [{ name: 'hold', pump: 'pressure', seconds: 10, pressure: 9 }],
  },
  isDefault: true,
});

const userProfile = mkProfile({
  id: 'profile:user-1',
  profile: {
    title: "Wife's Latte",
    author: 'Rotem',
    target_weight: 40,
    steps: [{ name: 'hold', pump: 'pressure', seconds: 10, pressure: 6 }],
  },
  isDefault: false,
});

describe('ProfilePicker', () => {
  describe('load states', () => {
    it('shows a loading message while the fetch is pending', () => {
      render(() => (
        <ProfilePicker loadProfiles={() => new Promise(() => {})} />
      ));
      expect(
        screen.getByTestId('profile-picker-loading'),
      ).toBeInTheDocument();
    });

    it('while loading, the bar and footer are in place and Choose waits', () => {
      render(() => (
        <ProfilePicker purpose="shot" onSelect={() => {}} selectedId={userProfile.id} loadProfiles={() => new Promise(() => {})} />
      ));
      expect(screen.getByTestId('profile-picker-loading')).toBeInTheDocument();
      expect(screen.getByTestId('profile-picker-footer')).toBeInTheDocument();
      expect(screen.getByTestId('profile-picker-choose')).toBeDisabled();
    });

    it('with the shared list already loaded, opens straight onto it', async () => {
      resetProfileStore();
      const list = [defaultProfile, userProfile];
      await refreshProfiles(() => Promise.resolve(list));
      const spy = vi.spyOn(api, 'profiles').mockResolvedValue([defaultProfile, userProfile]);
      render(() => <ProfilePicker />);
      expect(screen.queryByTestId('profile-picker-loading')).toBeNull();
      expect(screen.getByTestId(`profile-row-${userProfile.id}`)).toBeInTheDocument();
      // It still checks the gateway behind the list.
      expect(spy).toHaveBeenCalledTimes(1);
      // The same answer keeps the same list, so nothing redraws.
      await refreshProfiles();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(profileList()).toBe(list);
      spy.mockRestore();
      resetProfileStore();
    });

    it('renders an error status when the fetch rejects', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() => Promise.reject(new Error('boom'))}
        />
      ));
      await waitFor(() =>
        expect(
          screen.getByTestId('profile-picker-error'),
        ).toBeInTheDocument(),
      );
    });

    it('renders an empty status when the gateway returns no profiles', async () => {
      render(() => <ProfilePicker loadProfiles={() => Promise.resolve([])} />);
      await waitFor(() =>
        expect(
          screen.getByTestId('profile-picker-empty'),
        ).toBeInTheDocument(),
      );
    });
  });

  describe('list', () => {
    it('lists profiles sorted alphabetically by title', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() =>
            Promise.resolve([
              mkProfile({ id: 'p-b', profile: { title: 'Bravo' } }),
              mkProfile({ id: 'p-a', profile: { title: 'Alpha' } }),
              mkProfile({ id: 'p-c', profile: { title: 'Charlie' } }),
            ])
          }
        />
      ));
      const list = await waitFor(() =>
        screen.getByTestId('profile-picker-list'),
      );
      // Scope to the list itself (the detail pane has its own rendering
      // of the previewed title, which would otherwise pollute textContent).
      const rows = within(list).getAllByRole('option');
      const titles = rows.map((r) => r.textContent ?? '');
      expect(titles[0]).toContain('Alpha');
      expect(titles[1]).toContain('Bravo');
      expect(titles[2]).toContain('Charlie');
    });

    it('falls back to (untitled) when a profile has no title', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() => Promise.resolve([mkProfile({ profile: {} })])}
        />
      ));
      const list = await waitFor(() =>
        screen.getByTestId('profile-picker-list'),
      );
      expect(within(list).getByText('(untitled)')).toBeInTheDocument();
    });

    it('marks profiles that need a scale', async () => {
      const weighed = mkProfile({
        id: 'p-w',
        profile: { title: 'Weighed', steps: [{ pump: 'flow', flow: 2, seconds: 30, weight: 4 }] },
      });
      render(() => (
        <ProfilePicker loadProfiles={() => Promise.resolve([weighed, userProfile])} />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      expect(screen.getByTestId('profile-row-p-w-scale')).toBeInTheDocument();
      expect(screen.queryByTestId(`profile-row-${userProfile.id}-scale`)).toBeNull();
    });

    it('shows author below the title when present', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() => Promise.resolve([defaultProfile])}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      const row = screen.getByTestId(`profile-row-${defaultProfile.id}`);
      expect(row).toHaveTextContent('Decent');
    });
  });

  describe('preview pane (always rendered when there are profiles)', () => {
    it('seeds the preview from the first profile when no selectedId is set', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() =>
            Promise.resolve([defaultProfile, userProfile])
          }
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-split'));
      // First alphabetically is "Adaptive Decent Default".
      const preview = screen.getByTestId('profile-preview');
      expect(preview).toHaveTextContent('Adaptive Decent Default');
    });

    it('seeds the preview from selectedId when provided', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() =>
            Promise.resolve([defaultProfile, userProfile])
          }
          selectedId={userProfile.id}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-split'));
      expect(screen.getByTestId('profile-preview')).toHaveTextContent(
        "Wife's Latte",
      );
    });

    it('tapping a row updates the preview pane to that profile', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() =>
            Promise.resolve([defaultProfile, userProfile])
          }
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-split'));
      fireEvent.click(
        screen.getByTestId(`profile-row-${userProfile.id}-button`),
      );
      const preview = screen.getByTestId('profile-preview');
      expect(preview).toHaveTextContent("Wife's Latte");
    });
  });

  describe('row state semantics', () => {
    it('the previewed row carries data-previewed and aria-selected="true"', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() =>
            Promise.resolve([defaultProfile, userProfile])
          }
          selectedId={userProfile.id}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      const row = screen.getByTestId(`profile-row-${userProfile.id}`);
      expect(row).toHaveAttribute('data-previewed', 'true');
      expect(row).toHaveAttribute('aria-selected', 'true');
    });

    it('the pinned (selectedId) row shows the ✓ check, even when not currently previewed', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() =>
            Promise.resolve([defaultProfile, userProfile])
          }
          selectedId={userProfile.id}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      // Pinned row has the ✓ regardless of previewed state.
      expect(
        screen.getByTestId(`profile-row-${userProfile.id}-selected`),
      ).toBeInTheDocument();
      // Switch preview to the other row; ✓ stays on userProfile.
      fireEvent.click(
        screen.getByTestId(`profile-row-${defaultProfile.id}-button`),
      );
      expect(
        screen.getByTestId(`profile-row-${userProfile.id}-selected`),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId(`profile-row-${defaultProfile.id}-selected`),
      ).not.toBeInTheDocument();
    });
  });

  describe('browse mode (no onSelect)', () => {
    it('renders no footer', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() => Promise.resolve([defaultProfile])}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      expect(
        screen.queryByTestId('profile-picker-footer'),
      ).not.toBeInTheDocument();
    });
  });

  describe('select mode (onSelect provided)', () => {
    it('renders Cancel and Choose buttons in the footer', async () => {
      render(() => (
        <ProfilePicker
          loadProfiles={() => Promise.resolve([defaultProfile])}
          onSelect={() => {}}
          onCancel={() => {}}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      expect(
        screen.getByTestId('profile-picker-footer'),
      ).toBeInTheDocument();
      expect(
        screen.getByTestId('profile-picker-cancel'),
      ).toBeInTheDocument();
      expect(
        screen.getByTestId('profile-picker-choose'),
      ).toBeInTheDocument();
    });

    it('row click does NOT call onSelect — only updates the preview', async () => {
      const onSelect = vi.fn();
      render(() => (
        <ProfilePicker
          loadProfiles={() =>
            Promise.resolve([defaultProfile, userProfile])
          }
          onSelect={onSelect}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      fireEvent.click(
        screen.getByTestId(`profile-row-${userProfile.id}-button`),
      );
      expect(onSelect).not.toHaveBeenCalled();
    });

    it('Choose commits the previewed id via onSelect', async () => {
      const onSelect = vi.fn();
      render(() => (
        <ProfilePicker
          loadProfiles={() =>
            Promise.resolve([defaultProfile, userProfile])
          }
          onSelect={onSelect}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      fireEvent.click(
        screen.getByTestId(`profile-row-${userProfile.id}-button`),
      );
      fireEvent.click(screen.getByTestId('profile-picker-choose'));
      expect(onSelect).toHaveBeenCalledWith(userProfile.id);
    });

    it('Cancel calls onCancel and does not call onSelect', async () => {
      const onSelect = vi.fn();
      const onCancel = vi.fn();
      render(() => (
        <ProfilePicker
          loadProfiles={() => Promise.resolve([defaultProfile])}
          onSelect={onSelect}
          onCancel={onCancel}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      fireEvent.click(screen.getByTestId('profile-picker-cancel'));
      expect(onCancel).toHaveBeenCalledOnce();
      expect(onSelect).not.toHaveBeenCalled();
    });

    it('Choose without any selectedId still commits the auto-previewed first profile', async () => {
      // When no selectedId is passed, the picker auto-previews the first
      // profile so Choose has something to commit. This is the common
      // "Recipe has no profile pinned yet, user opens the picker" case.
      const onSelect = vi.fn();
      render(() => (
        <ProfilePicker
          loadProfiles={() =>
            Promise.resolve([userProfile, defaultProfile])
          }
          onSelect={onSelect}
        />
      ));
      await waitFor(() => screen.getByTestId('profile-picker-split'));
      // Choose without tapping any row — should pick first alphabetically.
      fireEvent.click(screen.getByTestId('profile-picker-choose'));
      // "Adaptive Decent Default" sorts before "Wife's Latte".
      expect(onSelect).toHaveBeenCalledWith(defaultProfile.id);
    });
  });

  describe('bar, filters and sort', () => {
    const pour = mkProfile({ id: 'p-pour', profile: { title: 'Pour', beverage_type: 'pourover', author: 'Janek' } });
    const clean = mkProfile({ id: 'p-clean', profile: { title: 'Cleaning/Flush', beverage_type: 'cleaning' } });
    const three = () => Promise.resolve([defaultProfile, userProfile, pour, clean]);
    const rowIds = () =>
      within(screen.getByTestId('profile-picker-list'))
        .getAllByRole('option')
        .map((r) => r.getAttribute('data-id'));

    const filterKeys = () =>
      [...screen.getByTestId('profile-picker-bar').querySelectorAll('[data-testid^="profile-filter-"]')].map((b) =>
        b.getAttribute('data-testid')!.replace('profile-filter-', ''),
      );

    it('shows Type and Creator by default, or the chosen ones', async () => {
      const { unmount } = render(() => <ProfilePicker loadProfiles={three} />);
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      expect(filterKeys()).toEqual(['type', 'author']);
      unmount();
      const again = render(() => <ProfilePicker loadProfiles={three} />, { profilePicker: { filters: ['scale', 'source'] } });
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      expect(filterKeys()).toEqual(['source', 'scale']);
      again.unmount();
      render(() => <ProfilePicker loadProfiles={three} />, { profilePicker: { filters: [] } });
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      expect(filterKeys()).toEqual([]);
    });


    it('a ticked value narrows the list, names the button, and Clear undoes it', async () => {
      render(() => <ProfilePicker loadProfiles={three} />);
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      expect(screen.getByTestId('profile-picker-count')).toHaveTextContent('4 of 4');
      fireEvent.click(screen.getByTestId('profile-filter-type'));
      fireEvent.click(screen.getByTestId('profile-filter-type-pourover'));
      expect(rowIds()).toEqual(['p-pour']);
      expect(screen.getByTestId('profile-picker-count')).toHaveTextContent('1 of 4');
      expect(screen.getByTestId('profile-filter-type')).toHaveTextContent('Pour-over');
      fireEvent.click(screen.getByTestId('profile-picker-clear'));
      expect(rowIds()).toHaveLength(4);
    });

    it('search narrows by title, creator and notes', async () => {
      render(() => <ProfilePicker loadProfiles={three} />);
      const input = await waitFor(() => screen.getByTestId('profile-picker-search'));
      fireEvent.input(input, { target: { value: 'janek' } });
      expect(rowIds()).toEqual(['p-pour']);
      fireEvent.input(input, { target: { value: 'flexible' } });
      expect(rowIds()).toEqual([defaultProfile.id]);
    });

    it("marks types that aren't espresso with a named icon, unless the list is one type", async () => {
      render(() => <ProfilePicker loadProfiles={three} />);
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      expect(screen.getByTestId('profile-row-p-pour-type')).toHaveAttribute('aria-label', 'Pour-over');
      expect(screen.getByTestId('profile-row-p-clean-type')).toHaveAttribute('aria-label', 'Cleaning');
      expect(screen.queryByTestId(`profile-row-${userProfile.id}-type`)).toBeNull();
      fireEvent.click(screen.getByTestId('profile-filter-type'));
      fireEvent.click(screen.getByTestId('profile-filter-type-pourover'));
      expect(screen.queryByTestId('profile-row-p-pour-type')).toBeNull();
    });

    it('the Sort menu re-sorts and remembers it', async () => {
      render(() => <ProfilePicker loadProfiles={three} />);
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      fireEvent.click(screen.getByTestId('profile-sort'));
      fireEvent.click(screen.getByTestId('profile-sort-za'));
      expect(rowIds()[0]).toBe(userProfile.id);
      expect(screen.getByTestId('profile-sort')).toHaveTextContent('Z–A');
      expect(screen.queryByTestId('profile-menu-sort')).toBeNull();
    });

    it('groups follow the sort and fold', async () => {
      render(() => <ProfilePicker loadProfiles={three} />, { profilePicker: { sort: 'type' } });
      await waitFor(() => screen.getByTestId('profile-group-Espresso'));
      expect(screen.getByTestId('profile-group-Pour-over')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('profile-group-Espresso'));
      expect(rowIds()).toEqual(['p-pour', 'p-clean']);
      fireEvent.click(screen.getByTestId('profile-picker-expand-all'));
      expect(rowIds()).toHaveLength(4);
    });

    it('lists without group headers when Groups is off', async () => {
      render(() => <ProfilePicker loadProfiles={three} />, { profilePicker: { groups: false } });
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      expect(screen.queryByTestId('profile-group-Never brewed')).toBeNull();
      expect(rowIds()).toHaveLength(4);
    });
  });

  describe('kept filters (brew screen)', () => {
    const pour = mkProfile({ id: 'p-pour', profile: { title: 'Pour', beverage_type: 'pourover' } });
    const load = () => Promise.resolve([defaultProfile, userProfile, pour]);
    const count = () => screen.getByTestId('profile-picker-count');

    it('reopens with the filters, but not the search', async () => {
      const storage = new MemoryStorage();
      const first = render(() => <ProfilePicker rememberFilters purpose="shot" onSelect={() => {}} loadProfiles={load} />, undefined, storage);
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      fireEvent.click(screen.getByTestId('profile-filter-type'));
      fireEvent.click(screen.getByTestId('profile-filter-type-espresso'));
      fireEvent.input(screen.getByTestId('profile-picker-search'), { target: { value: 'latte' } });
      expect(count()).toHaveTextContent('1 of 3');
      first.unmount();

      render(() => <ProfilePicker rememberFilters purpose="shot" onSelect={() => {}} loadProfiles={load} />, undefined, storage);
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      expect(count()).toHaveTextContent('2 of 3');
      expect(screen.getByTestId('profile-filter-type')).toHaveTextContent('Espresso');
      expect(screen.getByTestId('profile-picker-search')).toHaveValue('');
    });

    it('a picker that does not keep them opens clean', async () => {
      const storage = new MemoryStorage();
      const first = render(() => <ProfilePicker rememberFilters purpose="shot" onSelect={() => {}} loadProfiles={load} />, undefined, storage);
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      fireEvent.click(screen.getByTestId('profile-filter-type'));
      fireEvent.click(screen.getByTestId('profile-filter-type-espresso'));
      first.unmount();

      render(() => <ProfilePicker purpose="recipe" onSelect={() => {}} loadProfiles={load} />, undefined, storage);
      await waitFor(() => screen.getByTestId('profile-picker-bar'));
      expect(count()).toHaveTextContent('3 of 3');
    });

    it('keeps folded groups, but opens the one holding the current profile', async () => {
      const storage = new MemoryStorage();
      const open = (selectedId?: string) =>
        render(
          () => <ProfilePicker rememberFilters purpose="shot" selectedId={selectedId} onSelect={() => {}} loadProfiles={load} />,
          { profilePicker: { sort: 'type' } },
          storage,
        );
      const first = open();
      await waitFor(() => screen.getByTestId('profile-group-Pour-over'));
      fireEvent.click(screen.getByTestId('profile-group-Espresso'));
      fireEvent.click(screen.getByTestId('profile-group-Pour-over'));
      first.unmount();

      const second = open();
      await waitFor(() => screen.getByTestId('profile-group-Espresso'));
      expect(screen.getByTestId('profile-group-Espresso')).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByTestId('profile-group-Pour-over')).toHaveAttribute('aria-expanded', 'false');
      second.unmount();

      open(userProfile.id);
      await waitFor(() => screen.getByTestId('profile-group-Espresso'));
      await waitFor(() =>
        expect(screen.getByTestId('profile-group-Espresso')).toHaveAttribute('aria-expanded', 'true'),
      );
      expect(screen.getByTestId('profile-group-Pour-over')).toHaveAttribute('aria-expanded', 'false');
    });
  });

  describe('purpose', () => {
    const espresso = mkProfile({ id: 'p-e', profile: { title: 'Espresso one' } });
    const clean = mkProfile({ id: 'p-clean', profile: { title: 'Cleaning/Flush', beverage_type: 'cleaning' } });
    const cal = mkProfile({ id: 'p-cal', profile: { title: 'Calibrate', beverage_type: 'calibrate' } });
    const load = () => Promise.resolve([espresso, clean, cal]);

    it('choosing for a recipe hides calibration and cleaning by default', async () => {
      render(() => <ProfilePicker purpose="recipe" onSelect={() => {}} loadProfiles={load} />);
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      expect(screen.getByTestId('profile-picker-count')).toHaveTextContent('1 of 1');
    });

    it('shows them when the setting says Show', async () => {
      render(() => <ProfilePicker purpose="shot" onSelect={() => {}} loadProfiles={load} />, {
        profilePicker: { hideUtility: false },
      });
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      expect(screen.getByTestId('profile-picker-count')).toHaveTextContent('3 of 3');
    });

    it('the Library always lists every profile', async () => {
      render(() => <ProfilePicker purpose="browse" loadProfiles={load} />);
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      expect(screen.getByTestId('profile-picker-count')).toHaveTextContent('3 of 3');
    });

    it('the footer says what the choice sets', async () => {
      render(() => <ProfilePicker purpose="shot" onSelect={() => {}} loadProfiles={load} />);
      await waitFor(() => screen.getByTestId('profile-picker-footer'));
      expect(screen.getByTestId('profile-picker-note')).toHaveTextContent('For this shot only');
    });

    it('the Library has no footer and no note', async () => {
      render(() => <ProfilePicker purpose="browse" loadProfiles={load} />);
      await waitFor(() => screen.getByTestId('profile-picker-list'));
      expect(screen.queryByTestId('profile-picker-footer')).toBeNull();
    });
  });

  describe('a pinned profile that is gone', () => {
    it('previews the first row instead', async () => {
      render(() => (
        <ProfilePicker
          selectedId="profile:deleted"
          loadProfiles={() => Promise.resolve([defaultProfile, userProfile])}
        />
      ));
      await waitFor(() =>
        expect(screen.getByTestId('profile-preview')).toHaveTextContent('Adaptive Decent Default'),
      );
    });
  });

  // Shot counts are off until the gateway has a usage endpoint
  // (profileUseSwitch.ts). When they come back, restore the test of the row's
  // "12 shots · 3 d ago", the pane's "last brewed" line and the Last brewed sort.
  describe('shot use (off)', () => {
    it('reads no shot history and shows no counts, Brewed filter or brewed sorts', async () => {
      const loadUse = vi.fn(() =>
        Promise.resolve({
          [`${userProfile.id}\n${"Wife's Latte"}`]: { n: 12, last: Date.UTC(2026, 11, 21, 12) },
        }),
      );
      render(
        () => (
          <ProfilePicker
            selectedId={userProfile.id}
            loadProfiles={() => Promise.resolve([defaultProfile, userProfile])}
            loadUse={loadUse}
          />
        ),
        { profilePicker: { filters: ['type', 'author', 'brewed'], sort: 'last' } },
      );
      await waitFor(() => screen.getByTestId(`profile-row-${userProfile.id}`));
      expect(loadUse).not.toHaveBeenCalled();
      expect(screen.getByTestId(`profile-row-${userProfile.id}`)).not.toHaveTextContent('shots');
      expect(screen.queryByTestId('profile-preview-use')).toBeNull();
      expect(screen.queryByTestId('profile-filter-brewed')).toBeNull();
      expect(screen.getByTestId('profile-filter-author')).toBeInTheDocument();
      // A stored Last brewed sort falls back to A–Z, and the menu doesn't offer it.
      expect(screen.getByTestId('profile-sort')).toHaveTextContent('A–Z');
      fireEvent.click(screen.getByTestId('profile-sort'));
      expect(screen.queryByTestId('profile-sort-last')).toBeNull();
      expect(screen.queryByTestId('profile-sort-most')).toBeNull();
    });
  });
});
