import { describe, expect, it } from 'vitest';
import { render as solidRender, screen, fireEvent } from '@solidjs/testing-library';
import type { JSX } from 'solid-js';
import { ProfilePreview } from './ProfilePreview';
import type { ProfileRecord } from '../../../../api';
import { WithPrefs } from '../../../../test/prefs';
import { UserPrefsProvider } from '../../../../UserPrefsContext';
import { MemoryStorage } from '../../../../test/memoryStorage';

// ProfilePreview reads the profile-chart-steps pref; wrap every render in a
// provider (fresh in-memory store) so the context resolves.
const render = (factory: () => JSX.Element) =>
  solidRender(() => <WithPrefs>{factory()}</WithPrefs>);

const mkRecord = (over: Partial<ProfileRecord> = {}): ProfileRecord => ({
  id: 'profile:test',
  profile: { title: 'Test Profile' },
  metadataHash: 'm',
  compoundHash: 'c',
  parentId: null,
  visibility: 'visible',
  isDefault: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

describe('ProfilePreview', () => {
  it('renders the empty-state placeholder when record is null', () => {
    render(() => <ProfilePreview record={null} />);
    expect(
      screen.getByTestId('profile-preview-empty'),
    ).toBeInTheDocument();
  });

  it('renders title + author + default badge for a defaulted profile', () => {
    render(() => (
      <ProfilePreview
        record={mkRecord({
          profile: {
            title: 'Adaptive',
            author: 'Decent',
            target_weight: 36,
            tank_temperature: 90,
          },
          isDefault: true,
        })}
      />
    ));
    const preview = screen.getByTestId('profile-preview');
    expect(preview).toHaveTextContent('Adaptive');
    expect(preview).toHaveTextContent('by Decent');
    expect(
      screen.getByTestId('profile-preview-default-badge'),
    ).toBeInTheDocument();
    // Chips
    expect(preview).toHaveTextContent('Weight 36 g');
    expect(preview).toHaveTextContent('Tank preheat 90.0 °C');
  });

  it('shows both weight and volume chips when both targets are set', () => {
    render(() => (
      <ProfilePreview
        record={mkRecord({
          profile: {
            title: 'Both targets',
            target_weight: 36,
            target_volume: 40,
          },
        })}
      />
    ));
    const preview = screen.getByTestId('profile-preview');
    // Volume must stay visible alongside weight — it's the no-scale stop.
    expect(preview).toHaveTextContent('Weight 36 g');
    expect(preview).toHaveTextContent('Volume 40 mL');
  });

  it('shows the volume-count-start chip only when non-zero', () => {
    const { unmount } = render(() => (
      <ProfilePreview
        record={mkRecord({
          profile: { title: 'Counted', target_volume_count_start: 2 },
        })}
      />
    ));
    expect(screen.getByTestId('profile-preview-chips')).toHaveTextContent(
      'Vol from step 2',
    );
    unmount();

    render(() => (
      <ProfilePreview
        record={mkRecord({
          profile: { title: 'Default', target_volume_count_start: 0 },
        })}
      />
    ));
    expect(
      screen.getByTestId('profile-preview-chips'),
    ).not.toHaveTextContent('Vol from step');
  });

  it('shows the beverage-type chip even for espresso', () => {
    render(() => (
      <ProfilePreview
        record={mkRecord({
          profile: { title: 'Plain', beverage_type: 'espresso' },
        })}
      />
    ));
    expect(screen.getByTestId('profile-preview-chips')).toHaveTextContent(
      'espresso',
    );
  });

  it("shows the 'no step data' fallback when steps are missing", () => {
    render(() => (
      <ProfilePreview
        record={mkRecord({
          profile: { title: 'Empty steps' },
        })}
      />
    ));
    expect(
      screen.getByTestId('profile-preview-no-curve'),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId('profile-preview-chart'),
    ).not.toBeInTheDocument();
  });

  it('renders the SVG curve and a polyline per series run', () => {
    render(() => (
      <ProfilePreview
        record={mkRecord({
          profile: {
            title: 'With curve',
            steps: [
              { name: 'pre', pump: 'flow', seconds: 4, flow: 4 },
              { name: 'pour', pump: 'pressure', seconds: 20, pressure: 9 },
              { name: 'tail', pump: 'flow', seconds: 4, flow: 2 },
            ],
          },
        })}
      />
    ));
    expect(screen.getByTestId('profile-preview-chart')).toBeInTheDocument();
    // Two flow runs (separated by the pressure step), one pressure run.
    expect(
      screen.getAllByTestId('profile-preview-chart-flow-run'),
    ).toHaveLength(2);
    expect(
      screen.getAllByTestId('profile-preview-chart-pressure-run'),
    ).toHaveLength(1);
  });

  it('renders one step row per parsed step with its duration', () => {
    render(() => (
      <ProfilePreview
        record={mkRecord({
          profile: {
            title: 'With steps',
            steps: [
              { name: 'preinfuse', pump: 'flow', seconds: 4, flow: 4 },
              { name: 'pour', pump: 'pressure', seconds: 20, pressure: 9 },
            ],
          },
        })}
      />
    ));
    const preview = screen.getByTestId('profile-preview');
    expect(preview).toHaveTextContent('preinfuse');
    expect(preview).toHaveTextContent('pour');
    // 20s appears as "20 s" (whole-second formatting for ≥10s).
    expect(preview).toHaveTextContent('20 s');
  });

  it('shows notes when present', () => {
    render(() => (
      <ProfilePreview
        record={mkRecord({
          profile: { title: 't', notes: 'A flexible profile.' },
        })}
      />
    ));
    expect(screen.getByTestId('profile-preview-notes')).toHaveTextContent(
      'A flexible profile.',
    );
  });

  describe('step rules', () => {
    const RULES_PROFILE = mkRecord({
      profile: {
        title: 'Rules',
        target_weight: 36,
        steps: [
          {
            name: 'Fill', pump: 'flow', transition: 'fast', seconds: 12, flow: 8, temperature: 93,
            volume: 100, exit: { type: 'pressure', condition: 'over', value: 3 },
          },
          {
            name: 'Pour', pump: 'pressure', transition: 'smooth', seconds: 30, pressure: 9,
            temperature: 93, weight: 4, limiter: { value: 3.5, range: 0.6 },
          },
          { name: 'Tail', pump: 'pressure', seconds: 8, pressure: 6 },
        ],
      },
    });
    /** Render with a stored step-list mode. */
    const renderWithList = (mode: string) => {
      const storage = new MemoryStorage();
      storage.setItem('starter-skin.prefs.v1', JSON.stringify({ profileStepList: mode }));
      return solidRender(() => (
        <UserPrefsProvider storage={storage}>
          <ProfilePreview record={RULES_PROFILE} />
        </UserPrefsProvider>
      ));
    };

    it('"With rules" (default): every rule that can end a step, and the shot target', () => {
      render(() => <ProfilePreview record={RULES_PROFILE} />);
      const list = screen.getByTestId('profile-preview-steps');
      const [fill, pour, tail] = [...list.querySelectorAll('li')];
      expect(fill).toHaveTextContent('Fill · flow 8 mL/suntil pressure > 3 bar, 100 mL poured or 12 s');
      expect(pour).toHaveTextContent('Pour · pressure 9 bar' + 'until 4 g in cupscale or 30 s');
      // A step only its time can end.
      expect(tail).toHaveTextContent('Tail · pressure 6 barfor 8 s');
      // No time column in this mode: the time is on the "until" line.
      expect(list).not.toHaveTextContent('max');
      expect(screen.getByTestId('profile-preview-shot-stops')).toHaveTextContent('36 g in cup');
    });

    it('"Name and time": no rule lines, but still "max" and the shot target', () => {
      renderWithList('name');
      const list = screen.getByTestId('profile-preview-steps');
      expect(list).toHaveTextContent('Fillmax 12 s');
      expect(list).toHaveTextContent('Tail8 s');
      expect(list).not.toHaveTextContent('until');
      expect(list).not.toHaveTextContent('flow 8');
      expect(screen.getByTestId('profile-preview-shot-stops')).toBeInTheDocument();
    });

    it('"Full detail": adds jump/ramp, temperature and limiter', () => {
      renderWithList('full');
      const list = screen.getByTestId('profile-preview-steps');
      expect(list).toHaveTextContent('Fill · jumps to flow 8 mL/s · 93 °Cuntil');
      expect(list).toHaveTextContent('Pour · ramps to pressure 9 bar · 93 °C · flow ≤ 3.5 mL/suntil');
    });

    it('the corner icon flips the chart between rules and simple, and is remembered', () => {
      const storage = new MemoryStorage();
      solidRender(() => (
        <UserPrefsProvider storage={storage}>
          <ProfilePreview record={RULES_PROFILE} />
        </UserPrefsProvider>
      ));
      const toggle = screen.getByTestId('profile-preview-chart-rules-toggle');
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getAllByTestId('profile-preview-chart-exit')).toHaveLength(1);
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryAllByTestId('profile-preview-chart-exit')).toHaveLength(0);
      expect(screen.queryAllByTestId('profile-preview-chart-temp')).toHaveLength(0);
      expect(screen.getAllByTestId('profile-preview-chart-time')).toHaveLength(3);
      expect(JSON.parse(storage.getItem('starter-skin.prefs.v1')!).profileChartRules).toBe(false);
      fireEvent.click(toggle);
      expect(screen.getAllByTestId('profile-preview-chart-exit')).toHaveLength(1);
    });

    it('the chart shows the exit, the limit and the max times', () => {
      render(() => <ProfilePreview record={RULES_PROFILE} />);
      expect(screen.getAllByTestId('profile-preview-chart-exit').map((t) => t.textContent)).toEqual(['>3']);
      expect(screen.getAllByTestId('profile-preview-chart-limit').map((t) => t.textContent)).toEqual(['max 3.5']);
      expect(screen.getAllByTestId('profile-preview-chart-time').map((t) => t.textContent)).toEqual(['≤12 s', '≤30 s', '8 s']);
      expect(screen.getByTestId('profile-preview-chart-limit-hatch')).toBeInTheDocument();
    });
  });
});
