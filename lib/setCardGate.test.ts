// Who sees the strength set cards: an account on tier 'elite', coach or not.
// Run: npm test
//
// The set cards used to be gated on ProgramStatusContext.isElite. resolveRoute
// (app/_layout.tsx) returns for a coach before the Pinnacle branch, so isElite is
// false for anyone who coaches, and a coach who also trains on tier 'elite' never
// saw the cards on their own lift days. The cards now read the profile's tier,
// resolved for every account; isElite is untouched.
//
// _layout.tsx can't be imported under Node (React Native, Expo, navigation), so
// these tests cut the real "App state resolution" section out of the file, compile
// it with sucrase and run it against a fake Supabase. It is the code that ships,
// not a copy of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { transform } from 'sucrase';
import type { ProgramSession } from '../app/_layout';
import { LEGAL_VERSION } from './legal';
import { cacheUsable } from './cachePolicy';
import { showSetCards } from './strengthLog';

const ROOT = path.join(__dirname, '..');
const LAYOUT = readFileSync(path.join(ROOT, 'app', '_layout.tsx'), 'utf8');
const SCREEN = readFileSync(path.join(ROOT, 'app', '(main)', 'log-session.tsx'), 'utf8');
const fixture = (name: string): ProgramSession =>
  JSON.parse(readFileSync(path.join(__dirname, '__fixtures__', name), 'utf8'));
const COACH_LIFT = fixture('coach-lower-body-strength.json');
const COACH_RUN = fixture('coach-threshold-run.json');

// ── Loading the real resolver ──

type Profile = {
  first_name: string | null; last_name: string | null; role: string | null; tier: string | null;
  program_status: string | null; onboarding_complete: boolean | null; legal_accepted_version: string | null;
};
type Result = {
  state: string; isCoach: boolean; isElite?: boolean; awaitingProgram?: boolean;
  tier?: string | null; next?: string; fullName?: string | null;
};
type Account = { profile: Partial<Profile>; inCoachesTable?: boolean; hasProgram?: boolean };

function loadResolver(source: string) {
  const start = source.indexOf('// ─── App state resolution');
  const end = source.indexOf('// ─── Offline UI');
  assert.ok(start > 0 && end > start, 'the resolution section is where it was');
  const ts = source.slice(start, end).replace(/^export /gm, '');
  const js = transform(ts, { transforms: ['typescript'] }).code;

  let account: Account = { profile: {} };
  const store = new Map<string, string>();
  const rows: Record<string, () => unknown> = {
    profiles: () => ({ first_name: null, last_name: null, role: null, tier: null, program_status: null,
      onboarding_complete: null, legal_accepted_version: LEGAL_VERSION, ...account.profile }),
    coaches: () => (account.inCoachesTable ? { id: 'uid' } : null),
    programs: () => (account.hasProgram === false ? null : { id: 'p1' }),
  };
  const supabase = {
    auth: { signOut: async () => ({}) },
    from(table: string) {
      const q = {
        select: () => q, eq: () => q, not: () => q, limit: () => q,
        maybeSingle: async () => ({ data: rows[table](), error: null, status: 200 }),
      };
      return q;
    },
  };
  const deps = {
    supabase,
    excludeArchived: (q: unknown) => q,
    LEGAL_VERSION,
    cacheUsable,
    SUPABASE_AUTH_STORAGE_KEY: 'sb-auth',
    AsyncStorage: {
      getItem: async (k: string) => store.get(k) ?? null,
      setItem: async (k: string, v: string) => { store.set(k, v); },
    },
    console: { log() {}, warn() {}, error() {} },
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const make = new Function(...Object.keys(deps),
    `${js}\nreturn { resolveAppState, saveResolution, readResolution };`);
  const fns = make(...Object.values(deps)) as {
    resolveAppState: (s: unknown) => Promise<Result>;
    saveResolution: (uid: string, r: Result) => Promise<void>;
    readResolution: (uid: string | null) => Promise<Result | null>;
  };
  return {
    resolve: (a: Account) => { account = a; return fns.resolveAppState({ user: { id: 'uid' } }); },
    save: fns.saveResolution,
    read: fns.readResolution,
    store,
  };
}

const R = loadResolver(LAYOUT);

// The accounts that matter, as profiles carry them.
const COACH_ELITE: Account = { profile: { role: 'coach', tier: 'elite', first_name: 'K' }, inCoachesTable: true };
const STAFF_ELITE: Account = { profile: { role: 'admin', tier: 'elite', first_name: 'S', onboarding_complete: true }, inCoachesTable: true };
const PINNACLE: Account = { profile: { role: 'athlete', tier: 'elite', first_name: 'A', onboarding_complete: true } };
const FOUNDATION: Account = { profile: { role: 'athlete', tier: 'ai_coached', first_name: 'F' } };

// What log-session.tsx does with the context value, checked against its source below.
const cardsFor = (r: Result, session: ProgramSession) => showSetCards(session, r.tier === 'elite');

// ── The gate ──

test('the screen gates the cards on tier === \'elite\' from ProgramStatusContext, not isElite', () => {
  assert.match(SCREEN, /const \{ tier \} = useContext\(ProgramStatusContext\);\n\s+const setCardsOn = showSetCards\(session, tier === 'elite'\);/);
  assert.doesNotMatch(SCREEN, /\{[^}]*\bisElite\b[^}]*\} = useContext/, 'log-session.tsx no longer reads isElite');
});

test('a coach with tier \'elite\' sees set cards on a strength session', async () => {
  const r = await R.resolve(COACH_ELITE);
  assert.equal(r.isCoach, true);
  assert.equal(r.tier, 'elite');
  assert.equal(cardsFor(r, COACH_LIFT), true);
  assert.equal(cardsFor(r, COACH_RUN), false, 'still strength only');

  // A coach in the coaches table without role 'coach' (staff) resolves the same.
  const staff = await R.resolve(STAFF_ELITE);
  assert.equal(staff.tier, 'elite');
  assert.equal(cardsFor(staff, COACH_LIFT), true);
});

test('an athlete with tier \'elite\' and no coach role still sees them', async () => {
  const r = await R.resolve(PINNACLE);
  assert.equal(r.isCoach, false);
  assert.equal(r.tier, 'elite');
  assert.equal(cardsFor(r, COACH_LIFT), true);
  assert.equal(cardsFor(r, COACH_RUN), false);
  // Still true while their coach is building the program, and during setup.
  assert.equal(cardsFor(await R.resolve({ ...PINNACLE, hasProgram: false }), COACH_LIFT), true);
  assert.equal((await R.resolve({ profile: { ...PINNACLE.profile, onboarding_complete: false } })).tier, 'elite');
});

test('an account on any other tier does not', async () => {
  for (const tier of ['ai_coached', 'foundation', 'Elite', '', null]) {
    for (const a of [{ ...FOUNDATION, profile: { ...FOUNDATION.profile, tier } },
                     { ...COACH_ELITE, profile: { ...COACH_ELITE.profile, tier } }]) {
      const r = await R.resolve(a);
      assert.equal(r.tier, tier, 'the tier as stored');
      assert.equal(cardsFor(r, COACH_LIFT), false, `tier ${JSON.stringify(tier)}, coach ${a.profile.role === 'coach'}`);
    }
  }
});

test('the tier survives the legal gate and the offline cache', async () => {
  const pending = await R.resolve({ ...COACH_ELITE, profile: { ...COACH_ELITE.profile, legal_accepted_version: 'old' } });
  assert.equal(pending.state, 'legal');
  assert.equal(pending.tier, 'elite');

  const r = await R.resolve(COACH_ELITE);
  await R.save('uid', r);
  assert.equal((await R.read('uid'))?.tier, 'elite', 'a coach opening the app offline keeps the cards');

  // An entry saved before this change has no tier: read back as null, not undefined.
  const old = JSON.parse(R.store.get('resolution_cache')!);
  delete old.tier;
  R.store.set('resolution_cache', JSON.stringify(old));
  assert.equal((await R.read('uid'))?.tier, null);
});

test('the root shares tier through ProgramStatusContext beside isElite', () => {
  assert.match(LAYOUT, /setIsElite\(!!r\.isElite\);\n\s+setAwaitingProgram\(!!r\.awaitingProgram\);\n\s+setTier\(r\.tier \?\? null\);/);
  assert.match(LAYOUT, /<ProgramStatusContext\.Provider value=\{\{ isElite, awaitingProgram, tier \}\}>/);
});

// ── isElite is unchanged ──

// Every value below is what the resolver at ed8acd5 (before tier was added)
// returns for the same account; tier is the only new key.
const BEFORE: [string, Account, Omit<Result, 'tier'>][] = [
  ['coach by role, tier elite', COACH_ELITE, { state: 'authenticated', isCoach: true }],
  ['coach by role, no tier', { profile: { role: 'coach', first_name: 'C' } }, { state: 'authenticated', isCoach: true }],
  ['staff: admin in coaches table, tier elite', STAFF_ELITE, { state: 'authenticated', isCoach: true }],
  ['staff, tier elite, setup not done', { ...STAFF_ELITE, profile: { ...STAFF_ELITE.profile, onboarding_complete: false } }, { state: 'authenticated', isCoach: true }],
  ['Pinnacle athlete with a program', PINNACLE, { state: 'authenticated', isCoach: false, isElite: true, awaitingProgram: false }],
  ['Pinnacle athlete awaiting a program', { ...PINNACLE, hasProgram: false }, { state: 'authenticated', isCoach: false, isElite: true, awaitingProgram: true }],
  ['Pinnacle athlete in setup', { profile: { ...PINNACLE.profile, onboarding_complete: false } }, { state: 'setup', isCoach: false, isElite: true }],
  ['Foundation athlete', FOUNDATION, { state: 'authenticated', isCoach: false }],
  ['Foundation athlete without a program', { ...FOUNDATION, hasProgram: false }, { state: 'generating', isCoach: false }],
  ['no first name', { profile: { tier: 'ai_coached' } }, { state: 'onboarding', isCoach: false }],
  ['coach, legal not accepted', { ...COACH_ELITE, profile: { ...COACH_ELITE.profile, legal_accepted_version: null } },
    { state: 'legal', isCoach: true, isElite: undefined, awaitingProgram: undefined, next: 'authenticated', fullName: 'K' }],
  ['Pinnacle, legal not accepted', { ...PINNACLE, profile: { ...PINNACLE.profile, legal_accepted_version: null } },
    { state: 'legal', isCoach: false, isElite: true, awaitingProgram: false, next: 'authenticated', fullName: 'A' }],
];

test('isElite resolves exactly as before for a coach, a Pinnacle athlete and staff on tier elite', async () => {
  for (const [name, account, before] of BEFORE) {
    const { tier, ...rest } = await R.resolve(account);
    assert.deepEqual(rest, before, name);
    assert.equal(tier, account.profile.tier ?? null, `${name}: tier is the profile's`);
  }
  // The ones the brief names, spelled out.
  assert.equal((await R.resolve(COACH_ELITE)).isElite, undefined, 'a coach: isElite unset, as before');
  assert.equal((await R.resolve(STAFF_ELITE)).isElite, undefined, 'staff on tier elite: isElite unset, Coach tab kept');
  assert.equal((await R.resolve(STAFF_ELITE)).isCoach, true);
  assert.equal((await R.resolve(PINNACLE)).isElite, true, 'a Pinnacle athlete: isElite true');
});

test('resolveRoute itself is untouched: the coach returns still come before the Pinnacle branch', () => {
  const route = LAYOUT.slice(LAYOUT.indexOf('async function resolveRoute('), LAYOUT.indexOf('// ─── Slow and offline starts'));
  assert.doesNotMatch(route, /tier: /, 'resolveRoute does not set tier');
  const role = route.indexOf("profile?.role === 'coach'");
  const member = route.indexOf('if (isCoachMember)');
  const pinnacle = route.indexOf("profile?.tier === 'elite'");
  assert.ok(role > 0 && role < member && member < pinnacle);
});
