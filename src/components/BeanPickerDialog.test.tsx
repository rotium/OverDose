import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { api, type Bean } from '../api';
import { BeanPickerDialog } from './BeanPickerDialog';

const mkBean = (over: Partial<Bean>): Bean => ({
  id: 'b1',
  roaster: 'Square Mile',
  name: 'Red Brick',
  decaf: false,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

describe('BeanPickerDialog — Beans drawer', () => {
  let store: Bean[];

  beforeEach(() => {
    store = [mkBean({}), mkBean({ id: 'b2', roaster: 'Onyx', name: 'Geometry' })];
    vi.spyOn(api, 'beans').mockImplementation(async () =>
      store.filter((b) => !b.archived),
    );
    vi.spyOn(api, 'beanById').mockImplementation(
      async (id) => store.find((b) => b.id === id)!,
    );
    vi.spyOn(api, 'createBean').mockImplementation(async (input) => {
      const b = mkBean({ id: 'new', ...(input as Partial<Bean>) });
      store = [...store, b];
      return b;
    });
    vi.spyOn(api, 'updateBean').mockImplementation(async (id, patch) => {
      store = store.map((b) =>
        b.id === id ? ({ ...b, ...patch } as Bean) : b,
      );
    });
    vi.spyOn(api, 'shotsList').mockResolvedValue({
      items: [],
      total: 0,
      limit: 100,
      offset: 0,
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const setup = async () => {
    const onSelect = vi.fn();
    const onBeansChanged = vi.fn();
    const onClose = vi.fn();
    const [open, setOpen] = createSignal(true);
    render(() => (
      <BeanPickerDialog
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        selectedId={() => 'b1'}
        onSelect={onSelect}
        onBeansChanged={onBeansChanged}
        testId="dlg"
      />
    ));
    await screen.findByTestId('bean-pick-b1');
    return { onSelect, onBeansChanged, onClose };
  };

  const openDrawer = async () => {
    fireEvent.click(screen.getByTestId('bean-picker-manage'));
    await screen.findByTestId('bean-row-b1');
  };

  const drawerGone = () =>
    waitFor(() => expect(screen.queryByTestId('beans-drawer')).toBeNull());

  const addBean = async () => {
    fireEvent.click(screen.getByTestId('open-new-bean'));
    fireEvent.input(screen.getByTestId('new-bean-roaster'), {
      target: { value: 'Acme' },
    });
    fireEvent.input(screen.getByTestId('new-bean-name'), {
      target: { value: 'Fresh' },
    });
    fireEvent.submit(screen.getByTestId('new-bean-form'));
    await screen.findByTestId('bean-name-input');
  };

  it('lists a bean added in the drawer, marked new, without selecting it', async () => {
    const { onSelect } = await setup();
    // A search that would hide the new bean.
    fireEvent.input(screen.getByTestId('bean-picker-search'), {
      target: { value: 'red' },
    });
    await openDrawer();
    await addBean();
    fireEvent.click(screen.getByTestId('beans-drawer-back'));
    await waitFor(() => expect(screen.queryByTestId('bean-editor')).toBeNull());
    fireEvent.click(screen.getByTestId('beans-drawer-close'));
    await drawerGone();

    const row = await screen.findByTestId('bean-pick-new');
    expect(row).toHaveTextContent('new');
    expect(screen.getByTestId('bean-picker-search')).toHaveValue('');
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith('new');
  });

  it('reports the selected bean before and after a rename', async () => {
    const { onBeansChanged } = await setup();
    await openDrawer();
    fireEvent.click(screen.getByTestId('bean-row-b1'));
    fireEvent.change(await screen.findByTestId('bean-name-input'), {
      target: { value: 'Renamed' },
    });
    fireEvent.click(screen.getByTestId('beans-drawer-close'));
    await waitFor(() => expect(onBeansChanged).toHaveBeenCalledTimes(1));
    const { before, after } = onBeansChanged.mock.calls[0]![0];
    expect(before.name).toBe('Red Brick');
    expect(after.name).toBe('Renamed');
    expect(screen.getByTestId('bean-pick-b1')).toHaveTextContent('Renamed');
  });

  it('waits for a slow save before reloading the list', async () => {
    let finish!: () => void;
    vi.mocked(api.updateBean).mockImplementation(
      (id, patch) =>
        new Promise<void>((resolve) => {
          finish = () => {
            store = store.map((b) =>
              b.id === id ? ({ ...b, ...patch } as Bean) : b,
            );
            resolve();
          };
        }),
    );
    const { onBeansChanged } = await setup();
    await openDrawer();
    fireEvent.click(screen.getByTestId('bean-row-b1'));
    fireEvent.change(await screen.findByTestId('bean-name-input'), {
      target: { value: 'Slow' },
    });
    fireEvent.click(screen.getByTestId('beans-drawer-close'));
    await new Promise((r) => setTimeout(r, 400));
    expect(onBeansChanged).not.toHaveBeenCalled();
    finish();
    await waitFor(() =>
      expect(screen.getByTestId('bean-pick-b1')).toHaveTextContent('Slow'),
    );
  });

  it('Escape leaves one layer at a time', async () => {
    const { onClose } = await setup();
    await openDrawer();
    fireEvent.click(screen.getByTestId('bean-row-b1'));
    await screen.findByTestId('bean-editor');

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('bean-editor')).toBeNull());
    expect(screen.getByTestId('beans-drawer')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await drawerGone();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not report a change when the reload fails', async () => {
    const { onBeansChanged } = await setup();
    await openDrawer();
    vi.mocked(api.beans).mockRejectedValue(new Error('offline'));
    fireEvent.click(screen.getByTestId('beans-drawer-close'));
    await drawerGone();
    await screen.findByText(/Couldn't load beans/);
    expect(onBeansChanged).not.toHaveBeenCalled();
  });
});
