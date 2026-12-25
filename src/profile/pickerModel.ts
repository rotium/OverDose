/**
 * The profile picker's list: what each row knows, the filters, the sorts and
 * the groups each sort makes. Pure functions, no Solid.
 */
import type { ProfileRecord } from '../api';
import {
  PROFILE_SOURCES,
  PROFILE_STYLES,
  PROFILE_TYPES,
  SOURCE_LABEL,
  STYLE_LABEL,
  TYPE_LABEL,
  profileAuthor,
  profileCollection,
  profileSource,
  profileTitle,
  profileType,
  type ProfileSource,
  type ProfileStyle,
  stepsNeedScale,
  styleOfSteps,
} from './profileFacts';
import { parseRuleSteps, type RuleStep } from './rulesChart';
import type { UseEntry } from './profileUse';
import { PICKER_SORT_KEYS, type PickerFilterKey, type PickerSort } from '../prefs';

// One collator for every comparison: `localeCompare` with options builds a
// new one per call, which was a measurable part of opening the picker.
const caseless = new Intl.Collator(undefined, { sensitivity: 'base' });
const plain = new Intl.Collator();

export type { PickerSort };

export interface PickerProfile {
  record: ProfileRecord;
  id: string;
  title: string;
  author: string;
  type: string;
  source: ProfileSource;
  collection: string;
  style: ProfileStyle;
  scale: boolean;
  /** Parsed once, for the row thumbnail. */
  steps: RuleStep[];
  /** Shots brewed with it. */
  uses: number;
  /** Last brewed, epoch ms; 0 when never. */
  last: number;
  /** Lower-cased title, creator and notes, for the search. */
  haystack: string;
}

export const toPickerProfiles = (
  records: readonly ProfileRecord[],
  use: ReadonlyMap<string, UseEntry>,
): PickerProfile[] =>
  records.map((r) => {
    const u = use.get(r.id);
    const title = profileTitle(r);
    const author = profileAuthor(r);
    const steps = parseRuleSteps(r.profile.steps);
    return {
      record: r,
      id: r.id,
      title,
      author,
      type: profileType(r),
      source: profileSource(r),
      collection: profileCollection(r),
      style: styleOfSteps(steps),
      scale: stepsNeedScale(steps),
      steps,
      uses: u?.n ?? 0,
      last: u?.last ?? 0,
      haystack: `${title} ${author} ${r.profile.notes ?? ''}`.toLowerCase(),
    };
  });

// ── Time ──

const DAY = 86_400_000;

const startOfDay = (ms: number): number => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Whole calendar days from `last` to `now`; Infinity when never. */
export const daysSince = (last: number, now: number): number =>
  last ? Math.max(0, Math.round((startOfDay(now) - startOfDay(last)) / DAY)) : Infinity;

/** "today", "yesterday", "3 d ago", "2 wk ago", "7 mo ago", "2 y ago"; '' when never. */
export const agoText = (last: number, now: number): string => {
  const n = daysSince(last, now);
  if (n === Infinity) return '';
  if (n === 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n < 7) return `${n} d ago`;
  if (n < 31) return `${Math.round(n / 7)} wk ago`;
  if (n < 365) return `${Math.round(n / 30)} mo ago`;
  return `${Math.round(n / 365)} y ago`;
};

export const usesText = (n: number): string => (n === 1 ? '1 shot' : `${n} shots`);

// ── Filters ──

export type FilterKey = PickerFilterKey;
export type Filters = Partial<Record<FilterKey, ReadonlySet<string>>>;

export interface FilterField {
  key: FilterKey;
  label: string;
  get: (p: PickerProfile, now: number) => string;
  valueLabel: (v: string) => string;
  /** Fixed value order; without it, values go by how many profiles have them. */
  order?: readonly string[];
}

const brewedBucket = (p: PickerProfile, now: number): string =>
  !p.uses ? 'never' : daysSince(p.last, now) <= 30 ? 'recent' : 'before';
const BREWED_LABEL: Record<string, string> = {
  recent: 'Last 30 days',
  before: 'Before that',
  never: 'Never',
};

export const FILTER_FIELDS: readonly FilterField[] = [
  { key: 'type', label: 'Type', get: (p) => p.type, valueLabel: (v) => TYPE_LABEL[v] ?? v, order: PROFILE_TYPES },
  { key: 'author', label: 'Creator', get: (p) => p.author || '—', valueLabel: (v) => v },
  { key: 'source', label: 'Source', get: (p) => p.source, valueLabel: (v) => SOURCE_LABEL[v as ProfileSource] ?? v, order: PROFILE_SOURCES },
  { key: 'brewed', label: 'Brewed', get: brewedBucket, valueLabel: (v) => BREWED_LABEL[v] ?? v, order: ['recent', 'before', 'never'] },
  { key: 'style', label: 'Style', get: (p) => p.style, valueLabel: (v) => STYLE_LABEL[v as ProfileStyle] ?? v, order: PROFILE_STYLES },
  {
    key: 'scale',
    label: 'Scale',
    get: (p) => (p.scale ? 'needs' : 'without'),
    valueLabel: (v) => (v === 'needs' ? 'Needs a scale' : 'Works without'),
    order: ['needs', 'without'],
  },
];

/** Simple shows these; Advanced shows every field. */
/** The fields the bar shows: the chosen ones, in the bar's fixed order. */
export const visibleFields = (chosen: readonly FilterKey[]): FilterField[] =>
  FILTER_FIELDS.filter((f) => chosen.includes(f.key));

const matchesSearch = (p: PickerProfile, q: string): boolean => {
  const s = q.trim().toLowerCase();
  return !s || p.haystack.includes(s);
};

const passes = (p: PickerProfile, filters: Filters, now: number, except?: FilterKey): boolean =>
  FILTER_FIELDS.every((f) => {
    const on = filters[f.key];
    return f.key === except || !on || on.size === 0 || on.has(f.get(p, now));
  });

export const filterProfiles = (
  list: readonly PickerProfile[],
  q: string,
  filters: Filters,
  now: number,
): PickerProfile[] => list.filter((p) => matchesSearch(p, q) && passes(p, filters, now));

/**
 * A field's values with how many profiles each would show, counting the
 * search and the other fields' filters but not this field's own (so ticking a
 * second type adds to the list). Values with no profile at all are left out.
 */
export const fieldValues = (
  list: readonly PickerProfile[],
  field: FilterField,
  q: string,
  filters: Filters,
  now: number,
): { value: string; count: number }[] => {
  const total = new Map<string, number>();
  for (const p of list) {
    const v = field.get(p, now);
    total.set(v, (total.get(v) ?? 0) + 1);
  }
  const count = new Map<string, number>();
  for (const p of list) {
    if (!matchesSearch(p, q) || !passes(p, filters, now, field.key)) continue;
    const v = field.get(p, now);
    count.set(v, (count.get(v) ?? 0) + 1);
  }
  const values = field.order
    ? field.order.filter((v) => total.has(v))
    : [...total.keys()].sort((a, b) => total.get(b)! - total.get(a)! || plain.compare(a, b));
  return values.map((value) => ({ value, count: count.get(value) ?? 0 }));
};

/** What a filter button says: its name, the one value picked, or "Name" + a count. */
export const filterButtonText = (
  field: FilterField,
  on: ReadonlySet<string> | undefined,
): { text: string; count: number } => {
  if (!on || on.size === 0) return { text: field.label, count: 0 };
  if (on.size === 1) return { text: field.valueLabel([...on][0]!), count: 0 };
  return { text: field.label, count: on.size };
};

// ── Sorts and groups ──

/** The sort menu: the sorts PICKER_SORT_KEYS allows (no Last/Most brewed
 *  while shot counts are off). */
export const PICKER_SORTS: readonly { key: PickerSort; label: string }[] = (
  [
    { key: 'az', label: 'A–Z' },
    { key: 'za', label: 'Z–A' },
    { key: 'last', label: 'Last brewed' },
    { key: 'most', label: 'Most brewed' },
    { key: 'author', label: 'Creator' },
    { key: 'source', label: 'Source' },
    { key: 'type', label: 'Type' },
  ] as const
).filter((s) => PICKER_SORT_KEYS.includes(s.key));

const byTitle = (a: PickerProfile, b: PickerProfile): number => caseless.compare(a.title, b.title);

export const sortProfiles = (list: readonly PickerProfile[], sort: PickerSort): PickerProfile[] => {
  const s = [...list];
  switch (sort) {
    case 'az':
      return s.sort(byTitle);
    case 'za':
      return s.sort((a, b) => byTitle(b, a));
    case 'last':
      return s.sort((a, b) => b.last - a.last || byTitle(a, b));
    case 'most':
      return s.sort((a, b) => b.uses - a.uses || byTitle(a, b));
    case 'author':
      return s.sort(
        (a, b) =>
          caseless.compare(a.author || '—', b.author || '—') ||
          byTitle(a, b),
      );
    case 'source':
      return s.sort(
        (a, b) => PROFILE_SOURCES.indexOf(a.source) - PROFILE_SOURCES.indexOf(b.source) || byTitle(a, b),
      );
    case 'type': {
      const rank = (t: string) => {
        const i = PROFILE_TYPES.indexOf(t as never);
        return i < 0 ? PROFILE_TYPES.length : i;
      };
      return s.sort((a, b) => rank(a.type) - rank(b.type) || byTitle(a, b));
    }
  }
};

export const NEVER_BREWED = 'Never brewed';

/** The group a profile falls in under a sort; consecutive in sorted order. */
export const groupOf = (p: PickerProfile, sort: PickerSort, now: number): string => {
  switch (sort) {
    case 'az':
    case 'za': {
      const c = p.title.charAt(0).toUpperCase();
      return /[A-Z]/.test(c) ? c : '#';
    }
    case 'last': {
      const n = daysSince(p.last, now);
      if (n === Infinity) return NEVER_BREWED;
      if (n === 0) return 'Today';
      if (n <= 7) return 'This week';
      if (n <= 31) return 'This month';
      return 'Earlier';
    }
    case 'most':
      if (p.uses >= 50) return 'Your regulars · 50+ shots';
      if (p.uses >= 10) return '10–49 shots';
      if (p.uses >= 1) return '1–9 shots';
      return NEVER_BREWED;
    case 'author':
      return p.author || '—';
    case 'source':
      return SOURCE_LABEL[p.source];
    case 'type':
      return TYPE_LABEL[p.type] ?? p.type;
  }
};

export interface ProfileGroup {
  key: string;
  items: PickerProfile[];
}

export const groupProfiles = (
  sorted: readonly PickerProfile[],
  sort: PickerSort,
  now: number,
): ProfileGroup[] => {
  const out: ProfileGroup[] = [];
  for (const p of sorted) {
    const key = groupOf(p, sort, now);
    const last = out[out.length - 1];
    if (last && last.key === key) last.items.push(p);
    else out.push({ key, items: [p] });
  }
  return out;
};

/** Groups folded when a list first shows: "Never brewed" on a long list, none
 *  on a short one (under 20, like the cleaning picker's). */
export const initialFolded = (count: number): Set<string> =>
  new Set(count >= 20 ? [NEVER_BREWED] : []);
