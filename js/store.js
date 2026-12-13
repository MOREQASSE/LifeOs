/**
 * store.js — LifeOS local-first persistence layer.
 * Versioned IndexedDB (LifeCommandDB v1) + LocalStorage config + JSON backup I/O.
 * Single in-memory state tree; every commit mirrors to IndexedDB and notifies subscribers.
 */

export const DB_NAME = 'LifeCommandDB';
export const DB_VERSION = 1;
export const STORE_NAMES = ['roadmaps', 'blocks', 'workouts', 'books', 'discipline'];
export const CONFIG_KEY = 'lcc_config_v1';

const INDEXES = {
  roadmaps: ['domain', 'status', 'deadline'],
  blocks: ['date', 'energyWindow', 'domain', 'status'],
  workouts: ['category', 'lastPerformed'],
  books: ['status', 'language'],
  discipline: []
};

/** Curated, currently available model IDs. Keeps the UI free of typo-driven 404s. */
export const PROVIDER_MODELS = Object.freeze({
  pollinations: [
    { id: 'openai-fast', label: 'GPT-6 Luna (openai-fast) — free' }
  ],
  groq: [
    { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B — fast, tool-capable' },
    { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B — fastest, tool-capable' },
    { id: 'qwen/qwen3.8-27b', label: 'Qwen 3.8 27B' },
    { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B Instant (Enterprise)' },
    { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B (Enterprise)' }
  ],
  gemini: [
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash — stable, fast' },
    { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash — stable' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite — cheapest' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen — frontier' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon — efficient frontier' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon — frontier' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon — deepest reasoning' }
  ],
  openrouter: [
    { id: 'meta-llama/llama-3.3-70b-instruct', label: 'Llama 3.3 70B Instruct' },
    { id: 'openai/gpt-4o-mini', label: 'GPT-4o mini' },
    { id: 'google/gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite' },
    { id: 'qwen/qwen3-coder-30b-a3b-instruct', label: 'Qwen 3 Coder 30B' },
    { id: 'deepseek/deepseek-v4-flash', label: 'DeepSeek V4 Flash' }
  ]
});

export const DEFAULT_CONFIG = Object.freeze({
  provider: 'pollinations',
  apiKeys: { pollinations: '', groq: '', gemini: '', openrouter: '' },
  models: {
    pollinations: 'openai-fast',
    groq: 'openai/gpt-oss-120b',
    gemini: 'gemini-3.8-flash',
    openrouter: 'meta-llama/llama-3.3-70b-instruct'
  },
  googleBooksKey: '',
  workoutCategories: [
    'upper chest', 'lower chest', 'shoulders', 'biceps', 'triceps', 'forearms',
    'lats', 'traps', 'lower back', 'abs', 'quads', 'hamstrings', 'glutes', 'calves', 'cardio'
  ],
  autoMissEnabled: true,
  missGraceMinutes: 30,
  missEscalationHours: 4,
  maxDailyEscalations: 3,
  onboardingSeen: false,
  trainingMissStreak: 0,
  lastTrainingAuditDate: null,
  uiMode: 'auto',
  soundEnabled: true,
  reducedMotion: false,
  currentEnergyLevel: 'peak'
});

export const PROVIDERS = Object.freeze({
  pollinations: {
    label: 'POLLINATIONS',
    endpoint: 'https://text.pollinations.ai/openai',
    keyless: true,
    note: 'Free, anonymous, rate-limited (~1 request / 45s, 100/day). No key. Use 127.0.0.1 instead of localhost.'
  },
  groq: { label: 'GROQ', endpoint: 'https://api.groq.com/openai/v1/chat/completions' },
  gemini: { label: 'GEMINI', endpoint: 'https://generativelanguage.googleapis.com/v1beta/models' },
  openrouter: { label: 'OPENROUTER', endpoint: 'https://openrouter.ai/api/v1/chat/completions' }
});

/** Fetch live model IDs where the provider exposes a public catalog. */
export async function fetchProviderModels(provider) {
  if (provider === 'openrouter') {
    try {
      const response = await fetch('https://openrouter.ai/api/v1/models');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const models = (data.data || [])
        .map((model) => ({ id: model.id, label: model.name || model.id }))
        .filter((model) => model.id && typeof model.id === 'string');
      if (models.length) return models;
    } catch (error) {
      console.warn('[LifeOS] OpenRouter model list unavailable, using curated list', error);
    }
  }
  return PROVIDER_MODELS[provider] || [];
}

/* ------------------------------- utilities ------------------------------- */

const clone = (value) => (typeof structuredClone === 'function'
  ? structuredClone(value)
  : JSON.parse(JSON.stringify(value)));

const listeners = new Set();
let db = null;
let config = loadConfig();
let state = emptyState();
let silentDepth = 0;

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function todayStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(dateStr, days) {
  const base = dateStr ? new Date(`${dateStr}T12:00:00`) : new Date();
  base.setDate(base.getDate() + days);
  return todayStr(base);
}

export function defaultDiscipline() {
  return {
    id: 'current_standing',
    points: 100,
    streakDays: 0,
    leisureLocked: false,
    debtPoints: 0,
    ledger: []
  };
}

function emptyState() {
  return { roadmaps: [], blocks: [], workouts: [], books: [], discipline: defaultDiscipline() };
}

function loadConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return clone(DEFAULT_CONFIG);
    const parsed = JSON.parse(raw);
    const cfg = {
      ...clone(DEFAULT_CONFIG),
      ...parsed,
      apiKeys: { ...DEFAULT_CONFIG.apiKeys, ...(parsed.apiKeys || {}) },
      models: { ...DEFAULT_CONFIG.models, ...(parsed.models || {}) }
    };
    // Migrate stale hand-typed model IDs to a known-good default.
    let migrated = false;
    for (const provider of ['groq', 'gemini']) {
      const allowed = PROVIDER_MODELS[provider].map((model) => model.id);
      if (!allowed.includes(cfg.models[provider])) {
        cfg.models[provider] = DEFAULT_CONFIG.models[provider];
        migrated = true;
      }
    }
    const legacySplit = {
      chest: ['upper chest', 'lower chest'],
      legs: ['quads', 'hamstrings', 'glutes', 'calves'],
      back: ['lats', 'traps', 'lower back'],
      obliques: ['abs']
    };
    const expandCategory = (category) => legacySplit[String(category).toLowerCase()] || [category];
    cfg.workoutCategories = [...new Set([
      ...DEFAULT_CONFIG.workoutCategories,
      ...(Array.isArray(cfg.workoutCategories) ? cfg.workoutCategories : []).flatMap(expandCategory)
    ])].filter(Boolean);
    if (migrated) localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
    return cfg;
  } catch (error) {
    console.warn('[LifeOS] config read failed, using defaults', error);
    return clone(DEFAULT_CONFIG);
  }
}

/* ------------------------------- pub / sub ------------------------------- */

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getState() { return state; }
export function getConfig() { return clone(config); }

/** Registered workout categories survive deletion of every exercise inside them. */
export function getWorkoutCategories() {
  const registered = Array.isArray(config.workoutCategories) ? config.workoutCategories : [];
  const legacySplit = {
    chest: ['upper chest', 'lower chest'],
    legs: ['quads', 'hamstrings', 'glutes', 'calves'],
    back: ['lats', 'traps', 'lower back'],
    obliques: ['abs']
  };
  const inUse = state.workouts
    .flatMap((workout) => [workout.category, ...(workout.additionalCategories || [])])
    .filter(Boolean)
    .flatMap((category) => legacySplit[String(category).toLowerCase()] || [category]);
  return [...new Set([...registered, ...inUse])]
    .filter((category) => !Object.prototype.hasOwnProperty.call(legacySplit, String(category).toLowerCase()))
    .sort((a, b) => String(a).localeCompare(String(b)));
}

export function addWorkoutCategory(name) {
  const clean = String(name || '').trim().toLowerCase();
  if (!clean) return;
  const current = Array.isArray(config.workoutCategories) ? config.workoutCategories : [];
  if (!current.includes(clean)) saveConfig({ workoutCategories: [...current, clean] });
}

function emit() {
  if (silentDepth > 0) return;
  const payload = { state, config: getConfig() };
  for (const fn of listeners) {
    try { fn(payload); } catch (error) { console.error('[LifeOS] subscriber error', error); }
  }
}

/** Group multiple writes into one render pass. */
export async function batch(fn) {
  silentDepth += 1;
  try { return await fn(); }
  finally { silentDepth -= 1; emit(); }
}

export function saveConfig(patch = {}) {
  config = {
    ...config,
    ...patch,
    apiKeys: { ...config.apiKeys, ...(patch.apiKeys || {}) },
    models: { ...config.models, ...(patch.models || {}) }
  };
  try { localStorage.setItem(CONFIG_KEY, JSON.stringify(config)); }
  catch (error) { console.warn('[LifeOS] config write failed', error); }
  emit();
  return getConfig();
}

/* ----------------------------- IndexedDB core ---------------------------- */

function openDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const name of STORE_NAMES) {
        const store = database.objectStoreNames.contains(name)
          ? request.transaction.objectStore(name)
          : database.createObjectStore(name, { keyPath: 'id' });
        for (const index of INDEXES[name] || []) {
          if (!store.indexNames.contains(index)) store.createIndex(index, index, { unique: false });
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Database upgrade blocked by another tab.'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

async function getAllFromIDB(name) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(name, 'readonly').objectStore(name).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

async function getFromIDB(name, id) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(name, 'readonly').objectStore(name).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

/** Mirror the in-memory state into IndexedDB in one atomic multi-store transaction. */
async function persist(names = STORE_NAMES) {
  if (!db) return;
  const tx = db.transaction(names, 'readwrite');
  for (const name of names) {
    const store = tx.objectStore(name);
    store.clear();
    const records = name === 'discipline' ? [state.discipline] : state[name];
    for (const record of records) store.put(clone(record));
  }
  await txDone(tx);
  emit();
}

/* ------------------------------- bootstrap ------------------------------- */

export async function init() {
  db = await openDB();
  const next = emptyState();
  for (const name of STORE_NAMES) {
    if (name === 'discipline') {
      next.discipline = (await getFromIDB('discipline', 'current_standing')) || defaultDiscipline();
    } else {
      next[name] = await getAllFromIDB(name);
    }
  }
  state = next;
  if (!(await getFromIDB('discipline', 'current_standing'))) await persist(['discipline']);
  const empty = STORE_NAMES.every((name) => name === 'discipline' || state[name].length === 0);
  if (empty) await seed();
  await rolloverToday();
  return state;
}

/** Monday-based week key, used to decide when weekly templates regenerate. */
function weekKey(dateString) {
  const date = new Date(`${dateString}T00:00:00Z`);
  const mondayOffset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - mondayOffset);
  return date.toISOString().slice(0, 10);
}

/** New day: pending one-offs carry over, daily/weekly templates regenerate. */
async function rolloverToday() {
  const today = todayStr();
  if (state.blocks.some((block) => block.date === today)) return;
  const days = [...new Set(state.blocks.map((block) => block.date))]
    .filter((date) => date < today)
    .sort();
  const latest = days[days.length - 1];
  if (!latest) return;
  const templates = state.blocks
    .filter((block) => {
      if (block.date !== latest) return false;
      const recurrence = block.recurrence || 'once';
      if (recurrence === 'daily') return true;
      if (recurrence === 'weekly') {
        const days = Array.isArray(block.weekDays) ? block.weekDays : [];
        if (days.length) {
          const todayIndex = (new Date(`${today}T00:00:00`).getDay() + 6) % 7;
          return days.includes(todayIndex);
        }
        return weekKey(latest) !== weekKey(today);
      }
      // One-time tasks only survive if still pending/active. Completed and
      // missed one-offs are finished — they must not come back as new work.
      return recurrence === 'once' && ['pending', 'active'].includes(block.status);
    })
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  if (!templates.length) return;

  const copies = templates.map((block, index) => ({
    ...clone(block),
    id: uid('blk'),
    date: today,
    status: state.discipline.leisureLocked && block.domain === 'leisure' ? 'locked' : 'pending',
    order: index + 1,
    dueAt: null,
    missLevel: 0,
    lastEscalatedAt: null,
    completedAt: null
  }));
  await batch(async () => {
    state.blocks.push(...copies);
    await persist(['blocks']);
  });
}

/* --------------------------------- CRUD ---------------------------------- */

export async function upsert(name, record) {
  const arrayName = name;
  if (!Array.isArray(state[arrayName])) throw new Error(`Unknown array store: ${name}`);
  const copy = clone(record);
  const index = state[arrayName].findIndex((item) => item.id === copy.id);
  if (index >= 0) state[arrayName][index] = copy;
  else state[arrayName].push(copy);
  await persist([name]);
  return copy;
}

export async function upsertMany(name, records) {
  for (const record of records) {
    const index = state[name].findIndex((item) => item.id === record.id);
    if (index >= 0) state[name][index] = clone(record);
    else state[name].push(clone(record));
  }
  await persist([name]);
  return records;
}

export async function removeRecord(name, id) {
  state[name] = state[name].filter((item) => item.id !== id);
  await persist([name]);
}

export async function setDiscipline(patch = {}) {
  state.discipline = { ...state.discipline, ...clone(patch), id: 'current_standing' };
  await persist(['discipline']);
  return state.discipline;
}

export function getRecord(name, id) {
  return state[name].find((item) => item.id === id) || null;
}

/* --------------------------- snapshot / backup ---------------------------- */

export function captureSnapshot() {
  return {
    at: new Date().toISOString(),
    state: clone(state),
    config: getConfig()
  };
}

export async function restoreSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !snapshot.state) {
    throw new Error('Invalid LifeOS snapshot.');
  }
  state = {
    roadmaps: clone(snapshot.state.roadmaps || []),
    blocks: clone(snapshot.state.blocks || []),
    workouts: clone(snapshot.state.workouts || []),
    books: clone(snapshot.state.books || []),
    discipline: clone(snapshot.state.discipline || defaultDiscipline())
  };
  if (snapshot.config) {
    config = { ...config, ...clone(snapshot.config) };
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(config)); } catch (_) { /* noop */ }
  }
  await persist(STORE_NAMES);
}

export function exportBackup() {
  const safeConfig = getConfig();
  delete safeConfig.apiKeys;          // BYOK secrets never leave the device in a backup.
  delete safeConfig.googleBooksKey;
  return {
    app: 'LifeOS',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    config: safeConfig,
    data: clone(state)
  };
}

export function exportBackupJSON() {
  return JSON.stringify(exportBackup(), null, 2);
}

export async function importBackupJSON(input) {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input;
  if (!parsed || parsed.schemaVersion !== 1 || !parsed.data) {
    throw new Error('This file is not a LifeOS v1 backup.');
  }
  const mergedConfig = { ...getConfig(), ...(parsed.config || {}) };
  await restoreSnapshot({ state: parsed.data, config: mergedConfig });
  return true;
}

/* -------------------------------- first run ------------------------------ */

async function seed() {
  const today = todayStr();
  const d = defaultDiscipline();
  d.streakDays = 4;
  d.points = 100;
  d.ledger = [
    { timestamp: new Date().toISOString(), delta: 2, reason: 'Seed: momentum bonus', blockId: null },
    { timestamp: new Date(Date.now() - 86400000).toISOString(), delta: -15, reason: 'Seed: missed deep-work block', blockId: null }
  ];

  const roadmaps = [
    {
      id: 'rm_linear_algebra', domain: 'academics', title: 'Linear Algebra — Final Exam Assault',
      deadline: new Date(Date.now() + 21 * 86400000).toISOString(), createdBy: 'manual', status: 'active',
      milestones: [
        { id: 'ms_la_1', title: 'Vector spaces & basis drills', dueDate: addDays(today, 5), completed: true, estimatedBlocks: 4 },
        { id: 'ms_la_2', title: 'Eigenvalues & diagonalization', dueDate: addDays(today, 11), completed: false, estimatedBlocks: 6 },
        { id: 'ms_la_3', title: 'Past exam 2024 — timed', dueDate: addDays(today, 18), completed: false, estimatedBlocks: 5 }
      ]
    },
    {
      id: 'rm_devops', domain: 'career', title: 'Cloud / DevOps Certification Sprint',
      deadline: new Date(Date.now() + 45 * 86400000).toISOString(), createdBy: 'manual', status: 'active',
      milestones: [
        { id: 'ms_do_1', title: 'Container fundamentals lab', dueDate: addDays(today, 8), completed: false, estimatedBlocks: 5 },
        { id: 'ms_do_2', title: 'CI pipeline for portfolio repo', dueDate: addDays(today, 20), completed: false, estimatedBlocks: 7 },
        { id: 'ms_do_3', title: 'Mock exam + retake', dueDate: addDays(today, 40), completed: false, estimatedBlocks: 4 }
      ]
    },
    {
      id: 'rm_tech_week', domain: 'community', title: 'ENSA Tech Week — Logistics Command',
      deadline: new Date(Date.now() + 30 * 86400000).toISOString(), createdBy: 'manual', status: 'active',
      milestones: [
        { id: 'ms_tw_1', title: 'Venue + sponsor shortlist', dueDate: addDays(today, 7), completed: false, estimatedBlocks: 3 },
        { id: 'ms_tw_2', title: 'Speaker outreach (10 emails)', dueDate: addDays(today, 14), completed: false, estimatedBlocks: 4 }
      ]
    }
  ].map((rm) => ({ ...rm, progress: Math.round((rm.milestones.filter((m) => m.completed).length / rm.milestones.length) * 100) }));

  const block = (id, title, domain, energyWindow, durationMinutes, status, weight, order, roadmapId = null, isRecoveryTask = false, recurrence = 'once') => ({
    id: `blk_${id}`, date: today, title, domain, energyWindow, durationMinutes, status,
    roadmapId, disciplineWeight: weight, isRecoveryTask, order, recurrence,
    dueAt: new Date(Date.now() + ({ peak: 2, steady: 4, low: 6 }[energyWindow] || 4) * 3600000).toISOString(),
    autoMiss: true, missLevel: 0, lastEscalatedAt: null, completedAt: null
  });

  const blocks = [
    block('seed_01', 'Applied maths — problem set 04', 'academics', 'peak', 90, 'pending', 15, 1, 'rm_linear_algebra'),
    block('seed_02', 'Bench press + triceps session', 'training', 'peak', 60, 'pending', 10, 2),
    block('seed_03', 'Portfolio: deploy telemetry dashboard', 'career', 'peak', 90, 'pending', 15, 3, 'rm_devops'),
    block('seed_04', 'Structural mechanics lab report', 'academics', 'steady', 60, 'pending', 10, 4),
    block('seed_05', 'Design Patterns — chapter 03', 'reading', 'steady', 30, 'pending', 5, 5),
    block('seed_06', 'Club logistics sync (Tech Week)', 'community', 'steady', 30, 'pending', 5, 6, 'rm_tech_week'),
    block('seed_07', 'Anki flashcards — Arabic vocab', 'growth', 'low', 20, 'pending', 5, 7, null, false, 'daily'),
    block('seed_08', 'Vinyl listening session', 'leisure', 'low', 30, 'pending', 0, 8, null, false, 'weekly')
  ];

  const workout = (id, category, name, targetSets, targetReps, currentWeightKg) => ({
    id: `wo_${id}`, category, name, targetSets, targetReps, currentWeightKg, notes: '',
    lastPerformed: addDays(today, -3),
    history: [
      { date: addDays(today, -3), sets: targetSets, reps: parseInt(targetReps, 10) || 8, weightKg: currentWeightKg },
      { date: addDays(today, -7), sets: targetSets - 1, reps: parseInt(targetReps, 10) || 8, weightKg: Math.max(0, currentWeightKg - 2.5) }
    ]
  });

  const workouts = [
    workout('bench', 'chest', 'Barbell bench press', 4, '8-10', 60),
    workout('curl', 'biceps', 'EZ-bar curl', 3, '10-12', 20),
    workout('squat', 'legs', 'Back squat', 4, '6-8', 80),
    workout('ohp', 'shoulders', 'Standing overhead press', 3, '8-10', 30),
    workout('run', 'cardio', 'Treadmill intervals', 3, '400m', 0)
  ];

  const books = [
    {
      id: 'bk_seed_1', title: 'Design Patterns', authors: ['Gamma, Helm, Johnson, Vlissides'], language: 'en',
      coverUrl: null, pageCount: 395, pagesRead: 62, status: 'reading', sourceApi: 'manual', cachedAt: new Date().toISOString()
    },
    {
      id: 'bk_seed_2', title: 'Atomic Habits', authors: ['James Clear'], language: 'en',
      coverUrl: null, pageCount: 320, pagesRead: 0, status: 'queued', sourceApi: 'manual', cachedAt: new Date().toISOString()
    }
  ];

  await batch(async () => {
    state = { roadmaps, blocks, workouts, books, discipline: d };
    await persist(STORE_NAMES);
  });
}
