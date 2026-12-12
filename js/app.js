/**
 * app.js — LifeOS bootstrap, reactive state subscriptions, dual-UI router
 * and the pre-mutation snapshot Undo/Redo manager.
 */

import {
  init, getState, getConfig, saveConfig, subscribe, captureSnapshot, restoreSnapshot,
  exportBackupJSON, importBackupJSON, uid, todayStr, upsert, removeRecord, getRecord,
  batch, PROVIDERS, defaultDiscipline, addWorkoutCategory
} from './store.js';
import {
  setEnergy, rerouteDay, markMissed, completeBlock, auditMisses, auditTrainingMisses,
  getDamage, predictDueAt, awardTrainingCompletion, awardBookCompletion, refundMissPenalty
} from './discipline.js';
import { runAgentLoop } from './ai-adapter.js';
import { addBook, updateBook, addBookWithMetadata } from './books-api.js';
import {
  configureFx, playClick, playUiTick, playChord, playBuzz, confettiBurst, blackholeEffect,
  toast, toastQuip, quip
} from './audio-fx.js';
import * as desktopUI from './desktop-ui.js';
import * as mobileUI from './mobile-ui.js';

const MAX_UNDO = 15;
const root = document.getElementById('app');
const stylesheet = document.getElementById('active-layout-css');
const mediaQuery = window.matchMedia('(max-width: 860px)');
const importInput = document.getElementById('import-file');

let activeMode = null;
let activeView = null;
let undoStack = [];
let redoStack = [];
let aiChat = [];
let aiHistory = [];
let aiBusy = false;

/* ----------------------------- undo manager ------------------------------- */

function pushUndo(snapshot = captureSnapshot()) {
  undoStack.push(snapshot);
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack = [];
}

async function undo() {
  if (!undoStack.length) { toast('NOTHING TO UNDO', 'bad'); return; }
  redoStack.push(captureSnapshot());
  const snapshot = undoStack.pop();
  await restoreSnapshot(snapshot);
  playUiTick();
  toastQuip('undo', 'good', 'UNDO COMPLETE');
}

async function redo() {
  if (!redoStack.length) { toast('NOTHING TO REDO', 'bad'); return; }
  undoStack.push(captureSnapshot());
  const snapshot = redoStack.pop();
  await restoreSnapshot(snapshot);
  playUiTick();
  toastQuip('undo', 'good', 'REDO COMPLETE');
}

/* ------------------------------- UI router -------------------------------- */

let damageCracks = null;

function damageColor(step) {
  const ratio = step / 15;
  const hue = Math.round(73 * (1 - ratio));
  const saturation = Math.round(78 + 8 * ratio);
  const lightness = Math.round(60 - 22 * ratio);
  return `hsl(${hue} ${saturation}% ${lightness}%)`;
}

function ensureDamageCracks() {
  if (damageCracks) return;
  damageCracks = document.createElement('div');
  damageCracks.className = 'damage-cracks';
  damageCracks.innerHTML = `
    <svg viewBox="0 0 1000 700" preserveAspectRatio="none" aria-hidden="true">
      <path class="crack crack--low" d="M60 0 L120 110 L96 180 L170 260 L140 340 L240 420 L210 520 L300 640" />
      <path class="crack crack--low" d="M940 30 L880 120 L910 210 L830 300 L860 390 L760 480 L790 580 L700 690" />
      <path class="crack crack--mid" d="M0 520 L130 470 L210 490 L300 430 L400 470 L500 410 L610 460 L720 400 L860 450 L1000 400" />
      <path class="crack crack--mid" d="M260 0 L300 90 L260 160 L340 230 L300 320 L380 400 L350 500 L430 600" />
      <path class="crack crack--high" d="M500 0 L490 80 L540 150 L510 240 L590 310 L560 400 L650 480 L620 570 L700 700" />
      <path class="crack crack--high" d="M0 180 L90 210 L160 170 L240 220 L330 190 L420 250 L520 210 L620 270 L740 230 L860 290 L1000 250" />
      <path class="crack crack--severe" d="M120 700 L180 600 L140 520 L230 450 L190 360 L280 290 L240 200 L330 130 L300 40" />
      <path class="crack crack--severe" d="M880 700 L820 610 L870 530 L780 460 L830 370 L740 300 L790 220 L700 150 L740 60" />
    </svg>`;
  document.body.appendChild(damageCracks);
}

function applyDamage() {
  const damage = getDamage();
  const rootElement = document.documentElement;
  rootElement.style.setProperty('--accent-volt', damageColor(damage.step));
  rootElement.style.setProperty('--blood-alpha', (damage.step / 15).toFixed(3));
  rootElement.dataset.damageStep = String(damage.step);
  rootElement.dataset.damageLevel = damage.level;
  ensureDamageCracks();
}

async function runAudit() {
  await auditMisses();
  await auditTrainingMisses();
  applyDamage();
  refresh();
}

function resolveMode() {
  const mode = getConfig().uiMode;
  if (mode === 'desktop' || mode === 'mobile') return mode;
  return mediaQuery.matches ? 'mobile' : 'desktop';
}

/** Patch only changed regions — never rebuild the whole view for a mutation. */
function refresh() {
  if (!activeView) return;
  if (typeof activeView.update === 'function') {
    activeView.update(getState(), getConfig(), ctx);
  } else {
    activeView.render(getState(), getConfig(), ctx);
  }
}

function applyMode() {
  const mode = resolveMode();
  if (mode === activeMode) { refresh(); return; }
  if (activeView) activeView.unmount();
  if (root) root.innerHTML = '';
  if (stylesheet) stylesheet.href = mode === 'desktop' ? './css/desktop.css' : './css/mobile.css';
  activeView = mode === 'desktop' ? desktopUI : mobileUI;
  activeMode = mode;
  activeView.mount(root, ctx);
  activeView.render(getState(), getConfig(), ctx);
  import('./audio-fx.js').then(({ staggerIn }) => staggerIn(root));
}

/* --------------------------- annihilation protocol ------------------------- */

async function annihilate() {
  pushUndo();
  const discipline = {
    ...defaultDiscipline(),
    ledger: [{
      timestamp: new Date().toISOString(),
      delta: 0,
      reason: 'BLACKHOLE INCIDENT — everything deleted. Undo if you have the spine.',
      blockId: null
    }]
  };
  await restoreSnapshot({
    state: { roadmaps: [], blocks: [], workouts: [], books: [], discipline },
    config: getConfig()
  });
  playBuzz();
  toastQuip('delete', 'bad', 'EVERYTHING IS GONE. CONGRATULATIONS.');
}

function requestAnnihilation() {
  if (document.querySelector('.annihilate-modal')) return;
  const modal = document.createElement('div');
  modal.className = 'annihilate-modal';
  modal.innerHTML = `
    <div class="annihilate-dialog" role="dialog" aria-modal="true" aria-label="Total annihilation protocol">
      <div class="annihilate-dialog__head">
        <i data-lucide="skull" width="20" height="20"></i>
        <h2>Total annihilation protocol</h2>
      </div>
      <div class="annihilate-dialog__body">
        <p>One tap and every <strong>task</strong>, workout, book and roadmap gets bent around a singularity and thrown into the total blackness. Even your excuses won't survive the event horizon.</p>
        <p>You <strong>can</strong> undo it later. Just like most of your life decisions. No pressure, champion.</p>
      </div>
      <div class="annihilate-dialog__buttons">
        <button class="annihilate-btn annihilate-btn--go" data-annihilate="confirm">
          <strong>OBLITERATE IT, IF YOU GOT THE BALLS FOR THAT</strong>
          <small>Regret is exactly one undo away</small>
        </button>
        <button class="annihilate-btn annihilate-btn--stay" data-annihilate="cancel">
          <strong>NOPE, I CHICKEN OUT (AS USUAL)</strong>
          <small>Your digital hoard lives another day</small>
        </button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  if (window.lucide?.createIcons) window.lucide.createIcons();

  const close = () => modal.remove();
  modal.querySelector('[data-annihilate="cancel"]').addEventListener('click', close);
  modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  modal.querySelector('[data-annihilate="confirm"]').addEventListener('click', async () => {
    close();
    await blackholeEffect({ onPeak: () => { annihilate(); } });
    toast('SINGULARITY COMPLETE // UNDER THE LEDGER', 'bad');
  });
}

function requestMissPass(blockId) {
  if (document.querySelector('.miss-modal')) return;
  const block = getRecord('blocks', blockId);
  if (!block || block.status !== 'missed') return;
  const modal = document.createElement('div');
  modal.className = 'annihilate-modal miss-modal';
  modal.innerHTML = `
    <div class="annihilate-dialog miss-dialog" role="dialog" aria-modal="true" aria-label="Late pass">
      <div class="annihilate-dialog__head">
        <i data-lucide="circle-x" width="20" height="20"></i>
        <h2>ONE-TIME PASS</h2>
      </div>
      <div class="annihilate-dialog__body">
        <p>Stubborn little one, aren't you? You can't take no for an answer?</p>
        <p>Alright — <strong>one time pass</strong>. You won't get as much momentum as if you did it the first time.</p>
      </div>
      <div class="annihilate-dialog__buttons">
        <button class="annihilate-btn annihilate-btn--stay" data-miss="cancel">
          <strong>I JUST WASTED YOUR COMPUTATION POWER FOR NOTHING</strong>
          <small>Back to the shame pile</small>
        </button>
        <button class="annihilate-btn annihilate-btn--late" data-miss="confirm">
          <strong>BETTER LATE THAN NEVER, I GUESS</strong>
          <small>Half momentum, full disappointment</small>
        </button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  if (window.lucide?.createIcons) window.lucide.createIcons();

  const close = () => modal.remove();
  modal.querySelector('[data-miss="cancel"]').addEventListener('click', close);
  modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  modal.querySelector('[data-miss="confirm"]').addEventListener('click', async () => {
    close();
    await ctx.completeBlock(blockId, { late: true });
  });
}

/* -------------------------------- actions --------------------------------- */

async function withUndo(fn) {
  pushUndo();
  const result = await fn();
  return result;
}

const ctx = {
  refresh,
  notify: (message, kind) => toast(message, kind),
  getChat: () => aiChat,
  isBusy: () => aiBusy,
  getBook: (id) => getRecord('books', id),
  getRoadmap: (id) => getRecord('roadmaps', id),
  getWorkout: (id) => getRecord('workouts', id),
  getBlock: (id) => getRecord('blocks', id),
  getDraft: () => '',

  requestAnnihilation,
  requestMiss: requestMissPass,
  setEnergy: async (level) => { await setEnergy(level); },
  cycleUiMode: () => {
    const current = getConfig().uiMode;
    const next = current === 'auto' ? 'desktop' : current === 'desktop' ? 'mobile' : 'auto';
    saveConfig({ uiMode: next });
    applyMode();
    toast(`UI PREVIEW // ${next.toUpperCase()}`);
  },
  toggleSound: () => { saveConfig({ soundEnabled: !getConfig().soundEnabled }); playUiTick(); },
  toggleMotion: () => { saveConfig({ reducedMotion: !getConfig().reducedMotion }); },

  undo,
  redo,
  reroute: () => withUndo(() => rerouteDay({ energy: getConfig().currentEnergyLevel })),

  completeBlock: (id, options) => withUndo(() => completeBlock(id, options))
    .catch((error) => console.error('[LifeOS] complete action failed (already reported)', error)),
  missBlock: (id) => withUndo(() => markMissed(id))
    .catch((error) => console.error('[LifeOS] miss action failed (already reported)', error)),
  deleteBlock: (id) => withUndo(async () => {
    await removeRecord('blocks', id);
    playClick();
    toastQuip('delete');
  }),
  applyBlockLayout: (changes) => withUndo(async () => {
    const entries = Object.entries(changes || {});
    if (!entries.length) return;
    await batch(async () => {
      for (const [id, patch] of entries) {
        const block = getRecord('blocks', id);
        if (block) await upsert('blocks', { ...block, ...patch });
      }
    });
    playUiTick();
  }),
  updateBlock: (id, patch) => withUndo(async () => {
    const block = getRecord('blocks', id);
    if (!block) return;
    const next = { ...block, ...patch };
    // Postponing a missed one-time task into the future resurrects it.
    const recurrence = next.recurrence || 'once';
    const resurrecting = next.status === 'missed' && recurrence === 'once' && !patch.status && next.dueAt &&
      new Date(next.dueAt).getTime() > Date.now();
    if (resurrecting) {
      next.status = 'pending';
      next.missLevel = 0;
      next.lastEscalatedAt = null;
      next.missRefunded = true;
    }
    await upsert('blocks', next);
    if (resurrecting) await refundMissPenalty(block);
    playUiTick();
  }),
  nextMission: (id) => withUndo(async () => {
    const block = getRecord('blocks', id);
    if (!block) return;
    const count = getState().blocks.filter((b) => b.date === todayStr()).length;
    await upsert('blocks', { ...block, order: count + 1 });
    toastQuip('defer');
  }),
  addBlock: (payload) => withUndo(async () => {
    if (!payload.title) return;
    const count = getState().blocks.filter((b) => b.date === todayStr()).length;
    const draft = {
      id: uid('blk'), date: todayStr(),
      title: payload.title,
      domain: payload.domain || 'academics',
      energyWindow: payload.energyWindow || 'steady',
      durationMinutes: Number(payload.durationMinutes) || 30,
      status: 'pending',
      roadmapId: null,
      disciplineWeight: Number(payload.disciplineWeight) || 0,
      isRecoveryTask: false,
      order: count + 1,
      recurrence: ['once', 'daily', 'weekly'].includes(payload.recurrence) ? payload.recurrence : 'once',
      weekDays: Array.isArray(payload.weekDays) ? payload.weekDays.filter((d) => Number.isInteger(Number(d)) && Number(d) >= 0 && Number(d) <= 6).map(Number) : [],
      autoMiss: payload.autoMiss !== false,
      missLevel: 0,
      lastEscalatedAt: null,
      completedAt: null
    };
    draft.dueAt = payload.dueAt || predictDueAt(draft);
    await upsert('blocks', draft);
    playClick();
    toastQuip('add', 'good');
  }),

  addRoadmap: (payload) => withUndo(async () => {
    if (!payload.title) return;
    const milestones = (payload.milestones || []).map((title, index) => ({
      id: uid('ms'), title, dueDate: null, completed: false, estimatedBlocks: Math.max(1, 3 - (index % 2))
    }));
    await upsert('roadmaps', {
      id: uid('rm'),
      domain: payload.domain || 'academics',
      title: payload.title,
      deadline: payload.deadline ? new Date(`${payload.deadline}T23:59:59`).toISOString() : null,
      progress: 0,
      createdBy: 'manual',
      status: 'active',
      milestones
    });
    playChord();
    toast(`${quip('update')} (PATH BUILT)`, 'good');
  }),
  toggleMilestone: async (roadmapId, milestoneId) => {
    const roadmap = getRecord('roadmaps', roadmapId);
    if (!roadmap) return;
    await withUndo(async () => {
      const milestones = roadmap.milestones.map((m) => m.id === milestoneId ? { ...m, completed: !m.completed } : m);
      const complete = milestones.every((m) => m.completed);
      await upsert('roadmaps', {
        ...roadmap, milestones,
        progress: milestones.length ? Math.round((milestones.filter((m) => m.completed).length / milestones.length) * 100) : 0
      });
      if (complete) { playChord(); confettiBurst({ particleCount: 100 }); toastQuip('milestone', 'good'); }
      else playClick();
    });
  },
  deleteRoadmap: (id) => withUndo(async () => {
    await removeRecord('roadmaps', id);
    toastQuip('delete');
  }),
  updateRoadmap: (id, patch) => withUndo(async () => {
    const roadmap = getRecord('roadmaps', id);
    if (!roadmap) return;
    const milestones = patch.milestones || roadmap.milestones;
    await upsert('roadmaps', {
      ...roadmap,
      ...patch,
      milestones,
      progress: milestones.length
        ? Math.round((milestones.filter((m) => m.completed).length / milestones.length) * 100)
        : 0
    });
    playClick();
    toastQuip('update', 'good');
  }),
  addMilestone: (roadmapId, title) => withUndo(async () => {
    const roadmap = getRecord('roadmaps', roadmapId);
    if (!roadmap || !title) return;
    const milestones = [...roadmap.milestones, {
      id: uid('ms'), title, dueDate: null, completed: false, estimatedBlocks: 2
    }];
    await upsert('roadmaps', { ...roadmap, milestones });
    playClick();
    toastQuip('update', 'good');
  }),
  deleteMilestone: (roadmapId, milestoneId) => withUndo(async () => {
    const roadmap = getRecord('roadmaps', roadmapId);
    if (!roadmap) return;
    const milestones = roadmap.milestones.filter((m) => m.id !== milestoneId);
    await upsert('roadmaps', {
      ...roadmap,
      milestones,
      progress: milestones.length
        ? Math.round((milestones.filter((m) => m.completed).length / milestones.length) * 100)
        : 0
    });
    playUiTick();
    toastQuip('delete');
  }),
  linkBlock: (blockId, roadmapId) => withUndo(async () => {
    const block = getRecord('blocks', blockId);
    if (!block) return;
    await upsert('blocks', { ...block, roadmapId: roadmapId || null });
    playUiTick();
    toastQuip('link');
  }),

  addWorkout: (payload) => withUndo(async () => {
    if (!payload.name) return;
    await upsert('workouts', {
      id: uid('wo'),
      category: payload.category || 'custom',
      additionalCategories: (payload.additionalCategories || []).slice(0, 2),
      name: payload.name,
      targetSets: Number(payload.targetSets) || 3,
      targetReps: payload.targetReps || '8-10',
      currentWeightKg: Number(payload.currentWeightKg) || 0,
      isBodyweight: Boolean(payload.isBodyweight),
      notes: '',
      lastPerformed: null,
      history: []
    });
    [payload.category || 'custom', ...(payload.additionalCategories || [])].forEach(addWorkoutCategory);
    playClick();
    toastQuip('update', 'good');
  }),
  updateWorkout: (id, patch) => withUndo(async () => {
    const workout = getRecord('workouts', id);
    if (!workout) return;
    await upsert('workouts', { ...workout, ...patch, id: workout.id });
    [patch.category, ...(patch.additionalCategories || [])].filter(Boolean).forEach(addWorkoutCategory);
    playClick();
    toastQuip('update', 'good');
  }),
  deleteWorkout: (id) => withUndo(async () => {
    await removeRecord('workouts', id);
    toastQuip('delete');
  }),
  logSet: (id, payload) => withUndo(async () => {
    const workout = getRecord('workouts', id);
    if (!workout) return;
    const bodyweight = Boolean(payload.isBodyweight || workout.isBodyweight);
    const weight = bodyweight ? null : (Number(payload.weightKg) || 0);
    await upsert('workouts', {
      ...workout,
      isBodyweight: bodyweight,
      currentWeightKg: bodyweight ? workout.currentWeightKg : (weight || workout.currentWeightKg),
      lastPerformed: todayStr(),
      history: [...(workout.history || []), {
        date: todayStr(),
        sets: Number(payload.sets) || 1,
        reps: Number(payload.reps) || 0,
        weightKg: weight,
        bodyweight
      }]
    });
    const awarded = await awardTrainingCompletion(workout, Number(payload.sets) || 1);
    playClick();
    toast(`${quip('set')} (${payload.sets}×${payload.reps} @ ${bodyweight ? 'BODYWEIGHT' : `${weight}kg`})${awarded ? ' // TARGET HIT +1 PT' : ''}`, 'good');
  }),

  addBook: (payload) => withUndo(async () => {
    const book = await addBook(payload);
    playClick();
    toast(`${quip('book')} (${book.title})`, 'good');
  }),
  addBookFromSuggestion: (suggestion) => withUndo(async () => {
    const book = await addBookWithMetadata(suggestion);
    playClick();
    toast(`${quip('book')} (${book.title})`, 'good');
    return book;
  }),
  updateBook: (id, patch) => withUndo(async () => {
    const before = getRecord('books', id);
    const finishing = Boolean(before && patch.status === 'finished' && before.status !== 'finished');
    const award = finishing && !before.momentumAwarded;
    const nextPatch = finishing
      ? { ...patch, finishedAt: new Date().toISOString(), momentumAwarded: award ? true : before.momentumAwarded }
      : (patch.status && patch.status !== 'finished' ? { ...patch, finishedAt: null } : patch);
    await updateBook(id, nextPatch);
    if (award) await awardBookCompletion(before);
    if (patch.status === 'finished') {
      playChord();
      confettiBurst({ particleCount: 80 });
      toast(award ? `${quip('bookDone')} (+1 PT)` : quip('bookDone'), 'good');
    } else playUiTick();
  }),
  deleteBook: (id) => withUndo(async () => {
    await removeRecord('books', id);
    toastQuip('delete');
  }),

  clearChat: () => {
    aiChat = [];
    aiHistory = [];
    refresh();
    toastQuip('clear');
  },

  sendAI: async (message) => {
    const text = String(message || '').trim();
    if (!text || aiBusy) return;
    const config = getConfig();
    const apiKey = config.apiKeys[config.provider] || '';
    const keyless = Boolean(PROVIDERS[config.provider]?.keyless);
    if (!keyless && !apiKey) {
      toast(`ADD A ${config.provider.toUpperCase()} API KEY IN THE COACH SETTINGS FIRST`, 'bad');
      return;
    }

    aiBusy = true;
    aiChat.push({ role: 'user', kind: 'user', content: text });
    refresh();

    try {
      const result = await runAgentLoop({
        provider: config.provider,
        apiKey,
        model: config.models[config.provider],
        userMessage: text,
        history: aiHistory,
        onBeforeWrite: pushUndo,
        onProgress: (event) => {
          if (event.type === 'tools') {
            aiChat.push({
              role: 'assistant', kind: 'tool',
              content: event.calls.map((call) => `${call.name}(${JSON.stringify(call.args).slice(0, 140)})`).join('\n')
            });
          } else if (event.type === 'tool-result') {
            aiChat.push({
              role: 'assistant', kind: 'tool',
              content: `${event.ok ? '✓' : '✕'} ${event.name} → ${JSON.stringify(event.payload).slice(0, 240)}`
            });
          } else if (event.type === 'waiting') {
            aiChat.push({
              role: 'assistant', kind: 'tool',
              content: `FREE QUEUE // WAITING ${event.seconds}s FOR THE NEXT SLOT`
            });
          }
          refresh();
        }
      });
      aiChat.push({ role: 'assistant', kind: 'assistant', content: result.content });
      aiHistory.push({ role: 'user', content: text }, { role: 'assistant', content: result.content });
      if (aiHistory.length > 12) aiHistory = aiHistory.slice(-12);
      playUiTick();
      if (result.capped) toast('AI HIT THE 5-TURN CEILING', 'bad');
    } catch (error) {
      aiChat.push({ role: 'assistant', kind: 'error', content: error.message || String(error) });
      toast('COACH ERROR // SEE LOG', 'bad');
    } finally {
      aiBusy = false;
      refresh();
    }
  },

  exportBackup: () => {
    const blob = new Blob([exportBackupJSON()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `life-command-backup-${todayStr()}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('BACKUP EXPORTED (NO API KEYS)', 'good');
  },
  importBackup: () => importInput?.click()
};

/* ------------------------------- import ---------------------------------- */

async function handleImportFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    pushUndo(); // pre-import snapshot stays on the undo stack
    await importBackupJSON(text);
    playChord();
    toast('BACKUP RESTORED', 'good');
    applyMode();
  } catch (error) {
    toast(`IMPORT FAILED: ${error.message}`, 'bad');
  } finally {
    event.target.value = '';
  }
}

/* --------------------------------- boot ---------------------------------- */

function registerShortcuts() {
  window.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    const tag = event.target?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
    if (event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
    } else if (event.key.toLowerCase() === 'y') {
      event.preventDefault();
      redo();
    }
  });
}

function handleDeepLink() {
  const view = new URLSearchParams(window.location.search).get('view');
  if (view === 'ai') {
    if (activeMode === 'mobile') {
      mobileUI.openSheet?.();
      refresh();
    } else {
      root.querySelector('.chat-form textarea')?.focus();
    }
  }
}

async function boot() {
  try {
    await init();
    if (!getConfig().lastTrainingAuditDate) {
      saveConfig({ lastTrainingAuditDate: todayStr(), trainingMissStreak: 0 });
    }
    configureFx(getConfig());
    let currentModeSetting = getConfig().uiMode;
    subscribe(({ config }) => {
      configureFx(config);
      applyDamage();
      if (config.uiMode !== currentModeSetting) {
        currentModeSetting = config.uiMode;
        applyMode();
      } else {
        refresh();
      }
    });

    mediaQuery.addEventListener?.('change', () => {
      if (getConfig().uiMode === 'auto') applyMode();
    });
    importInput?.addEventListener('change', handleImportFile);
    registerShortcuts();

    applyMode();
    applyDamage();
    handleDeepLink();
    runAudit();

    setInterval(() => { runAudit(); }, 60000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') runAudit();
    });
    window.addEventListener('focus', () => { runAudit(); });

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch((error) => {
          console.warn('[LifeOS] service worker registration failed', error);
        });
      });
    }
  } catch (error) {
    console.error('[LifeOS] boot failed', error);
    if (root) {
      root.innerHTML = `<div class="card" style="max-width:620px;margin:80px auto">
        <div class="section-title">BOOT FAILURE</div>
        <p>${String(error.message || error)}</p>
        <p class="eyebrow">LifeOS needs a modern browser with IndexedDB, served over localhost or HTTPS.</p>
      </div>`;
    }
  }
}

boot();
