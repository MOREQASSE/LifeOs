/**
 * discipline.js — energy matching, point ledger, leisure-lockout state machine
 * and the deterministic 1-tap reroute algorithm.
 */

import {
  getState, getConfig, saveConfig, setDiscipline, upsert, upsertMany, getRecord,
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
  if (!block || block.status === 'missed' || block.status === 'completed') return null;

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

  await batch(async () => {
    await upsert('blocks', { ...block, status: 'missed' });
    await lockLeisureBlocks();
    await setDiscipline(next);
  });

  playBuzz();
  toast(`${quip('miss')} ${quip('locked')} (-${penalty} PTS // DEBT +15)`, 'bad');
  document.querySelectorAll('[data-lockout], .lockout-badge, .consequence-banner').forEach((node) => lockoutSlam(node));
  return next;
}

/** Complete a block, burn debt and unlock leisure when the debt reaches zero. */
export async function completeBlock(blockId) {
  const block = getRecord('blocks', blockId);
  if (!block || ['completed', 'missed', 'locked'].includes(block.status)) return null;

  const current = getState().discipline;
  const debtPoints = Math.max(0, current.debtPoints - (block.isRecoveryTask ? 15 : 10));
  const unlocked = current.leisureLocked && debtPoints === 0;
  const reward = block.isRecoveryTask ? 5 : 2;
  const streakPatch = maybeAdvanceStreak() || {};

  await batch(async () => {
    await upsert('blocks', { ...block, status: 'completed' });
    await setDiscipline({
      points: Math.min(100, current.points + reward),
      debtPoints,
      leisureLocked: unlocked ? false : current.leisureLocked,
      streakDays: streakPatch.streakDays ?? current.streakDays,
      ledger: [entry(reward, `Completed${block.isRecoveryTask ? ' recovery' : ''}: ${block.title}`, block.id), ...current.ledger].slice(0, 100)
    });
    if (unlocked) await unlockLeisureBlocks();
  });

  playClick();
  if (unlocked) {
    playChord();
    confettiBurst({ particleCount: 120 });
    toastQuip('unlock', 'good', 'LEISURE UNLOCKED');
  } else if (streakPatch.streakDays) {
    playChord();
    confettiBurst({ particleCount: 60 });
    toast(`${quip('streak')} (STREAK ${streakPatch.streakDays})`, 'good');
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

/** Flip the current energy level (persisted in localStorage via store config). */
export async function setEnergy(level) {
  if (!['peak', 'steady', 'low'].includes(level)) return;
  saveConfig({ currentEnergyLevel: level });
  playUiTick();
}
