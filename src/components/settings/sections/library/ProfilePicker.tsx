import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  type Component,
} from 'solid-js';
import type { ProfileRecord } from '../../../../api';
import { profileList, refreshProfiles } from '../../../../profile/profileStore';
import { ProfilePreview } from './ProfilePreview';
import { log } from '../../../../debugLog';
import { useUserPrefs } from '../../../../UserPrefsContext';
import { TYPE_LABEL, UTILITY_TYPES } from '../../../../profile/profileFacts';
import {
  PICKER_SORTS,
  agoText,
  fieldValues,
  filterButtonText,
  filterProfiles,
  groupOf,
  groupProfiles,
  initialFolded,
  sortProfiles,
  toPickerProfiles,
  usesText,
  visibleFields,
  type FilterField,
  type FilterKey,
  type Filters,
  type PickerProfile,
} from '../../../../profile/pickerModel';
import {
  cachedUse,
  loadProfileUse,
  useByProfile,
  type UseTally,
} from '../../../../profile/profileUse';
import { PROFILE_USE_ENABLED } from '../../../../profile/profileUseSwitch';
import { thumbPaths } from '../../../../profile/thumb';
import { CHART_COLOR } from '../../../../profile/rulesChart';

/**
 * Master-detail profile picker: a search / filter / sort bar on top, the list
 * on the left, the profile previewed on the right. Tapping a row previews it;
 * Choose commits (in a dialog). Used by:
 *
 *   - `ProfilesSection` (Library, browse-only) — no footer.
 *   - the brew screen, `RecipeEditor` and `CleaningEditor`, each inside a
 *     header-less PickerDialog — the footer carries a note saying what the
 *     choice sets, then Cancel and Choose.
 *
 * The list is filtered by field (Type, Source, Scale; Advanced adds Creator,
 * Brewed and Style), sorted (A–Z, Last brewed, …) and optionally folded into
 * the sort's groups. Settings → Display → Profile picker holds the filter set,
 * the thumbnails and whether calibration/cleaning profiles show when choosing.
 * The sort and grouping are remembered from the Sort menu.
 *
 * Selection model:
 *   `selectedId`  — what the parent has pinned; shows a ✓ and seeds the preview.
 *   `previewedId` — the row being looked at; Choose commits it via `onSelect`.
 */
export type PickerPurpose = 'browse' | 'shot' | 'recipe' | 'cleaning';

export interface ProfilePickerProps {
  /** Currently-pinned profile id from the parent. Pre-selects the row +
   *  drives the initial preview. */
  selectedId?: string;
  /** Called with the previewed id when the user presses Choose. Omit
   *  for browse-only mode (no footer rendered). */
  onSelect?: (id: string) => void;
  /** Called when the user presses Cancel. Required when `onSelect` is
   *  provided — typically closes the parent dialog. */
  onCancel?: () => void;
  /** What the picker is choosing for: sets the footer note, and whether the
   *  calibration/cleaning setting applies (shot and recipe only). Default
   *  `browse` without `onSelect`, `recipe` with it. */
  purpose?: PickerPurpose;
  /** Fetcher seam (tests, cleaning). Without it: the skin's shared list. */
  loadProfiles?: () => Promise<ProfileRecord[]>;
  /** Reopen with the filters and folded groups the last open left (saved on
   *  the device). The brew screen sets it; recipes and the Library open clean.
   *  The search is never kept. */
  rememberFilters?: boolean;
  /** Shot-use seam for tests. Defaults to the device-cached shot history. */
  loadUse?: () => Promise<UseTally>;
  /** "Now" for Last brewed and "3 d ago" (tests). Defaults to the clock. */
  now?: number;
}

const NOTE: Record<PickerPurpose, string> = {
  browse: '',
  shot: 'For this shot only',
  recipe: "Sets this recipe's profile",
  cleaning: "Sets this cleaning's profile",
};

const SearchIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-4-4" />
  </svg>
);

const SortIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
    <path d="M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4" />
  </svg>
);

const ScaleIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 4v17" />
    <path d="M6 21h12" />
    <path d="M4 7l16-2" />
    <path d="M3 14l3-7 3 7z" />
    <path d="M15 13l3-7 3 7z" />
  </svg>
);

/** Icons for the types that aren't espresso (espresso is most rows, so it
 *  goes unmarked). Grey: they describe, where the gold scale mark warns. */
const TYPE_ICON: Record<string, string[]> = {
  pourover: ['M3 5h18l-7 9v3h-4v-3z', 'M7 21h10'],
  manual: [
    'M8 13V5.5a1.5 1.5 0 0 1 3 0V12',
    'M11 11.5v-2a1.5 1.5 0 0 1 3 0V12',
    'M14 11a1.5 1.5 0 0 1 3 0v1.5',
    'M17 12a1.5 1.5 0 0 1 3 0v3a6 6 0 0 1-6 6h-2a6 6 0 0 1-4.8-2.4L4.6 15a1.6 1.6 0 0 1 2.6-1.9L8 14',
  ],
  calibrate: ['M3.5 17a8.5 8.5 0 1 1 17 0', 'M12 17l4.5-5', 'M7 13.5l1 .8M12 8.5v1.3M17 13.5l-1 .8'],
  cleaning: [
    'M11 3l1.9 5.1L18 10l-5.1 1.9L11 17l-1.9-5.1L4 10l5.1-1.9z',
    'M18.5 15l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z',
  ],
};

/** The type's icon, or its name for a type without one. */
const TypeMark: Component<{ type: string; id: string }> = (p) => {
  const label = () => TYPE_LABEL[p.type] ?? p.type;
  return (
    <Show
      when={TYPE_ICON[p.type]}
      fallback={<span class="profile-row__type">{label()}</span>}
    >
      {(paths) => (
        <span
          class="profile-row__type-icon"
          role="img"
          aria-label={label()}
          title={label()}
          data-testid={`profile-row-${p.id}-type`}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <For each={paths()}>{(d) => <path d={d} />}</For>
          </svg>
        </span>
      )}
    </Show>
  );
};

const THUMB_W = 66;
const THUMB_H = 30;

const ProfileThumb: Component<{ profile: PickerProfile }> = (p) => {
  const paths = createMemo(() => thumbPaths(p.profile.steps, THUMB_W, THUMB_H));
  return (
    <svg
      class="profile-row__thumb"
      width={THUMB_W}
      height={THUMB_H}
      viewBox={`0 0 ${THUMB_W} ${THUMB_H}`}
      aria-hidden="true"
    >
      <path d={paths().pressure} stroke={CHART_COLOR.pressure} stroke-width="1.5" fill="none" stroke-linecap="round" />
      <path d={paths().flow} stroke={CHART_COLOR.flow} stroke-width="1.5" fill="none" stroke-linecap="round" />
    </svg>
  );
};

export const ProfilePicker: Component<ProfilePickerProps> = (p) => {
  const prefs = useUserPrefs();
  const opts = () => prefs.profilePicker();
  const purpose = (): PickerPurpose => p.purpose ?? (p.onSelect ? 'recipe' : 'browse');
  const now = p.now ?? Date.now();

  // The list: undefined while there's none yet, null when the gateway failed.
  // Without its own loader the picker uses the skin's shared list, there at
  // once after the first load (fetched at skin start), and checks the gateway
  // quietly behind it; an unchanged answer redraws nothing. A caller's own
  // loader (cleaning's, tests') is fetched on each open, as before.
  const [own, setOwn] = createSignal<ProfileRecord[] | null | undefined>(undefined);
  const [sharedFailed, setSharedFailed] = createSignal(false);
  if (p.loadProfiles) {
    p.loadProfiles().then(setOwn, (e) => {
      log.warn('profile', 'profile load failed', e);
      setOwn(null);
    });
  } else {
    refreshProfiles().catch((e) => {
      log.warn('profile', 'profile refresh failed', e);
      setSharedFailed(true);
    });
  }
  const profiles = (): ProfileRecord[] | null | undefined =>
    p.loadProfiles ? own() : (profileList() ?? (sharedFailed() ? null : undefined));
  const waiting = () => profiles() === undefined;

  // Shot use: the device's last tally at once, then the gateway's (topped up).
  // Off for now (no shot-history reads, no counts): see profileUseSwitch.ts.
  const [tally, setTally] = createSignal<UseTally>(
    PROFILE_USE_ENABLED && !p.loadUse ? cachedUse() : {},
  );
  if (PROFILE_USE_ENABLED) {
    void (p.loadUse ?? (() => loadProfileUse()))()
      .then(setTally)
      .catch(() => undefined);
  }

  const all = createMemo<PickerProfile[]>(() => {
    const list = profiles();
    if (!list) return [];
    return toPickerProfiles(list, useByProfile(list, tally()));
  });

  /** What this picker can list at all: choosing for a shot or a recipe can
   *  leave calibration and cleaning out. */
  const pool = createMemo<PickerProfile[]>(() => {
    const hide =
      opts().hideUtility && (purpose() === 'shot' || purpose() === 'recipe');
    return hide ? all().filter((x) => !UTILITY_TYPES.includes(x.type)) : all();
  });

  const fields = createMemo(() => visibleFields(opts().filters));

  const [q, setQ] = createSignal('');
  // What the last open left, when this picker keeps it (read once, at open).
  const memory = p.rememberFilters ? prefs.brewPickerMemory() : null;
  const toSets = (m: Record<string, string[]>) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, new Set(v)]));
  const toLists = (m: Record<string, ReadonlySet<string> | undefined>) =>
    Object.fromEntries(
      Object.entries(m)
        .filter(([, v]) => v && v.size)
        .map(([k, v]) => [k, [...v!]]),
    );

  const [filters, setFilters] = createSignal<Filters>(memory ? toSets(memory.filters) : {});
  /** Only the shown fields filter: switching to Simple drops the others. */
  const activeFilters = createMemo<Filters>(() => {
    const out: Filters = {};
    for (const f of fields()) {
      const on = filters()[f.key];
      if (on && on.size) out[f.key] = on;
    }
    return out;
  });
  const anyFilter = () => q().trim() !== '' || Object.keys(activeFilters()).length > 0;

  const toggleValue = (k: FilterKey, v: string) => {
    const cur = new Set(filters()[k] ?? []);
    if (cur.has(v)) cur.delete(v);
    else cur.add(v);
    setFilters({ ...filters(), [k]: cur });
  };
  const clearAll = () => {
    setFilters({});
    setQ('');
  };

  const shown = createMemo(() => filterProfiles(pool(), q(), activeFilters(), now));
  const sorted = createMemo(() => sortProfiles(shown(), opts().sort));
  const groups = createMemo(() =>
    opts().groups ? groupProfiles(sorted(), opts().sort, now) : [],
  );

  // Folded groups, per sort, for this open. A sort starts with "Never brewed"
  // folded on a long list, minus the group holding the pinned profile.
  const [folded, setFolded] = createSignal<Record<string, Set<string>>>(
    memory ? toSets(memory.folded) : {},
  );
  const foldedNow = createMemo<Set<string>>(() => {
    const sort = opts().sort;
    const have = folded()[sort];
    if (have) return have;
    const init = initialFolded(pool().length);
    const pinned = pool().find((x) => x.id === p.selectedId);
    if (pinned) init.delete(groupOf(pinned, sort, now));
    return init;
  });
  // A kept fold never hides the profile you already have: open its group once.
  let unfoldedPinned = false;
  createEffect(() => {
    if (unfoldedPinned || !memory || !pool().length) return;
    unfoldedPinned = true;
    const sort = opts().sort;
    const kept = folded()[sort];
    const pinned = pool().find((x) => x.id === p.selectedId);
    if (!kept || !pinned) return;
    const g = groupOf(pinned, sort, now);
    if (!kept.has(g)) return;
    const next = new Set(kept);
    next.delete(g);
    setFolded({ ...folded(), [sort]: next });
  });
  // Save filters and folds as they change, for the next open.
  createEffect(() => {
    if (!p.rememberFilters) return;
    prefs.setBrewPickerMemory({
      filters: toLists(filters()),
      folded: toLists(folded()),
    });
  });
  const setFoldedNow = (next: Set<string>) =>
    setFolded({ ...folded(), [opts().sort]: next });
  const toggleGroup = (key: string) => {
    const next = new Set(foldedNow());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setFoldedNow(next);
  };
  /** A search shows every match: folds don't hide what you typed for. */
  const isFolded = (key: string) => q().trim() === '' && foldedNow().has(key);

  // `previewedId` defaults to `selectedId`, else (none, or one no longer on
  // the gateway) the first row once listed.
  const [previewedId, setPreviewedId] = createSignal<string | undefined>(p.selectedId);
  createEffect(() => {
    const id = previewedId();
    if (id !== undefined && (!all().length || all().some((x) => x.id === id))) return;
    const first = sorted()[0];
    if (first) setPreviewedId(first.id);
  });
  const current = createMemo<PickerProfile | null>(
    () => all().find((x) => x.id === previewedId()) ?? null,
  );

  // Bring the pinned profile into view once the list is there.
  let listEl: HTMLUListElement | undefined;
  let scrolled = false;
  createEffect(() => {
    if (scrolled || !p.selectedId || !all().length || !listEl) return;
    scrolled = true;
    queueMicrotask(() => {
      const id = p.selectedId!.replace(/["\\]/g, '\\$&');
      const row = listEl?.querySelector<HTMLElement>(`[data-id="${id}"]`);
      row?.scrollIntoView?.({ block: 'center' });
    });
  });

  // ── Menus (a field's values, or the sort) ──
  const [menu, setMenu] = createSignal<string | null>(null);
  const [menuPos, setMenuPos] = createSignal<{ left?: number; right?: number; top: number }>({ top: 0 });
  let barEl: HTMLDivElement | undefined;
  let menuEl: HTMLDivElement | undefined;
  const openMenu = (key: string, btn: HTMLElement) => {
    if (menu() === key) {
      setMenu(null);
      return;
    }
    const top = btn.offsetTop + btn.offsetHeight + 6;
    if (key === 'sort' && barEl) {
      setMenuPos({ right: barEl.clientWidth - (btn.offsetLeft + btn.offsetWidth), top });
    } else {
      setMenuPos({ left: btn.offsetLeft, top });
    }
    setMenu(key);
  };
  // Close on a tap anywhere outside the menu and the bar's buttons.
  createEffect(() => {
    if (!menu()) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (menuEl?.contains(t) || (t as Element).closest?.('[data-menu-button]'))) return;
      setMenu(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    onCleanup(() => document.removeEventListener('pointerdown', onDown, true));
  });

  const menuField = (): FilterField | undefined => fields().find((f) => f.key === menu());
  const sortLabel = () => PICKER_SORTS.find((s) => s.key === opts().sort)?.label ?? '';

  const handleChoose = () => {
    const id = previewedId();
    if (id && p.onSelect) p.onSelect(id);
  };

  const isSelectMode = (): boolean => !!p.onSelect;
  const showTypeTag = (x: PickerProfile) =>
    x.type !== 'espresso' && activeFilters().type?.size !== 1;

  /** Until the first list arrives: the real bar (it needs no profiles) shown
   *  inert, and grey shapes where the rows and the profile go, so the layout
   *  is final from the first frame and only the contents fill in. */
  const SKELETON_WIDTHS = [62, 48, 70, 55, 66, 44, 58, 72, 50, 64, 46, 60];
  const Placeholder: Component = () => (
    <>
      <div class="profile-picker__bar" aria-hidden="true">
        <span class="profile-picker__search">
          <SearchIcon />
          <input type="search" placeholder="Search" disabled tabindex="-1" />
        </span>
        <For each={fields()}>
          {(f) => (
            <span class="profile-picker__fbtn">
              <span class="profile-picker__fbtn-text">{filterButtonText(f, undefined).text}</span>
              <span class="profile-picker__caret">▾</span>
            </span>
          )}
        </For>
        <span class="profile-picker__fbtn profile-picker__sort">
          <SortIcon />
          <span class="profile-picker__fbtn-text">{sortLabel()}</span>
          <span class="profile-picker__caret">▾</span>
        </span>
      </div>
      <div
        class="profile-picker__split profile-picker__skeleton"
        data-testid="profile-picker-loading"
        role="status"
        aria-label="Loading profiles"
      >
        <div class="profile-picker__listcol" aria-hidden="true">
          <div class="profile-picker__count">
            <span class="sk" style={{ width: '80px', height: '10px' }} />
          </div>
          <ul class="profile-picker__list">
            <For each={SKELETON_WIDTHS}>
              {(w) => (
                <li class="profile-row">
                  <div class="profile-row__inner">
                    <Show when={opts().thumbnails}>
                      <span class="sk sk--thumb" />
                    </Show>
                    <div class="profile-row__text">
                      <span class="sk" style={{ width: `${w}%`, height: '12px', margin: '3px 0 7px' }} />
                      <span class="sk-line">
                        <span class="sk" style={{ width: '28%', height: '9px' }} />
                        <span class="sk" style={{ width: '24%', height: '9px' }} />
                      </span>
                    </div>
                  </div>
                </li>
              )}
            </For>
          </ul>
        </div>
        <div class="profile-picker__detail sk-detail" aria-hidden="true">
          <span class="sk" style={{ width: '46%', height: '20px' }} />
          <span class="sk" style={{ width: '22%', height: '11px', 'margin-top': '9px' }} />
          <span class="sk" style={{ width: '34%', height: '11px', 'margin-top': '8px' }} />
          <span class="sk" style={{ height: '190px', 'margin-top': '14px', 'border-radius': '6px' }} />
          <span class="sk" style={{ width: '90%', height: '11px', 'margin-top': '16px' }} />
          <span class="sk" style={{ width: '80%', height: '11px', 'margin-top': '8px' }} />
        </div>
      </div>
    </>
  );

  const Row: Component<{ x: PickerProfile }> = (r) => (
    <li
      class="profile-row"
      data-testid={`profile-row-${r.x.id}`}
      data-id={r.x.id}
      data-previewed={previewedId() === r.x.id || undefined}
      data-selected={p.selectedId === r.x.id || undefined}
      role="option"
      aria-selected={previewedId() === r.x.id}
    >
      <button
        type="button"
        class="profile-row__button"
        data-testid={`profile-row-${r.x.id}-button`}
        aria-label={`Preview profile ${r.x.title}`}
        onClick={() => {
          setPreviewedId(r.x.id);
          setMenu(null);
        }}
      >
        <div class="profile-row__inner">
          <Show when={opts().thumbnails}>
            <ProfileThumb profile={r.x} />
          </Show>
          <div class="profile-row__text">
            <div class="profile-row__head">
              <span class="profile-row__title">{r.x.title}</span>
              <Show when={p.selectedId === r.x.id}>
                <span
                  class="profile-row__selected"
                  data-testid={`profile-row-${r.x.id}-selected`}
                  aria-label="Currently chosen"
                >
                  ✓
                </span>
              </Show>
              <Show when={showTypeTag(r.x)}>
                <TypeMark type={r.x.type} id={r.x.id} />
              </Show>
              <Show when={r.x.scale}>
                <span
                  class="profile-row__scale"
                  title="Needs a scale: a step ends on weight"
                  data-testid={`profile-row-${r.x.id}-scale`}
                >
                  <ScaleIcon />
                </span>
              </Show>
            </div>
            <div class="profile-row__sub">
              <span class="profile-row__author">{r.x.author}</span>
              <Show when={r.x.uses > 0}>
                <span class="profile-row__use">
                  {usesText(r.x.uses)} · {agoText(r.x.last, now)}
                </span>
              </Show>
            </div>
          </div>
        </div>
      </button>
    </li>
  );

  return (
    <div
      class="profile-picker"
      classList={{
        'profile-picker--browse': purpose() === 'browse',
        'profile-picker--no-thumbs': !opts().thumbnails,
      }}
      data-testid="profile-picker"
    >
      <Switch>
        <Match when={waiting()}>
          <Placeholder />
        </Match>
        <Match when={profiles() === null}>
          <p
            class="profile-picker__status profile-picker__status--error"
            data-testid="profile-picker-error"
            role="alert"
          >
            Couldn't load profiles — check the gateway connection.
          </p>
        </Match>
        <Match when={profiles() && all().length === 0}>
          <p class="profile-picker__status" data-testid="profile-picker-empty">
            No profiles available.
          </p>
        </Match>
        <Match when={profiles() && all().length > 0}>
          <div class="profile-picker__bar" ref={barEl} data-testid="profile-picker-bar">
            <label class="profile-picker__search">
              <SearchIcon />
              <input
                type="search"
                placeholder="Search"
                aria-label="Search profiles"
                data-testid="profile-picker-search"
                value={q()}
                onInput={(e) => setQ(e.currentTarget.value)}
              />
            </label>
            <For each={fields()}>
              {(f) => {
                const t = () => filterButtonText(f, activeFilters()[f.key]);
                return (
                  <button
                    type="button"
                    class="profile-picker__fbtn"
                    classList={{ 'profile-picker__fbtn--on': !!activeFilters()[f.key] }}
                    data-menu-button
                    data-testid={`profile-filter-${f.key}`}
                    aria-haspopup="true"
                    aria-expanded={menu() === f.key}
                    onClick={(e) => openMenu(f.key, e.currentTarget)}
                  >
                    <span class="profile-picker__fbtn-text">{t().text}</span>
                    <Show when={t().count > 0}>
                      <span class="profile-picker__count-badge">{t().count}</span>
                    </Show>
                    <span class="profile-picker__caret" aria-hidden="true">▾</span>
                  </button>
                );
              }}
            </For>
            <Show when={anyFilter()}>
              <button
                type="button"
                class="profile-picker__clear"
                data-testid="profile-picker-clear"
                onClick={clearAll}
              >
                Clear
              </button>
            </Show>
            <button
              type="button"
              class="profile-picker__fbtn profile-picker__sort"
              data-menu-button
              data-testid="profile-sort"
              aria-haspopup="true"
              aria-expanded={menu() === 'sort'}
              aria-label={`Sort: ${sortLabel()}`}
              onClick={(e) => openMenu('sort', e.currentTarget)}
            >
              <SortIcon />
              <span class="profile-picker__fbtn-text">{sortLabel()}</span>
              <span class="profile-picker__caret" aria-hidden="true">▾</span>
            </button>

            <Show when={menu()}>
              <div
                class="profile-picker__menu"
                ref={menuEl}
                data-testid={`profile-menu-${menu()}`}
                style={{
                  top: `${menuPos().top}px`,
                  left: menuPos().left !== undefined ? `${menuPos().left}px` : undefined,
                  right: menuPos().right !== undefined ? `${menuPos().right}px` : undefined,
                }}
              >
                <Show
                  when={menu() === 'sort'}
                  fallback={
                    <Show when={menuField()}>
                      {(f) => (
                        <>
                          <div class="profile-picker__menu-head">{f().label}</div>
                          <For each={fieldValues(pool(), f(), q(), activeFilters(), now)}>
                            {(v) => (
                              <label
                                class="profile-picker__opt"
                                classList={{
                                  'profile-picker__opt--zero':
                                    v.count === 0 && !activeFilters()[f().key]?.has(v.value),
                                }}
                              >
                                <input
                                  type="checkbox"
                                  data-testid={`profile-filter-${f().key}-${v.value}`}
                                  checked={!!activeFilters()[f().key]?.has(v.value)}
                                  onChange={() => toggleValue(f().key, v.value)}
                                />
                                <span>{f().valueLabel(v.value)}</span>
                                <span class="profile-picker__opt-count">{v.count}</span>
                              </label>
                            )}
                          </For>
                        </>
                      )}
                    </Show>
                  }
                >
                  <div class="profile-picker__menu-head">Sort by</div>
                  <For each={PICKER_SORTS}>
                    {(s) => (
                      <button
                        type="button"
                        class="profile-picker__menu-item"
                        classList={{ 'profile-picker__menu-item--on': opts().sort === s.key }}
                        data-testid={`profile-sort-${s.key}`}
                        onClick={() => {
                          prefs.setProfilePickerOption('sort', s.key);
                          setMenu(null);
                        }}
                      >
                        <span class="profile-picker__check">{opts().sort === s.key ? '✓' : ''}</span>
                        {s.label}
                      </button>
                    )}
                  </For>
                  <div class="profile-picker__menu-sep" />
                  <div class="profile-picker__menu-head">Groups</div>
                  <For each={[false, true]}>
                    {(on) => (
                      <button
                        type="button"
                        class="profile-picker__menu-item"
                        classList={{ 'profile-picker__menu-item--on': opts().groups === on }}
                        data-testid={`profile-groups-${on ? 'on' : 'off'}`}
                        onClick={() => {
                          prefs.setProfilePickerOption('groups', on);
                          setMenu(null);
                        }}
                      >
                        <span class="profile-picker__check">{opts().groups === on ? '✓' : ''}</span>
                        {on ? 'On' : 'Off'}
                      </button>
                    )}
                  </For>
                </Show>
              </div>
            </Show>
          </div>

          <div class="profile-picker__split" data-testid="profile-picker-split">
            <div class="profile-picker__listcol">
              <div class="profile-picker__count" data-testid="profile-picker-count">
                <span>
                  {shown().length} of {pool().length}
                </span>
                <Show when={opts().groups && groups().length > 1}>
                  <span class="profile-picker__all">
                    <button
                      type="button"
                      data-testid="profile-picker-collapse-all"
                      onClick={() => setFoldedNow(new Set(groups().map((g) => g.key)))}
                    >
                      Collapse all
                    </button>
                    <button
                      type="button"
                      data-testid="profile-picker-expand-all"
                      onClick={() => setFoldedNow(new Set())}
                    >
                      Expand all
                    </button>
                  </span>
                </Show>
              </div>
              <Show
                when={shown().length > 0}
                fallback={
                  <p class="profile-picker__none" data-testid="profile-picker-no-match">
                    No profile matches.
                    <br />
                    Clear a filter or the search.
                  </p>
                }
              >
                <ul
                  class="profile-picker__list"
                  role="listbox"
                  aria-label="Profiles"
                  data-testid="profile-picker-list"
                  ref={listEl}
                >
                  <Show
                    when={opts().groups}
                    fallback={<For each={sorted()}>{(x) => <Row x={x} />}</For>}
                  >
                    <For each={groups()}>
                      {(g) => (
                        // One container per group, so its sticky header stays
                        // only while the group is in view and the next one
                        // pushes it out.
                        <li class="profile-picker__group" role="presentation">
                          <button
                            type="button"
                            class="profile-picker__group-head"
                            classList={{ 'profile-picker__group-head--folded': isFolded(g.key) }}
                            aria-expanded={!isFolded(g.key)}
                            data-testid={`profile-group-${g.key}`}
                            onClick={() => toggleGroup(g.key)}
                          >
                            <span>
                              <span class="profile-picker__chev" aria-hidden="true">▾</span>
                              {g.key}
                            </span>
                            <span>{g.items.length}</span>
                          </button>
                          <Show when={!isFolded(g.key)}>
                            <ul class="profile-picker__group-rows" role="group" aria-label={g.key}>
                              <For each={g.items}>{(x) => <Row x={x} />}</For>
                            </ul>
                          </Show>
                        </li>
                      )}
                    </For>
                  </Show>
                </ul>
              </Show>
            </div>
            <div class="profile-picker__detail">
              <ProfilePreview
                record={current()?.record ?? null}
                use={
                  PROFILE_USE_ENABLED && current()
                    ? current()!.uses
                      ? { n: current()!.uses, last: current()!.last }
                      : null
                    : undefined
                }
                now={now}
              />
            </div>
          </div>
        </Match>
      </Switch>
      <Show when={isSelectMode() && (waiting() || all().length > 0)}>
        <footer class="profile-picker__footer" data-testid="profile-picker-footer">
          <Show when={NOTE[purpose()]}>
            <span class="profile-picker__note" data-testid="profile-picker-note">
              {NOTE[purpose()]}
            </span>
          </Show>
          <button
            type="button"
            class="btn"
            data-testid="profile-picker-cancel"
            onClick={() => p.onCancel?.()}
          >
            Cancel
          </button>
          <button
            type="button"
            class="btn btn--primary"
            data-testid="profile-picker-choose"
            onClick={handleChoose}
            disabled={waiting() || previewedId() === undefined}
          >
            Choose
          </button>
        </footer>
      </Show>
    </div>
  );
};
