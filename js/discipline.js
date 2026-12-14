/**
 * discipline.js — energy matching, point ledger, leisure-lockout state machine
 * and the deterministic 1-tap reroute algorithm.
 */

import {
  getState, getConfig, saveConfig, setDiscipline, upsert, upsertMany, removeRecord, getRecord,
  batch, uid, todayStr, addDays
} from './store.js';
import {
  playBuzz, playClick, playChord, playUiTick, confettiBurst, lockoutSlam,
  toast, toastQuip, quip
} from './audio-fx.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function entry(delta, reason, blockId = null) {
  return { timestamp: new Date().toISOString(), delta, reason, blockId };
}

export function getTodayBlocks() {
  const today = todayStr();
  return getState().blocks
    .filter((block) => block.date === today)
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
}

export function matchesEnergy(block, energy) {
  return block.energyWindow === energy;
}

export function countMissedCoreToday() {
  return getTodayBlocks().filter((b) => b.status === 'missed' && b.domain !== 'leisure').length;
}

export function countCompletedCoreToday() {
  return getTodayBlocks().filter((b) => b.status === 'completed' && b.domain !== 'leisure').length;
}

function countRemainingCoreToday() {
  return getTodayBlocks().filter((b) => b.domain !== 'leisure' && (b.status === 'pending' || b.status === 'active')).length;
}

function unlockLeisureBlocks() {
  const locked = getState().blocks.filter(
    (b) => b.date === todayStr() && b.domain === 'leisure' && b.status === 'locked'
  );
  if (locked.length) {
    return upsertMany('blocks', locked.map((b) => ({ ...b, status: 'pending' })));
  }
  return Promise.resolve();
}

function lockLeisureBlocks() {
  const leisure = getState().blocks.filter(
    (b) => b.date === todayStr() && b.domain === 'leisure' &&
      b.status !== 'completed' && b.status !== 'missed' && b.status !== 'locked'
  );
  if (leisure.length) {
    return upsertMany('blocks', leisure.map((b) => ({ ...b, status: 'locked' })));
  }
  return Promise.resolve();
}

function maybeAdvanceStreak() {
  const blocks = getTodayBlocks();
  const core = blocks.filter((b) => b.domain !== 'leisure');
  if (core.length && core.every((b) => b.status === 'completed')) {
    return { streakDays: getState().discipline.streakDays + 1 };
  }
  return null;
}

/** Mark a block missed: deduct points, raise debt, reset streak on 2+ core misses, lock leisure. */
export async function markMissed(blockId, reason = 'Missed block called out') {
  const block = getRecord('blocks', blockId);
  if (!block) { toast('That block ghosted the database first. Nothing to miss.', 'bad'); return null; }
  if (block.status === 'missed') { toast('Already missed. Double jeopardy is not a thing, champ.', 'bad'); return null; }
  if (block.status === 'completed') { toast('Already completed. Miss that ghost some other time.', 'bad'); return null; }

  const current = getState().discipline;
  const penalty = Math.max(15, Math.round((Number(block.disciplineWeight) || 10) * 1.5));
  const coreMisses = countMissedCoreToday() + (block.domain !== 'leisure' ? 1 : 0);
  const next = {
    points: clamp(current.points - penalty, 0, 10000),
    debtPoints: current.debtPoints + 15,
    streakDays: coreMisses >= 2 ? 0 : current.streakDays,
    leisureLocked: true,
    ledger: [entry(-penalty, `${reason}: ${block.title}`, block.id), ...current.ledger].slice(0, 100)
  };

  try {
    await batch(async () => {
      await upsert('blocks', { ...block, status: 'missed', missRefunded: false });
      await lockLeisureBlocks();
      await setDiscipline(next);
    });
  } catch (error) {
    console.error('[LifeOS] markMissed persist failed', error);
    toast('The miss was real, the save was not. Try again, failure enthusiast.', 'bad');
    throw error;
  }

  playBuzz();
  toast(`${quip('miss')} ${quip('locked')} (-${penalty} PTS // DEBT +15)`, 'bad');
  document.querySelectorAll('[data-lockout], .lockout-badge, .consequence-banner').forEach((node) => lockoutSlam(node));
  return next;
}

/** Reverse the base miss penalty when a missed one-time task is postponed. */
export async function refundMissPenalty(block) {
  if (!block || block.status !== 'missed' || block.missRefunded) return false;
  const penalty = Math.max(15, Math.round((Number(block.disciplineWeight) || 10) * 1.5));
  const current = getState().discipline;
  const debtPoints = Math.max(0, current.debtPoints - 15);
  const unlocked = current.leisureLocked && debtPoints === 0;
  await batch(async () => {
    await setDiscipline({
      points: clamp(current.points + penalty, 0, 10000),
      debtPoints,
      leisureLocked: unlocked ? false : current.leisureLocked,
      ledger: [entry(penalty, `Miss reversed: ${block.title}`, block.id), ...current.ledger].slice(0, 100)
    });
    if (unlocked) await unlockLeisureBlocks();
  });
  playUiTick();
  toast(`${quip('update')} (+${penalty} PTS // DEBT -15)`, 'good');
  return true;
}

/** Delete a block; if it was missed, the miss penalty is refunded too. */
export async function deleteBlockWithRefund(blockId) {
  const block = getRecord('blocks', blockId);
  if (!block) return { deleted: false, refunded: false };
  const wasMissed = block.status === 'missed' && !block.missRefunded;
  await removeRecord('blocks', blockId);
  const refunded = wasMissed ? await refundMissPenalty(block) : false;
  return { deleted: true, refunded };
}

/** Delete a roadmap plus every task linked to it; missed linked tasks get their penalty reversed. */
export async function deleteRoadmapWithCleanup(roadmapId) {
  const roadmap = getRecord('roadmaps', roadmapId);
  if (!roadmap) return { deleted: false, tasksDeleted: 0, refunded: 0 };
  const linked = getState().blocks.filter((block) => block.roadmapId === roadmapId);
  let refunded = 0;
  for (const block of linked) {
    const result = await deleteBlockWithRefund(block.id);
    if (result.refunded) refunded += 1;
  }
  await removeRecord('roadmaps', roadmapId);
  return { deleted: true, tasksDeleted: linked.length, refunded };
}

/** Complete a block, burn debt and unlock leisure when the debt reaches zero. */
export async function completeBlock(blockId, options = {}) {
  const block = getRecord('blocks', blockId);
  if (!block) { toast('That block vanished before you could finish it. Spooky.', 'bad'); return null; }
  if (block.status === 'completed') { toast('Already done. Trying to farm it twice? Bold.', 'bad'); return null; }
  if (block.status === 'locked') { toastQuip('locked', 'bad', 'Locked means locked.'); return null; }
  if (block.status === 'missed' && !options.late) { toastQuip('miss', 'bad', 'Already missed. Use the late pass if you must.'); return null; }

  const current = getState().discipline;
  const late = Boolean(options.late);
  const baseDebtCut = block.isRecoveryTask ? 15 : 10;
  const debtCut = late ? Math.floor(baseDebtCut / 2) : baseDebtCut;
  const debtPoints = Math.max(0, current.debtPoints - debtCut);
  const unlocked = current.leisureLocked && debtPoints === 0;
  const reward = late ? 0 : (block.isRecoveryTask ? 5 : 2);
  const streakPatch = late ? null : (maybeAdvanceStreak() || {});

  try {
    await batch(async () => {
      await upsert('blocks', { ...block, status: 'completed', completedAt: new Date().toISOString() });
      await setDiscipline({
        points: Math.min(100, current.points + reward),
        debtPoints,
        leisureLocked: unlocked ? false : current.leisureLocked,
        streakDays: streakPatch?.streakDays ?? current.streakDays,
        ledger: [entry(reward, `${late ? 'Late completion (half momentum)' : 'Completed'}${block.isRecoveryTask && !late ? ' recovery' : ''}: ${block.title}`, block.id), ...current.ledger].slice(0, 100)
      });
      if (unlocked) await unlockLeisureBlocks();
    });
  } catch (error) {
    console.error('[LifeOS] completeBlock persist failed', error);
    toast('Finished it, then failed to save it. Peak performance.', 'bad');
    throw error;
  }

  playClick();
  if (unlocked) {
    playChord();
    confettiBurst({ particleCount: 120 });
    toastQuip('unlock', 'good', 'LEISURE UNLOCKED');
  } else if (streakPatch?.streakDays) {
    playChord();
    confettiBurst({ particleCount: 60 });
    toast(`${quip('streak')} (STREAK ${streakPatch.streakDays})`, 'good');
  } else if (late) {
    toastQuip('late', 'good', 'LATE PASS // HALF MOMENTUM');
  } else {
    toastQuip(block.isRecoveryTask ? 'recovery' : 'complete', 'good');
  }
  return { block, unlocked };
}

/** Deterministic priority: deadline proximity -> discipline weight -> energy alignment. */
function priorityScore(block, energy) {
  let proximity = 0;
  if (block.roadmapId) {
    const roadmap = getRecord('roadmaps', block.roadmapId);
    if (roadmap?.deadline) {
      const days = Math.ceil((new Date(roadmap.deadline).getTime() - Date.now()) / 86400000);
      proximity = Math.max(0, 60 - Math.max(0, days) * 2);
    }
  }
  const weight = (Number(block.disciplineWeight) || 0) * 2;
  const alignment = block.energyWindow === energy ? 20 : 0;
  const domainBoost = block.domain === 'leisure' ? -1000 : 0;
  return proximity + weight + alignment + domainBoost;
}

/** 1-tap deterministic reflow of today's pending queue. */
export async function rerouteDay(options = {}) {
  const config = getConfig();
  const energy = options.energy || config.currentEnergyLevel || 'peak';
  const capacity = Number(options.capacityMinutes) || 420;
  const today = todayStr();
  const tomorrow = addDays(today, 1);

  const pending = getTodayBlocks().filter((b) => b.status === 'pending' && b.domain !== 'leisure');
  const ranked = pending
    .map((block) => ({ block, score: priorityScore(block, energy) }))
    .sort((a, b) => b.score - a.score || (a.block.order ?? 99) - (b.block.order ?? 99));

  let total = ranked.reduce((sum, item) => sum + (Number(item.block.durationMinutes) || 30), 0);
  const deferred = [];
  while (total > capacity && ranked.length > 0) {
    // Lowest priority item first; prefer deferring Low-energy work.
    let index = ranked.length - 1;
    const lowIndex = ranked.findIndex((item) => item.block.energyWindow === 'low');
    if (lowIndex !== -1) index = lowIndex;
    const [item] = ranked.splice(index, 1);
    total -= Number(item.block.durationMinutes) || 30;
    deferred.push(item.block);
  }

  const updates = [];
  ranked.forEach((item, index) => updates.push({ ...item.block, order: index + 1 }));
  deferred.forEach((block) => updates.push({ ...block, date: tomorrow, order: 90 + updates.length }));

  await batch(async () => { await upsertMany('blocks', updates); });

  playUiTick();
  toast(`${quip('reroute')} (${ranked.length} locked in${deferred.length ? ` // ${deferred.length} deferred` : ''})`);
  return { kept: ranked.map((item) => item.block.id), deferred: deferred.map((b) => b.id) };
}

/** AI tool entry point: points, debt, lockout and mandatory recovery injection. */
export async function applyDisciplineAction(args = {}) {
  const current = getState().discipline;
  const delta = Number(args.deltaPoints) || 0;
  const shouldLock = Boolean(args.lockLeisure);
  const reason = args.reason || 'AI tactical ruling';

  let points = clamp(current.points + delta, 0, 10000);
  let debtPoints = current.debtPoints;
  if (delta < 0) debtPoints += Math.abs(delta);
  if (delta > 0 && current.leisureLocked) debtPoints = Math.max(0, debtPoints - delta);

  const leisureLocked = shouldLock ? true : (current.leisureLocked && debtPoints > 0);
  const unlocked = current.leisureLocked && !leisureLocked;
  const recoveryTitle = typeof args.addRecoveryTask === 'string'
    ? args.addRecoveryTask
    : args.addRecoveryTask ? 'Recovery protocol — clear the debt' : null;

  await batch(async () => {
    await setDiscipline({
      points, debtPoints, leisureLocked,
      ledger: [entry(delta, reason, null), ...current.ledger].slice(0, 100)
    });
    if (leisureLocked) await lockLeisureBlocks();
    else if (unlocked) await unlockLeisureBlocks();
    if (recoveryTitle) {
      await upsert('blocks', {
        id: uid('blk'), date: todayStr(), title: recoveryTitle, domain: 'growth',
        energyWindow: 'low', durationMinutes: 20, status: 'pending', roadmapId: null,
        disciplineWeight: 10, isRecoveryTask: true, order: 80
      });
    }
  });

  if (delta < 0 || leisureLocked) {
    playBuzz();
    document.querySelectorAll('[data-lockout], .lockout-badge, .consequence-banner').forEach((node) => lockoutSlam(node));
  }
  else { playChord(); if (unlocked) confettiBurst({ particleCount: 100 }); }
  toast(`${quip(delta < 0 || leisureLocked ? 'miss' : 'update')} (${delta >= 0 ? '+' : ''}${delta} PTS // ${reason})`, delta < 0 ? 'bad' : 'good');
  return { points, debtPoints, leisureLocked };
}

/** Infer a due time from the user's real completion rhythm for this energy tier. */
/** Recurring tasks have no clock time: they mature at 23:30 on their day. */
export function recurringMissAt(block, graceMs) {
  const recurrence = block.recurrence || 'once';
  if (recurrence !== 'daily' && recurrence !== 'weekly') return null;
  if (recurrence === 'weekly' && Array.isArray(block.weekDays) && block.weekDays.length) {
    const weekday = (new Date(`${block.date}T00:00:00`).getDay() + 6) % 7;
    if (!block.weekDays.includes(weekday)) return null;
  }
  return new Date(`${block.date}T23:30:00`).getTime() + graceMs;
}

function effectiveMissAt(block, graceMs) {
  const recurring = recurringMissAt(block, graceMs);
  if (recurring !== null || (block.recurrence === 'daily' || block.recurrence === 'weekly')) return recurring;
  const due = new Date(block.dueAt || predictDueAt(block)).getTime();
  return Number.isNaN(due) ? null : due + graceMs;
}

export function predictDueAt(block) {
  if (block.dueAt) return block.dueAt;
  if (block.recurrence === 'daily' || block.recurrence === 'weekly') {
    return new Date(`${block.date}T23:30:00`).toISOString();
  }
  const state = getState();
  const related = state.discipline.ledger
    .filter((item) => item.blockId && /completed/i.test(item.reason))
    .map((item) => ({ item, source: getRecord('blocks', item.blockId) }))
    .filter(({ source }) => source &&
      source.energyWindow === block.energyWindow &&
      Math.abs((source.durationMinutes || 30) - (block.durationMinutes || 30)) <= 20)
    .map(({ item }) => {
      const date = new Date(item.timestamp);
      return date.getHours() + date.getMinutes() / 60;
    })
    .sort((a, b) => a - b);

  const hour = related.length >= 3
    ? related[Math.floor(related.length / 2)]
    : ({ peak: 12, steady: 17, low: 21 }[block.energyWindow] ?? 17);
  const date = new Date(`${block.date}T00:00:00`);
  date.setHours(Math.floor(hour), Math.round((hour % 1) * 60), 0, 0);
  date.setTime(date.getTime() + (Number(block.durationMinutes) || 30) * 60000);
  // Freshly created work must not be born overdue; push unknown deadlines to tomorrow.
  if (date.getTime() <= Date.now() && block.date === todayStr()) date.setDate(date.getDate() + 1);
  return date.toISOString();
}

/** Self-healing invariant: while leisure is locked, today's leisure blocks must be locked. */
export async function enforceLeisureLock() {
  if (!getState().discipline.leisureLocked) return [];
  const today = todayStr();
  const offenders = getState().blocks.filter((block) =>
    block.date === today && block.domain === 'leisure' &&
    ['pending', 'active'].includes(block.status));
  if (offenders.length) {
    await upsertMany('blocks', offenders.map((block) => ({ ...block, status: 'locked' })));
  }
  return offenders.map((block) => block.id);
}

/** Catch-up audit: auto-miss overdue work and escalate unresolved misses. */
export async function auditMisses() {
  const config = getConfig();
  if (!config.autoMissEnabled) return { marked: [], escalated: [] };
  const now = Date.now();
  const grace = (Number(config.missGraceMinutes) || 30) * 60000;
  const marked = [];
  const escalated = [];

  const inferred = getState().blocks
    .filter((block) => ['pending', 'active'].includes(block.status) && !block.dueAt)
    .map((block) => ({ ...block, dueAt: predictDueAt(block) }));
  if (inferred.length) await upsertMany('blocks', inferred);

  await enforceLeisureLock();

  // Dynamic deadline: a missed one-time task postponed into the future is no longer missed.
  const resurrectSources = getState().blocks
    .filter((block) => block.status === 'missed' &&
      (block.recurrence || 'once') === 'once' &&
      block.dueAt && new Date(block.dueAt).getTime() > now);
  const resurrected = resurrectSources
    .map((block) => ({ ...block, status: 'pending', missLevel: 0, lastEscalatedAt: null, missRefunded: true }));
  if (resurrected.length) {
    await upsertMany('blocks', resurrected);
    for (const source of resurrectSources) await refundMissPenalty(source);
  }

  for (const block of getState().blocks) {
    if (!['pending', 'active'].includes(block.status)) continue;
    const due = effectiveMissAt(block, grace);
    if (due !== null && now > due) {
      try {
        await markMissed(block.id, 'AUTO-MISS // predicted deadline passed');
        marked.push(block.id);
      } catch (error) {
        console.error('[LifeOS] auto-miss failed for block', block.id, error);
      }
    }
  }

  let dailyEscalations = getState().discipline.ledger
    .filter((item) => /AUTO-ESCALATION/.test(item.reason) &&
      new Date(item.timestamp).toDateString() === new Date().toDateString()).length;
  const cap = Number(config.maxDailyEscalations) || 3;

  for (const block of getState().blocks) {
    if (block.status !== 'missed' || dailyEscalations >= cap) continue;
    const level = (Number(block.missLevel) || 0) + 1;
    if (level > cap) continue;
    const due = effectiveMissAt(block, grace);
    if (due === null) continue;
    const threshold = due + level * (Number(config.missEscalationHours) || 4) * 3600000;
    if (now < threshold) continue;
    const penalty = Math.max(5, Math.round((Number(block.disciplineWeight) || 10) * 0.4));
    await batch(async () => {
      const current = getState().discipline;
      await setDiscipline({
        points: clamp(current.points - penalty, 0, 10000),
        debtPoints: current.debtPoints + 5,
        leisureLocked: true,
        ledger: [entry(-penalty, `AUTO-ESCALATION L${level}: ${block.title}`, block.id), ...current.ledger].slice(0, 100)
      });
      await upsert('blocks', { ...block, missLevel: level, lastEscalatedAt: new Date().toISOString() });
    });
    escalated.push(block.id);
    dailyEscalations += 1;
  }
  return { marked, escalated };
}

function setsLoggedOn(workout, date) {
  return (workout.history || [])
    .filter((item) => item.date === date)
    .reduce((sum, item) => sum + (Number(item.sets) || 0), 0);
}

export function isExerciseDoneOn(workout, date = todayStr()) {
  const target = Number(workout.targetSets) || 3;
  return target > 0 && setsLoggedOn(workout, date) >= target;
}

export function isExerciseDoneToday(workout) {
  return isExerciseDoneOn(workout, todayStr());
}

/** Distinct days on which one exercise met its set target, all-time. */
export function exerciseCompletionDays(workout) {
  const target = Number(workout.targetSets) || 3;
  if (target <= 0) return 0;
  const byDay = {};
  for (const item of workout.history || []) {
    byDay[item.date] = (byDay[item.date] || 0) + (Number(item.sets) || 0);
  }
  return Object.values(byDay).filter((sets) => sets >= target).length;
}

export function totalExerciseCompletions() {
  return getState().workouts.reduce((sum, workout) => sum + exerciseCompletionDays(workout), 0);
}

export const TRAINING_DAILY_CAP = 30;

/**
 * Dynamic per-log momentum (multiplicative, replaces the old flat +1):
 * POINTS = clamp(round(10 × S × R × W), 3, 10), capped at 30 training pts/day.
 * S = cumulative sets today capped at 3, /3. R/W are relative to the user's
 * own history for this exercise; bodyweight is the maximum weight factor.
 */
export async function awardTrainingPoints(workout, logEntry = {}) {
  const sets = Math.max(0, Number(logEntry.sets) || 0);
  const reps = Math.max(0, Number(logEntry.reps) || 0);
  if (sets <= 0) return 0;
  const bodyweight = Boolean(logEntry.bodyweight ?? workout.isBodyweight);
  const weight = bodyweight ? null : (Number(logEntry.weightKg) || 0);

  const today = todayStr();
  const current = getState().discipline;
  const alreadyToday = current.ledger
    .filter((item) => item.timestamp.slice(0, 10) === today &&
      /^Training logged:/.test(item.reason))
    .reduce((sum, item) => sum + Math.max(0, item.delta), 0);
  const remainingCap = TRAINING_DAILY_CAP - alreadyToday;
  if (remainingCap <= 0) return 0;

  const cumulativeSets = setsLoggedOn(workout, today) + sets;
  const S = Math.min(cumulativeSets, 3) / 3;
  const maxReps = Math.max(1, reps, ...(workout.history || []).map((h) => Number(h.reps) || 0));
  const R = 0.35 + 0.65 * Math.min(1, reps / maxReps);
  const maxKg = Math.max(1, weight || 0,
    ...(workout.history || []).map((h) => (h.bodyweight ? 0 : (Number(h.weightKg) || 0))));
  const W = bodyweight ? 1 : 0.35 + 0.65 * Math.min(1, weight / maxKg);

  let points = Math.round(10 * S * R * W);
  points = clamp(points, 3, 10);
  points = Math.min(points, remainingCap);
  if (points <= 0) return 0;

  const load = bodyweight ? 'BODYWEIGHT' : `${weight}kg`;
  await setDiscipline({
    points: Math.min(10000, current.points + points),
    ledger: [entry(points, `Training logged: ${workout.name} (${sets}×${reps} @ ${load})`, null), ...current.ledger].slice(0, 100)
  });
  return points;
}

/** Subtle momentum: +1 ledger point the first time a book is finished. */
export async function awardBookCompletion(book) {
  if (!book || book.momentumAwarded) return false;
  const current = getState().discipline;
  await setDiscipline({
    points: Math.min(10000, current.points + 1),
    ledger: [entry(1, `Book finished: ${book.title}`, null), ...current.ledger].slice(0, 100)
  });
  return true;
}

/** Daily training completion: a workout counts as done when target sets are logged. */
export function trainingStatsFor(date = todayStr()) {
  const workouts = getState().workouts;
  const total = workouts.length;
  let done = 0;
  let loggedSets = 0;
  for (const workout of workouts) {
    const sets = (workout.history || [])
      .filter((item) => item.date === date)
      .reduce((sum, item) => sum + (Number(item.sets) || 0), 0);
    loggedSets += sets;
    if (sets >= (Number(workout.targetSets) || 3)) done += 1;
  }
  const remaining = Math.max(0, total - done);
  return {
    total, done, remaining, loggedSets,
    ratio: total ? remaining / total : 0,
    percent: total ? Math.round((remaining / total) * 100) : 0
  };
}

/** End-of-day training audit: penalties scale with the % of exercises left and streak. */
export async function auditTrainingMisses() {
  const config = getConfig();
  if (!config.autoMissEnabled) return { audited: [], skipped: true };
  const today = todayStr();
  let cursor = config.lastTrainingAuditDate;
  if (!cursor) {
    await saveConfig({ lastTrainingAuditDate: today, trainingMissStreak: 0 });
    return { audited: [], initialized: true };
  }
  if (cursor >= today) return { audited: [] };

  const results = [];
  let date = addDays(cursor, 1);
  let guard = 0;
  while (date < today && guard < 30) {
    const stats = trainingStatsFor(date);
    if (!stats.total || stats.remaining === 0) {
      await saveConfig({ lastTrainingAuditDate: date, trainingMissStreak: 0 });
      results.push({ date, cleared: true });
    } else {
      const streak = (Number(getConfig().trainingMissStreak) || 0) + 1;
      const multiplier = Math.min(3, 1 + 0.5 * (streak - 1));
      const penalty = Math.max(4, Math.round(12 * stats.ratio * multiplier));
      const debt = Math.max(3, Math.round(10 * stats.ratio * multiplier));
      await batch(async () => {
        const current = getState().discipline;
        await setDiscipline({
          points: clamp(current.points - penalty, 0, 10000),
          debtPoints: current.debtPoints + debt,
          leisureLocked: true,
          ledger: [entry(-penalty,
            `TRAINING-MISS ${stats.percent}% // ${stats.remaining}/${stats.total} EXERCISES // STREAK ${streak}`, null),
            ...current.ledger].slice(0, 100)
        });
      });
      await saveConfig({ lastTrainingAuditDate: date, trainingMissStreak: streak });
      playBuzz();
      toast(`${quip('training')} (${stats.percent}% LEFT // -${penalty} PTS // DEBT +${debt})`, 'bad');
      results.push({ date, percent: stats.percent, penalty, debt, streak });
    }
    date = addDays(date, 1);
    guard += 1;
  }
  return { audited: results };
}

/** Visual damage level: 0–15, derived from debt, misses, overdue time and escalations. */
export function getDamage() {
  const state = getState();
  const config = getConfig();
  const now = Date.now();
  const debt = state.discipline.debtPoints || 0;
  const missedEntries = state.discipline.ledger.filter((item) =>
    /miss/i.test(item.reason) && now - new Date(item.timestamp).getTime() < 7 * 86400000).length;
  const grace = (Number(config.missGraceMinutes) || 30) * 60000;
  let overdue = 0;
  for (const block of state.blocks) {
    if (block.status !== 'missed') continue;
    const due = effectiveMissAt(block, grace);
    if (due === null) continue;
    overdue += Math.max(0, now - due) / 3600000;
  }
  const escalations = state.discipline.ledger.filter((item) =>
    /AUTO-ESCALATION/.test(item.reason) &&
    new Date(item.timestamp).toDateString() === new Date().toDateString()).length;
  const training = trainingStatsFor();
  const base =
    0.42 * Math.min(debt / 45, 1) +
    0.23 * Math.min(missedEntries / 6, 1) +
    0.25 * Math.min(overdue / 48, 1) +
    0.10 * Math.min(escalations / (Number(config.maxDailyEscalations) || 3), 1);
  const score = clamp(
    0.8 * base +
    0.12 * training.ratio +
    0.08 * Math.min((Number(config.trainingMissStreak) || 0) / 5, 1),
    0, 1
  );
  const step = Math.min(15, Math.floor(score * 16));
  return {
    score,
    step,
    level: step >= 12 ? 'severe' : step >= 9 ? 'high' : step >= 6 ? 'mid' : step >= 3 ? 'low' : 'none',
    debt, missedEntries, overdueHours: Math.round(overdue)
  };
}

/** Flip the current energy level (persisted in localStorage via store config). */
export async function setEnergy(level) {
  if (!['peak', 'steady', 'low'].includes(level)) return;
  saveConfig({ currentEnergyLevel: level });
  playUiTick();
}
