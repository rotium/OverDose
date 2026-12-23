import { For, Show, createMemo, type Component } from 'solid-js';
import type { ProfileRecord } from '../../../../api';
import {
  UNIT,
  canEndEarly,
  fmtNum,
  limitedKind,
  parseRuleSteps,
  parseShotTargets,
  type RuleStep,
} from '../../../../profile/rulesChart';
import { ProfileRulesChart } from './ProfileRulesChart';
import {
  SOURCE_LABEL,
  profileCollection,
  profileSource,
  stepsNeedScale,
} from '../../../../profile/profileFacts';
import { agoText, usesText } from '../../../../profile/pickerModel';
import type { UseEntry } from '../../../../profile/profileUse';
import { useUserPrefs } from '../../../../UserPrefsContext';

/**
 * Detail pane for a single profile. Renders the title, metadata chips,
 * notes, the step-rules chart (`ProfileRulesChart`) and a step list.
 *
 * A step's `seconds` is only its maximum: exits, step weight and step volume
 * can end it sooner, and the shot target can end the whole shot. Both the
 * chart and the list show every rule the profile defines — never a guess at
 * which will fire. How much each shows is set in Settings → Display.
 *
 * Temperature shares the 0–12 scale at ÷10 (92 °C lands at 9.2), as in the
 * live chart; real units live in the legend.
 */
export interface ProfilePreviewProps {
  /** When null/undefined, renders a placeholder. */
  record: ProfileRecord | null | undefined;
  /** How much it was brewed (the picker passes it; null = never). Omitted, no
   *  use line. */
  use?: UseEntry | null;
  /** "Now" for the use line's "today" / "3 d ago"; defaults to the clock. */
  now?: number;
}

const fmtGrams = (n: number | undefined): string | null =>
  typeof n === 'number' && n > 0 ? `${n.toFixed(0)} g` : null;
const fmtMl = (n: number | undefined): string | null =>
  typeof n === 'number' && n > 0 ? `${n.toFixed(0)} mL` : null;
const fmtTemp = (n: number | undefined): string | null =>
  typeof n === 'number' && n > 0 ? `${n.toFixed(1)} °C` : null;
const valueText = (s: RuleStep): string | null => {
  if (s.pump === 'pressure' && s.pressure !== undefined) return `pressure ${fmtNum(s.pressure)} bar`;
  if (s.pump === 'flow' && s.flow !== undefined) return `flow ${fmtNum(s.flow)} mL/s`;
  return null;
};

/** Every rule that can end the step, time last: "until pressure > 3 bar,
 *  100 mL poured or 12 s", or "for 30 s" when only its time can. Weight rules
 *  carry a "scale" tag: they only fire with a scale connected. */
const StepUntil: Component<{ step: RuleStep }> = (p) => {
  const parts = () => {
    const s = p.step;
    const out: { text: string; scale?: boolean }[] = [];
    if (s.exit) out.push({ text: `${s.exit.on} ${s.exit.over ? '>' : '<'} ${fmtNum(s.exit.value)} ${UNIT[s.exit.on]}` });
    if (s.weight > 0) out.push({ text: `${fmtNum(s.weight)} g in cup`, scale: true });
    if (s.volume > 0) out.push({ text: `${fmtNum(s.volume)} mL poured` });
    out.push({ text: `${fmtNum(s.seconds)} s` });
    return out;
  };
  return (
    <div class="profile-preview__step-until">
      {parts().length > 1 ? 'until ' : 'for '}
      <For each={parts()}>
        {(r, i) => (
          <>
            {i() === 0 ? '' : i() === parts().length - 1 ? ' or ' : ', '}
            {r.text}
            <Show when={r.scale}>
              <span class="profile-preview__scale-tag">scale</span>
            </Show>
          </>
        )}
      </For>
    </div>
  );
};

/** What the step does: "flow 8 mL/s", or in full detail "jumps to flow 8 mL/s
 *  · 93 °C · pressure ≤ 3.5 bar". */
const stepAction = (s: RuleStep, full: boolean): string =>
  full
    ? [
        valueText(s) && `${s.transition === 'smooth' ? 'ramps' : 'jumps'} to ${valueText(s)}`,
        s.temperature !== undefined && `${fmtNum(s.temperature)} °C`,
        s.limit > 0 && s.pump && `${limitedKind(s)} ≤ ${fmtNum(s.limit)} ${UNIT[limitedKind(s)]}`,
      ]
        .filter(Boolean)
        .join(' · ')
    : (valueText(s) ?? '');

export const ProfilePreview: Component<ProfilePreviewProps> = (p) => {
  const prefs = useUserPrefs();
  const record = (): ProfileRecord | null => p.record ?? null;
  const profile = () => record()?.profile;
  const steps = createMemo<RuleStep[]>(() => parseRuleSteps(profile()?.steps));
  const targets = createMemo(() => parseShotTargets(profile()));
  const hasCurve = () =>
    steps().some(
      (s) =>
        (s.pump === 'pressure' && s.pressure !== undefined) ||
        (s.pump === 'flow' && s.flow !== undefined) ||
        s.temperature !== undefined,
    );
  const listMode = () => prefs.profileStepList();

  const title = (): string =>
    (profile()?.title ?? '').trim() || '(untitled)';
  const author = (): string => (profile()?.author ?? '').trim();
  const notes = (): string => (profile()?.notes ?? '').trim();
  const bevType = (): string =>
    (profile()?.beverage_type ?? '').trim();
  const targetWeight = () => fmtGrams(profile()?.target_weight);
  const targetVolume = () => fmtMl(profile()?.target_volume);
  const tankTemp = () => fmtTemp(profile()?.tank_temperature);
  // Step index from which volume counting starts (excludes pre-infusion
  // from the volume stop). Counting is inclusive of this step (gateway uses
  // `frame >= count_start`), so the label says "from step N", not "after".
  // Only interesting when non-zero — 0 = count from the start, the default
  // on nearly every profile.
  const volCountStart = (): number | null => {
    const n = profile()?.target_volume_count_start;
    return typeof n === 'number' && n > 0 ? n : null;
  };

  return (
    <div class="profile-preview" data-testid="profile-preview">
      <Show
        when={record()}
        fallback={
          <p
            class="profile-preview__placeholder"
            data-testid="profile-preview-empty"
          >
            Select a profile to preview.
          </p>
        }
      >
        <header class="profile-preview__header">
          <div class="profile-preview__title-row">
            <h3 class="profile-preview__title">{title()}</h3>
            <Show when={record()!.isDefault}>
              <span
                class="profile-row__badge profile-row__badge--default"
                data-testid="profile-preview-default-badge"
              >
                default
              </span>
            </Show>
          </div>
          <Show when={author()}>
            <p class="profile-preview__author">by {author()}</p>
          </Show>
          <Show when={p.use !== undefined}>
            <p class="profile-preview__use" data-testid="profile-preview-use">
              <Show when={p.use?.n} fallback="Never brewed">
                <b>{usesText(p.use!.n)}</b> · last brewed{' '}
                <b>{agoText(p.use!.last, p.now ?? Date.now())}</b>
              </Show>
            </p>
          </Show>
        </header>

        <Show
          when={hasCurve()}
          fallback={
            <div
              class="profile-preview__no-curve"
              data-testid="profile-preview-no-curve"
            >
              No step data — this profile has no parseable pressure,
              flow, or temperature timeline.
            </div>
          }
        >
          <div class="profile-preview__chart-wrap">
            <ProfileRulesChart
              steps={steps()}
              options={prefs.profileChart()}
              rules={prefs.profileChartRules()}
              onRulesChange={prefs.setProfileChartRules}
              testId="profile-preview-chart"
            />
            <div class="profile-preview__chart-legend" aria-hidden="true">
              <span class="profile-preview__chart-swatch profile-preview__chart-swatch--pressure" />
              <span>pressure (bar)</span>
              <span class="profile-preview__chart-swatch profile-preview__chart-swatch--flow" />
              <span>flow (mL/s)</span>
              <span class="profile-preview__chart-swatch profile-preview__chart-swatch--temperature" />
              <span>temp (°C)</span>
            </div>
          </div>
        </Show>

        <div class="profile-preview__chips" data-testid="profile-preview-chips">
          {/* Beverage type leads as a category tag, styled distinctly from
              the measurement chips. Always shown (incl. "espresso") so the
              profile's kind is never ambiguous. */}
          <Show when={bevType()}>
            <span class="profile-row__chip profile-row__chip--beverage">
              {bevType()}
            </span>
          </Show>
          {/* Show weight and volume independently. Volume is the no-scale
              stop fallback, so it must stay visible even when a weight
              target is also set — hiding it masked which target actually
              governs a scaleless shot. */}
          <Show when={targetWeight()}>
            <span class="profile-row__chip">Weight {targetWeight()}</span>
          </Show>
          <Show when={targetVolume()}>
            <span class="profile-row__chip">Volume {targetVolume()}</span>
          </Show>
          <Show when={tankTemp()}>
            <span class="profile-row__chip">Tank preheat {tankTemp()}</span>
          </Show>
          <Show when={volCountStart() !== null}>
            <span class="profile-row__chip">
              Vol from step {volCountStart()}
            </span>
          </Show>
          <Show when={stepsNeedScale(steps())}>
            <span
              class="profile-row__chip profile-row__chip--scale"
              data-testid="profile-preview-needs-scale"
            >
              Needs a scale
            </span>
          </Show>
          <span class="profile-row__chip">
            {SOURCE_LABEL[profileSource(record()!)]}
            {profileCollection(record()!) ? ` · ${profileCollection(record()!)}` : ''}
          </span>
        </div>

        <Show when={notes()}>
          <p
            class="profile-preview__notes"
            data-testid="profile-preview-notes"
          >
            {notes()}
          </p>
        </Show>

        <Show when={steps().length > 0}>
          <section class="profile-preview__steps">
            <h4 class="profile-preview__steps-title">Steps</h4>
            <ol class="profile-preview__step-list" data-testid="profile-preview-steps">
              <For each={steps()}>
                {(s, i) => (
                  <li class="profile-preview__step" data-kind={s.pump ?? undefined}>
                    <span class="profile-preview__step-num">{i() + 1}</span>
                    <div class="profile-preview__step-main">
                      <div>
                        <span class="profile-preview__step-name">
                          {s.name || '(unnamed)'}
                        </span>
                        <Show when={listMode() !== 'name' && stepAction(s, listMode() === 'full')}>
                          {(action) => (
                            <span class="profile-preview__step-action">
                              {' · '}
                              {action()}
                            </span>
                          )}
                        </Show>
                      </div>
                      <Show when={listMode() !== 'name'}>
                        <StepUntil step={s} />
                      </Show>
                    </div>
                    <Show when={listMode() === 'name'}>
                      <span
                        class="profile-preview__step-time"
                        data-early={canEndEarly(s) || undefined}
                      >
                        {canEndEarly(s) ? 'max ' : ''}
                        {fmtNum(s.seconds)} s
                      </span>
                    </Show>
                  </li>
                )}
              </For>
              <Show when={targets().weight > 0 || targets().volume > 0}>
                <li
                  class="profile-preview__step profile-preview__step--shot"
                  data-testid="profile-preview-shot-stops"
                >
                  <div class="profile-preview__step-head">
                    <span>Shot stops at</span>
                    <span>
                      <Show when={targets().weight > 0}>
                        {fmtNum(targets().weight)} g in cup
                        <span class="profile-preview__scale-tag">scale</span>
                      </Show>
                      <Show when={targets().weight > 0 && targets().volume > 0}>
                        {' or '}
                      </Show>
                      <Show when={targets().volume > 0}>
                        {fmtNum(targets().volume)} mL poured
                        <span class="profile-preview__scale-tag">no scale</span>
                      </Show>
                    </span>
                  </div>
                </li>
              </Show>
            </ol>
          </section>
        </Show>
      </Show>
    </div>
  );
};

