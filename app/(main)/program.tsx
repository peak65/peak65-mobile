import React, { useState, useEffect, useCallback, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import {
  View, Text, ScrollView, TouchableOpacity, TextInput, RefreshControl,
  StyleSheet, ActivityIndicator, KeyboardAvoidingView, Platform, Modal, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { authHeaders } from '../../lib/apiAuth';
import type { Program, ProgramDay, ProgramSession, ExerciseItem, MainStackParamList, TabParamList } from '../_layout';
import { ProgramStatusContext, ConnectivityContext } from '../_layout';
import { useCoachName } from '../../lib/useCoachName';
import {
  matchTimeTrial, getWorkoutHRDetail,
  type WorkoutSample,
} from '../../lib/healthKit';
import { deriveZonesFromTimeTrial, type TrainingZones } from '../../lib/zoneDerivation';
import { Colors, Fonts, GroupRule } from '../../lib/theme';
import LoadFailedCard, { RefreshFailedLabel } from '../../components/LoadFailedCard';
import { amrapHeading, emomHeading, forTimeHeading, groupBySuperset } from '../../lib/programGrouping';
import { excludeArchived, visiblePrograms } from '../../lib/programFilters';
import { cacheUsable, weekCoversToday } from '../../lib/cachePolicy';
import { orderSessions, sessionLabel } from '../../lib/sessionOrder';
import { formatWeekStart, weekCoveringToday, weekHasStarted, weekToOpen } from '../../lib/weekSelection';
import { parseExerciseNotes, restText, circuitRestText, isRestRow, restLabel } from '../../lib/exerciseNotes';
import { activeRoundReps, displayReps, extrasQualifier } from '../../lib/roundReps';
import HRDetailModal, { type HRDetail } from '../../components/HRDetailModal';
import DayText from '../../components/DayText';
import { hasDayText } from '../../lib/dayText';

function toHRDetail(log: any): HRDetail {
  return {
    id:                      log.id,
    peak_hr:                 log.peak_hr ?? null,
    avg_hr:                  log.avg_hr ?? null,
    hr_recovery_1min:        log.hr_recovery_1min ?? null,
    hr_recovery_2min:        log.hr_recovery_2min ?? null,
    zone_minutes:            log.zone_minutes ?? null,
    hr_screenshot_url:       log.hr_screenshot_url ?? null,
    hr_curve_screenshot_url: log.hr_curve_screenshot_url ?? null,
  };
}

type TimeTrialProfile = {
  goal: string | null;
  age: number | null;
  preferred_units: string | null;
  current_training_days: string | null;
  rest_days: number | null;
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isSwappableRun(name: string): boolean {
  if (!/run/i.test(name)) return false;
  const lower = name.toLowerCase();
  return !['sled', 'farmers carry', 'sandbag', 'wall ball', 'burpee broad jump'].some(h => lower.includes(h));
}

function applySwapName(name: string, swap: 'ski' | 'row'): string {
  const to = swap === 'ski' ? 'Ski Erg' : 'Row Erg';
  return name.replace(/\brunning\b/gi, to).replace(/\brun\b/gi, to);
}

function isStrengthSession(session: ProgramSession): boolean {
  const names = (session.blocks ?? [])
    .flatMap(b => b.exercises ?? [])
    .map(e => e.name.toLowerCase());

  const byField = !!(
    session.log_field?.toLowerCase().includes('strength') ||
    session.log_field?.toLowerCase().includes('3rm')
  );
  const byLabel = !!(
    session.log_label?.toLowerCase().includes('3rm') ||
    session.log_label?.toLowerCase().includes('strength')
  );
  const STRENGTH_KW = ['squat', 'bench', 'deadlift', 'overhead', 'ohp', 'strict press'];
  const matchCount  = STRENGTH_KW.filter(kw => names.some(n => n.includes(kw))).length;
  const byExercises = matchCount >= 2;

  const result = byField || byLabel || byExercises;
  console.log('[isStrengthSession]', session.name, {
    log_field: session.log_field,
    log_label: session.log_label,
    exerciseNames: names,
    byField, byLabel, matchCount, result,
  });
  return result;
}

// ─── Session document (flat text view) ───────────────────────────────────────

// `label` is the session's position label ("Session 1") — display only.
function SessionDocument({ session, label }: { session: ProgramSession; label: string }) {
  const blocks = session.blocks ?? [];

  function renderExerciseLine(ex: ExerciseItem, index: number, prefix?: string, hideSets?: boolean, hideRest?: boolean): React.ReactNode {
    // A rest row is a break between movements: no name, detail or cue.
    if (isRestRow(ex)) {
      return (
        <View key={`rest-${index}-${prefix ?? ''}`} style={pd.restBreak}>
          <View style={pd.restRule} />
          <Text style={pd.restText}>{restLabel(ex)}</Text>
          <View style={pd.restRule} />
        </View>
      );
    }

    const name = prefix ? `${prefix} ${ex.name}` : ex.name;
    const duration = ex.duration;
    const { pace, load, cue } = parseExerciseNotes(ex.notes || ex.note);

    const parts: string[] = [];

    // A per-round ladder reads "30-40-50" / "12-10-8-6", one entry per round or
    // set, with no "sets ×" in front (lib/roundReps.ts). A duration still shows
    // beside it, as on the web.
    if (activeRoundReps(ex).length > 0) {
      parts.push(displayReps(ex));
      if (duration && duration.trim() !== '') parts.push(duration);
    } else {
      // The interval value lives in either `duration` or `reps` — prefer duration.
      // Sets are shown whenever sets > 1, regardless of `type` (unless hideSets).
      // The tests read the raw value; only what is printed goes through
      // lib/roundReps.ts, so a drop set's extras ride along — after a duration
      // too, and even where the reps test would hide the value — and nothing
      // without extras prints differently.
      const hasDuration = !!duration && duration.trim() !== '';
      const value = hasDuration ? duration : ex.reps;
      const extras = extrasQualifier(ex);
      const printed = hasDuration ? (extras ? `${duration} (${extras})` : duration) : displayReps(ex);
      const setsNum = ex.sets ? Number(ex.sets) : 0;
      if (value && setsNum > 1 && !hideSets) {
        parts.push(`${ex.sets} × ${printed}`);
      } else if (value && value !== '1') {
        parts.push(printed);
      } else if (extras) {
        parts.push(printed);
      }
    }

    // A For Time has no prescribed rest, so a member's own rest is not shown.
    const rest = hideRest ? null : restText(ex);
    if (rest) parts.push(rest);

    if (load) parts.push(`Load: ${load}`);
    if (pace) parts.push(`Pace: ${pace}`);

    const detail = parts.join(' · ');

    return (
      <View key={`ex-${index}-${prefix ?? ''}`} style={pd.exerciseLine}>
        <Text style={pd.exerciseName}>{name}</Text>
        {detail ? <Text style={pd.exerciseDetail}>{detail}</Text> : null}
        {cue ? <Text style={pd.exerciseCue}>{cue}</Text> : null}
      </View>
    );
  }

  function renderBlock(block: { block_name: string; exercises?: ExerciseItem[] }, bi: number): React.ReactNode {
    const exercises = block.exercises ?? [];
    const groups = groupBySuperset(exercises);
    // Sequential movement numbering applies ONLY to the MAIN block. Warm-up,
    // Cool-down and any other block render exactly as before (no numbering).
    const isMain = /main/i.test(block.block_name ?? '');
    let counter = 1; // running movement number, MAIN block only

    return (
      <View key={bi} style={pd.blockSection}>
        <Text style={pd.blockLabel}>{block.block_name}</Text>
        {groups.map((group, gi) => {
          if (group.kind === 'circuit' || group.kind === 'part-circuit') {
            // Circuits / AMRAP: never numbered, never advance the counter.
            const members = group.members;
            const rounds = group.kind === 'circuit' ? group.rounds : group.rounds;
            const rest = circuitRestText(members[0].ex);
            return (
              <View key={gi} style={[pd.circuitSection, pd.groupRule]}>
                {group.kind === 'part-circuit' && group.blockName ? (
                  <Text style={pd.subBlockLabel}>{group.blockName}</Text>
                ) : null}
                {(() => { const timeCap = members[0]?.ex && (members[0].ex as any).time_cap; return (
                  <Text style={pd.circuitRounds}>{timeCap ? `${timeCap} AMRAP:` : `${rounds} Rounds:`}</Text>
                ); })()}
                {members.map(({ ex }, mi) => renderExerciseLine(ex, mi, undefined, true))}
                {!!rest && (
                  <Text style={pd.exerciseDetail}>{'  '}{rest}</Text>
                )}
              </View>
            );
          }
          if (group.kind === 'emom' || group.kind === 'part-emom') {
            // EMOM: never numbered, never advance the counter. Header names it
            // EMOM with its label, minutes and rounds (lib/programGrouping.ts
            // emomHeading); each member shows its time_window as a distinct tag.
            const members = group.members;
            const header = emomHeading(members[0].ex);
            return (
              <View key={gi} style={[pd.circuitSection, pd.groupRule]}>
                {group.kind === 'part-emom' && group.blockName ? (
                  <Text style={pd.subBlockLabel}>{group.blockName}</Text>
                ) : null}
                <Text style={pd.circuitRounds}>{header}</Text>
                {members.map(({ ex }, mi) => (
                  <View key={mi} style={pd.emomMemberRow}>
                    {ex.time_window ? <Text style={pd.emomWindow}>{ex.time_window}</Text> : null}
                    <View style={{ flex: 1 }}>
                      {renderExerciseLine(ex, mi, undefined, true)}
                    </View>
                  </View>
                ))}
              </View>
            );
          }
          if (group.kind === 'amrap' || group.kind === 'part-amrap') {
            // AMRAP: never numbered, never advance the counter. Header names it
            // AMRAP with its label and TIME CAP, read as a cap (lib/programGrouping.ts
            // amrapHeading) — the key difference from EMOM, which shows rounds.
            const members = group.members;
            const header = amrapHeading(members[0].ex);
            return (
              <View key={gi} style={[pd.circuitSection, pd.groupRule]}>
                {group.kind === 'part-amrap' && group.blockName ? (
                  <Text style={pd.subBlockLabel}>{group.blockName}</Text>
                ) : null}
                <Text style={pd.circuitRounds}>{header}</Text>
                {members.map(({ ex }, mi) => (
                  <View key={mi} style={pd.emomMemberRow}>
                    {ex.time_window ? <Text style={pd.emomWindow}>{ex.time_window}</Text> : null}
                    <View style={{ flex: 1 }}>
                      {renderExerciseLine(ex, mi, undefined, true)}
                    </View>
                  </View>
                ))}
              </View>
            );
          }
          if (group.kind === 'fortime' || group.kind === 'part-fortime') {
            // For Time: never numbered, never advance the counter. Header carries
            // the label, rounds and cap (lib/programGrouping.ts forTimeHeading).
            // The rounds are the multiplier, so members show no sets; there is
            // no prescribed rest, so no rest line and no member rest.
            const members = group.members;
            return (
              <View key={gi} style={[pd.circuitSection, pd.groupRule]}>
                {group.kind === 'part-fortime' && group.blockName ? (
                  <Text style={pd.subBlockLabel}>{group.blockName}</Text>
                ) : null}
                <Text style={pd.circuitRounds}>{forTimeHeading(members[0].ex)}</Text>
                {members.map(({ ex }, mi) => renderExerciseLine(ex, mi, undefined, true, true))}
              </View>
            );
          }
          if (group.kind === 'superset' || group.kind === 'part-superset') {
            const members = group.members;
            // MAIN: the whole superset shares one running number with letter
            // suffixes (e.g. 3A, 3B). Non-MAIN: letter only, NO number, so the
            // grouping still reads while staying unnumbered like its neighbors.
            const node = (
              <View key={gi} style={pd.groupRule}>
                {group.kind === 'part-superset' && group.blockName ? (
                  <Text style={pd.subBlockLabel}>{group.blockName}</Text>
                ) : null}
                {members.map(({ ex }, mi) => {
                  const letter = String.fromCharCode(65 + mi);
                  const prefix = isMain ? `${counter}${letter})` : `${letter})`;
                  return renderExerciseLine(ex, mi, prefix);
                })}
              </View>
            );
            if (isMain) counter++; // one number consumed by the whole superset
            return node;
          }
          if (group.kind === 'block') {
            // Named sub-block: members unnumbered, counter unchanged.
            return (
              <View key={gi}>
                <Text style={pd.subBlockLabel}>{group.blockName}</Text>
                {group.members.map(({ ex }, mi) => renderExerciseLine(ex, mi))}
              </View>
            );
          }
          // single — a rest row never takes a number, so 1), 2), 3) stay
          // continuous across it.
          if (isMain && !isRestRow(group.ex)) {
            const prefix = `${counter})`;
            counter++; // one number consumed by this standalone movement
            return renderExerciseLine(group.ex, gi, prefix);
          }
          return renderExerciseLine(group.ex, gi);
        })}
      </View>
    );
  }

  return (
    <View style={pd.sessionDoc}>
      <View style={pd.sessionHeader}>
        <Text style={pd.sessionName}>{session.name}</Text>
        <Text style={pd.sessionMeta}>
          {[label, session.duration_minutes ? `${session.duration_minutes} min` : null]
            .filter(Boolean).join(' · ')}
        </Text>
      </View>
      {!!session.description && (
        <Text style={pd.sessionDesc}>{session.description}</Text>
      )}
      {blocks.map((block, bi) => renderBlock(block, bi))}
    </View>
  );
}

const pd = StyleSheet.create({
  sessionDoc: {
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.06)',
    marginBottom: 4,
  },
  sessionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  sessionName: {
    color: '#f0ede8',
    fontSize: 17,
    fontWeight: '700',
    flex: 1,
    paddingRight: 8,
  },
  sessionMeta: {
    color: '#8a877f',
    fontSize: 13,
  },
  sessionDesc: {
    color: '#8a877f',
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 16,
  },
  blockSection: {
    marginBottom: 12,
  },
  blockLabel: {
    color: '#e8ff47',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 2,
    textTransform: 'uppercase',
    marginBottom: 10,
    marginTop: 12,
    textAlign: 'center',
  },
  subBlockLabel: {
    color: '#e8ff47',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 2,
    textTransform: 'uppercase',
    marginBottom: 8,
    marginTop: 10,
    textAlign: 'center',
  },
  exerciseLine: {
    marginBottom: 12,   // more separation between movements now that each is a 2-line block
  },
  exerciseName: {
    color: '#f0ede8',
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 22,
  },
  exerciseDetail: {
    color: '#8a877f',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 1,
    marginLeft: 14,   // indent details under the name for the clean coaching-sheet look
  },
  exerciseCue: {
    color: '#8a877f',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 3,
    marginLeft: 14,
    fontStyle: 'italic',
  },
  // Rest row: a thin rule either side of "REST — 3 min". Matches the coach view.
  restBreak: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
  },
  restRule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#8a877f',
    opacity: 0.4,
  },
  restText: {
    color: '#8a877f',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.5,
  },
  circuitSection: {
    marginBottom: 8,
  },
  // Binds a group's members under its header, as the coach view does (lib/theme.ts).
  groupRule: GroupRule,
  circuitRounds: {
    color: '#f0ede8',
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 4,
  },
  emomMemberRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  emomWindow: {
    color: '#e8ff47',
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 22,
    marginRight: 10,
    minWidth: 34,
  },
  dayHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.06)',
  },
  dayName: {
    color: '#f0ede8',
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 1,
  },
  dayType: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 2,
    minWidth: 48,
    textAlign: 'right',
    marginLeft: 'auto',
  },
  logBtn: {
    marginHorizontal: 20,
    marginTop: 16,
    marginBottom: 8,
    backgroundColor: Colors.accent,
    paddingVertical: 18,
    alignItems: 'center',
  },
  logBtnTxt: {
    color: Colors.background,
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 1,
  },
  completeBtn: {
    marginHorizontal: 20,
    marginTop: 16,
    marginBottom: 8,
    backgroundColor: '#0e1f1b',
    paddingVertical: 18,
    alignItems: 'center',
  },
  completeBtnTxt: {
    color: Colors.green,
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 1,
  },
});

// ─── Single-value trial log card (e.g. 8K time) ──────────────────────────────

function TrialLogCard({
  label, value, saved, saving,
  onChange, onSave,
}: {
  label: string | undefined;
  value: string;
  saved: boolean;
  saving: boolean;
  onChange: (v: string) => void;
  onSave: () => void;
}) {
  return (
    <View style={styles.trialCard}>
      <Text style={styles.trialLabel}>{label}</Text>
      {saved ? (
        <View style={styles.trialSavedRow}>
          <Text style={styles.trialSavedValue}>{value || '—'}</Text>
          <Text style={styles.trialSavedBadge}>✓ Saved</Text>
        </View>
      ) : (
        <>
          <TextInput
            style={styles.trialInput}
            placeholder="e.g. 42:30"
            placeholderTextColor={Colors.textSecondary}
            value={value}
            onChangeText={onChange}
            selectionColor={Colors.accent}
            autoCorrect={false}
            autoCapitalize="none"
            keyboardType="numbers-and-punctuation"
          />
          <TouchableOpacity
            style={[styles.trialBtn, (!value.trim() || saving) && styles.trialBtnDisabled]}
            onPress={onSave}
            disabled={!value.trim() || saving}
          >
            <Text style={styles.trialBtnText}>{saving ? 'SAVING...' : 'LOG SESSION'}</Text>
          </TouchableOpacity>
        </>
      )}
    </View>
  );
}

// ─── Mark-complete card (Z2 / cardio / regular sessions) ─────────────────────

function MarkCompleteCard({
  saved, saving, onSave,
}: {
  saved: boolean; saving: boolean; onSave: () => void;
}) {
  if (saved) {
    return (
      <View style={styles.completeConfirm}>
        <Text style={styles.completeConfirmText}>Logged. Good work.</Text>
      </View>
    );
  }
  return (
    <TouchableOpacity
      style={[styles.trialBtn, saving && styles.trialBtnDisabled]}
      onPress={onSave}
      disabled={saving}
    >
      <Text style={styles.trialBtnText}>{saving ? 'SAVING...' : 'LOG SESSION'}</Text>
    </TouchableOpacity>
  );
}

// ─── Day card ─────────────────────────────────────────────────────────────────

// The name-only fallback key for matching a log to its session (week + day +
// name, no time). Prefixed so it can never equal a full week|day|name|time key.
function sessionNameKey(week: number, day: string, name: string): string {
  return `name:${week}|${day}|${name}`;
}

// The day's own title and note, first under the day header and before the sessions.
// Laid out as a session's opening lines: the title where a session's name sits, each
// note paragraph in the session description style. The last paragraph drops its
// margin, since the section's own padding already closes it. A race day with nothing
// programmed and no text says "Race day" instead of opening on an empty card.
function DayIntro({ day }: { day: ProgramDay }) {
  return (
    <DayText
      day={day}
      styles={{
        container: pd.sessionDoc,
        titleWrap: pd.sessionHeader,
        title:     pd.sessionName,
        note:      pd.sessionDesc,
        lastNote:  { marginBottom: 0 },
        raceLine:  [pd.sessionDesc, { marginBottom: 0 }],
      }}
    />
  );
}

function DayCard({
  day, isToday, isComplete,
  userId, programId, weekNumber, weekStartDate, savedTrials,
  profile, completedSessionKeys, locked,
}: {
  // True while cached data is showing: LOG SESSION waits for the refresh.
  locked: boolean;
  day: ProgramDay;
  isToday: boolean;
  isComplete: boolean;
  userId: string | null;
  programId: string;
  weekNumber: number;
  // The selected week's start date. Logging into a week that hasn't started
  // asks first.
  weekStartDate: string | null;
  savedTrials: Set<string>;
  profile: TimeTrialProfile | null;
  completedSessionKeys: Map<string, HRDetail>;
}) {
  const isRest = day.type !== 'race' && (day.type === 'rest' || !day.sessions?.length);
  // A rest day opens only when the coach has written it a title or note; one with
  // neither stays a closed header, as it always has.
  const openable = day.type !== 'rest' || hasDayText(day);
  const [expanded, setExpanded] = React.useState(isToday);
  const [openHR, setOpenHR] = useState<HRDetail | null>(null);
  console.log('[today check]', day.day, isToday);

  // ── Trial state (single-value sessions) ─────────────────────────────────────
  const [trialValues, setTrialValues] = useState<Record<number, string>>({});
  const [trialSaved, setTrialSaved]   = useState<Record<number, boolean>>(() => {
    const init: Record<number, boolean> = {};
    (day.sessions ?? []).forEach((s, i) => {
      if (s.log_result && s.log_field && !isStrengthSession(s)) {
        init[i] = savedTrials.has(`${day.day}:${s.log_field}`);
      }
    });
    return init;
  });
  const [trialSaving, setTrialSaving] = useState(false);

  // ── Mark-complete state ──────────────────────────────────────────────────────
  const completeAlreadySaved = savedTrials.has(`${day.day}:session_complete`);
  const [completeSaved, setCompleteSaved]   = useState<Record<number, boolean>>(() => {
    const init: Record<number, boolean> = {};
    (day.sessions ?? []).forEach((s, i) => {
      if (!s.log_result && !isStrengthSession(s)) init[i] = completeAlreadySaved;
    });
    return init;
  });
  const [completeSaving, setCompleteSaving] = useState(false);

  const navigation = useNavigation<NativeStackNavigationProp<MainStackParamList>>();

  // Looking and logging ahead are both allowed; logging into a week that hasn't
  // started just shouldn't happen by accident.
  function confirmIfWeekNotStarted(proceed: () => void) {
    const week = { week_start_date: weekStartDate };
    if (weekHasStarted(week)) { proceed(); return; }
    Alert.alert(
      `Week ${weekNumber} starts ${formatWeekStart(week)}. Log this session there anyway?`,
      undefined,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Log it', onPress: proceed },
      ],
    );
  }

  // ── Time trial state ─────────────────────────────────────────────────────────
  const [ttStatus, setTtStatus]               = useState<'idle'|'matching'|'matched'|'multiple'|'notFound'|'zonesSet'>('idle');
  const [ttWorkouts, setTtWorkouts]           = useState<WorkoutSample[]>([]);
  const [ttModalVisible, setTtModalVisible]   = useState(false);
  const [ttManualDist, setTtManualDist]       = useState('');
  const [ttManualDuration, setTtManualDuration] = useState('');
  const [ttDeriving, setTtDeriving]           = useState(false);
  const [ttTrialType, setTtTrialType]         = useState<'hyrox_8k'|'gf_20min'|null>(null);

  async function upsertZones(zones: TrainingZones) {
    if (!userId) return;
    const { error } = await supabase.from('profiles').update({
      threshold_pace_per_km: zones.threshold_pace_per_km,
      easy_pace_per_km:      zones.easy_pace_per_km,
      tempo_pace_per_km:     zones.tempo_pace_per_km,
      threshold_hr:          zones.threshold_hr,
      z1_max_hr:             zones.z1_max_hr,
      z2_max_hr:             zones.z2_max_hr,
      z3_max_hr:             zones.z3_max_hr,
      z4_max_hr:             zones.z4_max_hr,
      zone_source:           zones.zone_source,
    }).eq('id', userId);
    if (error) console.log('[program] upsertZones error:', error.message);
  }

  async function deriveAndSaveZones(trialType: 'hyrox_8k'|'gf_20min', workout: WorkoutSample) {
    if (!userId || !profile?.age) return;
    setTtStatus('matched');
    const hrDetail = await getWorkoutHRDetail(workout.startDate, workout.endDate);
    const distKm   = workout.distanceKm ?? (trialType === 'hyrox_8k' ? 8.0 : 4.0);
    const zones    = deriveZonesFromTimeTrial({
      trialType,
      durationSeconds:   workout.durationSeconds,
      distanceKm:        distKm,
      avgHRLastPortion:  hrDetail.avgHRLastPortion,
      userAge:           profile.age,
    });
    await upsertZones(zones);
    setTtStatus('zonesSet');
  }

  async function handleTimeTrialMatch(trialType: 'hyrox_8k'|'gf_20min') {
    setTtTrialType(trialType);
    setTtStatus('matching');
    const today  = new Date().toISOString().split('T')[0];
    const result = await matchTimeTrial({ trialType, date: today });
    if (result.notFound) {
      setTtStatus('notFound');
    } else if (result.needsConfirmation) {
      setTtWorkouts(result.workouts);
      setTtStatus('multiple');
      setTtModalVisible(true);
    } else {
      await deriveAndSaveZones(trialType, result.workout!);
    }
  }

  async function saveManualZones(trialType: 'hyrox_8k'|'gf_20min') {
    if (!profile?.age) return;
    setTtDeriving(true);
    const useMetric = profile.preferred_units !== 'imperial';
    let distKm      = parseFloat(ttManualDist);
    if (!useMetric) distKm = distKm * 1.60934;

    const parts = ttManualDuration.split(':').map(Number);
    let secs = 0;
    if (parts.length === 2) secs = (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
    else if (parts.length === 3) secs = (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);

    if (!distKm || distKm <= 0 || !secs || secs <= 0) { setTtDeriving(false); return; }

    const zones = deriveZonesFromTimeTrial({
      trialType,
      durationSeconds:  secs,
      distanceKm:       distKm,
      avgHRLastPortion: null,
      userAge:          profile.age,
    });
    await upsertZones(zones);
    setTtDeriving(false);
    setTtStatus('zonesSet');
  }

  async function saveTrialResult(si: number, session: ProgramSession) {
    if (!userId || !trialValues[si]?.trim()) return;
    setTrialSaving(true);
    const { error } = await supabase.from('session_logs').insert({
      user_id:      userId,
      program_id:   programId,
      day:          day.day,
      day_name:     day.day,
      session_type: session.session_type ?? null,
      week_number:  weekNumber,
      session_name: session.name,
      session_time: session.time ?? null,
      session_date: new Date().toISOString().split('T')[0],
      log_field:    session.log_field ?? null,
      log_value:    trialValues[si].trim(),
      completed:    true,
      completed_at: new Date().toISOString(),
    });
    if (error) console.log('[program] saveTrialResult error:', error.message);

    // Hard 3 detection — triggers next week program generation
    try {
      // Top two live rows, so two live rows for the same top week are spotted
      // and resolved to the newest instead of one being picked arbitrarily.
      const { data: topRows } = await excludeArchived(
        supabase
          .from('programs')
          .select('id, program_data, week_number, created_at')
          .eq('user_id', userId),
      )
        .order('week_number', { ascending: false })
        .limit(2);
      const currentProgram = visiblePrograms(topRows ?? [], 'hard3')[0] ?? null;

      if (currentProgram) {
        const programDays = (currentProgram.program_data as { days?: { day: string; type: string }[] })?.days || [];
        const hardDays = programDays.filter((d: { type: string }) => d.type === 'hard');
        const hard3DayName = hardDays[2]?.day;

        const { data: profileData } = await supabase
          .from('profiles')
          .select('timezone, tier')
          .eq('id', userId)
          .single();

        const athleteTimezone = (profileData?.timezone as string) || 'America/New_York';
        const todayDayName = new Date().toLocaleDateString('en-US', {
          weekday: 'long',
          timeZone: athleteTimezone,
        });

        const athleteTier = (profileData?.tier as string) || 'ai_coached';
        if (hard3DayName && todayDayName === hard3DayName && athleteTier !== 'elite') {
          const scheduledFor = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
          await supabase
            .from('generation_queue')
            .update({ scheduled_for: scheduledFor, status: 'pending' })
            .eq('user_id', userId)
            .eq('week_number', (currentProgram.week_number as number) + 1)
            .eq('status', 'pending');
        }
      }
    } catch (err) {
      console.error('[saveTrialResult] Hard 3 detection error:', err);
    }

    setTrialSaved(prev => ({ ...prev, [si]: true }));
    setTrialSaving(false);

    // Trigger zone derivation only for the Week 1 run time trial, not conditioning
    const sessionIsRunTrial =
      session.name.toLowerCase().includes('run') ||
      session.name.toLowerCase().includes('time trial') ||
      (session.log_field ?? '').toLowerCase().includes('run');
    if (weekNumber === 1 && sessionIsRunTrial && profile?.goal && profile?.age) {
      const trialType: 'hyrox_8k'|'gf_20min' = profile.goal === 'hyrox' ? 'hyrox_8k' : 'gf_20min';
      const distanceKm = trialType === 'hyrox_8k' ? 8.0 : 5.0;

      // Derive zones immediately from the logged time so profile has paces
      // before HealthKit matching (which may not be available).
      const raw = trialValues[si].trim();
      const parts = raw.split(':').map(Number);
      let secs = 0;
      if (parts.length === 2) secs = (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
      else if (parts.length === 3) secs = (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
      if (secs > 0 && !parts.some(isNaN)) {
        const zones = deriveZonesFromTimeTrial({
          trialType,
          durationSeconds:   secs,
          distanceKm,
          avgHRLastPortion:  null,
          userAge:           profile.age,
        });
        await upsertZones(zones);
      }

      // Also try HealthKit match to refine with real HR data
      handleTimeTrialMatch(trialType);
    }

    // Week 2+: if athlete logs an 800m threshold split, derive zones from it
    const is800mSplit =
      (session.log_field ?? '').toLowerCase().includes('800') ||
      (session.log_field ?? '').toLowerCase().includes('threshold') ||
      session.name.toLowerCase().includes('threshold');
    if (weekNumber > 1 && is800mSplit && profile?.age) {
      const raw = trialValues[si].trim();
      const parts = raw.split(':').map(Number);
      let splitSecs = 0;
      if (parts.length === 2) splitSecs = (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
      if (splitSecs > 0 && !parts.some(isNaN)) {
        // 800m split at threshold = threshold_pace_per_km × 0.8
        const thresholdPacePerKm = splitSecs / 0.8;
        const trialType: 'hyrox_8k'|'gf_20min' = profile.goal === 'hyrox' ? 'hyrox_8k' : 'gf_20min';
        const zones = deriveZonesFromTimeTrial({
          trialType,
          durationSeconds:  thresholdPacePerKm * (trialType === 'hyrox_8k' ? 8.0 : 5.0),
          distanceKm:       trialType === 'hyrox_8k' ? 8.0 : 5.0,
          avgHRLastPortion: null,
          userAge:          profile.age,
        });
        await upsertZones(zones);
        console.log('[program] zones updated from 800m threshold split');
      }
    }
  }

  async function markSessionComplete(si: number, sessionName: string) {
    if (!userId) return;
    setCompleteSaving(true);
    const { error } = await supabase.from('session_logs').insert({
      user_id:      userId,
      program_id:   programId,
      day:          day.day,
      day_name:     day.day,
      session_type: day.sessions?.[si]?.session_type ?? null,
      week_number:  weekNumber,
      session_name: sessionName,
      session_time: day.sessions?.[si]?.time ?? null,
      session_date: new Date().toISOString().split('T')[0],
      log_field:    'session_complete',
      completed:    true,
      completed_at: new Date().toISOString(),
    });
    if (error) console.log('[program] markSessionComplete error:', error.message);

    // Hard 3 detection — triggers next week program generation
    try {
      // Top two live rows, so two live rows for the same top week are spotted
      // and resolved to the newest instead of one being picked arbitrarily.
      const { data: topRows } = await excludeArchived(
        supabase
          .from('programs')
          .select('id, program_data, week_number, created_at')
          .eq('user_id', userId),
      )
        .order('week_number', { ascending: false })
        .limit(2);
      const currentProgram = visiblePrograms(topRows ?? [], 'hard3')[0] ?? null;

      if (currentProgram) {
        const programDays = (currentProgram.program_data as { days?: { day: string; type: string }[] })?.days || [];
        const hardDays = programDays.filter((d: { type: string }) => d.type === 'hard');
        const hard3DayName = hardDays[2]?.day;

        const { data: profileData } = await supabase
          .from('profiles')
          .select('timezone, tier')
          .eq('id', userId)
          .single();

        const athleteTimezone = (profileData?.timezone as string) || 'America/New_York';
        const todayDayName = new Date().toLocaleDateString('en-US', {
          weekday: 'long',
          timeZone: athleteTimezone,
        });

        const athleteTier = (profileData?.tier as string) || 'ai_coached';
        if (hard3DayName && todayDayName === hard3DayName && athleteTier !== 'elite') {
          const scheduledFor = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
          await supabase
            .from('generation_queue')
            .update({ scheduled_for: scheduledFor, status: 'pending' })
            .eq('user_id', userId)
            .eq('week_number', (currentProgram.week_number as number) + 1)
            .eq('status', 'pending');
        }
      }
    } catch (err) {
      console.error('[markSessionComplete] Hard 3 detection error:', err);
    }

    setCompleteSaved(prev => ({ ...prev, [si]: true }));
    setCompleteSaving(false);
  }

  const headerInner = (
    <>
      <Text style={pd.dayName}>{day.day.toUpperCase()}</Text>
      <Text style={[pd.dayType, {
        color: day.type === 'hard' ? '#e8ff47' : day.type === 'easy' ? '#00d4aa' : day.type === 'trial' ? '#e8ff47' : day.type === 'race' ? '#00d4aa' : '#3a3a3a'
      }]}>
        {(day.type ?? 'rest').toUpperCase()}
      </Text>
      {openable && <Feather name={expanded ? 'chevron-up' : 'chevron-down'} color='#8a877f' size={16} />}
    </>
  );

  return (
    <>
    <View style={[styles.dayCard, isToday && styles.dayCardToday, { borderLeftWidth: isToday ? 2 : 0, borderLeftColor: '#e8ff47' }]}>
      {!openable ? (
        <View style={pd.dayHeader}>{headerInner}</View>
      ) : (
        <TouchableOpacity style={pd.dayHeader} onPress={() => setExpanded(e => !e)}>{headerInner}</TouchableOpacity>
      )}

      {expanded && openable && <DayIntro day={day} />}

      {expanded && !isRest && orderSessions(day.sessions).map((session, si) => {
        // Matched on week + day + name + stored time. When that misses, the name
        // alone — only if no other session in the day has it — covers a session
        // the coach moved after it was logged. Position never takes part.
        const sessionKey  = `${weekNumber}|${day.day}|${session.name}|${session.time ?? ''}`;
        const nameKey     = sessionNameKey(weekNumber, day.day, session.name);
        const nameUnique  = (day.sessions ?? []).filter(s => s.name === session.name).length === 1;
        const matchKey    = completedSessionKeys.has(sessionKey) ? sessionKey
                          : nameUnique && completedSessionKeys.has(nameKey) ? nameKey : null;
        const hrDetail    = matchKey ? completedSessionKeys.get(matchKey) ?? null : null;
        const sessionDone = matchKey !== null;
        return (
        <View key={`${session.name}|${session.time ?? ''}`}>
          <SessionDocument session={session} label={sessionLabel(si)} />
          {(session.log_result !== false) && (
            sessionDone ? (
              <TouchableOpacity
                style={pd.completeBtn}
                onPress={() => { if (hrDetail) setOpenHR(hrDetail); }}
                disabled={!hrDetail}
                activeOpacity={0.75}
              >
                <Text style={pd.completeBtnTxt}>SESSION COMPLETE ✓</Text>
                {hrDetail && (
                  <Feather name="chevron-right" color={Colors.green} size={16} style={{ position: 'absolute', right: 16, top: 18 }} />
                )}
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={[pd.logBtn, locked && { opacity: 0.4 }]}
                disabled={locked}
                onPress={() => confirmIfWeekNotStarted(() => navigation.navigate('LogSession', {
                  sessionJson: JSON.stringify(session),
                  programId,
                  weekNumber,
                  dayName: day.day,
                }))}
              >
                <Text style={pd.logBtnTxt}>LOG SESSION →</Text>
              </TouchableOpacity>
            )
          )}
        </View>
        );
      })}
    </View>

    <Modal
      visible={ttModalVisible}
      transparent
      animationType="fade"
      onRequestClose={() => setTtModalVisible(false)}
    >
      <View style={styles.ttModalOverlay}>
        <View style={styles.ttModalCard}>
          <Text style={styles.ttModalTitle}>Which run was your time trial?</Text>
          {ttWorkouts.map((w, i) => (
            <TouchableOpacity
              key={i}
              style={styles.ttWorkoutOption}
              onPress={() => {
                setTtModalVisible(false);
                if (ttTrialType) deriveAndSaveZones(ttTrialType, w);
              }}
            >
              <Text style={styles.ttWorkoutTime}>
                {new Date(w.startDate).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
              </Text>
              <Text style={styles.ttWorkoutDetail}>
                {w.distanceKm != null ? `${w.distanceKm.toFixed(2)} km · ` : ''}{w.durationMinutes} min
              </Text>
            </TouchableOpacity>
          ))}
          <TouchableOpacity
            style={styles.ttModalSkipBtn}
            onPress={() => { setTtModalVisible(false); setTtStatus('notFound'); }}
          >
            <Text style={styles.ttModalSkipText}>Enter manually instead</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>

    {openHR && <HRDetailModal detail={openHR} onClose={() => setOpenHR(null)} />}
  </>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function ProgramScreen() {
  // Pinnacle status. isElite hard-blocks the next-week generator below — a
  // coach owns these programs and this screen must never author one.
  const { isElite } = React.useContext(ProgramStatusContext);
  const isEliteRef = useRef(isElite);
  isEliteRef.current = isElite;

  const [allPrograms, setAllPrograms]     = useState<Program[]>([]);
  const [weekIdx, setWeekIdx]             = useState(0);

  // True for the visit opened by a "program ready" tap: open on the newest week
  // rather than the current one. Cleared on blur and when an arrow is tapped.
  const route = useRoute<RouteProp<TabParamList, 'Program'>>();
  const openNewestRef          = useRef(false);
  const handledOpenNewestAtRef = useRef<number | undefined>(undefined);

  // The week the tab opens on: the week covering today, else the latest that
  // has started, else the newest (lib/weekSelection.ts) — or the newest, for a
  // notification tap.
  function openingWeekIdx(progs: Program[]): number {
    if (openNewestRef.current) return progs.length - 1;
    const week = weekToOpen(progs);
    const i = week ? progs.indexOf(week) : -1;
    return i >= 0 ? i : progs.length - 1;
  }
  const [completedMap, setCompletedMap]   = useState<Record<number, Set<string>>>({});
  const [savedTrialMap, setSavedTrialMap] = useState<Record<number, Set<string>>>({});
  // Per-session completion keys: `${week_number}|${day_name}|${session_name}|${session_time}`
  const [completedSessionKeys, setCompletedSessionKeys] = useState<Map<string, HRDetail>>(new Map());
  const [userId, setUserId]               = useState<string | null>(null);
  const [todayName, setTodayName]         = useState('');
  const [loading, setLoading]             = useState(true);
  // `loading` flips false as soon as the AsyncStorage cache is applied, which
  // can be an empty payload. `resolved` only flips once the server read has
  // finished, so an empty-state message never renders over unfetched data.
  const [resolved, setResolved]           = useState(false);
  // True while program_cache is on screen and the refresh hasn't landed.
  const [showingCache, setShowingCache]   = useState(false);
  // The last load failed. With no weeks on screen this shows a Retry card; with
  // cached weeks it replaces "Refreshing…". Never a spinner.
  const [loadFailed, setLoadFailed]       = useState(false);
  const { reportLoadSucceeded } = React.useContext(ConnectivityContext);
  const reportLoadSucceededRef = useRef(reportLoadSucceeded);
  reportLoadSucceededRef.current = reportLoadSucceeded;
  // True once server data has been shown; later loads skip the cache.
  const freshShownRef                     = useRef(false);
  const [ttProfile, setTtProfile]         = useState<TimeTrialProfile | null>(null);
  const [athleteTier, setAthleteTier]     = useState<string | null>(null);

  // Declared after athleteTier so the lookup can key off the freshly-read tier
  // rather than a flag captured at auth time.
  const { name: coachName, resolved: coachResolved } =
    useCoachName(athleteTier === 'elite' || isElite);
  const scrollViewRef = useRef<ScrollView>(null);
  const dayListY      = useRef(0);
  const dayYOffsets   = useRef<Record<string, number>>({});
  const [refreshing, setRefreshing] = useState(false);

  const [activeProgram, setActiveProgram]       = useState<Program | null>(null);
  const [generatingNextWeek, setGeneratingNextWeek] = useState(false);
  const [nextWeekReady, setNextWeekReady]       = useState(false);
  // The week number whose "is ready" banner was dismissed. A different week
  // becoming ready shows the banner again. (Older builds stored 'true', which
  // parses to no week, so the banner returns once for them.)
  const [dismissedReadyWeek, setDismissedReadyWeek] = useState<number | null>(null);
  const nextWeekTriggeredRef = useRef(false);

  useEffect(() => {
    AsyncStorage.getItem('dismissed_next_week_banner').then(val => {
      const n = val != null ? parseInt(val, 10) : NaN;
      if (!Number.isNaN(n)) setDismissedReadyWeek(n);
    }).catch(() => {});
  }, []);

  async function checkAndGenerateNextWeek(uid: string, prog: Program, completedDayCount: number, trainingDaysCount: number) {
    // Hard stop for Pinnacle athletes — their coach writes every week by hand.
    // Guarded at the call site too; this is the inner backstop.
    if (isEliteRef.current) return;
    if (nextWeekTriggeredRef.current) return;
    const today = new Date().toLocaleDateString('en-US', { weekday: 'long' });
    const days  = prog.program_data?.days ?? [];
    const trainingDays = days.filter(d => d.type !== 'rest' && (d.sessions ?? []).length > 0);
    const isLastDay    = trainingDays.length > 0 && trainingDays[trainingDays.length - 1].day === today;

    if (completedDayCount < trainingDaysCount && !isLastDay) return;

    const nextNum = prog.week_number + 1;
    const { data: existing } = await excludeArchived(
      supabase.from('programs').select('id').eq('user_id', uid).eq('week_number', nextNum),
    ).limit(1);
    if (existing?.length) { setNextWeekReady(true); return; }

    nextWeekTriggeredRef.current = true;
    setGeneratingNextWeek(true);
    try {
      const res = await fetch('https://peak65.vercel.app/api/generate-next-week', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({ userId: uid, currentWeekNumber: prog.week_number }),
      });
      if (res.ok) setNextWeekReady(true);
    } catch (e) {
      console.log('[program] generate-next-week error:', e);
      nextWeekTriggeredRef.current = false;
    }
    setGeneratingNextWeek(false);
  }

  const load = useCallback(async () => {
    setLoadFailed(false);
    // Stale-while-revalidate: on the first load, show program_cache straight
    // away (up to the CACHE_MAX_AGE_MS ceiling) and refresh below. Skipped once
    // server data is on screen, so a focus reload never regresses it. While it
    // shows, `showingCache` marks the week "Refreshing…" and holds LOG SESSION.
    let cacheApplied = false;
    try {
      const raw = freshShownRef.current ? null : await AsyncStorage.getItem('program_cache');
      if (raw) {
        const c = JSON.parse(raw);
        // Cached rows can predate the archived filter — filter them the same way.
        const cachedProgs = visiblePrograms((c.programs ?? []) as Program[], 'program-cache');
        // Only when a cached week still covers today: otherwise the tab would
        // open on a week that has ended as though it were current.
        if (cacheUsable(c.timestamp) && cachedProgs.some(p => weekCoversToday(p))) {
          const progs = cachedProgs;
          setAllPrograms(progs);
          if (progs.length > 0) setWeekIdx(openingWeekIdx(progs));
          setTodayName(new Date().toLocaleDateString('en-US', { weekday: 'long' }));
          let active: Program | null = weekCoveringToday(progs);
          if (!active && progs.length > 0) active = progs[progs.length - 1];
          setActiveProgram(active);
          const nextNum = active?.week_number ? active.week_number + 1 : null;
          const nextExists = nextNum ? progs.some(p => p.week_number === nextNum) : false;
          if (nextExists) setNextWeekReady(true);
          if (c.profile) {
            setTtProfile({
              goal:                  c.profile.goal ?? null,
              age:                   c.profile.age ?? null,
              preferred_units:       c.profile.preferred_units ?? null,
              current_training_days: c.profile.current_training_days ?? null,
              rest_days:             c.profile.rest_days ?? null,
            });
          }
          const cMap: Record<number, Set<string>> = {};
          const tMap: Record<number, Set<string>> = {};
          const sKeys = new Map<string, HRDetail>();
          for (const log of c.sessionLogs ?? []) {
            if (!log.week_number || !log.day_name) continue;
            if (!cMap[log.week_number]) cMap[log.week_number] = new Set();
            cMap[log.week_number].add(log.day_name);
            if (log.session_name) {
              sKeys.set(`${log.week_number}|${log.day_name}|${log.session_name}|${log.session_time ?? ''}`, toHRDetail(log));
              sKeys.set(sessionNameKey(log.week_number, log.day_name, log.session_name), toHRDetail(log));
            }
            if (log.log_field) {
              if (!tMap[log.week_number]) tMap[log.week_number] = new Set();
              tMap[log.week_number].add(`${log.day_name}:${log.log_field}`);
            }
          }
          setCompletedMap(cMap);
          setSavedTrialMap(tMap);
          setCompletedSessionKeys(sKeys);
          setLoading(false);
          setShowingCache(true);
          cacheApplied = true;
        }
      }
    } catch {}
    if (!cacheApplied && !freshShownRef.current) setLoading(true);

    const { data: { session } } = await supabase.auth.getSession();
    // Inside the app a missing session means auth couldn't be confirmed (a real
    // sign-out routes to Login), so this is a failed load, not an empty one.
    if (!session?.user) { setLoading(false); setLoadFailed(true); return; }
    setUserId(session.user.id);

    const [progsRes, logsRes, profileRes] = await Promise.all([
      excludeArchived(
        supabase
          .from('programs')
          .select('*')
          .eq('user_id', session.user.id)
          .not('is_draft', 'is', true),
      ).order('week_number', { ascending: true }),
      supabase
        .from('session_logs')
        .select('week_number, day_name, log_field, session_name, session_time, id, peak_hr, avg_hr, hr_recovery_1min, hr_recovery_2min, zone_minutes, hr_screenshot_url, hr_curve_screenshot_url')
        .eq('user_id', session.user.id)
        .not('day_name', 'is', null),
      supabase
        .from('profiles')
        .select('goal, age, preferred_units, current_training_days, rest_days, tier')
        .eq('id', session.user.id)
        .maybeSingle(),
    ]);

    // A failed read says nothing about the program — keep what's on screen
    // (cached content stays marked) rather than showing "No program found".
    if (progsRes.error || logsRes.error) {
      console.log('[program] load failed, keeping current content:', progsRes.error?.message ?? logsRes.error?.message);
      setLoading(false);
      setLoadFailed(true);
      return;
    }

    const progs = visiblePrograms((progsRes.data ?? []) as Program[], 'program');
    setAllPrograms(progs);
    if (progs.length > 0) setWeekIdx(openingWeekIdx(progs));
    setTodayName(new Date().toLocaleDateString('en-US', { weekday: 'long' }));

    // Track active program for next-week generation. Unchanged rule: the week
    // covering today, else the newest — separate from the week the tab opens on.
    let active: Program | null = weekCoveringToday(progs);
    if (!active && progs.length > 0) active = progs[progs.length - 1];
    setActiveProgram(active);

    const nextNum = active?.week_number ? active.week_number + 1 : null;
    const nextExists = nextNum ? progs.some(p => p.week_number === nextNum) : false;
    if (nextExists) setNextWeekReady(true);

    // Read fresh on every focus so a just-onboarded Pinnacle athlete is
    // recognised without relaunching the app.
    setAthleteTier(((profileRes.data as any)?.tier ?? null) as string | null);

    if (profileRes.data) {
      setTtProfile({
        goal:                  (profileRes.data as any).goal ?? null,
        age:                   (profileRes.data as any).age ?? null,
        preferred_units:       (profileRes.data as any).preferred_units ?? null,
        current_training_days: (profileRes.data as any).current_training_days ?? null,
        rest_days:             (profileRes.data as any).rest_days ?? null,
      });
    }

    const cMap: Record<number, Set<string>> = {};
    const tMap: Record<number, Set<string>> = {};
    const sKeys = new Map<string, HRDetail>();
    for (const log of logsRes.data ?? []) {
      if (!log.week_number || !log.day_name) continue;
      if (!cMap[log.week_number]) cMap[log.week_number] = new Set();
      cMap[log.week_number].add(log.day_name);
      const sName = (log as any).session_name as string | null | undefined;
      const sTime = (log as any).session_time as string | null | undefined;
      if (sName) {
        sKeys.set(`${log.week_number}|${log.day_name}|${sName}|${sTime ?? ''}`, toHRDetail(log));
        sKeys.set(sessionNameKey(log.week_number, log.day_name, sName), toHRDetail(log));
      }
      if (log.log_field) {
        if (!tMap[log.week_number]) tMap[log.week_number] = new Set();
        tMap[log.week_number].add(`${log.day_name}:${log.log_field}`);
      }
    }
    setCompletedMap(cMap);
    setCompletedSessionKeys(sKeys);
    setSavedTrialMap(tMap);
    setLoading(false);
    setResolved(true);
    setShowingCache(false);
    freshShownRef.current = true;
    setLoadFailed(false);
    reportLoadSucceededRef.current();

    // Check if we should generate next week on load
    if (!isEliteRef.current && active && !nextExists && !nextWeekTriggeredRef.current) {
      const activeCompletedCount = (cMap[active.week_number] ?? new Set()).size;
      const pd = profileRes.data as any;
      const trainingDaysCount = pd?.current_training_days != null
        ? (parseInt(pd.current_training_days, 10) || 5)
        : pd?.rest_days != null ? Math.max(1, 7 - pd.rest_days) : 5;
      checkAndGenerateNextWeek(session.user.id, active, activeCompletedCount, trainingDaysCount);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  // A "program ready" notification tap carries openNewestAt (a fresh value per
  // tap). It opens the newest week for this visit only; an ordinary focus opens
  // the current week. Listed as a dependency so a tap that arrives while this
  // tab is already showing still re-runs the load.
  const openNewestAt = route.params?.openNewestAt;
  useFocusEffect(useCallback(() => {
    if (openNewestAt != null && openNewestAt !== handledOpenNewestAtRef.current) {
      handledOpenNewestAtRef.current = openNewestAt;
      openNewestRef.current = true;
    }
    load();
    return () => { openNewestRef.current = false; };
  }, [load, openNewestAt]));

  // Scroll to today's card after loading completes using measured layout positions
  useEffect(() => {
    if (loading || !isViewingCurrentWeek) return;
    const todayIdx = days.findIndex(d => d.day === todayName);
    if (todayIdx < 0) return;
    setTimeout(() => {
      const cardY = dayYOffsets.current[todayName] ?? 0;
      const offset = Math.max(0, dayListY.current + cardY - 20);
      scrollViewRef.current?.scrollTo({ y: offset, animated: true });
    }, 400);
  }, [loading]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <ActivityIndicator color={Colors.accent} style={{ flex: 1 }} />
      </SafeAreaView>
    );
  }

  const currentProgram = allPrograms[weekIdx] ?? null;
  const days           = currentProgram?.program_data?.days ?? [];
  const displayWeekNum = currentProgram?.week_number ?? weekIdx + 1;
  const completedDays  = completedMap[displayWeekNum] ?? new Set<string>();
  const savedTrials    = savedTrialMap[displayWeekNum] ?? new Set<string>();

  const canGoBack    = weekIdx > 0;
  const canGoForward = weekIdx < allPrograms.length - 1;

  // Source of truth: elite tier + zero programs, both read fresh on every focus.
  // Deliberately NOT keyed on awaitingProgram or program_status — those are
  // snapshots taken before setup finishes writing, so they can be stale and
  // would wrongly hide the banner. The empty program list keeps the banner
  // clearing the moment the coach's program lands.
  const isEliteAthlete    = athleteTier === 'elite' || isElite;
  // A failed load with no weeks to show. Checked before the coach-building
  // card, which would otherwise claim a program is being built.
  const showLoadFailed    = loadFailed && allPrograms.length === 0;
  const showCoachBuilding = !showLoadFailed && isEliteAthlete && allPrograms.length === 0;

  const isViewingCurrentWeek = (() => {
    if (!currentProgram?.week_start_date) return false;
    const start = new Date(currentProgram.week_start_date + 'T00:00:00');
    const end   = new Date(start.getTime() + 7 * 86_400_000);
    return new Date() >= start && new Date() < end;
  })();

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          ref={scrollViewRef}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: 60 }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.accent} />}
        >
          <Text style={styles.heading}>MY PROGRAM</Text>

          {generatingNextWeek && (
            <View style={styles.nextWeekBanner}>
              <ActivityIndicator size="small" color={Colors.accent} style={{ marginRight: 10 }} />
              <View>
                <Text style={styles.nextWeekTitle}>Preparing your next week...</Text>
                <Text style={styles.nextWeekSub}>Your coach is reviewing your session data.</Text>
              </View>
            </View>
          )}
          {nextWeekReady && !generatingNextWeek && activeProgram && dismissedReadyWeek !== activeProgram.week_number + 1 && allPrograms.some(p => p.week_number === activeProgram.week_number + 1) && (
            <TouchableOpacity
              style={[styles.nextWeekBanner, styles.nextWeekBannerReady]}
              onPress={() => {
                const readyWeek = activeProgram.week_number + 1;
                AsyncStorage.setItem('dismissed_next_week_banner', String(readyWeek)).catch(() => {});
                setDismissedReadyWeek(readyWeek);
              }}
              activeOpacity={0.8}
            >
              <Feather name="calendar" color={Colors.accent} size={22} style={{ marginRight: 12 }} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.nextWeekTitle, { color: Colors.accent }]}>
                  Week {activeProgram.week_number + 1} is ready.
                </Text>
                <Text style={styles.nextWeekSub}>Tap the arrows above to view it.</Text>
              </View>
              <Feather name="x" color="#8a877f" size={16} />
            </TouchableOpacity>
          )}

          {/* The week selector is meaningless with no program — a Pinnacle
              athlete waiting on their coach would otherwise see a live
              "Week 1" stepper above an empty state. */}
          {!showCoachBuilding && !showLoadFailed && (
          <View style={styles.weekRow}>
            <TouchableOpacity
              onPress={() => { openNewestRef.current = false; setWeekIdx(i => i - 1); }}
              disabled={!canGoBack}
              style={styles.weekArrow}
            >
              <Feather name="chevron-left" color={!canGoBack ? '#333' : Colors.textPrimary} size={28} />
            </TouchableOpacity>
            <View style={{ alignItems: 'center' }}>
              <Text style={styles.weekLabel}>Week {displayWeekNum}</Text>
              {showingCache && (loadFailed
                ? <RefreshFailedLabel onRetry={() => { void load(); }} style={{ marginTop: 1 }} />
                : <Text style={styles.refreshingText}>Refreshing…</Text>)}
            </View>
            <TouchableOpacity
              onPress={() => { openNewestRef.current = false; setWeekIdx(i => i + 1); }}
              disabled={!canGoForward}
              style={styles.weekArrow}
            >
              <Feather name="chevron-right" color={!canGoForward ? '#333' : Colors.textPrimary} size={28} />
            </TouchableOpacity>
          </View>
          )}

          {showLoadFailed ? (
            <LoadFailedCard message="Couldn't load your program. Check your connection." onRetry={() => { void load(); }} />
          ) : showCoachBuilding ? (
            // Hold the card until the coach's name is known, so it never renders
            // "Your coach" and then swaps to the real name a moment later.
            coachResolved ? (
              <View style={styles.coachBuildingCard}>
                <Feather name="target" color={Colors.accent} size={26} />
                <Text style={styles.coachBuildingTitle}>You're all set.</Text>
                <Text style={styles.coachBuildingBody}>
                  {coachName} is building your program personally.
                </Text>
                <Text style={styles.coachBuildingNudge}>
                  In the meantime — connect your Whoop and send {coachName} a message.
                </Text>
              </View>
            ) : (
              <ActivityIndicator color={Colors.accent} style={{ marginTop: 40 }} />
            )
          ) : allPrograms.length === 0 ? (
            // Never claim "no program" over data we haven't fetched yet.
            resolved
              ? <Text style={styles.emptyText}>No program found.</Text>
              : <ActivityIndicator color={Colors.accent} style={{ marginTop: 40 }} />
          ) : days.length === 0 ? (
            <Text style={styles.emptyText}>No days in this week.</Text>
          ) : (
            <View
              style={styles.dayList}
              onLayout={e => { dayListY.current = e.nativeEvent.layout.y; }}
            >
              {days.map(day => {
                console.log('[today check]', day.day, todayName, isViewingCurrentWeek);
                return (
                <View
                  key={day.day}
                  onLayout={e => { dayYOffsets.current[day.day] = e.nativeEvent.layout.y; }}
                >
                  <DayCard
                    day={day}
                    isToday={isViewingCurrentWeek && day.day === todayName}
                    isComplete={completedDays.has(day.day)}
                    userId={userId}
                    programId={currentProgram?.id ?? ''}
                    weekNumber={displayWeekNum}
                    weekStartDate={currentProgram?.week_start_date ?? null}
                    savedTrials={savedTrials}
                    profile={ttProfile}
                    completedSessionKeys={completedSessionKeys}
                    locked={showingCache}
                  />
                </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  heading: {
    color: Colors.textPrimary, fontSize: 24, fontWeight: '800',
    paddingHorizontal: 20, paddingTop: 16, paddingBottom: 8,
  },

  nextWeekBanner: {
    flexDirection: 'row', alignItems: 'center',
    marginHorizontal: 16, marginBottom: 8,
    backgroundColor: Colors.card, borderRadius: 14, padding: 16,
  },
  nextWeekBannerReady: { borderLeftWidth: 3, borderLeftColor: '#e8ff47' },
  nextWeekTitle: { color: Colors.textPrimary, fontSize: 14, fontWeight: '700' },
  nextWeekSub:   { color: Colors.textSecondary, fontSize: 12, marginTop: 2 },

  weekRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 24, paddingVertical: 12,
  },
  weekArrow: { padding: 8 },
  weekLabel: { color: Colors.textPrimary, fontSize: 17, fontWeight: '700', minWidth: 80, textAlign: 'center' },
  refreshingText: { color: Colors.textSecondary, fontSize: 10, marginTop: 1 },

  dayList:      { paddingHorizontal: 16, gap: 10 },
  dayCard:      { backgroundColor: Colors.card, borderRadius: 14, overflow: 'hidden' },
  dayCardToday: { borderLeftWidth: 3, borderLeftColor: Colors.accent },

  dayName:      { color: Colors.textPrimary, fontSize: 15, fontWeight: '700' },

  // Run swap button
  swapBtn:    { borderWidth: 1, borderColor: '#333', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  swapBtnTxt: { color: '#8a877f', fontSize: 12 },

  // Run swap sheet
  swapSheet:            { backgroundColor: Colors.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 24, gap: 12 },
  swapSheetTitle:       { color: Colors.textPrimary, fontSize: 13, fontWeight: '700', letterSpacing: 2, marginBottom: 4 },
  swapOption:           { borderWidth: 1, borderColor: '#333', borderRadius: 12, paddingVertical: 16, paddingHorizontal: 20, alignItems: 'center' as const },
  swapOptionSelected:   { borderColor: Colors.accent },
  swapOptionText:       { color: Colors.textPrimary, fontSize: 15, fontWeight: '600' },
  swapOptionTextSelected: { color: Colors.accent },
  swapCancelBtn:        { alignItems: 'center' as const, paddingVertical: 12, marginTop: 4 },
  swapCancelText:       { color: Colors.textSecondary, fontSize: 14 },

  // Trial / cardio log
  trialCard: {
    backgroundColor: Colors.nested, borderRadius: 10, padding: 14, gap: 10,
    borderLeftWidth: 3, borderLeftColor: Colors.accent,
  },
  trialLabel:      { color: Colors.textPrimary, fontSize: 13, fontWeight: '600' },
  trialInput:      {
    backgroundColor: Colors.card, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 8, paddingHorizontal: 14, paddingVertical: 12,
    color: Colors.textPrimary, fontFamily: Fonts.metric, fontSize: 18,
  },
  trialBtn:        { backgroundColor: Colors.accent, borderRadius: 8, paddingVertical: 13, alignItems: 'center' },
  trialBtnDisabled:{ opacity: 0.45 },
  trialBtnText:    { color: Colors.background, fontSize: 14, fontWeight: '700' },

  trialSavedRow:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  trialSavedValue: { color: Colors.accent, fontFamily: Fonts.metric, fontSize: 20 },
  trialSavedBadge: { color: Colors.green, fontSize: 12, fontWeight: '700' },

  completeConfirm:     { paddingVertical: 8, alignItems: 'center' },
  completeConfirmText: { color: Colors.accent, fontSize: 14, fontWeight: '600' },

  restNote:  { color: Colors.textSecondary, fontSize: 14, fontStyle: 'italic' },
  emptyText: { color: Colors.textSecondary, textAlign: 'center', marginTop: 40, fontSize: 15 },

  // Pinnacle athlete waiting on their coach's program
  coachBuildingCard: {
    marginTop: 24, marginHorizontal: 4, backgroundColor: Colors.card, borderRadius: 16,
    paddingVertical: 26, paddingHorizontal: 22, alignItems: 'center', gap: 12,
    borderLeftWidth: 3, borderLeftColor: Colors.accent,
  },
  coachBuildingTitle: {
    fontFamily: Fonts.metricHeavy, fontSize: 28, color: Colors.textPrimary, letterSpacing: 1,
  },
  coachBuildingBody: {
    color: Colors.textPrimary, fontSize: 15, textAlign: 'center', lineHeight: 22,
  },
  coachBuildingNudge: {
    color: Colors.textSecondary, fontSize: 14, textAlign: 'center', lineHeight: 20,
  },

  // Time trial zone derivation
  ttStatusCard: {
    backgroundColor: Colors.nested, borderRadius: 10, padding: 14,
    borderLeftWidth: 3, borderLeftColor: Colors.green, gap: 10,
  },
  ttRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  ttStatusText: { color: Colors.textSecondary, fontSize: 13, flex: 1 },
  ttSuccessText: { color: Colors.green, fontSize: 13, fontWeight: '700' },
  ttManualEntry: { gap: 10 },
  ttManualRow:   { flexDirection: 'row', gap: 10 },
  ttManualInput: {
    flex: 1, backgroundColor: Colors.card, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10,
    color: Colors.textPrimary, fontFamily: Fonts.metric, fontSize: 15, textAlign: 'center',
  },
  ttManualBtn: {
    backgroundColor: Colors.accent, borderRadius: 8, paddingVertical: 11, alignItems: 'center',
  },

  // Multi-workout selection modal
  ttModalOverlay: {
    flex: 1, backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center', alignItems: 'center', padding: 24,
  },
  ttModalCard: {
    backgroundColor: Colors.nested, borderRadius: 16, padding: 20,
    width: '100%', gap: 14,
  },
  ttModalTitle: { color: Colors.textPrimary, fontSize: 16, fontWeight: '700', marginBottom: 4 },
  ttWorkoutOption: {
    backgroundColor: '#242424', borderRadius: 10, padding: 14,
    borderLeftWidth: 3, borderLeftColor: Colors.accent, gap: 4,
  },
  ttWorkoutTime:   { color: Colors.textPrimary, fontSize: 15, fontWeight: '700' },
  ttWorkoutDetail: { color: Colors.textSecondary, fontSize: 13 },
  ttModalSkipBtn:  { paddingVertical: 8, alignItems: 'center' },
  ttModalSkipText: { color: Colors.textSecondary, fontSize: 13, textDecorationLine: 'underline' },
});
