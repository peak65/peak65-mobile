// The test runner's first test: the note unpacking every program view reads
// (lib/exerciseNotes.ts). Run: npm test
//
// Tests are plain TypeScript run by Node's built-in runner; sucrase strips the types
// on require, so nothing here touches Metro, Expo or a native build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseExerciseNotes } from './exerciseNotes';

test('a note the coach editor packed splits into pace, load and cue', () => {
  assert.deepEqual(parseExerciseNotes('Pace: 6:30/mi | Load: RPE 8 | Slow eccentric'), {
    pace: '6:30/mi', load: 'RPE 8', cue: 'Slow eccentric',
  });
});

test('order does not matter, labels are case-insensitive, and cue parts are joined', () => {
  assert.deepEqual(parseExerciseNotes('Hinge only | load: 235lbs | feet still'), {
    pace: null, load: '235lbs', cue: 'Hinge only · feet still',
  });
});

test('a note with no labels is all cue; an empty or missing note is nothing', () => {
  assert.deepEqual(parseExerciseNotes('10 each leg'), { pace: null, load: null, cue: '10 each leg' });
  for (const empty of ['', null, undefined, ' | ']) {
    assert.deepEqual(parseExerciseNotes(empty), { pace: null, load: null, cue: null }, String(empty));
  }
});
