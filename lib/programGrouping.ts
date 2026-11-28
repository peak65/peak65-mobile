// Shared exercise-grouping logic for rendering a session's blocks.
// Reconstructs circuit / superset / emom / amrap / fortime / part-* groups from the per-exercise
// *_id fields. Single source of truth used by both the athlete Program view
// (app/(main)/program.tsx) and the coach athlete view (app/(main)/coach-athlete.tsx).

import type { ExerciseItem } from '../app/_layout';
// The "a string that trims to something" guard, shared with a day's title and note.
import { dayText } from './dayText';

export type ExGroup =
  | { kind: 'single'; ex: ExerciseItem; origIdx: number }
  | { kind: 'superset'; members: { ex: ExerciseItem; origIdx: number }[] }
  | { kind: 'circuit'; members: { ex: ExerciseItem; origIdx: number }[]; rounds: number }
  | { kind: 'block'; blockName: string; members: { ex: ExerciseItem; origIdx: number }[] }
  | { kind: 'part-circuit'; blockName: string; members: { ex: ExerciseItem; origIdx: number }[]; rounds: number }
  | { kind: 'part-superset'; blockName: string; members: { ex: ExerciseItem; origIdx: number }[] }
  | { kind: 'emom'; members: { ex: ExerciseItem; origIdx: number }[]; label: string | null; rounds: number | null; totalMinutes: number | null }
  | { kind: 'part-emom'; blockName: string; members: { ex: ExerciseItem; origIdx: number }[]; label: string | null; rounds: number | null; totalMinutes: number | null }
  | { kind: 'amrap'; members: { ex: ExerciseItem; origIdx: number }[]; label: string | null; timeCap: number | null }
  | { kind: 'part-amrap'; blockName: string; members: { ex: ExerciseItem; origIdx: number }[]; label: string | null; timeCap: number | null }
  | { kind: 'fortime'; members: { ex: ExerciseItem; origIdx: number }[] }
  | { kind: 'part-fortime'; blockName: string; members: { ex: ExerciseItem; origIdx: number }[] };

// "FOR TIME — 40-30-20-10 · 4 ROUNDS · 25 MIN CAP". Ported from the web's
// forTimeHeading (src/lib/printableProgram.ts) so every place a For Time is
// shown names it the same way. The cap is optional and only shown when set.
export function forTimeHeading(first: {
  for_time_label?: string | null;
  for_time_rounds?: number | null;
  for_time_cap?: number | null;
}): string {
  const text = (v: string | null | undefined): string | null => {
    if (v == null) return null;
    const s = String(v).trim();
    return s.length ? s : null;
  };
  const num = (v: number | null | undefined): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  const parts: string[] = [];
  const label = text(first.for_time_label);
  const rounds = num(first.for_time_rounds);
  const cap = num(first.for_time_cap);
  if (label) parts.push(label.toUpperCase());
  if (rounds != null && rounds > 0) parts.push(`${rounds} ROUND${rounds === 1 ? '' : 'S'}`);
  if (cap != null && cap > 0) parts.push(`${cap} MIN CAP`);
  return parts.length ? `FOR TIME — ${parts.join(' · ')}` : 'FOR TIME';
}

// A count worth printing: a finite number above zero, as forTimeHeading takes it.
const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 'S'}`;

// "EMOM — TECHNIQUE · 10 MIN · 10 ROUNDS". Follows the web's emomHeading
// (src/lib/printableProgram.ts) with one deliberate difference: the minutes are shown
// whether or not there is a label. The web shows them only when unlabelled, which
// hides how long a labelled EMOM runs. It always names itself EMOM, and leaves out
// any part that is missing. The portal stamps emom_label: '' on a new EMOM, so the
// label counts only when it is a string that trims to something (lib/dayText.ts).
export function emomHeading(first: {
  emom_label?: unknown;
  emom_total_minutes?: unknown;
  emom_rounds?: unknown;
}): string {
  const parts: string[] = [];
  const label = dayText(first.emom_label);
  const minutes = positive(first.emom_total_minutes);
  const rounds = positive(first.emom_rounds);
  if (label) parts.push(label.toUpperCase());
  if (minutes != null) parts.push(`${minutes} MIN`);
  if (rounds != null) parts.push(plural(rounds, 'ROUND'));
  return parts.length ? `EMOM — ${parts.join(' · ')}` : 'EMOM';
}

// "AMRAP — FINISHER · 20 MIN CAP", as the web's amrapHeading. The cap is the limit,
// so it reads "MIN CAP" - "20 MIN" alone reads as a duration. Same label guard as EMOM.
export function amrapHeading(first: {
  amrap_label?: unknown;
  amrap_time_cap?: unknown;
}): string {
  const parts: string[] = [];
  const label = dayText(first.amrap_label);
  const cap = positive(first.amrap_time_cap);
  if (label) parts.push(label.toUpperCase());
  if (cap != null) parts.push(`${cap} MIN CAP`);
  return parts.length ? `AMRAP — ${parts.join(' · ')}` : 'AMRAP';
}

export function groupBySuperset(exercises: ExerciseItem[]): ExGroup[] {
  const groups: ExGroup[] = [];
  let i = 0;
  while (i < exercises.length) {
    const ex = exercises[i];
    if (ex.block_id) {
      const bId = ex.block_id;
      const blockName = ex.block_name ?? '';
      const members: { ex: ExerciseItem; origIdx: number }[] = [];
      while (i < exercises.length && exercises[i].block_id === bId) {
        members.push({ ex: exercises[i], origIdx: i });
        i++;
      }
      const firstEmomId = members[0].ex.emom_id;
      const firstAmrapId = members[0].ex.amrap_id;
      const firstForTimeId = members[0].ex.for_time_id;
      const firstCircuitId = members[0].ex.circuit_id;
      if (firstEmomId && members.every((m) => m.ex.emom_id === firstEmomId)) {
        groups.push({ kind: 'part-emom', blockName, members,
          label: members[0].ex.emom_label ?? null,
          rounds: members[0].ex.emom_rounds ?? null,
          totalMinutes: members[0].ex.emom_total_minutes ?? null });
      } else if (firstAmrapId && members.every((m) => m.ex.amrap_id === firstAmrapId)) {
        groups.push({ kind: 'part-amrap', blockName, members,
          label: members[0].ex.amrap_label ?? null,
          timeCap: members[0].ex.amrap_time_cap ?? null });
      } else if (firstForTimeId && members.every((m) => m.ex.for_time_id === firstForTimeId)) {
        groups.push({ kind: 'part-fortime', blockName, members });
      } else if (firstCircuitId && members.every((m) => m.ex.circuit_id === firstCircuitId)) {
        groups.push({ kind: 'part-circuit', blockName, members, rounds: members[0].ex.circuit_rounds ?? 4 });
      } else {
        const firstSupersetId = members[0].ex.superset_id;
        if (firstSupersetId && members.every((m) => m.ex.superset_id === firstSupersetId)) {
          groups.push({ kind: 'part-superset', blockName, members });
        } else {
          groups.push({ kind: 'block', blockName, members });
        }
      }
    } else if (ex.emom_id) {
      const eId = ex.emom_id;
      const members: { ex: ExerciseItem; origIdx: number }[] = [];
      while (i < exercises.length && exercises[i].emom_id === eId) {
        members.push({ ex: exercises[i], origIdx: i });
        i++;
      }
      if (members.length === 1) {
        groups.push({ kind: 'single', ex: members[0].ex, origIdx: members[0].origIdx });
      } else {
        groups.push({
          kind: 'emom',
          members,
          label: members[0].ex.emom_label ?? null,
          rounds: members[0].ex.emom_rounds ?? null,
          totalMinutes: members[0].ex.emom_total_minutes ?? null,
        });
      }
    } else if (ex.amrap_id) {
      const aId = ex.amrap_id;
      const members: { ex: ExerciseItem; origIdx: number }[] = [];
      while (i < exercises.length && exercises[i].amrap_id === aId) {
        members.push({ ex: exercises[i], origIdx: i });
        i++;
      }
      if (members.length === 1) {
        groups.push({ kind: 'single', ex: members[0].ex, origIdx: members[0].origIdx });
      } else {
        groups.push({
          kind: 'amrap',
          members,
          label: members[0].ex.amrap_label ?? null,
          timeCap: members[0].ex.amrap_time_cap ?? null,
        });
      }
    } else if (ex.for_time_id) {
      const fId = ex.for_time_id;
      const members: { ex: ExerciseItem; origIdx: number }[] = [];
      while (i < exercises.length && exercises[i].for_time_id === fId) {
        members.push({ ex: exercises[i], origIdx: i });
        i++;
      }
      if (members.length === 1) {
        groups.push({ kind: 'single', ex: members[0].ex, origIdx: members[0].origIdx });
      } else {
        groups.push({ kind: 'fortime', members });
      }
    } else if (ex.circuit_id) {
      const cId = ex.circuit_id;
      const members: { ex: ExerciseItem; origIdx: number }[] = [];
      while (i < exercises.length && exercises[i].circuit_id === cId) {
        members.push({ ex: exercises[i], origIdx: i });
        i++;
      }
      if (members.length === 1) {
        groups.push({ kind: 'single', ex: members[0].ex, origIdx: members[0].origIdx });
      } else {
        groups.push({
          kind: 'circuit',
          members,
          rounds: members[0].ex.circuit_rounds ?? 4,
        });
      }
    } else if (ex.superset_id) {
      const ssId = ex.superset_id;
      const members: { ex: ExerciseItem; origIdx: number }[] = [];
      while (i < exercises.length && exercises[i].superset_id === ssId) {
        members.push({ ex: exercises[i], origIdx: i });
        i++;
      }
      if (members.length === 1) {
        groups.push({ kind: 'single', ex: members[0].ex, origIdx: members[0].origIdx });
      } else {
        groups.push({ kind: 'superset', members });
      }
    } else {
      groups.push({ kind: 'single', ex, origIdx: i });
      i++;
    }
  }
  return groups;
}
