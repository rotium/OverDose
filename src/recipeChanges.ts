import type { Recipe, WaterConfig } from './domain';

/**
 * What a brew changed compared with the recipe it started from.
 *
 * Prep edits only touch the shot (they never write back to the Recipe), so
 * after a good shot the user needs a way to keep them. These helpers compare
 * the two and carry the brew values across; the result screen's "Recipe
 * changes" drawer is the UI.
 */

const FLAT_KEYS = [
  'profileId',
  'beanId',
  'doseGrams',
  'grinderSetting',
  'targetYieldGrams',
  'targetVolumeMl',
  'pitcherId',
] as const satisfies readonly (keyof Recipe)[];

const WATER_KEYS = [
  'vesselId',
  'volumeMl',
  'tempC',
] as const satisfies readonly (keyof WaterConfig)[];

export type RecipeChangeKey =
  | (typeof FLAT_KEYS)[number]
  | `water:${string}:${(typeof WATER_KEYS)[number]}`;

const waterConfig = (r: Recipe, stepId: string): WaterConfig =>
  (r.overrides?.[stepId] as WaterConfig | undefined) ?? {};

/** The brew values that differ between two versions of a recipe. */
export const recipeChanges = (
  from: Recipe,
  to: Recipe,
): Set<RecipeChangeKey> => {
  const changed = new Set<RecipeChangeKey>();
  for (const k of FLAT_KEYS) if (from[k] !== to[k]) changed.add(k);
  const stepIds = new Set([
    ...Object.keys(from.overrides ?? {}),
    ...Object.keys(to.overrides ?? {}),
  ]);
  for (const id of stepIds) {
    const a = waterConfig(from, id);
    const b = waterConfig(to, id);
    for (const k of WATER_KEYS) if (a[k] !== b[k]) changed.add(`water:${id}:${k}`);
  }
  return changed;
};

/** `target` with the brew values of `from`. Everything else about the target
 *  (name, routine, icon, hidden) is left alone. */
export const withBrewValues = (target: Recipe, from: Recipe): Recipe => {
  const next: Recipe = {
    ...target,
    overrides: { ...target.overrides, ...from.overrides },
  };
  for (const k of FLAT_KEYS) Object.assign(next, { [k]: from[k] });
  return next;
};

/** A free name for a copy: "Latte" → "Latte 2", "Latte 2" → "Latte 3". */
export const nextRecipeName = (
  name: string,
  taken: readonly string[],
): string => {
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  // Only strip a trailing number that marks a copy. "Blend 70" stays whole
  // unless there really is a "Blend".
  const stripped = name.replace(/\s+\d+$/, '');
  const stem = used.has(stripped.toLowerCase()) ? stripped : name;
  let n = 2;
  while (used.has(`${stem} ${n}`.toLowerCase())) n++;
  return `${stem} ${n}`;
};
