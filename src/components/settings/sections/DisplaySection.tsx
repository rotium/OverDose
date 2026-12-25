import { For, type Component } from 'solid-js';
import { useUserPrefs } from '../../../UserPrefsContext';
import type {
  ChartSmoothing,
  ProfileChartOptions,
  PickerFilterKey,
  ProfileStepList,
  ShotTemperature,
  TraceVisibility,
  WaterUnit,
} from '../../../prefs';
import { PICKER_FILTER_KEYS } from '../../../prefs';

const WATER_UNIT_OPTIONS: { value: WaterUnit; label: string }[] = [
  { value: 'mL', label: 'mL' },
  { value: 'mm', label: 'mm' },
  { value: 'both', label: 'Both' },
];

const SMOOTHING_OPTIONS: { value: ChartSmoothing; label: string }[] = [
  { value: 'linear', label: 'Linear' },
  { value: 'rounded', label: 'Rounded' },
  { value: 'spline', label: 'Spline' },
];

const TRACE_OPTIONS: { key: keyof TraceVisibility; label: string }[] = [
  { key: 'pressure', label: 'Pressure' },
  { key: 'flow', label: 'Flow' },
  { key: 'weightFlow', label: 'Weight flow' },
  { key: 'weight', label: 'Weight' },
  { key: 'temp', label: 'Temperature' },
  { key: 'targets', label: 'Targets' },
  { key: 'steps', label: 'Step boundaries' },
];

type ChoiceKey = Exclude<keyof ProfileChartOptions, 'timeRow' | 'rulesRow' | 'lanes'>;

/** Profile-chart choices, in display order (default first, as in
 *  `PROFILE_CHART_CHOICES`). */
const PROFILE_CHART_FIELDS: {
  key: ChoiceKey;
  label: string;
  options: { value: string; label: string }[];
}[] = [
  { key: 'width', label: 'Column width', options: [{ value: 'compressed', label: 'Compressed' }, { value: 'time', label: 'True time' }] },
  { key: 'repeat', label: 'Same exit, limit or target on following steps', options: [{ value: 'once', label: 'Print once' }, { value: 'each', label: 'Every step' }, { value: 'none', label: 'None' }] },
  { key: 'exits', label: 'Exit rules', options: [{ value: 'zones', label: 'Zones' }, { value: 'lines', label: 'Dashed lines' }, { value: 'off', label: 'Off' }] },
  { key: 'limits', label: 'Limits', options: [{ value: 'hatch', label: 'Hatched cap' }, { value: 'dotted', label: 'Dotted line' }, { value: 'off', label: 'Off' }] },
  { key: 'temperature', label: 'Temperature', options: [{ value: 'line', label: 'Line' }, { value: 'row', label: 'Number row' }, { value: 'off', label: 'Off' }] },
  { key: 'axis', label: 'Axis', options: [{ value: 'grid', label: 'Grid and scale' }, { value: 'minimal', label: 'Minimal, values on lines' }] },
];

const LANE_OPTIONS: { value: ProfileChartOptions['lanes']; label: string }[] = [
  { value: 'shared', label: 'Shared lane' },
  { value: 'separate', label: 'Separate lanes' },
];

const SHOT_TEMPERATURE_OPTIONS: { value: ShotTemperature; label: string }[] = [
  { value: 'coffee', label: 'Coffee' },
  { value: 'mix', label: 'Coffee and mix' },
];

const PROFILE_CHART_ROWS: { key: 'timeRow' | 'rulesRow'; label: string }[] = [
  { key: 'timeRow', label: 'Max time row' },
  { key: 'rulesRow', label: 'Weight and volume row' },
];

const STEP_LIST_OPTIONS: { value: ProfileStepList; label: string }[] = [
  { value: 'name', label: 'Name and time' },
  { value: 'rules', label: 'With rules' },
  { value: 'full', label: 'Full detail' },
];

/**
 * Display subsection — visual formatting choices. Groups three controls:
 * water-level unit (numeric formatting), chart smoothing (line style), and
 * default trace visibility (which series start on). All auto-save.
 */
/** The profile picker's filter buttons, each on or off (bar order); only the
 *  filters PICKER_FILTER_KEYS allows (no Brewed while shot counts are off). */
const PICKER_FILTERS: { key: PickerFilterKey; label: string; hint: string }[] = (
  [
  { key: 'type', label: 'Type', hint: 'espresso, pour-over, cleaning…' },
  { key: 'author', label: 'Creator', hint: 'who made the profile' },
  { key: 'source', label: 'Source', hint: 'yours, bundled, community packs' },
  { key: 'brewed', label: 'Brewed', hint: 'last 30 days, before that, never' },
  { key: 'style', label: 'Style', hint: 'pressure, flow or mixed' },
  { key: 'scale', label: 'Scale', hint: 'needs a scale, works without' },
  ] as { key: PickerFilterKey; label: string; hint: string }[]
).filter((f) => PICKER_FILTER_KEYS.includes(f.key));

/** The profile picker's other settings: each a pair of radio choices. */
const PICKER_FIELDS: {
  key: 'hideUtility' | 'thumbnails';
  label: string;
  options: { value: string; label: string }[];
  help: string;
}[] = [
  {
    key: 'hideUtility',
    label: 'Calibration and cleaning profiles',
    options: [
      { value: 'true', label: 'Hide' },
      { value: 'false', label: 'Show' },
    ],
    help: 'Hidden, they leave the list (and the Type filter) when you choose a profile for a shot or a recipe. The Library always lists every profile.',
  },
  {
    key: 'thumbnails',
    label: 'Thumbnails',
    options: [
      { value: 'true', label: 'Show' },
      { value: 'false', label: 'Hide' },
    ],
    help: 'A small curve of each profile in the list. Hidden, the list is narrower and the profile gets more room.',
  },
];

export const DisplaySection: Component = () => {
  const prefs = useUserPrefs();

  return (
    <div class="settings-section-stack">
      <section class="settings-section" aria-labelledby="display-water-heading">
        <h2 id="display-water-heading">Water level unit</h2>
        <div class="settings-radio-row" role="radiogroup" aria-label="Water level unit">
          <For each={WATER_UNIT_OPTIONS}>
            {(opt) => (
              <label class="settings-radio">
                <input
                  type="radio"
                  name="water-unit"
                  value={opt.value}
                  checked={prefs.waterUnit() === opt.value}
                  onChange={() => prefs.setWaterUnit(opt.value)}
                />
                <span>{opt.label}</span>
              </label>
            )}
          </For>
        </div>
      </section>

      <section class="settings-section" aria-labelledby="display-chart-heading">
        <h2 id="display-chart-heading">Chart</h2>

        <div class="settings-field settings-field--stack">
          <span class="settings-field__label">Lanes</span>
          <div class="settings-radio-row" role="radiogroup" aria-label="Lanes">
            <For each={LANE_OPTIONS}>
              {(opt) => (
                <label class="settings-radio">
                  <input
                    type="radio"
                    name="chart-lanes"
                    value={opt.value}
                    data-testid={`pref-chart-lanes-${opt.value}`}
                    checked={prefs.profileChart().lanes === opt.value}
                    onChange={() => prefs.setProfileChartOption('lanes', opt.value)}
                  />
                  <span>{opt.label}</span>
                </label>
              )}
            </For>
          </div>
          <p class="settings-help">
            Pressure, flow and temperature on one scale, or in a lane each. For
            the shot chart and the profile chart.
          </p>
        </div>

        <div
          class="settings-subsection"
          aria-labelledby="display-shotchart-heading"
        >
          <h3 class="settings-subheading" id="display-shotchart-heading">
            Shot chart
          </h3>

          <div class="settings-field">
            <span class="settings-field__label">Smoothing</span>
            <div class="settings-radio-row" role="radiogroup" aria-label="Chart smoothing">
              <For each={SMOOTHING_OPTIONS}>
                {(opt) => (
                  <label class="settings-radio">
                    <input
                      type="radio"
                      name="chart-smoothing"
                      value={opt.value}
                      checked={prefs.chartSmoothing() === opt.value}
                      onChange={() => prefs.setChartSmoothing(opt.value)}
                    />
                    <span>{opt.label}</span>
                  </label>
                )}
              </For>
            </div>
          </div>

          <div class="settings-field settings-field--stack">
            <span class="settings-field__label">Temperature</span>
            <div class="settings-radio-row" role="radiogroup" aria-label="Temperature">
              <For each={SHOT_TEMPERATURE_OPTIONS}>
                {(opt) => (
                  <label class="settings-radio">
                    <input
                      type="radio"
                      name="shot-temperature"
                      value={opt.value}
                      data-testid={`pref-shot-temperature-${opt.value}`}
                      checked={prefs.shotTemperature() === opt.value}
                      onChange={() => prefs.setShotTemperature(opt.value)}
                    />
                    <span>{opt.label}</span>
                  </label>
                )}
              </For>
            </div>
            <p class="settings-help">
              Coffee: the profile's temperature and what the coffee got. Coffee
              and mix adds the machine's mix target and mix water, faded.
            </p>
          </div>

          <div class="settings-field settings-field--stack">
            <span class="settings-field__label">Default trace visibility</span>
            <div class="settings-checkbox-grid">
              <For each={TRACE_OPTIONS}>
                {(opt) => (
                  <label class="settings-checkbox">
                    <input
                      type="checkbox"
                      checked={prefs.traceVisibility()[opt.key]}
                      onChange={(e) =>
                        prefs.setTraceVisible(opt.key, e.currentTarget.checked)
                      }
                    />
                    <span>{opt.label}</span>
                  </label>
                )}
              </For>
            </div>
          </div>
        </div>

        <div
          class="settings-subsection"
          aria-labelledby="display-profilechart-heading"
        >
          <h3 class="settings-subheading" id="display-profilechart-heading">
            Profile chart
          </h3>

          <For each={PROFILE_CHART_FIELDS}>
            {(field) => (
              <div class="settings-field settings-field--stack">
                <span class="settings-field__label">{field.label}</span>
                <div class="settings-radio-row" role="radiogroup" aria-label={field.label}>
                  <For each={field.options}>
                    {(opt) => (
                      <label class="settings-radio">
                        <input
                          type="radio"
                          name={`profile-chart-${field.key}`}
                          value={opt.value}
                          checked={prefs.profileChart()[field.key] === opt.value}
                          onChange={() =>
                            prefs.setProfileChartOption(
                              field.key,
                              opt.value as ProfileChartOptions[typeof field.key],
                            )
                          }
                        />
                        <span>{opt.label}</span>
                      </label>
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>

          <div class="settings-field settings-field--stack">
            <span class="settings-field__label">Rows under the chart</span>
            <div class="settings-checkbox-grid">
              <For each={PROFILE_CHART_ROWS}>
                {(row) => (
                  <label class="settings-checkbox">
                    <input
                      type="checkbox"
                      checked={prefs.profileChart()[row.key]}
                      onChange={(e) =>
                        prefs.setProfileChartOption(row.key, e.currentTarget.checked)
                      }
                    />
                    <span>{row.label}</span>
                  </label>
                )}
              </For>
            </div>
          </div>

          <div class="settings-field settings-field--stack">
            <span class="settings-field__label">Step list</span>
            <div class="settings-radio-row" role="radiogroup" aria-label="Step list">
              <For each={STEP_LIST_OPTIONS}>
                {(opt) => (
                  <label class="settings-radio">
                    <input
                      type="radio"
                      name="profile-step-list"
                      value={opt.value}
                      checked={prefs.profileStepList() === opt.value}
                      onChange={() => prefs.setProfileStepList(opt.value)}
                    />
                    <span>{opt.label}</span>
                  </label>
                )}
              </For>
            </div>
          </div>

          <div class="settings-field settings-field--stack">
            <span class="settings-field__label">Brew-prep thumbnail</span>
            <label class="settings-checkbox">
              <input
                type="checkbox"
                data-testid="pref-profile-chart-steps-thumbnail"
                checked={prefs.profileChartStepsThumbnail()}
                onChange={(e) =>
                  prefs.setProfileChartStepsThumbnail(e.currentTarget.checked)
                }
              />
              <span>Show step boundaries in thumbnails</span>
            </label>
          </div>
        </div>
      </section>

      <section class="settings-section" aria-labelledby="display-picker-heading">
        <h2 id="display-picker-heading">Profile picker</h2>
        <div class="settings-field settings-field--stack" role="group" aria-labelledby="display-picker-filters">
          <span class="settings-field__label" id="display-picker-filters">Filters</span>
          <For each={PICKER_FILTERS}>
            {(f) => (
              <label class="settings-checkbox">
                <input
                  type="checkbox"
                  data-testid={`pref-picker-filter-${f.key}`}
                  checked={prefs.profilePicker().filters.includes(f.key)}
                  onChange={(e) => {
                    const on = e.currentTarget.checked;
                    const now = prefs.profilePicker().filters;
                    prefs.setProfilePickerOption(
                      'filters',
                      PICKER_FILTER_KEYS.filter((k) => (k === f.key ? on : now.includes(k))),
                    );
                  }}
                />
                <span>
                  {f.label} <span class="settings-checkbox__hint">— {f.hint}</span>
                </span>
              </label>
            )}
          </For>
          <p class="settings-help">The filter buttons above the profile list. A hidden filter stops filtering.</p>
        </div>
        <For each={PICKER_FIELDS}>
          {(f) => (
            <div class="settings-field settings-field--stack">
              <span class="settings-field__label">{f.label}</span>
              <div class="settings-radio-row" role="radiogroup" aria-label={f.label}>
                <For each={f.options}>
                  {(opt) => (
                    <label class="settings-radio">
                      <input
                        type="radio"
                        name={`picker-${f.key}`}
                        value={opt.value}
                        data-testid={`pref-picker-${f.key}-${opt.value}`}
                        checked={String(prefs.profilePicker()[f.key]) === opt.value}
                        onChange={() =>
                          prefs.setProfilePickerOption(
                            f.key,
                            opt.value === 'true',
                          )
                        }
                      />
                      <span>{opt.label}</span>
                    </label>
                  )}
                </For>
              </div>
              <p class="settings-help">{f.help}</p>
            </div>
          )}
        </For>
      </section>

      <section class="settings-section" aria-labelledby="display-liveop-heading">
        <h2 id="display-liveop-heading">Live operation views</h2>
        <label class="settings-checkbox">
          <input
            type="checkbox"
            data-testid="pref-show-steam-flow-slider"
            checked={prefs.showSteamFlowSlider()}
            onChange={(e) =>
              prefs.setShowSteamFlowSlider(e.currentTarget.checked)
            }
          />
          <span>Show steam-flow control during steaming</span>
        </label>
        <label class="settings-checkbox">
          <input
            type="checkbox"
            data-testid="pref-show-water-flow-slider"
            checked={prefs.showWaterFlowSlider()}
            onChange={(e) =>
              prefs.setShowWaterFlowSlider(e.currentTarget.checked)
            }
          />
          <span>Show flow slider during hot water</span>
        </label>
        <label class="settings-checkbox">
          <input
            type="checkbox"
            data-testid="pref-show-flush-flow-slider"
            checked={prefs.showFlushFlowSlider()}
            onChange={(e) =>
              prefs.setShowFlushFlowSlider(e.currentTarget.checked)
            }
          />
          <span>Show flow slider during flush</span>
        </label>
        <p class="settings-help">
          The current flow value always shows in the live view regardless.
          Enable these to also expose a slider that lets you tune the flow
          mid-operation (mirrors Decent.app's own screens).
        </p>
      </section>

      <section class="settings-section" aria-labelledby="display-scale-heading">
        <h2 id="display-scale-heading">Scale</h2>
        <label class="settings-checkbox">
          <input
            type="checkbox"
            data-testid="pref-has-scale"
            checked={prefs.hasScale()}
            onChange={(e) => prefs.setHasScale(e.currentTarget.checked)}
          />
          <span>I have a scale connected to the machine</span>
        </label>
        <p class="settings-help">
          Turn this off if you don't use a scale — the scale status pill and
          the dashboard weight readout are hidden instead of showing a
          permanently-offline scale.
        </p>
      </section>
    </div>
  );
};
