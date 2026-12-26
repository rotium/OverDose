import {
  Show,
  createSignal,
  onCleanup,
  onMount,
  type Component,
} from 'solid-js';
import { useRepositories } from '../RepositoriesContext';
import type { Recipe } from '../domain';
import type { Bean, ProfileRecord } from '../api';
import { log } from '../debugLog';
import { nextRecipeName, withBrewValues } from '../recipeChanges';
import { RecipeEditor } from './settings/sections/library/RecipeEditor';

/** Matches the side-sheet's slide-out animation. */
const EXIT_MS = 280;

export interface RecipeChangesDrawerProps {
  /** The saved recipe this shot started from. */
  original: Recipe;
  /** The same recipe with the values this shot was brewed with. */
  brewed: Recipe;
  /** Called with the stored recipe after an update or a create. */
  onSaved: (recipe: Recipe) => void;
  /** Called once the drawer has slid out. */
  onClose: () => void;
  loadProfiles?: () => Promise<ProfileRecord[]>;
  loadProfileById?: (id: string) => Promise<ProfileRecord | null>;
  loadBeans?: () => Promise<Bean[]>;
  loadBeanById?: (id: string) => Promise<Bean | null>;
}

/**
 * The recipe editor, opened from the result screen to keep what the user
 * changed for this shot. Unlike the Library's drawer it edits a draft: nothing
 * is stored until "Update this recipe" or "Create", and closing drops it.
 */
export const RecipeChangesDrawer: Component<RecipeChangesDrawerProps> = (p) => {
  const repos = useRepositories();
  // Both are pinned at mount: saving moves the parent's idea of "original" on,
  // and the marks shouldn't change while the drawer slides out.
  const original = p.original;
  const [draft, setDraft] = createSignal<Recipe>(p.brewed);
  /** The new recipe's name; null until "Save as new recipe" is tapped. */
  const [name, setName] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [closing, setClosing] = createSignal(false);
  let busy = false;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;

  const close = () => {
    if (closing()) return;
    setClosing(true);
    exitTimer = setTimeout(() => p.onClose(), EXIT_MS);
  };

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));
  });
  onCleanup(() => clearTimeout(exitTimer));

  const save = async (store: () => Promise<Recipe>) => {
    if (busy || closing()) return;
    busy = true;
    setFailed(false);
    try {
      p.onSaved(await store());
      close();
    } catch (e) {
      log.error('recipe', 'saving recipe changes failed', e);
      setFailed(true);
    } finally {
      busy = false;
    }
  };

  const update = () =>
    save(async () => {
      // Onto the stored copy, so a rename synced from another device survives.
      const stored = await repos.recipes.get(original.id);
      if (!stored) throw new Error(`Recipe "${original.id}" not found`);
      return repos.recipes.update(withBrewValues(stored, draft()));
    });

  const startNaming = async () => {
    const all = await repos.recipes.list();
    setName(nextRecipeName(original.name, all.map((r) => r.name)));
  };

  const create = () => {
    const newName = name()?.trim();
    if (!newName) return;
    void save(async () => {
      const ids = (await repos.recipes.list()).map((r) => r.id);
      const created = await repos.recipes.create({
        ...draft(),
        id: crypto.randomUUID(),
        name: newName,
        // A copy of a hidden recipe should still show up on Home.
        hidden: undefined,
      });
      const at = ids.indexOf(original.id);
      if (at !== -1) {
        ids.splice(at + 1, 0, created.id);
        await repos.recipes.reorder(ids);
      }
      return created;
    });
  };

  return (
    <>
      <div
        class="side-sheet__backdrop"
        data-state={closing() ? 'closing' : 'open'}
        data-testid="recipe-changes-backdrop"
        aria-hidden="true"
        onClick={close}
      />
      <aside
        class="side-sheet side-sheet--with-actions"
        data-state={closing() ? 'closing' : 'open'}
        data-testid="recipe-changes-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Recipe changes"
      >
        <div class="side-sheet__scroll">
          <button
            type="button"
            class="side-sheet__close"
            aria-label="Close"
            data-testid="recipe-changes-close"
            onClick={close}
          >
            ×
          </button>
          <div class="side-sheet__body">
            <RecipeEditor
              recipeId={original.id}
              onClose={close}
              draft={{ original, value: draft, onChange: setDraft }}
              debounceMs={0}
              loadProfiles={p.loadProfiles}
              loadProfileById={p.loadProfileById}
              loadBeans={p.loadBeans}
              loadBeanById={p.loadBeanById}
            />
          </div>
        </div>
        <footer class="side-sheet__actions">
          <Show when={failed()}>
            <p class="side-sheet__error" role="alert">
              Couldn’t save the recipe
            </p>
          </Show>
          <Show
            when={name() !== null}
            fallback={
              <>
                <button
                  type="button"
                  class="btn"
                  data-testid="recipe-changes-save-as-new"
                  onClick={() => void startNaming()}
                >
                  Save as new recipe
                </button>
                <button
                  type="button"
                  class="btn"
                  data-testid="recipe-changes-update"
                  onClick={() => void update()}
                >
                  Update this recipe
                </button>
              </>
            }
          >
            <input
              type="text"
              class="routine-editor__name"
              aria-label="New recipe name"
              data-testid="recipe-changes-name"
              ref={(el) =>
                queueMicrotask(() => {
                  el.focus();
                  el.select();
                })
              }
              value={name() ?? ''}
              onInput={(e) => setName(e.currentTarget.value)}
              onKeyDown={(e) => e.key === 'Enter' && create()}
            />
            <button
              type="button"
              class="btn btn--primary"
              data-testid="recipe-changes-create"
              disabled={!name()?.trim()}
              onClick={create}
            >
              Create
            </button>
          </Show>
        </footer>
      </aside>
    </>
  );
};
