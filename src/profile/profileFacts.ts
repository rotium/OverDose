/**
 * What the profile picker filters, sorts and groups by, read off a gateway
 * profile record. Pure functions, no Solid.
 *
 * - type:   the profile's `beverage_type` (the gateway's fixed list; missing
 *           means espresso, as the gateway itself reads it).
 * - source: Bundled (ships with Decaid), Community pack (installed with a pack;
 *           the gateway tags those in `metadata.source`, and `category` names
 *           the collection), or Yours (anything else: imported or made here).
 * - style:  pressure-led, flow-led or mixed, by the share of the profile's
 *           step time spent on each pump (70 % or more is "led").
 * - scale:  needs a scale when any step ends on weight. Without one that step
 *           only ends on its other rules, so the shot never gets past it.
 */
import type { ProfileRecord } from '../api';
import { parseRuleSteps, type RuleStep } from './rulesChart';

export type ProfileType = 'espresso' | 'pourover' | 'calibrate' | 'cleaning' | 'manual';
export const PROFILE_TYPES: readonly ProfileType[] = [
  'espresso',
  'pourover',
  'calibrate',
  'cleaning',
  'manual',
];
export const TYPE_LABEL: Record<string, string> = {
  espresso: 'Espresso',
  pourover: 'Pour-over',
  calibrate: 'Calibration',
  cleaning: 'Cleaning',
  manual: 'Manual',
};
/** Calibration and cleaning: not for brewing; the picker can hide them. */
export const UTILITY_TYPES: readonly string[] = ['calibrate', 'cleaning'];

export type ProfileSource = 'yours' | 'bundled' | 'pack';
export const PROFILE_SOURCES: readonly ProfileSource[] = ['yours', 'bundled', 'pack'];
export const SOURCE_LABEL: Record<ProfileSource, string> = {
  yours: 'Yours',
  bundled: 'Bundled',
  pack: 'Community pack',
};

export type ProfileStyle = 'pressure' | 'flow' | 'mixed';
export const PROFILE_STYLES: readonly ProfileStyle[] = ['pressure', 'flow', 'mixed'];
export const STYLE_LABEL: Record<ProfileStyle, string> = {
  pressure: 'Pressure-led',
  flow: 'Flow-led',
  mixed: 'Mixed',
};

export const profileTitle = (r: ProfileRecord): string =>
  (r.profile.title ?? '').trim() || '(untitled)';

export const profileAuthor = (r: ProfileRecord): string =>
  (r.profile.author ?? '').trim();

export const profileType = (r: ProfileRecord): string =>
  (r.profile.beverage_type ?? '').trim().toLowerCase() || 'espresso';

export const profileSource = (r: ProfileRecord): ProfileSource => {
  const src = r.metadata?.source;
  if (src === 'bundled' || (r.isDefault && !src)) return 'bundled';
  if (typeof src === 'string' && src.trim()) return 'pack';
  return 'yours';
};

/** The pack's collection name (its `metadata.category`), or ''. */
export const profileCollection = (r: ProfileRecord): string => {
  const c = r.metadata?.category;
  return typeof c === 'string' ? c.trim() : '';
};

/** Style from already-parsed steps (the picker parses each profile once). */
export const styleOfSteps = (steps: readonly RuleStep[]): ProfileStyle => {
  let pressure = 0;
  let total = 0;
  for (const s of steps) {
    if (s.seconds <= 0) continue;
    total += s.seconds;
    if (s.pump !== 'flow') pressure += s.seconds;
  }
  if (total === 0) return 'pressure';
  const share = pressure / total;
  return share >= 0.7 ? 'pressure' : share <= 0.3 ? 'flow' : 'mixed';
};

export const stepsNeedScale = (steps: readonly RuleStep[]): boolean =>
  steps.some((s) => s.weight > 0);

export const profileStyle = (r: ProfileRecord): ProfileStyle =>
  styleOfSteps(parseRuleSteps(r.profile.steps));

export const needsScale = (r: ProfileRecord): boolean =>
  stepsNeedScale(parseRuleSteps(r.profile.steps));
