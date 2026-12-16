/**
 * app.js — LifeOS bootstrap, reactive state subscriptions, dual-UI router
 * and the pre-mutation snapshot Undo/Redo manager.
 */

import {
  init, getState, getConfig, saveConfig, subscribe, captureSnapshot, restoreSnapshot,
  exportBackupJSON, importBackupJSON, uid, todayStr, upsert, upsertMany, removeRecord, getRecord,
  batch, PROVIDERS, defaultDiscipline, addWorkoutCategory
} from './store.js';
import {
  setEnergy, rerouteDay, markMissed, completeBlock, auditMisses, auditTrainingMisses,
  getDamage, predictDueAt, awardTrainingPoints, awardBookCompletion, refundMissPenalty, deleteBlockWithRefund, deleteRoadmapWithCleanup
} from './discipline.js';
import { runAgentLoop } from './ai-adapter.js';
import { buildMilestoneBlocks } from './tools.js';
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
const MAX_CHAT_EDITS = 3;

/* ----------------------------- undo manager ------------------------------- */

const UNDO_STORAGE_KEY = 'lcc_undo_v1';
const PERSISTED_UNDO_KEEP = 5;
let mutationChain = Promise.resolve();

function loadUndoStacks() {
  try {
    const parsed = JSON.parse(localStorage.getItem(UNDO_STORAGE_KEY) || 'null');
    if (!parsed) return;
    const valid = (list) => Array.isArray(list)
      ? list.filter((snap) => snap && typeof snap === 'object' && snap.state).slice(-MAX_UNDO)
      : [];
    undoStack = valid(parsed.undo);
    redoStack = valid(parsed.redo);
  } catch (_) { /* corrupted stacks start empty */ }
}

function persistUndoStacks() {
  for (const keep of [PERSISTED_UNDO_KEEP, 3, 1]) {
    try {
      localStorage.setItem(UNDO_STORAGE_KEY, JSON.stringify({
        undo: undoStack.slice(-keep),
        redo: redoStack.slice(-keep)
      }));
      return;
    } catch (_) { /* quota: retry with fewer snapshots */ }
  }
  try { localStorage.removeItem(UNDO_STORAGE_KEY); } catch (_) { /* noop */ }
}

loadUndoStacks();

function pushUndo(snapshot = captureSnapshot()) {
  undoStack.push(snapshot);
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack = [];
  persistUndoStacks();
}

function enqueueMutation(fn) {
  const run = mutationChain.then(fn);
  mutationChain = run.catch(() => {});
  return run;
}

async function undo() {
  return enqueueMutation(async () => {
    if (!undoStack.length) { toast('NOTHING TO UNDO', 'bad'); return; }
    const snapshot = undoStack[undoStack.length - 1];
    const current = captureSnapshot();
    try {
      await restoreSnapshot(snapshot);
    } catch (error) {
      console.error('[LifeOS] undo restore failed', error);
      toast('UNDO FAILED — SNAPSHOT KEPT', 'bad');
      return;
    }
    undoStack.pop();
    redoStack.push(current);
    if (redoStack.length > MAX_UNDO) redoStack.shift();
    persistUndoStacks();
    playUiTick();
    toastQuip('undo', 'good', 'UNDO COMPLETE');
  });
}

async function redo() {
  return enqueueMutation(async () => {
    if (!redoStack.length) { toast('NOTHING TO REDO', 'bad'); return; }
    const snapshot = redoStack[redoStack.length - 1];
    const current = captureSnapshot();
    try {
      await restoreSnapshot(snapshot);
    } catch (error) {
      console.error('[LifeOS] redo restore failed', error);
      toast('REDO FAILED — SNAPSHOT KEPT', 'bad');
      return;
    }
    redoStack.pop();
    undoStack.push(current);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    persistUndoStacks();
    playUiTick();
    toastQuip('undo', 'good', 'REDO COMPLETE');
  });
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
  const before = captureSnapshot();
  const misses = await auditMisses();
  const training = await auditTrainingMisses();
  if (misses.marked.length || misses.escalated.length || training.audited?.length) {
    pushUndo(before);
  }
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
  if (onboarding?.close) onboarding.close(false);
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
        <button type="button" class="miss-close" data-miss="cancel" aria-label="Close" title="Close">✕</button>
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

  const close = () => {
    document.removeEventListener('keydown', onKey);
    modal.remove();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) { close(); return; }
    const action = event.target.closest('[data-miss]')?.dataset.miss;
    if (action === 'cancel') close();
    else if (action === 'confirm') {
      close();
      ctx.completeBlock(blockId, { late: true });
    }
  });
}

/* ------------------------------- onboarding ------------------------------- */

const ONBOARDING_STEPS = {
  desktop: [
    {
      target: '.deck-topbar',
      title: 'WELCOME TO LifeOS',
      body: 'Congratulations, you downloaded a personality. This tour explains your drill sergeant, accountant, and shame-on-demand interface. The sample tasks, books and workouts are training wheels. Try to keep up — the tour will not.'
    },
    {
      target: '.energy-switch',
      title: 'ENERGY, NOT CLOCKS',
      body: 'Forget rigid schedules. Set your current energy: PEAK for heavy thinking and compound lifts, STEADY for structured work, LOW for maintenance. Matching blocks light up. Drag tasks between lanes later — yes, we will get there.'
    },
    {
      target: '[data-region="mission"]',
      title: 'CURRENT MISSION',
      body: 'One block at a time, coward. COMPLETE it, DEFER it, or MISS it and accept the consequences. Missed cards get a LATE PASS button — half momentum, full sarcasm. The DELETE ALL button hiding down here ends this tour.'
    },
    {
      target: '[data-region="timeline"]',
      title: 'KANBAN OF REGRET',
      body: 'Drag cards between PEAK, STEADY and LOW. The ghost lifts, siblings FLIP aside, drop to commit — one atomic, undoable move. The little P/S/L pips do the same job for people who fear commitment.'
    },
    {
      target: '[data-region="rail-discipline"]',
      title: 'THE LEDGER OF SHAME',
      body: 'Points, streak, debt. Miss work past its due time (plus 30 minutes grace) and the app auto-misses you — even while closed — then escalates every 4 hours. Leisure locks until debt clears. As damage grows, green buttons BLEED red and the glass cracks. No, there is no calm mode. You asked for this.'
    },
    {
      target: '[data-region="rail-momentum"]',
      title: 'MOMENTUM = RECEIPTS',
      body: 'Hover any bar to see exactly where every point came from — which task you ghosted, which exercise paid you, which book you actually finished. No mystery numbers. Your dignity may now be audited.'
    },
    {
      target: '[data-region="rail-quick"]',
      title: 'SHORTCUTS, GENIUS',
      body: 'Quick Access tiles jump straight to Today, Paths, Split and Books. Because scrolling back and forth like a confused pigeon was apparently not a viable productivity system.'
    },
    {
      target: '[data-region="rail-bodymap"]',
      title: 'YOUR BODY, GRADED',
      body: 'Front and back in one map. Colour runs red → orange → yellow → blue → green by training quality: sets, reps, weight — bodyweight counts as optimal load. Hover for the name pointer, tap a part to filter the split matrix. The head grades your mind: study blocks, finished books in full, books in progress at a quarter.'
    },
    {
      target: '#ws-roadmaps',
      title: 'PATHS ARE SKELETONS',
      body: 'Roadmaps hold short milestones only. The detail lives in linked daily blocks — link any task to a path from its card dropdown, edit everything with the pencil, and let the AI generate decomposed daily tasks from milestone details. Paragraphs belong in novels, not roadmaps.'
    },
    {
      target: '#ws-training',
      title: 'SPLIT MATRIX',
      body: 'Pick up to three muscles per exercise from the cascading dropdowns. Log a set and the card turns green for the day. Bodyweight is a checkbox beside Weight (Kg) in edit forms only — cards just read Body. Four-plus sets in a session gets the recovery warning, because junk volume is just cosplay.'
    },
    {
      target: '#ws-books',
      title: 'TYPE. CLICK. READ (MAYBE)',
      body: 'Start typing a title and live matches appear below with covers — top four, real time, Arabic included. Click one and it saves with its cover. Finished books turn green, pay +1 momentum, and feed your reading axis and Mind score. Buying is not reading, genius.'
    },
    {
      target: '[data-region="dock-switch"]',
      title: 'TWO BRAINS',
      body: 'AI COACH chats and executes. MANUAL ENTRY is instant quick-create for blocks, paths, lifts and books. Pick based on effort remaining, which we both know is a finite resource.'
    },
    {
      target: '.dock-settings',
      title: 'BYOK — BRING YOUR OWN KEY',
      body: 'Everything AI lives behind this fold. BYOK means your keys stay in this browser only — never uploaded, never in backups. The default brain is Pollinations: free, keyless, zero setup, and roughly one reply per 45 seconds like a sloth with a modem. Which brings us to the upgrade menu.'
    },
    {
      target: '.dock-settings__body',
      openDetails: '.dock-settings',
      title: 'PICK YOUR BRAIN',
      body: 'Provider dropdown, then a model dropdown — no typing model names like a medieval scribe. Pollinations: openai-fast, free and slow. Recommended first: GROQ — free key, blazing fast, tool-capable models like openai/gpt-oss-120b. Gemini brings stable flash picks; OpenRouter has a live catalog refresh with hundreds of models. Paste key, hit TEST CONNECTION, watch the status line tell the truth, then SAVE.'
    },
    {
      target: '.mission__nuke',
      title: 'NOW. DELETE. EVERYTHING.',
      body: 'Final exam: click DELETE ALL in the bottom-right of Current Mission. A blackhole will eat every task, workout, book and roadmap — plucked live from the UI. The confirmation will mock you either way. Undo exists if you wimp out. Click it, legend. Your real save file starts now.'
    }
  ],
  mobile: [
    {
      target: '.status-strip',
      title: 'WELCOME TO LifeOS',
      body: 'Congratulations, you downloaded a personality. This pocket drill sergeant runs your tasks, training, reading and discipline. Sample life included. Try to keep up — the tour will not.'
    },
    {
      target: '.energy-seg',
      title: 'ENERGY, NOT CLOCKS',
      body: 'Tap PEAK, STEADY or LOW to match your actual brain battery. Matching tasks highlight. No rigid timetable, no excuses about the 9 AM slot.'
    },
    {
      target: '.hero-mission',
      title: 'CURRENT MISSION',
      body: 'Giant buttons for giant cowardice and giant wins. COMPLETE, REROUTE or MISS. Missed cards offer a LATE PASS — half momentum, full sarcasm. Your future DELETE ALL button lives here too.'
    },
    {
      target: '.consequence-banner',
      title: 'CONSEQUENCES, VISIBLE',
      body: 'Debt locks leisure until core work or recovery tasks clear it. Miss past the due time and the app auto-misses you, escalates every 4 hours, and the green UI literally bleeds and cracks. There is no calm mode. You asked for this.'
    },
    {
      target: '.thumb-bar',
      title: 'THUMB HQ',
      body: 'Bottom bar: Today, Paths (roadmaps you can edit and link tasks to), Gym/Books (multi-muscle exercises, green when logged today, live book search with covers), and AI Coach. Everything important is one thumb away.'
    },
    {
      target: '.ai-fab',
      title: 'AI COACH + MANUAL BUILD',
      body: 'Tap AI for the slide-up coach. Switch at the top between AI COACH (plans, reroutes, logs, queues — full auto, undo-backed) and MANUAL BUILD (instant quick forms). BYOK settings sit BELOW the prompts — next step opens them for you, because apparently tapping is hard.'
    },
    {
      target: '.ai-fab',
      title: 'BYOK — BRING YOUR OWN KEY',
      body: 'Your keys live only in this browser — never uploaded, never in backups. Default brain: Pollinations, free and keyless with zero setup, at roughly one reply per 45 seconds. Functional. Asthmatic. Next step: the upgrade menu.'
    },
    {
      target: '.sheet-settings',
      openSheet: true,
      openDetails: '.sheet-settings',
      title: 'PICK YOUR BRAIN',
      body: 'Provider dropdown, then model dropdown — no typing names like a medieval scribe. Pollinations: openai-fast, free and slow. Recommended first: GROQ — free key, blazing fast, tool-capable (openai/gpt-oss-120b). Gemini for stable flash picks; OpenRouter with live catalog refresh. Paste key, TEST, SAVE. The status line does not lie — unlike your last excuses.'
    },
    {
      target: '.hero-nuke',
      title: 'NOW. DELETE. EVERYTHING.',
      body: 'Final exam: tap DELETE ALL at the bottom-right of the mission card. A blackhole eats every task, workout, book and roadmap live from the UI. The confirmation mocks you both ways. Undo exists if you wimp out. Click it, legend — your real save starts now.'
    }
  ]
};

let onboarding = null;

function clearOnboardingHighlight() {
  if (!onboarding?.target) return;
  const { element, prevPosition, prevZIndex } = onboarding.target;
  element.classList.remove('onboarding-target');
  element.style.position = prevPosition;
  element.style.zIndex = prevZIndex;
  onboarding.target = null;
}

function positionOnboardingPanel(target) {
  const panel = onboarding?.panel;
  if (!panel) return;
  const prevRect = onboarding.hasPositioned ? panel.getBoundingClientRect() : null;
  const flipFromPrev = () => {
    if (!prevRect) return;
    const next = panel.getBoundingClientRect();
    const dx = Math.round(prevRect.left - next.left);
    const dy = Math.round(prevRect.top - next.top);
    if ((dx || dy) && panel.animate) {
      panel.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: 320, easing: 'cubic-bezier(.22,.61,.36,1)' }
      );
    }
  };
  panel.classList.remove('is-positioned', 'is-top');
  panel.style.left = '';
  panel.style.top = '';
  panel.style.width = '';
  if (!target) return;

  const rect = target.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  if (activeMode === 'mobile') {
    // Bottom sheet by default; flip to the top when it overlaps the target less there.
    const ph = panel.offsetHeight;
    const overlapAt = (top) => {
      const oy = Math.max(0, Math.min(top + ph, rect.bottom) - Math.max(top, rect.top));
      return oy * rect.width;
    };
    const topOverlap = overlapAt(12);
    const bottomOverlap = overlapAt(vh - 78 - ph);
    panel.classList.toggle('is-top', topOverlap < bottomOverlap);
    flipFromPrev();
    onboarding.hasPositioned = true;
    return;
  }

  panel.classList.add('is-positioned');
  const margin = 12;
  const gap = 16;
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;

  // Prefer the widest comfortable panel that still clears the target entirely.
  let best = null;
  for (const width of [420, 360, 300, 270]) {
    panel.style.width = `${width}px`;
    const pw = panel.offsetWidth;
    const ph = panel.offsetHeight;
    const clampX = (x) => Math.max(margin, Math.min(Math.max(margin, vw - pw - margin), x));
    const clampY = (y) => Math.max(margin, Math.min(Math.max(margin, vh - ph - margin), y));
    const candidates = centerX < vw / 2
      ? [
        { x: rect.right + gap, y: centerY - ph / 2 },
        { x: clampX(centerX - pw / 2), y: rect.bottom + gap },
        { x: rect.left - pw - gap, y: centerY - ph / 2 },
        { x: clampX(centerX - pw / 2), y: rect.top - ph - gap }
      ]
      : [
        { x: rect.left - pw - gap, y: centerY - ph / 2 },
        { x: clampX(centerX - pw / 2), y: rect.bottom + gap },
        { x: rect.right + gap, y: centerY - ph / 2 },
        { x: clampX(centerX - pw / 2), y: rect.top - ph - gap }
      ];
    const overlapArea = (x, y) => {
      const ox = Math.max(0, Math.min(x + pw, rect.right) - Math.max(x, rect.left));
      const oy = Math.max(0, Math.min(y + ph, rect.bottom) - Math.max(y, rect.top));
      return ox * oy;
    };
    const scored = candidates.map((c) => ({ x: clampX(c.x), y: clampY(c.y), area: 0 }));
    scored.forEach((c) => { c.area = overlapArea(c.x, c.y); });
    const perfect = scored.find((c) => c.area === 0 &&
      c.x >= margin && c.y >= margin && c.x + pw <= vw - margin && c.y + ph <= vh - margin);
    const chosen = perfect || scored.reduce((a, b) => (b.area < a.area ? b : a), scored[0]);
    if (!best || (chosen.area === 0 && best.area > 0) || (chosen.area > 0 && chosen.area < best.area)) {
      best = { ...chosen, width };
    }
    if (perfect) break;
  }
  panel.style.width = `${best.width}px`;
  panel.style.left = `${best.x}px`;
  panel.style.top = `${best.y}px`;
  flipFromPrev();
  onboarding.hasPositioned = true;
}

function showOnboardingStep(index) {
  const steps = ONBOARDING_STEPS[activeMode] || ONBOARDING_STEPS.desktop;
  onboarding.index = Math.max(0, Math.min(index, steps.length - 1));
  const step = steps[onboarding.index];
  clearOnboardingHighlight();

  if (step.openSheet) {
    mobileUI.openSheet?.();
    refresh();
  }
  if (step.openDetails) {
    document.querySelector(step.openDetails)?.setAttribute('open', '');
  }

  const element = step.target ? document.querySelector(step.target) : null;
  const isLast = onboarding.index === steps.length - 1;
  if (element) {
    const tall = element.getBoundingClientRect().height > window.innerHeight * 0.45;
    const block = isLast ? 'center' : (activeMode === 'mobile' || tall ? 'start' : 'center');
    element.scrollIntoView({ block, behavior: 'smooth' });
    onboarding.target = {
      element,
      prevPosition: element.style.position,
      prevZIndex: element.style.zIndex
    };
    if (getComputedStyle(element).position === 'static') element.style.position = 'relative';
    element.style.zIndex = '9001';
    element.classList.add('onboarding-target');
  }

  onboarding.title.textContent = step.title;
  onboarding.body.textContent = step.body;
  onboarding.counter.textContent = `STEP ${onboarding.index + 1} / ${steps.length}`;
  onboarding.backBtn.disabled = onboarding.index === 0;
  onboarding.nextBtn.textContent = onboarding.index === steps.length - 1
    ? 'FINE. TAKE ME TO THE BUTTON'
    : 'NEXT, OBVIOUSLY';
  if (onboarding.panelInner && !onboarding.reducedMotion) {
    const dir = onboarding.index >= (onboarding.prevIndex ?? 0) ? 1 : -1;
    onboarding.panelInner.animate(
      [
        { opacity: 0, transform: `translateX(${dir * 18}px) translateY(6px)` },
        { opacity: 1, transform: 'translateX(0) translateY(0)' }
      ],
      { duration: 260, easing: 'cubic-bezier(.22,.61,.36,1)' }
    );
  }
  onboarding.prevIndex = onboarding.index;
  // Position exactly once, after the smooth scroll settles — no retry wiggle.
  const token = (onboarding.positionToken = (onboarding.positionToken || 0) + 1);
  if (!element) { positionOnboardingPanel(null); return; }
  let lastKey = '';
  let stableFrames = 0;
  let tries = 0;
  const settleStart = performance.now();
  const settle = () => {
    if (!onboarding || onboarding.positionToken !== token) return;
    const r = element.getBoundingClientRect();
    const key = [r.left, r.top, r.width, r.height].map((v) => Math.round(v)).join(',');
    if (key === lastKey) stableFrames += 1;
    else { stableFrames = 0; lastKey = key; }
    const settled = stableFrames >= 3 && performance.now() - settleStart > 420;
    if (settled || ++tries > 70) {
      positionOnboardingPanel(element);
      return;
    }
    requestAnimationFrame(settle);
  };
  requestAnimationFrame(settle);
}

function startOnboarding() {
  if (onboarding && onboarding.overlay?.isConnected) return;
  onboarding = null;
  const overlay = document.createElement('div');
  overlay.className = 'onboarding-overlay';
  overlay.innerHTML = `
    <div class="onboarding-panel" role="dialog" aria-modal="true" aria-label="LifeOS onboarding">
      <div class="onboarding-panel__inner">
      <div class="onboarding-panel__head">
        <span class="onboarding-counter">STEP 1 / 1</span>
        <button class="btn btn--sm btn--icon onboarding-skip-x" title="Skip tour">✕</button>
      </div>
      <h2 class="onboarding-title"></h2>
      <p class="onboarding-body"></p>
      <div class="onboarding-actions">
        <button class="btn onboarding-back">← BACK</button>
        <button class="btn btn--primary onboarding-next">NEXT, OBVIOUSLY</button>
      </div>
      <button class="onboarding-skip">SKIP THE TOUR — I WAS BORN KNOWING EVERYTHING</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  onboarding = {
    overlay,
    panel: overlay.querySelector('.onboarding-panel'),
    panelInner: overlay.querySelector('.onboarding-panel__inner'),
    index: 0,
    target: null,
    title: overlay.querySelector('.onboarding-title'),
    body: overlay.querySelector('.onboarding-body'),
    counter: overlay.querySelector('.onboarding-counter'),
    backBtn: overlay.querySelector('.onboarding-back'),
    nextBtn: overlay.querySelector('.onboarding-next')
  };

  const close = (pulseDeleteAll = false) => {
    clearOnboardingHighlight();
    overlay.remove();
    onboarding = null;
    try { saveConfig({ onboardingSeen: true }); } catch (_) { /* noop */ }
    if (pulseDeleteAll) {
      const nuke = document.querySelector('.mission__nuke, .hero-nuke');
      if (nuke) {
        nuke.scrollIntoView({ block: 'center', behavior: 'smooth' });
        nuke.classList.add('onboarding-pulse');
        setTimeout(() => nuke.classList.remove('onboarding-pulse'), 3600);
      }
    }
    playUiTick();
  };
  onboarding.close = close;

  onboarding.backBtn.addEventListener('click', () => showOnboardingStep(onboarding.index - 1));
  onboarding.nextBtn.addEventListener('click', () => {
    const steps = ONBOARDING_STEPS[activeMode] || ONBOARDING_STEPS.desktop;
    if (onboarding.index >= steps.length - 1) close(true);
    else showOnboardingStep(onboarding.index + 1);
  });
  overlay.querySelector('.onboarding-skip').addEventListener('click', () => close(false));
  overlay.querySelector('.onboarding-skip-x').addEventListener('click', () => close(false));

  playChord();
  showOnboardingStep(0);
}

/* -------------------------------- actions --------------------------------- */

async function withUndo(fn) {
  return enqueueMutation(async () => {
    pushUndo();
    return fn();
  });
}

/**
 * Edit/Resend a user prompt: roll state back to the snapshot taken just
 * before that prompt's AI turn (undoing everything the AI did in response),
 * truncate the chat + model history at that message, then send again.
 * Edits are capped at MAX_CHAT_EDITS per message; resends are not counted.
 */
async function replayUserMessage(index, message, isEdit) {
  if (aiBusy) return;
  const original = aiChat[index];
  if (!original || original.role !== 'user') return;
  const text = String((isEdit ? message : original.content) || '').trim();
  if (!text) return;
  const editCount = Number(original.editCount) || 0;
  if (isEdit && editCount >= MAX_CHAT_EDITS) {
    toast('MAX 3 EDITS REACHED FOR THIS MESSAGE', 'bad');
    return;
  }
  const snapshotBefore = original.snapshotBefore || null;
  aiBusy = true;
  try {
    await enqueueMutation(async () => {
      pushUndo();
      if (snapshotBefore) await restoreSnapshot(snapshotBefore);
    });
  } catch (error) {
    console.error('[LifeOS] chat replay rollback failed', error);
    toast('ROLLBACK FAILED — NOTHING RESENT', 'bad');
    aiBusy = false;
    refresh();
    return;
  }
  aiChat = aiChat.slice(0, index);
  aiHistory = [];
  for (let i = 0; i < aiChat.length; i += 1) {
    const msg = aiChat[i];
    const next = aiChat[i + 1];
    if (msg.role === 'user' && next?.role === 'assistant' && next.kind === 'assistant') {
      aiHistory.push({ role: 'user', content: msg.content }, { role: 'assistant', content: next.content });
    }
  }
  if (aiHistory.length > 12) aiHistory = aiHistory.slice(-12);
  aiBusy = false;
  refresh();
  await ctx.sendAI(text, {
    editCount: isEdit ? editCount + 1 : editCount,
    snapshotBefore
  });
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
  startOnboarding,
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
    const { refunded } = await deleteBlockWithRefund(id);
    playClick();
    if (!refunded) toastQuip('delete');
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
      status: payload.domain === 'leisure' && getState().discipline.leisureLocked ? 'locked' : 'pending',
      roadmapId: payload.roadmapId || null,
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
    const milestones = (payload.milestones || []).map((item, index) => {
      const obj = typeof item === 'string' ? { title: item } : (item || {});
      return {
        id: obj.id || uid('ms'),
        title: obj.title || `Milestone ${index + 1}`,
        details: obj.details || '',
        dueDate: obj.dueDate || null,
        completed: Boolean(obj.completed),
        estimatedBlocks: Number(obj.estimatedBlocks) || Math.max(1, 3 - (index % 2))
      };
    });
    const record = {
      id: uid('rm'),
      domain: payload.domain || 'academics',
      title: payload.title,
      deadline: payload.deadline ? new Date(`${payload.deadline}T23:59:59`).toISOString() : null,
      progress: 0,
      createdBy: 'manual',
      status: 'active',
      milestones
    };
    await upsert('roadmaps', record);
    let generated = 0;
    if (payload.generateBlocks) {
      for (const milestone of milestones.filter((m) => !m.completed)) {
        const blocks = buildMilestoneBlocks(record, milestone);
        if (blocks.length) { await upsertMany('blocks', blocks); generated += blocks.length; }
      }
    }
    playChord();
    toast(`${quip('update')} (PATH BUILT${generated ? ` // ${generated} TASKS GENERATED` : ''})`, 'good');
    return record;
  }),
  generateMilestoneTasks: (roadmapId, milestoneId) => withUndo(async () => {
    const roadmap = getRecord('roadmaps', roadmapId);
    const milestone = roadmap?.milestones.find((m) => m.id === milestoneId);
    if (!roadmap || !milestone) return;
    const blocks = buildMilestoneBlocks(roadmap, milestone);
    if (blocks.length) await upsertMany('blocks', blocks);
    playClick();
    toast(`GENERATED ${blocks.length} LINKED TASKS // ${milestone.title}`, 'good');
    return blocks.length;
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
    const { tasksDeleted, refunded } = await deleteRoadmapWithCleanup(id);
    playClick();
    if (!refunded) toastQuip('delete');
    if (tasksDeleted) toast(`${tasksDeleted} LINKED TASK${tasksDeleted === 1 ? '' : 'S'} DELETED${refunded ? ` // ${refunded} REFUNDED` : ''}`);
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
    const points = await awardTrainingPoints(workout, {
      sets: Number(payload.sets) || 1, reps: Number(payload.reps) || 0, weightKg: weight, bodyweight
    });
    playClick();
    toast(`${quip('set')} (${payload.sets}×${payload.reps} @ ${bodyweight ? 'BODYWEIGHT' : `${weight}kg`})${points ? ` // +${points} PTS` : ''}`, 'good');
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

  sendAI: async (message, replayMeta = null) => {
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
    aiChat.push({
      role: 'user', kind: 'user', content: text,
      editCount: replayMeta?.editCount || 0,
      snapshotBefore: replayMeta?.snapshotBefore || captureSnapshot()
    });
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

  editUserMessage: (index, message) => replayUserMessage(index, message, true),
  resendUserMessage: (index) => replayUserMessage(index, null, false),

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
    if (!getConfig().onboardingSeen) {
      setTimeout(() => startOnboarding(), 700);
    }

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
