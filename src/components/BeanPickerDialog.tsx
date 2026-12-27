import { createSignal, type Accessor, type Component } from 'solid-js';
import type { Bean } from '../api';
import { PickerDialog } from './PickerDialog';
import {
  BeanPicker,
  type SelectedBeanChange,
} from './settings/sections/library/BeanPicker';

/**
 * The "Choose a bean" dialog, shared by brew prep, the result screen, shot
 * history and the recipe editor. Its Beans button opens the Beans library in a
 * drawer on top, so a bean can be added or fixed without leaving the task.
 */
export const BeanPickerDialog: Component<{
  open: Accessor<boolean>;
  onClose: () => void;
  selectedId: Accessor<string | undefined>;
  onSelect: (id: string) => void;
  /** The Beans drawer was closed and the list reloaded — the host should
   *  refresh whatever it shows for the selected bean. */
  onBeansChanged?: (selected: SelectedBeanChange) => void;
  loadBeans?: () => Promise<Bean[]>;
  description?: string;
  testId: string;
}> = (p) => {
  const [drawerOpen, setDrawerOpen] = createSignal(false);
  return (
    <PickerDialog
      open={p.open()}
      onClose={p.onClose}
      title="Choose a bean"
      description={p.description ?? 'Sets the bean recorded for this shot.'}
      testId={p.testId}
      heightPx={620}
      covered={drawerOpen()}
    >
      <BeanPicker
        selectedId={p.selectedId()}
        onSelect={p.onSelect}
        onCancel={p.onClose}
        onDrawerOpenChange={setDrawerOpen}
        onBeansChanged={p.onBeansChanged}
        loadBeans={p.loadBeans}
      />
    </PickerDialog>
  );
};
