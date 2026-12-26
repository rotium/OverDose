import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { AlertsSection } from './AlertsSection';
import { UserPrefsProvider } from '../../../UserPrefsContext';
import { MemoryStorage } from '../../../test/memoryStorage';
import type { WaterLevelsSnapshot } from '../../../snapshot';

// Fields show raw + 8mm: a machine refillLevel of 2 reads as 10, and the
// default warn (raw 5) reads as 13.
const setup = (refillLevel: number, write = vi.fn()) => {
  const [water, setWater] = createSignal<WaterLevelsSnapshot | null>({
    currentLevel: 40,
    refillLevel,
  });
  render(() => (
    <UserPrefsProvider storage={new MemoryStorage()}>
      <AlertsSection waterLevels={water} onSetRefillLevel={write} />
    </UserPrefsProvider>
  ));
  return {
    write,
    frame: (level: number) => setWater({ currentLevel: 40, refillLevel: level }),
    critical: () =>
      (screen.getByLabelText('Critical threshold') as HTMLInputElement).value,
    plus: () => {
      const btn = screen.getAllByRole('button', { name: 'Increase' })[1]!;
      fireEvent.pointerDown(btn);
      fireEvent.pointerUp(btn);
    },
  };
};

describe('AlertsSection critical stepper', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps presses when a water frame lands before the debounce', () => {
    const h = setup(2);
    h.plus();
    h.frame(2);
    expect(h.critical()).toBe('11');
    h.plus();
    expect(h.critical()).toBe('12');
    vi.advanceTimersByTime(500);
    expect(h.write.mock.calls).toEqual([[4]]);
  });

  it('holds the written value through stale frames, then follows the machine', () => {
    const h = setup(2);
    h.plus();
    vi.advanceTimersByTime(500);
    h.frame(2);
    expect(h.critical()).toBe('11');
    h.frame(3); // confirmed
    expect(h.critical()).toBe('11');
    h.frame(1); // changed elsewhere
    expect(h.critical()).toBe('9');
  });

  it('returns to the machine value if it never confirms', () => {
    const h = setup(2);
    h.plus();
    vi.advanceTimersByTime(500);
    vi.advanceTimersByTime(5000);
    h.frame(2);
    expect(h.critical()).toBe('10');
  });

  it('returns to the machine value if the write fails', async () => {
    const h = setup(2, vi.fn().mockRejectedValue(new Error('offline')));
    h.plus();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.critical()).toBe('10');
  });

  it('stops at the warn threshold', () => {
    const h = setup(5);
    h.plus();
    expect(h.critical()).toBe('13');
  });
});
