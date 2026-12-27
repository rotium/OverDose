import { createSignal, onCleanup, onMount, type Component } from 'solid-js';
import { Portal } from 'solid-js/web';
import {
  api,
  type Bean,
  type BeanCreate,
  type BeanPatch,
} from '../../../../api';
import { BeansSection } from './BeansSection';

/** Matches the side-sheet's slide-out animation. */
const EXIT_MS = 280;

export interface BeansDrawerProps {
  /**
   * Called once the drawer has slid out and every save it started has
   * finished, so a list read from here on includes them.
   */
  onClosed: (addedIds: string[]) => void;
}

/**
 * The Library's Beans screen in a side drawer, opened from the bean picker.
 * Portalled to the body and layered above the picker dialog.
 */
export const BeansDrawer: Component<BeansDrawerProps> = (p) => {
  const [closing, setClosing] = createSignal(false);
  const added: string[] = [];
  const saves = new Set<Promise<unknown>>();
  let root: HTMLDivElement | undefined;
  let stepBack: (() => boolean) | undefined;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;

  const track = <T,>(save: Promise<T>): Promise<T> => {
    saves.add(save);
    const done = () => saves.delete(save);
    save.then(done, done);
    return save;
  };

  /** Text fields save when they lose focus; make that happen before leaving. */
  const commitFocusedField = () => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && root?.contains(el)) el.blur();
  };

  const close = () => {
    if (closing()) return;
    commitFocusedField();
    setClosing(true);
    exitTimer = setTimeout(() => {
      void Promise.allSettled([...saves]).then(() => p.onClosed(added));
    }, EXIT_MS);
  };

  onMount(() => {
    // Capture + stop, like PickerDialog: the screens underneath listen for
    // Escape too. One press leaves one layer: editor, new-bean form, drawer.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      commitFocusedField();
      if (!stepBack?.()) close();
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });
  onCleanup(() => clearTimeout(exitTimer));

  return (
    <Portal>
      <div class="beans-drawer" ref={root}>
        <div
          class="side-sheet__backdrop"
          data-state={closing() ? 'closing' : 'open'}
          data-testid="beans-drawer-backdrop"
          aria-hidden="true"
          onClick={close}
        />
        <aside
          class="side-sheet beans-drawer__sheet"
          data-state={closing() ? 'closing' : 'open'}
          data-testid="beans-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Beans"
        >
          <div class="side-sheet__scroll">
            <button
              type="button"
              class="side-sheet__close"
              aria-label="Close beans"
              data-testid="beans-drawer-close"
              onClick={close}
            >
              ×
            </button>
            <div class="side-sheet__body">
              <BeansSection
                inDrawer
                bindStepBack={(fn) => (stepBack = fn)}
                createBean={(input: BeanCreate): Promise<Bean> =>
                  track(
                    api.createBean(input).then((b) => {
                      added.push(b.id);
                      return b;
                    }),
                  )
                }
                saveBean={(id: string, patch: BeanPatch) =>
                  track(api.updateBean(id, patch))
                }
                deleteBean={(id: string) => track(api.deleteBean(id))}
              />
            </div>
          </div>
        </aside>
      </div>
    </Portal>
  );
};
