import { describe, expect, it } from 'vitest';
import { thumbPaths } from './thumb';
import type { RuleStep } from './rulesChart';

const step = (over: Partial<RuleStep>): RuleStep => ({
  name: '',
  pump: 'pressure',
  transition: 'fast',
  seconds: 10,
  weight: 0,
  volume: 0,
  limit: 0,
  ...over,
});

describe('thumbPaths', () => {
  it('draws pressure and flow steps on their own paths, on 0–12', () => {
    const p = thumbPaths(
      [step({ pump: 'flow', flow: 6, seconds: 10 }), step({ pressure: 12, seconds: 10 })],
      66,
      30,
      3,
    );
    // Two equal steps split the 60 px between the pads.
    expect(p.flow).toBe('M3.0,15.0L33.0,15.0');
    expect(p.pressure).toBe('M33.0,3.0L63.0,3.0');
  });

  it('ramps a smooth step from the previous value of its kind', () => {
    const p = thumbPaths(
      [step({ pressure: 0 }), step({ pressure: 12, transition: 'smooth' })],
      66,
      30,
      3,
    );
    expect(p.pressure).toBe('M3.0,27.0L33.0,27.0M33.0,27.0L63.0,3.0');
  });

  it('is empty without steps', () => {
    expect(thumbPaths([], 66, 30)).toEqual({ pressure: '', flow: '' });
  });
});
