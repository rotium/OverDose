/**
 * The profile picker's row thumbnail: each step's pressure or flow target as a
 * short line, pressure green and flow blue, on a 0–12 scale. Steps get the
 * picker chart's compressed widths (max time ^ 0.65), so a long soak doesn't
 * crowd out the rest. Smooth steps ramp from the previous value of the same
 * kind; a switch of pump starts the new line flat.
 */
import { COL_POWER, type RuleStep } from './rulesChart';

export interface ThumbPaths {
  pressure: string;
  flow: string;
}

const MAX = 12;

export const thumbPaths = (
  steps: readonly RuleStep[],
  width: number,
  height: number,
  pad = 3,
): ThumbPaths => {
  const out: ThumbPaths = { pressure: '', flow: '' };
  const used = steps.filter((s) => s.seconds > 0);
  if (!used.length) return out;
  const w = used.map((s) => Math.pow(Math.max(s.seconds, 0.5), COL_POWER));
  const total = w.reduce((a, b) => a + b, 0);
  const x = (u: number) => pad + (u / total) * (width - 2 * pad);
  const y = (v: number) => height - pad - (Math.min(Math.max(v, 0), MAX) / MAX) * (height - 2 * pad);
  const f = (n: number) => n.toFixed(1);
  let at = 0;
  let prev: { kind: 'pressure' | 'flow'; v: number } | null = null;
  used.forEach((s, i) => {
    const kind = s.pump === 'flow' ? 'flow' : 'pressure';
    const v = (kind === 'flow' ? s.flow : s.pressure) ?? 0;
    const from = s.transition === 'smooth' && prev?.kind === kind ? prev.v : v;
    out[kind] += `M${f(x(at))},${f(y(from))}L${f(x(at + w[i]!))},${f(y(v))}`;
    prev = { kind, v };
    at += w[i]!;
  });
  return out;
};
