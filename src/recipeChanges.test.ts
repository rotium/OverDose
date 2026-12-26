import { describe, expect, it } from 'vitest';
import type { Recipe } from './domain';
import { nextRecipeName, recipeChanges, withBrewValues } from './recipeChanges';

const base: Recipe = {
  id: 'r1',
  name: 'Latte',
  routineId: 'rt',
  doseGrams: 18,
  grinderSetting: 12,
  overrides: { w1: { vesselId: 'cup', volumeMl: 80 } },
};

describe('recipeChanges', () => {
  it('finds nothing between equal recipes', () => {
    expect(recipeChanges(base, structuredClone(base)).size).toBe(0);
  });

  it('lists changed brew values, per water step', () => {
    const next: Recipe = {
      ...base,
      doseGrams: 18.5,
      overrides: {
        w1: { vesselId: 'cup', volumeMl: 100 },
        w2: { tempC: 85 },
      },
    };
    expect([...recipeChanges(base, next)]).toEqual([
      'doseGrams',
      'water:w1:volumeMl',
      'water:w2:tempC',
    ]);
  });

  it('ignores what is not a brew value', () => {
    expect(
      recipeChanges(base, { ...base, name: 'Other', hidden: true }).size,
    ).toBe(0);
  });
});

describe('withBrewValues', () => {
  it('takes the brew values and keeps the rest of the target', () => {
    const stored: Recipe = { ...base, name: 'Renamed', hidden: true };
    const out = withBrewValues(stored, { ...base, doseGrams: undefined });
    expect(out.name).toBe('Renamed');
    expect(out.hidden).toBe(true);
    expect(out.doseGrams).toBeUndefined();
    expect(out.grinderSetting).toBe(12);
  });
});

describe('nextRecipeName', () => {
  it('counts up from the original', () => {
    expect(nextRecipeName('Latte', ['Latte'])).toBe('Latte 2');
    expect(nextRecipeName('Latte', ['Latte', 'latte 2'])).toBe('Latte 3');
    expect(nextRecipeName('Latte 2', ['Latte', 'Latte 2'])).toBe('Latte 3');
  });

  it('leaves a number that belongs to the name', () => {
    expect(nextRecipeName('Blend 70', ['Blend 70'])).toBe('Blend 70 2');
  });
});
