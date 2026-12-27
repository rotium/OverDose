import {
  For,
  Match,
  Show,
  Switch,
  createMemo,
  createResource,
  createSignal,
  type Component,
} from 'solid-js';
import { api, type Bean } from '../../../../api';
import { groupBeansByRoaster } from '../../../../beans';
import { log } from '../../../../debugLog';
import { BeansDrawer } from './BeansDrawer';

/** The selected bean as listed before and after a visit to the Beans drawer.
 *  Undefined when it isn't in the list (none selected, archived, deleted). */
export interface SelectedBeanChange {
  before?: Bean;
  after?: Bean;
}

export interface BeanPickerProps {
  selectedId?: string;
  onSelect: (beanId: string) => void;
  onCancel: () => void;
  /** The Beans drawer opened or closed on top of the picker. */
  onDrawerOpenChange?: (open: boolean) => void;
  /** The drawer was closed and the list reloaded successfully. */
  onBeansChanged?: (selected: SelectedBeanChange) => void;
  /** Test seam — defaults to the gateway's active (non-archived) beans. */
  loadBeans?: () => Promise<Bean[]>;
}

/**
 * Bean chooser for the Recipe editor, brew prep and shot-field edit. Presents
 * the same roaster tree as the Beans library (BeansSection) — roaster header
 * with bean names nested under it — plus a search box, so finding a bean is
 * consistent across the app. Lists active beans only; a recipe that already
 * points at a since-archived bean still resolves in the field row (it shows an
 * "archived" tag there), so we don't surface retired beans for new picks.
 * Loads once, and again when the Beans drawer closes; null-on-error.
 */
export const BeanPicker: Component<BeanPickerProps> = (p) => {
  const [beans, { refetch }] = createResource<Bean[] | null>(() =>
    (p.loadBeans ?? (() => api.beans({})))().catch((e) => {
      log.warn('bean', 'bean load failed', e);
      return null;
    }),
  );

  const [search, setSearch] = createSignal('');

  // Filter on roaster + name + origin, then group by roaster (same ordering as
  // the library). Empty query keeps everything.
  const groups = createMemo(() => {
    const q = search().trim().toLowerCase();
    const filtered = (beans() ?? []).filter((b) => {
      if (!q) return true;
      return [b.roaster, b.name, b.country, b.region]
        .filter(Boolean)
        .some((f) => f!.toLowerCase().includes(q));
    });
    return groupBeansByRoaster(filtered);
  });

  const [drawerOpen, setDrawerOpen] = createSignal(false);
  /** Beans added on the last visit to the drawer, marked "new" in the list. */
  const [added, setAdded] = createSignal<readonly string[]>([]);
  let rootEl: HTMLDivElement | undefined;

  const showDrawer = (open: boolean) => {
    setDrawerOpen(open);
    p.onDrawerOpenChange?.(open);
  };

  const openDrawer = () => {
    setAdded([]);
    showDrawer(true);
  };

  const onDrawerClosed = async (addedIds: string[]) => {
    const selected = (): Bean | undefined =>
      beans()?.find((b) => b.id === p.selectedId);
    const before = selected();
    showDrawer(false);
    setAdded(addedIds);
    // A leftover search could hide the bean that was just added.
    if (addedIds.length > 0) setSearch('');
    if (!(await refetch())) return;
    p.onBeansChanged?.({ before, after: selected() });
    rootEl
      ?.querySelector('.library-list__row--new')
      ?.scrollIntoView?.({ block: 'center' });
  };

  return (
    <div class="bean-picker" data-testid="bean-picker" ref={rootEl}>
      <div class="bean-picker__bar">
        <input
          type="text"
          class="bean-picker__search"
          data-testid="bean-picker-search"
          placeholder="Search roaster or bean…"
          value={search()}
          onInput={(e) => setSearch(e.currentTarget.value)}
        />
        <button
          type="button"
          class="btn"
          data-testid="bean-picker-manage"
          aria-haspopup="dialog"
          onClick={openDrawer}
        >
          Beans ›
        </button>
      </div>
      <Show when={drawerOpen()}>
        <BeansDrawer onClosed={(ids) => void onDrawerClosed(ids)} />
      </Show>
      <Switch>
        {/* Initial load only: a reload keeps the current list on screen. */}
        <Match when={beans.loading && beans() === undefined}>
          <p class="muted">Loading beans…</p>
        </Match>
        <Match when={beans() === null}>
          <p class="muted" role="alert">
            Couldn't load beans — check the gateway connection.
          </p>
        </Match>
        <Match when={(beans() ?? []).length === 0}>
          <p class="muted">No beans yet. Tap Beans to add one.</p>
        </Match>
        <Match when={(beans() ?? []).length > 0}>
          <Show
            when={groups().length > 0}
            fallback={<p class="muted">No beans match “{search().trim()}”.</p>}
          >
            <ul class="bean-tree" data-testid="bean-picker-list">
              <For each={groups()}>
                {(group) => (
                  <li class="bean-tree__group">
                    <details open>
                      <summary class="bean-tree__roaster">
                        {group.roaster}
                      </summary>
                      <ul class="bean-tree__beans">
                        <For each={group.beans}>
                          {(b) => (
                            <li
                              class="library-list__row library-list__row--clickable"
                              classList={{
                                'library-list__row--selected':
                                  b.id === p.selectedId,
                                'library-list__row--new': added().includes(b.id),
                              }}
                            >
                              <button
                                type="button"
                                class="library-list__button"
                                data-testid={`bean-pick-${b.id}`}
                                onClick={() => p.onSelect(b.id)}
                              >
                                <span class="library-list__name">
                                  {b.name}
                                  <Show when={b.decaf}>
                                    <span class="bean-tree__badge">decaf</span>
                                  </Show>
                                  <Show when={added().includes(b.id)}>
                                    <span class="bean-tree__badge bean-tree__badge--new">
                                      new
                                    </span>
                                  </Show>
                                </span>
                                <Show
                                  when={[b.country, b.region]
                                    .filter(Boolean)
                                    .join(', ')}
                                >
                                  {(meta) => (
                                    <span class="library-list__meta">
                                      {meta()}
                                    </span>
                                  )}
                                </Show>
                              </button>
                            </li>
                          )}
                        </For>
                      </ul>
                    </details>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Match>
      </Switch>
    </div>
  );
};
