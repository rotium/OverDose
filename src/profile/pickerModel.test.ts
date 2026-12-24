import { describe, expect, it } from 'vitest';
import type { ProfileRecord } from '../api';
import {
  FILTER_FIELDS,
  agoText,
  fieldValues,
  filterButtonText,
  filterProfiles,
  groupOf,
  groupProfiles,
  initialFolded,
  sortProfiles,
  toPickerProfiles,
  visibleFields,
  type PickerProfile,
} from './pickerModel';

const NOW = new Date(2026, 11, 24, 12, 0).getTime();
const daysAgo = (n: number) => NOW - n * 86_400_000;

const rec = (
  id: string,
  title: string,
  over: Partial<ProfileRecord['profile']> = {},
  meta: Record<string, unknown> | null = null,
): ProfileRecord => ({
  id,
  profile: { title, author: 'Decent', ...over },
  metadataHash: '',
  compoundHash: '',
  visibility: 'visible',
  isDefault: false,
  createdAt: '',
  updatedAt: '',
  metadata: meta,
});

const LIST: PickerProfile[] = toPickerProfiles(
  [
    rec('a', 'Adaptive', { steps: [{ pump: 'flow', flow: 2, seconds: 30, weight: 4 }] }, { source: 'bundled' }),
    rec('b', 'Blooming', { beverage_type: 'pourover', author: 'Janek' }, { source: 'bundled' }),
    rec('c', 'Cleaning/Flush', { beverage_type: 'cleaning' }, { source: 'bundled' }),
    rec('d', 'Default', {}, null),
    rec('e', 'Extracta', { author: 'Idan' }, { source: 'pantarhei', category: 'sey' }),
  ],
  new Map([
    ['a', { n: 60, last: daysAgo(0) }],
    ['d', { n: 3, last: daysAgo(40) }],
    ['e', { n: 12, last: daysAgo(5) }],
  ]),
);
const byId = (id: string) => LIST.find((p) => p.id === id)!;
const titles = (xs: PickerProfile[]) => xs.map((x) => x.id).join('');
const field = (k: string) => FILTER_FIELDS.find((f) => f.key === k)!;

describe('toPickerProfiles', () => {
  it('reads type, source, collection, scale and use off each record', () => {
    expect(byId('b').type).toBe('pourover');
    expect(byId('d').type).toBe('espresso');
    expect(byId('e').source).toBe('pack');
    expect(byId('e').collection).toBe('sey');
    expect(byId('d').source).toBe('yours');
    expect(byId('a').scale).toBe(true);
    expect(byId('a').style).toBe('flow');
    expect(byId('a').uses).toBe(60);
    expect(byId('b').uses).toBe(0);
  });
});

describe('filters', () => {
  it('match any picked value within a field, and every field', () => {
    expect(titles(filterProfiles(LIST, '', { type: new Set(['espresso']) }, NOW))).toBe('ade');
    expect(
      titles(filterProfiles(LIST, '', { type: new Set(['espresso', 'pourover']) }, NOW)),
    ).toBe('abde');
    expect(
      titles(filterProfiles(LIST, '', { type: new Set(['espresso']), source: new Set(['bundled']) }, NOW)),
    ).toBe('a');
  });

  it('search looks in title, creator and notes, ignoring case', () => {
    expect(titles(filterProfiles(LIST, 'JANEK', {}, NOW))).toBe('b');
    expect(titles(filterProfiles(LIST, 'flush', {}, NOW))).toBe('c');
  });

  it('Brewed buckets by the last 30 days', () => {
    const f = field('brewed');
    expect(f.get(byId('a'), NOW)).toBe('recent');
    expect(f.get(byId('d'), NOW)).toBe('before');
    expect(f.get(byId('b'), NOW)).toBe('never');
  });

  it('counts each value without its own field filter, with the others', () => {
    const values = fieldValues(LIST, field('type'), '', { type: new Set(['espresso']), source: new Set(['bundled']) }, NOW);
    expect(values).toEqual([
      { value: 'espresso', count: 1 },
      { value: 'pourover', count: 1 },
      { value: 'cleaning', count: 1 },
    ]);
  });

  it('a button names the field, its one value, or the field and a count', () => {
    const type = field('type');
    expect(filterButtonText(type, undefined)).toEqual({ text: 'Type', count: 0 });
    expect(filterButtonText(type, new Set(['pourover']))).toEqual({ text: 'Pour-over', count: 0 });
    expect(filterButtonText(type, new Set(['espresso', 'pourover']))).toEqual({ text: 'Type', count: 2 });
  });

  it('shows the chosen filters, in the bar order', () => {
    expect(visibleFields(['type', 'author', 'brewed']).map((f) => f.key)).toEqual(['type', 'author', 'brewed']);
    // The bar's order, whatever order they were chosen in.
    expect(visibleFields(['scale', 'type']).map((f) => f.key)).toEqual(['type', 'scale']);
    expect(visibleFields([])).toEqual([]);
  });
});

describe('sorts and groups', () => {
  it('Last brewed puts the newest first, then never-brewed by title', () => {
    expect(titles(sortProfiles(LIST, 'last'))).toBe('aedbc');
  });

  it('Most brewed by shots, ties by title', () => {
    expect(titles(sortProfiles(LIST, 'most'))).toBe('aedbc');
    expect(titles(sortProfiles(LIST, 'za'))).toBe('edcba');
  });

  it('Source puts yours first, then bundled, then packs', () => {
    expect(titles(sortProfiles(LIST, 'source'))).toBe('dabce');
  });

  it('Last brewed groups by how long ago', () => {
    const sorted = sortProfiles(LIST, 'last');
    expect(groupProfiles(sorted, 'last', NOW).map((g) => `${g.key}:${g.items.length}`)).toEqual([
      'Today:1',
      'This week:1',
      'Earlier:1',
      'Never brewed:2',
    ]);
  });

  it('A–Z groups by first letter, other characters under #', () => {
    expect(groupOf({ ...byId('a'), title: '3 bar' }, 'az', NOW)).toBe('#');
    expect(groupOf(byId('b'), 'az', NOW)).toBe('B');
  });

  it('folds Never brewed only on a long list', () => {
    expect([...initialFolded(145)]).toEqual(['Never brewed']);
    expect([...initialFolded(4)]).toEqual([]);
  });
});

describe('agoText', () => {
  it('reads in days, weeks, months and years', () => {
    expect(agoText(daysAgo(0), NOW)).toBe('today');
    expect(agoText(daysAgo(1), NOW)).toBe('yesterday');
    expect(agoText(daysAgo(3), NOW)).toBe('3 d ago');
    expect(agoText(daysAgo(14), NOW)).toBe('2 wk ago');
    expect(agoText(daysAgo(200), NOW)).toBe('7 mo ago');
    expect(agoText(0, NOW)).toBe('');
  });
});
