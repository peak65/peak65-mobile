// Per-set strength logging on the LogSession screen (app/(main)/log-session.tsx).
//
// Pure: what kind of session this is, the set cards to show for a strength
// session, the copy-down rule, and the set_results value written on the same
// session_logs insert as everything else (the way pace_results is).
//
// Pinnacle only, gated on ProgramStatusContext.tier === 'elite' (not isElite,
// which is false for anyone who coaches) — a feature gate, not a security boundary.

import type { ExerciseItem, ProgramSession } from '../app/_layout';
import { isRestRow, parseExerciseNotes } from './exerciseNotes';

export type SessionKind = 'time_trial' | 'amrap' | 'strength' | 'z2' | 'cardio';

function exercisesOf(session: ProgramSession): ExerciseItem[] {
  return (session.blocks ?? []).flatMap(b => b.exercises ?? []).filter(e => !isRestRow(e));
}

/**
 * Strength when EITHER: the session's own session_type contains 'strength' (coach
 * weeks carry this and nothing else — Kayla's lift days are 'total_body_strength'
 * with no typed exercises), or an exercise is typed 'strength' (AI weeks). Time
 * trial, AMRAP and Zone 2 are still recognised first, in the same order as before.
 *
 * NOT `weighted`: the generator sets weighted: true on any externally loaded
 * exercise, Hyrox stations included (sled push, farmers carry, wall balls), so it
 * would turn a Hyrox builder into "strength" — and strength skips the HR upload,
 * for every tier.
 */
export function isStrengthByProgram(session: ProgramSession): boolean {
  if ((session.session_type ?? '').toLowerCase().includes('strength')) return true;
  return exercisesOf(session).some(e => e.type === 'strength');
}

export function detectSessionType(session: ProgramSession): SessionKind {
  const name = (session.name ?? '').toLowerCase();
  const desc = (session.description ?? '').toLowerCase();
  // A rest row is never evidence of what kind of session this is.
  const exercises = exercisesOf(session);
  const types = exercises.map(e => (e as any).type as string ?? '');

  // Zone 2 when at least one exercise is z2_cardio and every TYPED exercise is.
  // Untyped exercises are ignored rather than counted against it; the "at least
  // one" condition keeps a session with no types at all from reading as z2.
  const typed = types.filter(t => t !== '');
  const isZ2ByType = typed.includes('z2_cardio') && typed.every(t => t === 'z2_cardio');

  if (/time trial|time-trial/.test(name) || exercises.some(e => /time.trial/i.test(e.name))) return 'time_trial';
  if (/amrap/.test(name) || /amrap/.test(desc)) return 'amrap';
  if (isZ2ByType || /zone 2|z2/.test(name)) return 'z2';
  if (isStrengthByProgram(session)) return 'strength';
  return 'cardio';
}

/** Set cards show only for an account on tier 'elite' (coach or not) on a strength session. */
export function showSetCards(session: ProgramSession, eliteTier: boolean): boolean {
  return eliteTier && detectSessionType(session) === 'strength';
}

// ── The cards ──

export type SetCard = {
  key: string;               // stable per exercise within the session
  name: string;
  sets: number;              // prescribed sets → number of rows
  reps: string;              // prescribed reps, as written ("10", "8-10", "20m")
  load: string | null;       // the load text, unpacked the way the coach brief does it
  supersetId: string | null;
};

export type SetGroup = { supersetId: string | null; cards: SetCard[] };

/**
 * The load as the coach brief reads it (web src/lib/briefExercises.ts:59 and
 * src/lib/briefText.ts:54-59): load, else load_note, else weight, else a "Load:"
 * the editor packed into notes.
 */
export function prescribedLoad(ex: ExerciseItem): string | null {
  const e = ex as ExerciseItem & { load?: unknown; load_note?: unknown; weight?: unknown };
  const direct = e.load || e.load_note || e.weight;
  if (direct) return String(direct);
  return parseExerciseNotes(ex.notes ?? ex.note).load;
}

/**
 * One card per exercise, in prescription order, rest rows left out. Nothing guesses
 * which exercises are cardio: a warm-up bike gets a card too, and is skipped by
 * leaving its weight blank.
 */
export function strengthCards(session: ProgramSession): SetCard[] {
  const cards: SetCard[] = [];
  (session.blocks ?? []).forEach((block, bi) => {
    (block.exercises ?? []).forEach((ex, ei) => {
      if (isRestRow(ex) || !ex.name) return;
      const sets = Number.isInteger(ex.sets) && (ex.sets as number) > 0 ? (ex.sets as number) : 1;
      cards.push({
        key: `${bi}-${ei}`,
        name: ex.name,
        sets,
        reps: (ex.reps ?? '').trim(),
        load: prescribedLoad(ex),
        supersetId: ex.superset_id ?? null,
      });
    });
  });
  return cards;
}

/** Consecutive cards sharing a superset_id form one group; every other card is its own. */
export function groupCards(cards: SetCard[]): SetGroup[] {
  const groups: SetGroup[] = [];
  for (const card of cards) {
    const last = groups[groups.length - 1];
    if (card.supersetId && last && last.supersetId === card.supersetId) last.cards.push(card);
    else groups.push({ supersetId: card.supersetId, cards: [card] });
  }
  return groups;
}

/** The prescription line, exactly as written: "3 × 10 · RPE 9". */
export function prescriptionText(card: SetCard): string {
  const scheme = card.reps ? `${card.sets} × ${card.reps}` : `${card.sets} set${card.sets === 1 ? '' : 's'}`;
  return card.load ? `${scheme} · ${card.load}` : scheme;
}

// ── The rows ──

export type SetRow = {
  weight: string;
  reps: string;
  rpe: string;
  // The athlete typed this row's weight themselves. Rows they haven't touched take
  // the weight copied down from the row above.
  weightTyped: boolean;
};

/** One row per prescribed set, reps pre-filled from the prescription, weight blank. */
export function initialRows(card: SetCard): SetRow[] {
  return Array.from({ length: card.sets }, () => ({ weight: '', reps: card.reps, rpe: '', weightTyped: false }));
}

/**
 * The athlete types a weight on row i. It is copied down into the rows below,
 * stopping at the first row whose weight they typed themselves — that row, and
 * everything copied down from it, keeps its own weight. "As prescribed" is one entry.
 */
export function setRowWeight(rows: SetRow[], i: number, weight: string): SetRow[] {
  const out = rows.slice();
  out[i] = { ...rows[i], weight, weightTyped: weight.trim() !== '' };
  for (let j = i + 1; j < rows.length && !rows[j].weightTyped; j++) out[j] = { ...rows[j], weight };
  return out;
}

export function setRowField(rows: SetRow[], i: number, field: 'reps' | 'rpe', value: string): SetRow[] {
  return rows.map((r, j) => (j === i ? { ...r, [field]: value } : r));
}

// ── What gets written ──

export type SetResult = {
  exercise: string;
  set: number;               // 1-based, as prescribed
  weight: number;
  reps: number | string | null; // a whole number when it is one, else as entered ("20m")
  rpe: number | null;
};

const num = (s: string): number | null => {
  const t = s.trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

/** A row with a weight that isn't a number — the save asks the athlete to fix it. */
export function badWeight(cards: SetCard[], rows: Record<string, SetRow[]>): { exercise: string; set: number } | null {
  for (const card of cards) {
    const rs = rows[card.key] ?? [];
    for (let i = 0; i < rs.length; i++) {
      if (rs[i].weight.trim() !== '' && num(rs[i].weight) === null) return { exercise: card.name, set: i + 1 };
    }
  }
  return null;
}

/** set_results: only rows with a weight. Empty when nothing was entered. */
export function buildSetResults(cards: SetCard[], rows: Record<string, SetRow[]>): SetResult[] {
  const out: SetResult[] = [];
  for (const card of cards) {
    (rows[card.key] ?? []).forEach((r, i) => {
      const weight = num(r.weight);
      if (weight === null) return;
      const repsText = r.reps.trim();
      const repsNum = /^\d+$/.test(repsText) ? Number(repsText) : null;
      out.push({
        exercise: card.name,
        set: i + 1,
        weight,
        reps: repsText === '' ? null : repsNum ?? repsText,
        rpe: num(r.rpe),
      });
    });
  }
  return out;
}
