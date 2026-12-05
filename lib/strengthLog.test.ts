// Per-set strength logging (lib/strengthLog.ts, app/(main)/log-session.tsx).
// Run: npm test
//
// The fixtures are two REAL coach-written sessions from a live Pinnacle week (week 20,
// written in the coach editor): a 'total_body_strength' lift day with no exercise
// typed, and a threshold run. Prescriptions only — no athlete data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ProgramSession } from '../app/_layout';
import { isRestRow } from './exerciseNotes';
import {
  buildSetResults, badWeight, detectSessionType, groupCards, initialRows, prescriptionText,
  setRowField, setRowWeight, showSetCards, strengthCards, type SetRow,
} from './strengthLog';

const fixture = (name: string): ProgramSession =>
  JSON.parse(readFileSync(path.join(__dirname, '__fixtures__', name), 'utf8'));
const COACH_LIFT = fixture('coach-lower-body-strength.json');
const COACH_RUN = fixture('coach-threshold-run.json');
const SCREEN = readFileSync(path.join(__dirname, '..', 'app', '(main)', 'log-session.tsx'), 'utf8');

// ── THE test: the real coach-written lift day ──

test('a REAL coach-written total_body_strength session is detected as strength and produces set cards', () => {
  // The precondition that made this a bug: the session says strength, no exercise does.
  assert.equal(COACH_LIFT.session_type, 'total_body_strength');
  const typed = COACH_LIFT.blocks.flatMap(b => b.exercises).filter(e => e.type || (e as { weighted?: unknown }).weighted);
  assert.deepEqual(typed, [], 'no exercise carries type or weighted');

  assert.equal(detectSessionType(COACH_LIFT), 'strength');
  assert.equal(showSetCards(COACH_LIFT, true), true, 'a Pinnacle athlete sees the cards');

  const cards = strengthCards(COACH_LIFT);
  assert.deepEqual(cards.map(c => c.name), [
    'Z2 Bike', 'Box Step Downs', 'Barbell Split Squat', 'Rack Pulls', 'Single Leg Hip Thrust (Heavy DB)',
    'Cossack Squat', 'Reverse Sled Drag', 'Sandbag Walking Lunges', 'Standing Calf Raises',
    'Copenhagen Plank', 'Kneeling Landmine Rotation', 'Z2 Incline Walk',
  ], 'one card per exercise, warm-up and cool-down included — skipped by leaving the weight blank');

  const byName = Object.fromEntries(cards.map(c => [c.name, c]));
  // The prescription exactly as written, load unpacked from notes the brief's way.
  assert.equal(prescriptionText(byName['Barbell Split Squat']), '3 × 10 · RPE 9');
  assert.equal(prescriptionText(byName['Rack Pulls']), '4 × 8 · RPE 8');
  assert.equal(prescriptionText(byName['Reverse Sled Drag']), '2 × 20m · 335lbs');
  assert.equal(prescriptionText(byName['Z2 Bike']), '1 × 10 Minutes');
  // One row per prescribed set, reps pre-filled.
  assert.deepEqual(initialRows(byName['Rack Pulls']).map(r => r.reps), ['8', '8', '8', '8']);

  // Supersets stay grouped: three pairs in this session.
  const groups = groupCards(cards).filter(g => g.cards.length > 1).map(g => g.cards.map(c => c.name));
  assert.deepEqual(groups, [
    ['Single Leg Hip Thrust (Heavy DB)', 'Cossack Squat'],
    ['Reverse Sled Drag', 'Sandbag Walking Lunges'],
    ['Copenhagen Plank', 'Kneeling Landmine Rotation'],
  ]);
});

// ── Detection ──

test('an AI-generated session with typed exercises is still detected as strength', () => {
  const ai = {
    name: 'Strength A', session_type: undefined,
    blocks: [{ exercises: [
      { name: 'Back Squat', sets: 4, reps: '6', type: 'strength', load_note: '75% 1RM', notes: '' },
      { name: 'Bench Press', sets: 3, reps: '8', type: 'strength', notes: '' },
    ] }],
  } as unknown as ProgramSession;
  assert.equal(detectSessionType(ai), 'strength');
  assert.equal(prescriptionText(strengthCards(ai)[0]), '4 × 6 · 75% 1RM', 'load_note read like the brief');
});

// The detection exactly as it was before this feature (HEAD 00ab4d4), so "as it does
// today" is checked against the old code, not a restatement of the new.
function detectBefore(session: ProgramSession): string {
  const name = (session.name ?? '').toLowerCase();
  const desc = (session.description ?? '').toLowerCase();
  const exercises = (session.blocks ?? []).flatMap(b => b.exercises ?? []).filter(e => !isRestRow(e));
  const types = exercises.map(e => (e as any).type as string ?? '');
  const typed = types.filter(t => t !== '');
  const isZ2ByType = typed.includes('z2_cardio') && typed.every(t => t === 'z2_cardio');
  if (/time trial|time-trial/.test(name) || exercises.some(e => /time.trial/i.test(e.name))) return 'time_trial';
  if (/amrap/.test(name) || /amrap/.test(desc)) return 'amrap';
  if (isZ2ByType || /zone 2|z2/.test(name)) return 'z2';
  if (types.some(t => t === 'strength')) return 'strength';
  return 'cardio';
}
// The screen's HR-upload gate (log-session.tsx isStrengthSession; asserted verbatim below).
const skipsHrUpload = (s: ProgramSession) =>
  (s.session_type?.toLowerCase().includes('strength') ?? false) || detectSessionType(s) === 'strength';

test('an AI-generated Hyrox builder with weighted stations is NOT strength, keeps its HR upload, and logs as today', () => {
  // As generate-next-week writes it: stations carry weighted: true ("uses external load").
  const builder = {
    name: 'Hyrox Builder', session_type: 'hyrox_builder', description: 'Race-specific station work',
    blocks: [{ exercises: [
      { name: '1K Run', sets: 4, reps: '1', duration: '4:30', type: 'cardio', pace_zone: 'zone4', notes: '' },
      { name: 'Sled Push', sets: 4, reps: '25m', type: 'cardio', weighted: true, load_note: 'race weight', notes: '' },
      { name: 'Farmers Carry', sets: 4, reps: '50m', type: 'cardio', weighted: true, load_note: '2 x 24kg', notes: '' },
      { name: 'Wall Balls', sets: 4, reps: '20', type: 'bodyweight', weighted: true, load_note: '6kg', notes: '' },
    ] }],
  } as unknown as ProgramSession;
  assert.equal(detectSessionType(builder), 'cardio');
  assert.equal(skipsHrUpload(builder), false, 'the HR upload still follows the save');
  assert.equal(showSetCards(builder, true), false, 'no set cards, even for Pinnacle');
  // session_type_context is the detected type: the same value the old code stored.
  assert.equal(detectSessionType(builder), detectBefore(builder));
  // Untyped stations with weighted: true, as a coach-ish week could carry them: same.
  const untyped = { ...builder, blocks: [{ exercises: builder.blocks[0].exercises.map(({ type: _t, ...e }) => e) }] } as unknown as ProgramSession;
  assert.equal(detectSessionType(untyped), detectBefore(untyped));
  assert.equal(skipsHrUpload(untyped), false);
  // weighted alone is never strength.
  const weighted = { name: 'Accessories', blocks: [{ exercises: [{ name: 'DB Row', sets: 3, reps: '10', weighted: true }] }] } as unknown as ProgramSession;
  assert.equal(detectSessionType(weighted), 'cardio');
});

test('the new detection differs from the old ONLY where session_type says strength', () => {
  const sessions: ProgramSession[] = [COACH_LIFT, COACH_RUN, ...[
    { name: 'Zone 2', session_type: 'zone2', blocks: [] },
    { name: '8K Time Trial', session_type: 'threshold', blocks: [] },
    { name: 'Hyrox AMRAP', session_type: 'hyrox_builder', blocks: [] },
    { name: 'Strength A', blocks: [{ exercises: [{ name: 'Back Squat', sets: 4, reps: '6', type: 'strength' }] }] },
  ] as unknown as ProgramSession[]];
  for (const s of sessions) {
    const changed = detectSessionType(s) !== detectBefore(s);
    assert.equal(changed, changed && (s.session_type ?? '').includes('strength'), s.name);
  }
  assert.notEqual(detectSessionType(COACH_LIFT), detectBefore(COACH_LIFT), 'the bug this fixes: cardio before, strength now');
});

test('a cardio session shows no set cards — the real threshold run, for a Pinnacle athlete', () => {
  assert.equal(detectSessionType(COACH_RUN), 'cardio');
  assert.equal(showSetCards(COACH_RUN, true), false);
  for (const s of [
    { name: 'Zone 2', session_type: 'zone2', blocks: [] },
    { name: '8K Time Trial', session_type: 'threshold', blocks: [] },
    { name: 'Hyrox AMRAP', session_type: 'hyrox_builder', blocks: [] },
  ] as unknown as ProgramSession[]) assert.equal(showSetCards(s, true), false, s.name);
  // Precedence is as before: time trial, AMRAP and Zone 2 are recognised first.
  assert.equal(detectSessionType({ name: '5K Time Trial', session_type: 'total_body_strength', blocks: [] } as unknown as ProgramSession), 'time_trial');
});

test('not Pinnacle: no set cards, even on the real lift day', () => {
  assert.equal(showSetCards(COACH_LIFT, false), false);
});

// ── The rows ──

test('the previous set\'s weight copies down; a set the athlete typed keeps its own', () => {
  let rows = initialRows(strengthCards(COACH_LIFT).find(c => c.name === 'Rack Pulls')!);
  rows = setRowWeight(rows, 0, '225');
  assert.deepEqual(rows.map(r => r.weight), ['225', '225', '225', '225'], 'one entry fills the sets below');
  rows = setRowWeight(rows, 2, '245');
  assert.deepEqual(rows.map(r => r.weight), ['225', '225', '245', '245']);
  rows = setRowWeight(rows, 0, '235');
  assert.deepEqual(rows.map(r => r.weight), ['235', '235', '245', '245'], 'a typed row is never overwritten');
  rows = setRowField(rows, 3, 'reps', '6');
  assert.deepEqual(rows.map(r => r.reps), ['8', '8', '8', '6']);
});

// ── What gets written ──

test('rows without a weight are not written; set_results is { exercise, set, weight, reps, rpe }', () => {
  const cards = strengthCards(COACH_LIFT);
  const key = (n: string) => cards.find(c => c.name === n)!.key;
  const rows: Record<string, SetRow[]> = {};
  // Warm-up bike and every other card untouched: not written.
  let rp = setRowWeight(initialRows(cards.find(c => c.name === 'Rack Pulls')!), 0, '225');
  rp = setRowField(rp, 0, 'rpe', '7.5');
  rp = setRowWeight(rp, 3, ''); // the athlete cleared the last set: skipped
  rows[key('Rack Pulls')] = rp;
  rows[key('Reverse Sled Drag')] = setRowWeight(initialRows(cards.find(c => c.name === 'Reverse Sled Drag')!), 0, '335');

  const results = buildSetResults(cards, rows);
  assert.deepEqual(results, [
    { exercise: 'Rack Pulls', set: 1, weight: 225, reps: 8, rpe: 7.5 },
    { exercise: 'Rack Pulls', set: 2, weight: 225, reps: 8, rpe: null },
    { exercise: 'Rack Pulls', set: 3, weight: 225, reps: 8, rpe: null },
    { exercise: 'Reverse Sled Drag', set: 1, weight: 335, reps: '20m', rpe: null },
    { exercise: 'Reverse Sled Drag', set: 2, weight: 335, reps: '20m', rpe: null },
  ]);
  for (const r of results) assert.deepEqual(Object.keys(r), ['exercise', 'set', 'weight', 'reps', 'rpe']);
  assert.deepEqual(buildSetResults(cards, {}), [], 'nothing entered, nothing written');

  // A weight that isn't a number is caught before saving, never silently dropped.
  rows[key('Rack Pulls')] = setRowWeight(rp, 1, '22.5.1');
  assert.deepEqual(badWeight(cards, rows), { exercise: 'Rack Pulls', set: 2 });
  assert.equal(badWeight(cards, { [key('Rack Pulls')]: setRowWeight(rp, 0, '102,5') }), null, 'a decimal comma is fine');
});

// ── The screen ──

// The insert as it was before this feature (HEAD 00ab4d4), line for line.
const PAYLOAD_BEFORE = `        user_id:              userId,
        program_id:           programId,
        day:                  dayName,
        day_name:             dayName,
        session_type:         session.session_type ?? null,
        session_name:         session.name,
        session_time:         session.time ?? null,
        session_type_context: sessionType,
        log_field:            sessionType === 'time_trial' ? 'time' : sessionType === 'amrap' ? 'rounds' : 'completed',
        log_value:            sessionType === 'time_trial' ? trialValue : sessionType === 'amrap' ? String(rounds) : 'true',
        rpe_logged:           rpe ? String(rpe) : null,
        notes:                notes || null,
        was_modified:         wasModified,
        modification_note:    wasModified ? (modificationText.trim() || null) : null,
        pace_results:         paceResults.length > 0 ? paceResults : null,
        hit_target:           hitTargetRollup,
        actual_pace:          actualRollup,
        miss_note:            missNoteRollup,
        prescribed_pace:      prescribedRollup,
        week_number:          weekNumber,
        completed:            true,
        completed_at:         new Date().toISOString(),
        session_date:         new Date().toISOString().split('T')[0],`;

test('everything written today is still written, unchanged; set_results is the only addition', () => {
  const start = SCREEN.indexOf('const payload = {');
  const body = SCREEN.slice(SCREEN.indexOf('\n', start) + 1, SCREEN.indexOf('\n      };', start));
  assert.equal(body, `${PAYLOAD_BEFORE}\n        ...(setResults.length > 0 ? { set_results: setResults } : {}),`);
  // Off the cards, the key is never sent: a non-strength or non-Pinnacle insert is
  // exactly the one before.
  assert.match(SCREEN, /const setResults = setCardsOn \? buildSetResults\(setCards, setRows\) : \[\];/);
});

test('the set cards render only when setCardsOn, and the HR-upload split is untouched', () => {
  assert.match(SCREEN, /const setCardsOn = showSetCards\(session, tier === 'elite'\);/);
  assert.match(SCREEN, /\{setCardsOn && !saved && setGroups\.length > 0 && \(/);
  // Strength still skips the HR upload, on the same test as before.
  assert.match(SCREEN, /const isStrengthSession =\n\s+\(session\.session_type\?\.toLowerCase\(\)\.includes\('strength'\) \?\? false\) \|\|\n\s+sessionType === 'strength';/);
  assert.match(SCREEN, /\{saved && isStrengthSession && \(/);
  assert.match(SCREEN, /\{saved && !isStrengthSession && \(/);
  // Numeric keypads on every set input.
  assert.equal((SCREEN.match(/keyboardType="decimal-pad"/g) ?? []).length, 2, 'weight and RPE');
  assert.equal((SCREEN.match(/keyboardType="number-pad"/g) ?? []).length, 1, 'reps');
});

test('quick-complete (program.tsx) is untouched by this feature', () => {
  const program = readFileSync(path.join(__dirname, '..', 'app', '(main)', 'program.tsx'), 'utf8');
  assert.doesNotMatch(program, /strengthLog|set_results/);
});
