/**
 * desktop-ui.js — Desktop Command Deck renderer & event bindings.
 * Reads the single shared state tree and delegates every mutation back to app.js via ctx.
 */

import {
  getState, getConfig, saveConfig, todayStr, PROVIDERS,
  PROVIDER_MODELS, fetchProviderModels, getWorkoutCategories
} from './store.js';
import { testProviderConnection } from './ai-adapter.js';
import { searchBookSuggestions } from './books-api.js';
import { renderMarkdown } from './markdown.js';
import { trainingStatsFor, totalExerciseCompletions, isExerciseDoneToday } from './discipline.js';

const ENERGIES = ['peak', 'steady', 'low'];
const DOMAINS = ['academics', 'training', 'reading', 'career', 'growth', 'community', 'leisure'];
const ROADMAP_DOMAINS = ['academics', 'career', 'growth', 'community'];

let root = null;
let ctx = null;
let activeDomain = 'all';
let activeCategory = 'all';
let editingRoadmap = null;
let editingBlock = null;
let editingWorkout = null;
let editingBook = null;
let graveyardEditing = null;
let graveyardShown = 5;
let graveyardObserver = null;
let addEnergy = 'peak';
let dockView = 'ai';
let editingChatIndex = null;
let charts = [];
let bookSearchTimer = null;
let bookSuggestions = [];
let drag = null;
const drafts = {};

/* -------------------------------- helpers -------------------------------- */

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

const chip = (text, extra = '') => `<span class="chip ${extra}">${esc(text)}</span>`;

const ic = (name, size = 14, extra = '') =>
  `<i data-lucide="${name}" width="${size}" height="${size}" ${extra}></i>`;

const DOMAIN_ICONS = {
  academics: 'graduation-cap', training: 'dumbbell', reading: 'book-open',
  career: 'briefcase', growth: 'sprout', community: 'users', leisure: 'sofa'
};
const ENERGY_ICONS = { peak: 'flame', steady: 'activity', low: 'battery-low' };
const RECURRENCE = [
  { id: 'once', label: 'ONE-TIME', icon: 'circle-dot' },
  { id: 'daily', label: 'DAILY', icon: 'rotate-cw' },
  { id: 'weekly', label: 'WEEKLY', icon: 'calendar-days' }
];
const STATUS_META = {
  pending: { icon: 'circle-dashed', label: 'QUEUED', cls: 'chip--muted' },
  completed: { icon: 'circle-check', label: 'DONE', cls: 'chip--volt' },
  missed: { icon: 'circle-x', label: 'MISSED', cls: 'chip--crimson' },
  locked: { icon: 'lock', label: 'LOCKED', cls: 'chip--muted' }
};

const sectionHead = (icon, text, trailing = '') =>
  `<div class="section-title with-icon">${ic(icon, 13)}<span>${esc(text)}</span>${trailing}</div>`;

const BODY_LEVELS = [
  { label: 'NONE', color: '#FF4D4D' },
  { label: 'LIGHT', color: '#FF8A3D' },
  { label: 'SOLID', color: '#FFD60A' },
  { label: 'HEAVY', color: '#5BC8FF' },
  { label: 'BEAST', color: '#22C55E' }
];
const BODY_PARTS = [
  'upper chest', 'lower chest', 'shoulders', 'biceps', 'triceps', 'forearms',
  'lats', 'traps', 'lower back', 'abs', 'quads', 'hamstrings', 'glutes', 'calves', 'cardio'
];

/** Gym names for the bundled front/back SVG (data-muscle → dropdown category). */
const MUSCLE_TO_CATEGORY = {
  'lower-chest': 'lower chest',
  'upper-chest': 'upper chest',
  triceps: 'triceps',
  'side-delts': 'shoulders',
  'front-delts': 'shoulders',
  'rear-delts': 'shoulders',
  biceps: 'biceps',
  lats: 'lats',
  forearms: 'forearms',
  abs: 'abs',
  obliques: 'abs',
  hamstrings: 'hamstrings',
  quads: 'quads',
  glutes: 'glutes',
  traps: 'traps',
  calves: 'calves',
  'lower-back': 'lower back',
  head: 'head'
};

/** Legacy category names expand into the new gym categories. */
const CATEGORY_ALIASES = {
  chest: ['upper chest', 'lower chest'],
  legs: ['quads', 'hamstrings', 'glutes', 'calves'],
  back: ['lats', 'traps', 'lower back'],
  obliques: ['abs']
};

function expandCategories(categories) {
  return [...new Set((categories || []).flatMap((category) => {
    const key = String(category || '').toLowerCase();
    return CATEGORY_ALIASES[key] || [category];
  }).filter(Boolean))];
}

let bodySvgTemplate = null;
let bodySvgPromise = null;
let lastBodyStats = null;
let lastHeadStats = null;

function loadBodySvg() {
  if (bodySvgPromise) return bodySvgPromise;
  bodySvgPromise = fetch('./assets/male-body.svg')
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    })
    .then((text) => {
      bodySvgTemplate = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
      ctx?.refresh();
    })
    .catch((error) => console.warn('[LifeOS] body SVG unavailable, using fallback map', error));
  return bodySvgPromise;
}

function renderRealBodySvg(stats, head) {
  if (!bodySvgTemplate) return null;
  const clone = bodySvgTemplate.cloneNode(true);
  clone.setAttribute('class', 'body-real-svg');
  clone.removeAttribute('id');
  // The source duplicates the full front+back drawing inside two nested windows.
  // Keep ONE copy of the paths (front left, back right) in a single <svg>.
  const nested = [...clone.querySelectorAll('svg')];
  if (nested.length) {
    const first = nested[0];
    [...first.childNodes].forEach((node) => clone.appendChild(node));
    nested.forEach((node) => node.remove());
    clone.setAttribute('viewBox', '-51 -14 637 614');
  }
  clone.querySelectorAll('path[data-muscle]').forEach((path) => {
    const muscle = path.getAttribute('data-muscle');
    const category = MUSCLE_TO_CATEGORY[muscle] || muscle;
    const stat = category === 'head' ? head : stats[category];
    if (!stat) return;
    path.classList.add('body-part-real');
    path.setAttribute('data-cat', category);
    path.style.setProperty('--part-color', stat.color);
    if (category === 'head') {
      path.setAttribute('data-action', 'domain-filter');
      path.setAttribute('data-value', 'mind');
    } else {
      path.setAttribute('data-action', 'category-filter');
      path.setAttribute('data-value', category);
    }
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = category === 'head'
      ? `HEAD // MIND // ${head.label} // SCORE ${head.score}`
      : `${category.toUpperCase()} // ${stat.label} // ${stat.sets} SETS // ${stat.reps} REPS // VOL ${stat.score}${stat.bodyweight ? ' // BODYWEIGHT' : ''} // LAST ${stat.last || 'NEVER'}`;
    path.appendChild(title);
  });
  return clone.outerHTML;
}

function onBodyPointerOver(event) {
  const tip = root?.querySelector('.body-pointer');
  const target = event.target.closest?.('[data-cat]');
  if (!tip || !target) {
    if (tip) tip.hidden = true;
    return;
  }
  const category = target.getAttribute('data-cat');
  const stat = category === 'head' ? lastHeadStats : lastBodyStats?.[category];
  if (!stat) { tip.hidden = true; return; }
  const wrap = root.querySelector('.body-map');
  const wrapRect = wrap.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  const name = stat.label && category !== 'head'
    ? `${category.toUpperCase()}`
    : 'HEAD // MIND';
  tip.querySelector('strong').textContent = name;
  tip.querySelector('small').textContent = category === 'head'
    ? `${stat.label} // SCORE ${stat.score}`
    : `${stat.label} // VOL ${stat.score} // ${stat.sets} SETS`;
  tip.hidden = false;
  const tipRect = tip.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2 - wrapRect.left;
  const left = Math.max(4, Math.min(wrapRect.width - tipRect.width - 4, centerX - tipRect.width / 2));
  const above = rect.top - wrapRect.top > tipRect.height + 26;
  const top = above
    ? rect.top - wrapRect.top - tipRect.height - 12
    : rect.bottom - wrapRect.top + 12;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
  tip.classList.toggle('is-below', !above);
  tip.style.setProperty('--arrow-x', `${Math.max(14, Math.min(tipRect.width - 14, centerX - left))}px`);
}

function bodyPartStats(state) {
  const since = Date.now() - 7 * 86400000;
  const buckets = {};

  for (const workout of state.workouts) {
    const categories = expandCategories([
      workout.category,
      ...(workout.additionalCategories || [])
    ]).map((category) => String(category || '').toLowerCase()).filter(Boolean);
    for (const entry of (workout.history || [])) {
      if (new Date(entry.date).getTime() < since) continue;
      const sets = Math.max(0, Number(entry.sets) || 0);
      const reps = Math.max(0, Number(entry.reps) || 0);
      const bodyweight = entry.bodyweight ?? Boolean(workout.isBodyweight);
      const weight = Number(entry.weightKg) || 0;
      for (const category of categories) {
        if (!buckets[category]) {
          buckets[category] = {
            sets: 0, reps: 0, last: null, sessions: new Set(),
            weights: [], repsList: [], entries: [], bodyweight: false
          };
        }
        const bucket = buckets[category];
        bucket.sets += sets;
        bucket.reps += reps;
        bucket.sessions.add(entry.date);
        bucket.repsList.push(reps);
        if (bodyweight) bucket.bodyweight = true;
        else if (weight > 0) bucket.weights.push(weight);
        bucket.entries.push({ sets, reps, weight, bodyweight });
        if (workout.lastPerformed && (!bucket.last || workout.lastPerformed > bucket.last)) {
          bucket.last = workout.lastPerformed;
        }
      }
    }
  }

  const scores = {};
  for (const [category, bucket] of Object.entries(buckets)) {
    const maxWeight = Math.max(1, ...bucket.weights);
    const maxReps = Math.max(1, ...bucket.repsList);
    let score = 0;
    for (const entry of bucket.entries) {
      // Bodyweight is the optimal load; external weight scales relative to this
      // user's own recent max, so harder training grades itself without constants.
      const weightFactor = entry.bodyweight
        ? 1.3
        : 0.6 + 0.4 * Math.min(1, entry.weight / maxWeight);
      const repFactor = 0.6 + 0.4 * Math.min(1, entry.reps / maxReps);
      // Diminishing returns beyond 3 sets discourage junk volume and protect recovery.
      const setFactor = entry.sets <= 3
        ? entry.sets
        : entry.sets <= 5 ? 3 + (entry.sets - 3) * 0.5 : 4 + (entry.sets - 5) * 0.25;
      score += setFactor * repFactor * weightFactor;
    }
    scores[category] = {
      ...bucket,
      score,
      sessions: bucket.sessions.size,
      maxWeight: bucket.weights.length ? maxWeight : 0,
      maxReps: bucket.repsList.length ? maxReps : 0
    };
  }

  const activeScores = Object.values(scores).filter((item) => item.score > 0)
    .map((item) => item.score).sort((a, b) => a - b);
  const benchmark = activeScores.length ? activeScores[Math.floor(activeScores.length / 2)] : 0;

  const result = {};
  for (const part of BODY_PARTS) {
    const data = scores[part] || {
      sets: 0, reps: 0, last: null, sessions: 0, score: 0,
      bodyweight: false, maxWeight: 0, maxReps: 0
    };
    const level = data.score <= 0 ? 0 : Math.min(4, Math.max(1, Math.round((
      0.65 * Math.min(1, data.score / Math.max(benchmark, data.score)) +
      0.35 * Math.min(1, data.sessions / 4)
    ) * 4)));
    result[part] = {
      sets: data.sets, reps: data.reps, sessions: data.sessions,
      score: Math.round(data.score), last: data.last, level,
      bodyweight: data.bodyweight, maxWeight: data.maxWeight, maxReps: data.maxReps,
      ...BODY_LEVELS[level]
    };
  }
  return result;
}

function headStats(state) {
  const since = Date.now() - 7 * 86400000;
  const domains = ['academics', 'reading', 'career'];
  const counts = { academics: 0, reading: 0, career: 0 };
  for (const block of state.blocks) {
    if (!domains.includes(block.domain) || block.status !== 'completed') continue;
    if (new Date(block.date).getTime() >= since) counts[block.domain] += 1;
  }
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const finishedBooks = state.books.filter((book) =>
    book.status === 'finished' &&
    (!book.finishedAt || new Date(book.finishedAt).getTime() >= since)).length;
  const readingBooks = state.books.filter((book) => book.status === 'reading').length;
  // Mind score: completed study blocks + finished books (full) + books in progress (quarter each).
  const score = total + finishedBooks + readingBooks * 0.25;
  const level = score <= 0 ? 0 : score < 3 ? 1 : score < 6 ? 2 : score < 10 ? 3 : 4;
  return {
    sets: total,
    score: Math.round(score * 100) / 100,
    finishedBooks,
    readingBooks,
    last: null,
    level,
    counts,
    label: `${BODY_LEVELS[level].label} // A${counts.academics} R${counts.reading} C${counts.career} // BOOKS F${finishedBooks} +${readingBooks}R`,
    color: BODY_LEVELS[level].color
  };
}

function bodyShape(part, tag, attrs, stats) {
  const stat = stats[part] || { ...BODY_LEVELS[0], sets: 0, reps: 0, score: 0, sessions: 0, last: null };
  return `<${tag} class="body-part" data-action="category-filter" data-value="${part}" style="--part-color:${stat.color}" ${attrs}>
    <title>${part.toUpperCase()} // ${stat.label} // ${stat.sets} SETS / 7D // LAST ${stat.last || 'NEVER'}</title>
  </${tag}>`;
}

function dueLabel(block) {
  if (!block.dueAt) return 'NO DEADLINE';
  const due = new Date(block.dueAt).getTime();
  const diff = due - Date.now();
  if (diff < 0) return `OVERDUE ${Math.max(1, Math.ceil(-diff / 3600000))}H`;
  if (diff < 86400000) return `DUE ${new Date(due).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return `DUE ${new Date(due).toLocaleDateString([], { day: '2-digit', month: 'short' })}`;
}

function toLocalInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const WEEK_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

function todayWeekIndex() {
  return (new Date().getDay() + 6) % 7;
}

function recurrenceSelect(current = 'once', draftKey = '') {
  return `<select name="recurrence" data-change="recurrence-toggle" ${draftKey ? `data-draft="${draftKey}"` : ''}>
    ${RECURRENCE.map((item) => `<option value="${item.id}" ${current === item.id ? 'selected' : ''}>${item.label}</option>`).join('')}
  </select>`;
}

function dueField(inner) {
  return `<div class="due-wrap"><div class="due-field-inner">${inner}</div></div>`;
}

function weekChecksField(selected = null) {
  const active = selected && selected.length ? selected : [todayWeekIndex()];
  return `<div class="week-wrap"><div class="week-field-inner">
    <div class="week-checks">
      <span class="week-checks__label">Weekly on</span>
      <div class="week-days">
        ${WEEK_DAYS.map((label, index) => `<button type="button" class="week-day" data-action="week-day" data-day="${index}" aria-pressed="${active.includes(index)}">${label}</button>`).join('')}
      </div>
    </div>
  </div></div>`;
}

function syncRecurrenceFields(form) {
  if (!form) return;
  const select = form.querySelector('select[name="recurrence"]');
  if (!select) return;
  const value = select.value || 'once';
  const dueWrap = form.querySelector('.due-wrap');
  const weekWrap = form.querySelector('.week-wrap');
  dueWrap?.classList.toggle('is-collapsed', value !== 'once');
  weekWrap?.classList.toggle('is-collapsed', value !== 'weekly');
  form.classList.toggle('is-weekly', value === 'weekly');
  const dueInput = form.querySelector('input[name="dueAt"]');
  if (dueInput) dueInput.disabled = value !== 'once';
}

function collectedWeekDays(form) {
  return [...form.querySelectorAll('.week-day[aria-pressed="true"]')]
    .map((button) => Number(button.dataset.day));
}

function bodyGroup(part, inner, stats) {
  const stat = stats[part] || { ...BODY_LEVELS[0], sets: 0, reps: 0, score: 0, sessions: 0, last: null };
  return `<g class="body-part-group" data-action="category-filter" data-value="${part}" style="--part-color:${stat.color}">
    <title>${part.toUpperCase()} // ${stat.label} // ${stat.sets} SETS // ${stat.reps} REPS // VOL ${stat.score} // ${stat.sessions} SESSIONS${stat.bodyweight ? ' // BODYWEIGHT' : ''}${stat.maxWeight ? ` // MAX ${stat.maxWeight}KG` : ''}${stat.maxReps ? ` // MAX ${stat.maxReps} REPS` : ''} // LAST ${stat.last || 'NEVER'}</title>
    ${inner}
  </g>`;
}

function renderBodyMap(state) {
  const stats = bodyPartStats(state);
  const head = headStats(state);
  const training = trainingStatsFor(todayStr());
  lastBodyStats = stats;
  lastHeadStats = head;
  const total = BODY_PARTS.reduce((sum, part) => sum + stats[part].sets, 0);
  const realSvg = renderRealBodySvg(stats, head);
  return `
    ${sectionHead('person-standing', 'Training body map', `<span class="section-count">${total} SETS / 7D</span>`)}
    <div class="body-map">
      ${realSvg || `<svg viewBox="0 0 100 180" role="img" aria-label="Training progress by body part">
        ${bodyGroup('back', `
          <path class="body-part" d="M28 30 C36 23 64 23 72 30 L74 88 C70 96 30 96 26 88 Z" />
          <path class="body-detail" d="M30 42 Q50 35 70 42 M29 74 Q50 82 71 74" />
        `, stats)}
        <g class="body-base" pointer-events="none">
          <path d="M44 18 Q50 21 56 18 L57 30 Q50 34 43 30 Z" />
          <path d="M31 28 C22 29 17 37 18 46 C19 55 20 66 20 78 C20 89 21 98 23 103 C25 106 29 104 30 99 L31 76 L36 97 L37 122 C37 134 38 150 38 162 C38 168 42 170 45 165 L48 130 L52 130 L55 165 C58 170 62 168 62 162 C62 150 63 134 63 122 L64 97 L69 76 L70 99 C71 104 75 106 77 103 C79 98 80 89 80 78 C80 66 81 55 82 46 C83 37 78 29 69 28 Q50 24 31 28 Z" />
        </g>
        <g class="body-part-group" data-action="domain-filter" data-value="mind" style="--part-color:${head.color}">
          <title>HEAD // MIND // ${esc(head.label)} // ${head.sets} COMPLETED TASKS / 7D</title>
          <ellipse class="body-part" cx="50" cy="11" rx="8.5" ry="10" />
          <path class="body-detail" d="M43 10 Q50 6 57 10" />
        </g>
        ${bodyGroup('shoulders', `
          <path class="body-part" d="M28 29 C20 30 15 38 17 46 C19 52 26 51 31 45 C34 40 34 32 28 29 Z" />
          <path class="body-part" d="M72 29 C80 30 85 38 83 46 C81 52 74 51 69 45 C66 40 66 32 72 29 Z" />
          <path class="body-detail" d="M20 42 Q24 37 30 35 M80 42 Q76 37 70 35" />
        `, stats)}
        ${bodyGroup('biceps', `
          <path class="body-part" d="M18 44 C14 51 14 62 17 70 C20 76 26 73 27 66 C28 57 27 48 25 43 Z" />
          <path class="body-part" d="M82 44 C86 51 86 62 83 70 C80 76 74 73 73 66 C72 57 73 48 75 43 Z" />
          <path class="body-part" d="M17 70 C16 79 17 90 19 98 C21 103 26 101 27 95 C28 86 27 76 26 70 Z" />
          <path class="body-part" d="M83 70 C84 79 83 90 81 98 C79 103 74 101 73 95 C72 86 73 76 74 70 Z" />
          <path class="body-detail" d="M20 48 Q17 58 21 67 M80 48 Q83 58 79 67" />
        `, stats)}
        ${bodyGroup('triceps', `
          <path class="body-part" d="M26 44 C23 51 23 61 25 68 C27 71 29 68 29 63 C28 55 29 48 30 44 Z" />
          <path class="body-part" d="M74 44 C77 51 77 61 75 68 C73 71 71 68 71 63 C72 55 71 48 70 44 Z" />
        `, stats)}
        ${bodyGroup('chest', `
          <path class="body-part" d="M34 36 C39 32 47 34 49 39 L49 54 C44 58 37 57 33 52 C30 47 30 40 34 36 Z" />
          <path class="body-part" d="M66 36 C61 32 53 34 51 39 L51 54 C56 58 63 57 67 52 C70 47 70 40 66 36 Z" />
          <path class="body-detail" d="M34 50 Q42 56 49 52 M51 52 Q58 56 66 50 M50 38 V55" />
        `, stats)}
        ${bodyGroup('cardio', `
          <path class="body-part" d="M44 55 C41 50 35 52 35 58 C35 64 44 70 44 70 C44 70 53 64 53 58 C53 52 47 50 44 55 Z" />
          <path class="body-detail" d="M38 57 Q41 55 43 58" />
        `, stats)}
        ${bodyGroup('abs', `
          <path class="body-part" d="M35 59 Q50 55 65 59 L61 88 Q50 94 39 88 Z" />
          <path class="body-detail" d="M50 58 V91 M41 69 Q50 72 59 69 M41 79 Q50 82 59 79 M36 62 Q38 73 41 86 M64 62 Q62 73 59 86" />
        `, stats)}
        ${bodyGroup('legs', `
          <path class="body-part" d="M38 92 C36 103 36 115 38 126 C40 130 45 130 47 126 C48 115 48 103 48 92 Z" />
          <path class="body-part" d="M52 92 C52 103 52 115 53 126 C55 130 60 130 62 126 C64 115 64 103 62 92 Z" />
          <path class="body-part" d="M39 128 C38 140 38 152 38 162 C38 167 42 168 44 164 C46 152 46 140 46 128 Z" />
          <path class="body-part" d="M54 128 C54 140 54 152 56 164 C58 168 62 167 62 162 C62 152 62 140 61 128 Z" />
          <path class="body-part" d="M37 163 Q38 169 44 169 Q47 168 46 164 Z" />
          <path class="body-part" d="M54 164 Q53 168 56 169 Q62 169 63 163 Z" />
          <path class="body-detail" d="M39 111 Q43 114 47 111 M53 111 Q57 114 61 111 M40 143 Q42 146 45 143 M55 143 Q58 146 61 143" />
        `, stats)}
      </svg>`}
      <div class="body-pointer" hidden><span class="body-pointer__arrow"></span><strong></strong><small></small></div>
      <div class="body-legend">
        ${BODY_LEVELS.map((level) => `<span style="background:${level.color}">${level.label}</span>`).join('')}
      </div>
      <div class="training-status ${training.remaining ? 'is-bad' : 'is-good'}">
        ${ic('dumbbell', 11)} TODAY ${training.done}/${training.total} EXERCISES // ${training.percent}% LEFT
      </div>
      <div class="body-hint">TAP A BODY PART TO FILTER THE SPLIT MATRIX</div>
    </div>`;
}

/** Pollinations stays free-text; every other provider gets a validated dropdown. */
function modelField(provider, current, draftKey) {
  if (provider === 'pollinations') {
    return `<input data-draft="${draftKey}" placeholder="model id" value="${esc(current)}">`;
  }
  const options = PROVIDER_MODELS[provider] || [];
  const known = options.some((model) => model.id === current);
  return `<select data-model-select="${draftKey}">
    ${!known && current ? `<option value="${esc(current)}">${esc(current)} (current / custom)</option>` : ''}
    ${options.map((model) => `<option value="${esc(model.id)}" ${model.id === current ? 'selected' : ''}>${esc(model.label)}</option>`).join('')}
  </select>`;
}

/** Compare regions without Reacting to third-party DOM mutations (Lucide/Chart/GSAP). */
function normalizedHTML(element) {
  const clone = element.cloneNode(true);
  clone.querySelectorAll('svg.lucide').forEach((svg) => {
    const name = [...svg.classList].find((cls) => cls.startsWith('lucide-'))?.slice(7) || '';
    const placeholder = document.createElement('i');
    placeholder.setAttribute('data-lucide', name);
    placeholder.setAttribute('width', svg.getAttribute('width') || '14');
    placeholder.setAttribute('height', svg.getAttribute('height') || '14');
    svg.replaceWith(placeholder);
  });
  clone.querySelectorAll('canvas').forEach((canvas) => {
    canvas.removeAttribute('style');
    canvas.removeAttribute('width');
    canvas.removeAttribute('height');
  });
  clone.querySelectorAll('details').forEach((details) => details.removeAttribute('open'));
  clone.querySelectorAll('.fx-shake, .fx-stamp').forEach((node) => node.classList.remove('fx-shake', 'fx-stamp'));
  return clone.outerHTML;
}

/** Replace only changed [data-region] blocks — no full-page rebuild, no scroll reset. */
function patchRegions(rootElement, html) {
  const staging = document.createElement('div');
  staging.innerHTML = html;
  const incoming = new Map();
  staging.querySelectorAll('[data-region]').forEach((node) => incoming.set(node.dataset.region, node));

  const detailsState = new Map();
  rootElement.querySelectorAll('details[data-details]').forEach((node) => {
    detailsState.set(node.dataset.details, node.open);
  });

  rootElement.querySelectorAll('[data-region]').forEach((node) => {
    const key = node.dataset.region;
    const replacement = incoming.get(key);
    if (!replacement) return;
    if (normalizedHTML(node) !== normalizedHTML(replacement)) {
      node.replaceWith(replacement.cloneNode(true));
    }
    incoming.delete(key);
  });

  rootElement.querySelectorAll('details[data-details]').forEach((node) => {
    if (detailsState.has(node.dataset.details)) node.open = detailsState.get(node.dataset.details);
  });
}

function setSettingsFeedback(message, kind) {
  const status = root?.querySelector('[data-settings-status]');
  if (!status) return;
  status.className = `settings-status settings-status--${kind}`;
  status.textContent = message;
}

function currentAiSettings() {
  const provider = root?.querySelector('[data-change="ai-provider"]')?.value || 'groq';
  const field = root?.querySelector('[data-model-select="aiModel"]') || root?.querySelector('[data-draft="aiModel"]');
  return {
    provider,
    model: field?.value.trim() || '',
    apiKey: root?.querySelector('[data-draft="apiKey"]')?.value.trim() || '',
    googleBooksKey: root?.querySelector('[data-draft="googleKey"]')?.value.trim() || '',
    autoMissEnabled: root?.querySelector('[data-setting="autoMissEnabled"]')?.checked ?? true,
    missGraceMinutes: Number(root?.querySelector('[data-setting="missGraceMinutes"]')?.value) || 30,
    missEscalationHours: Number(root?.querySelector('[data-setting="missEscalationHours"]')?.value) || 4,
    maxDailyEscalations: Number(root?.querySelector('[data-setting="maxDailyEscalations"]')?.value) || 3
  };
}

function renderBookSuggestions(box, results) {
  bookSuggestions = results;
  if (!results.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = results.map((suggestion, index) => `
    <button type="button" class="book-suggestion" data-action="book-suggest" data-index="${index}">
      ${suggestion.coverUrl
        ? `<img class="book-suggestion__cover" src="${esc(suggestion.coverUrl)}" alt="" referrerpolicy="no-referrer">`
        : `<span class="book-suggestion__cover book-suggestion__cover--empty">${ic('book-open', 14)}</span>`}
      <span class="book-suggestion__text">
        <strong>${esc(suggestion.title)}</strong>
        <small>${esc((suggestion.authors || []).join(', ') || 'UNKNOWN AUTHOR')} // ${esc(suggestion.sourceApi)}</small>
      </span>
    </button>`).join('');
}

async function runBookSearch(value) {
  const box = root?.querySelector('[data-book-suggestions]');
  if (!box) return;
  if (String(value || '').trim().length < 2) { renderBookSuggestions(box, []); return; }
  renderBookSuggestions(box, await searchBookSuggestions(value));
}

/* --------------------------- kanban drag & drop --------------------------- */

function animateFLIP(mutate) {
  const cards = [...root.querySelectorAll('.block-card[data-block-id]')]
    .filter((element) => element !== drag?.sourceEl);
  const before = new Map(cards.map((element) => [element, element.getBoundingClientRect()]));
  mutate();
  for (const element of cards) {
    if (!element.isConnected) continue;
    const previous = before.get(element);
    const next = element.getBoundingClientRect();
    const dx = previous.left - next.left;
    const dy = previous.top - next.top;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      element.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: 220, easing: 'cubic-bezier(.22,.61,.36,1)' }
      );
    }
  }
}

function isInteractiveTarget(target) {
  return Boolean(target.closest('button, select, input, textarea, a, [data-action]'));
}

function cleanupDrag(state) {
  state.ghost.remove();
  state.placeholder.remove();
  state.sourceEl.classList.remove('is-drag-source');
  state.sourceEl.style.opacity = '';
  root?.querySelectorAll('.energy-lane.is-drop-target').forEach((lane) => lane.classList.remove('is-drop-target'));
  document.body.classList.remove('is-dragging-block');
}

function onPointerDown(event) {
  if (drag || event.button !== 0 || !root) return;
  const card = event.target.closest('.block-card[data-block-id]');
  if (!card || isInteractiveTarget(event.target)) return;
  event.preventDefault();

  const rect = card.getBoundingClientRect();
  const ghost = card.cloneNode(true);
  ghost.classList.add('drag-ghost');
  ghost.removeAttribute('data-block-id');
  ghost.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;margin:0;`;
  document.body.appendChild(ghost);

  const placeholder = document.createElement('div');
  placeholder.className = 'drag-placeholder';
  placeholder.style.height = `${rect.height}px`;
  card.after(placeholder);
  card.classList.add('is-drag-source');

  if (window.gsap) {
    window.gsap.fromTo(ghost, { scale: 1, rotate: 0 }, { scale: 1.035, rotate: -1.2, duration: 0.16, ease: 'power2.out' });
    window.gsap.to(card, { opacity: 0.18, duration: 0.15 });
  } else {
    card.style.opacity = '0.18';
  }

  drag = {
    id: card.dataset.blockId,
    sourceEl: card,
    ghost,
    placeholder,
    startX: event.clientX,
    startY: event.clientY,
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
    targetLane: card.closest('.energy-lane'),
    moved: false
  };
  document.body.classList.add('is-dragging-block');
}

function onPointerMove(event) {
  if (!drag) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;

  drag.ghost.style.left = `${event.clientX - drag.offsetX}px`;
  drag.ghost.style.top = `${event.clientY - drag.offsetY}px`;

  const under = document.elementFromPoint(event.clientX, event.clientY);
  const lane = under?.closest('.energy-lane');
  if (!lane) return;
  root.querySelectorAll('.energy-lane').forEach((item) => item.classList.toggle('is-drop-target', item === lane));
  drag.targetLane = lane;

  const list = lane.querySelector('.lane-list');
  const anchor = list.querySelector('.lane-add');
  const cards = [...list.querySelectorAll('.block-card[data-block-id]')]
    .filter((element) => element !== drag.sourceEl);

  let beforeElement = null;
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (event.clientY < rect.top + rect.height / 2) { beforeElement = card; break; }
  }

  if (beforeElement) {
    if (drag.placeholder.nextElementSibling !== beforeElement || drag.placeholder.parentElement !== list) {
      animateFLIP(() => list.insertBefore(drag.placeholder, beforeElement));
    }
  } else if (drag.placeholder.parentElement !== list || drag.placeholder.nextElementSibling !== anchor) {
    animateFLIP(() => list.insertBefore(drag.placeholder, anchor));
  }
}

function onPointerUp() {
  if (!drag) return;
  const state = drag;
  drag = null;

  const lane = state.targetLane || state.sourceEl.closest('.energy-lane');
  const list = lane.querySelector('.lane-list');
  const excludedCards = [...list.querySelectorAll('.block-card[data-block-id]')]
    .filter((element) => element !== state.sourceEl);
  const ids = excludedCards.map((element) => element.dataset.blockId);
  const siblings = [...list.children].filter((child) =>
    child === state.placeholder ||
    (child.classList?.contains('block-card') && child !== state.sourceEl)
  );
  const insertionIndex = Math.max(0, siblings.indexOf(state.placeholder));
  ids.splice(insertionIndex, 0, state.id);

  const changes = {};
  root.querySelectorAll('.energy-lane').forEach((item) => {
    const ordered = [...item.querySelectorAll('.block-card[data-block-id]')]
      .filter((element) => element !== state.sourceEl)
      .map((element) => element.dataset.blockId);
    if (item === lane) { ordered.length = 0; ids.forEach((id) => ordered.push(id)); }
    ordered.forEach((id, index) => {
      changes[id] = { energyWindow: item.dataset.energy, order: index + 1 };
    });
  });

  cleanupDrag(state);
  if (state.moved) ctx.applyBlockLayout(changes);
}

function onInput(event) {
  const node = event.target;
  if (node.dataset?.catNew) { syncCategoryFields(node.closest('form')); return; }
  if (node.dataset?.change === 'bodyweight-toggle') { syncWeightFields(node.closest('form')); return; }
  if (['targetSets', 'sets'].includes(node.name)) {
    const warning = node.closest('form')?.querySelector('.sets-warning');
    if (warning) warning.hidden = (Number(node.value) || 0) <= 3;
    return;
  }
  if (node.dataset?.role !== 'book-search') return;
  clearTimeout(bookSearchTimer);
  const value = node.value;
  bookSearchTimer = setTimeout(() => runBookSearch(value), 280);
}

async function refreshModelOptions(provider, draftKey) {
  const select = root?.querySelector(`[data-model-select="${draftKey}"]`);
  if (!select || provider !== 'openrouter') return;
  const current = select.value;
  const models = await fetchProviderModels('openrouter');
  select.innerHTML = models
    .map((model) => `<option value="${esc(model.id)}" ${model.id === current ? 'selected' : ''}>${esc(model.label)}</option>`)
    .join('');
  ctx?.notify(`OPENROUTER MODELS REFRESHED // ${models.length} AVAILABLE`, 'good');
}

function daysLeft(iso) {
  if (!iso) return null;
  const days = Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);
  return days;
}

function deadlineChip(iso) {
  const days = daysLeft(iso);
  if (days === null) return chip('NO DEADLINE', 'chip--muted');
  if (days < 0) return chip(`${Math.abs(days)}D OVERDUE`, 'chip--crimson');
  return chip(`T-${days}D`, days <= 7 ? 'chip--crimson' : 'chip--volt');
}

function captureDrafts() {
  if (!root) return;
  root.querySelectorAll('[data-draft]').forEach((node) => { drafts[node.dataset.draft] = node.value; });
}

function restoreDrafts() {
  if (!root) return;
  root.querySelectorAll('[data-draft]').forEach((node) => {
    const key = node.dataset.draft;
    if (Object.prototype.hasOwnProperty.call(drafts, key)) node.value = drafts[key];
  });
}

function todayBlocks(state) {
  const today = todayStr();
  return state.blocks
    .filter((block) => block.date === today)
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
}

function pickMission(state, config) {
  const pending = todayBlocks(state).filter((b) => b.status === 'pending' && b.domain !== 'leisure');
  return pending.find((b) => b.energyWindow === config.currentEnergyLevel) || pending[0] || null;
}

/* ------------------------------- templates ------------------------------- */

function topbar(state, config) {
  const now = new Date();
  const dateLabel = now.toLocaleDateString(undefined, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
  const mode = config.uiMode || 'auto';
  return `
  <header class="deck-topbar" data-region="topbar">
    <div class="brand">
      <div class="brand-mark">L</div>
      <div>
        <div class="brand-name">LifeOS</div>
        <div class="brand-tag"><i data-lucide="cpu" width="10" height="10"></i> Local command center</div>
      </div>
    </div>
    <div class="topbar-meta">
      <div class="topbar-date">${esc(dateLabel)}</div>
      <div class="topbar-motto">ENERGY > CLOCK // DISCIPLINE > MOOD</div>
    </div>
    <div class="energy-switch">
      <span class="eyebrow">Energy</span>
      ${ENERGIES.map((energy) => `<button class="energy-btn ${config.currentEnergyLevel === energy ? 'is-active' : ''}" data-action="energy" data-value="${energy}">${energy}</button>`).join('')}
    </div>
    <div class="topbar-actions">
      <button class="btn" data-action="ui-mode" title="Preview toggle: ${esc(mode)}">${ic('monitor', 12)} UI: ${esc(mode.toUpperCase())}</button>
      <button class="btn ${config.soundEnabled ? 'is-on' : ''}" data-action="sound" title="Toggle audio">${ic(config.soundEnabled ? 'volume-2' : 'volume-x', 12)} SND</button>
      <button class="btn ${config.reducedMotion ? 'is-on' : ''}" data-action="motion" title="Toggle reduced motion">${ic('accessibility', 12)} MOTION</button>
      <button class="btn" data-action="tour" title="Replay onboarding">${ic('graduation-cap', 12)} TOUR</button>
      <button class="btn" data-action="export">${ic('download', 12)} EXPORT</button>
      <button class="btn" data-action="import">${ic('upload', 12)} IMPORT</button>
    </div>
  </header>`;
}

function rail(state, config) {
  const d = state.discipline;
  const ledger = d.ledger.slice(0, 12).map((item) => {
    const when = new Date(item.timestamp);
    return `<div class="ledger-entry">
      <span class="delta ${item.delta >= 0 ? 'plus' : 'minus'}">${ic(item.delta >= 0 ? 'arrow-up-right' : 'arrow-down-right', 10)}${item.delta >= 0 ? '+' : ''}${item.delta}</span>
      <span class="reason">${esc(item.reason)}</span>
      <span class="when">${when.toLocaleDateString(undefined, { day: '2-digit', month: 'short' })}</span>
    </div>`;
  }).join('');

  const trainingDoneToday = state.workouts.filter((w) => isExerciseDoneToday(w)).length;
  const booksFinishedToday = state.books.filter((b) =>
    b.status === 'finished' && b.finishedAt && b.finishedAt.slice(0, 10) === todayStr()).length;
  const counts = DOMAINS.map((domain) => ({
    domain,
    count: state.blocks.filter((b) => b.date === todayStr() && b.domain === domain).length +
      (domain === 'training' ? trainingDoneToday : domain === 'reading' ? booksFinishedToday : 0)
  }));
  const maxDebt = 45;
  const today = todayBlocks(state);
  const readingCount = state.books.filter((b) => b.status !== 'finished').length;
  const liftCount = state.workouts.filter((w) => w.category !== 'cardio').length;

  const jump = (target, icon, label, value) => `
    <button class="quick-tile" data-action="jump" data-jump="${target}">
      ${ic(icon, 17)}
      <strong>${esc(label)}</strong>
      <small>${esc(value)}</small>
    </button>`;

  return `
  <aside class="rail scroll-y">
    <section class="card quick-nav" data-region="rail-quick">
      ${sectionHead('compass', 'Quick access')}
      <div class="quick-nav-grid">
        ${jump('today-section', 'list-checks', 'TODAY', `${today.length} blocks`)}
        ${jump('ws-roadmaps', 'map', 'PATHS', `${state.roadmaps.length} active`)}
        ${jump('ws-training', 'dumbbell', 'SPLIT', `${liftCount} lifts`)}
        ${jump('ws-books', 'book-open', 'BOOKS', `${readingCount} open`)}
      </div>
    </section>

    <section class="card" data-region="rail-bodymap">${renderBodyMap(state)}</section>

    <section class="card discipline-card ${d.leisureLocked ? 'card--crimson' : ''}" data-lockout data-region="rail-discipline">
      <div class="score-hero">
        <span class="score-hero__icon">${ic('shield', 26)}</span>
        <div><div class="score-label">Discipline score</div><div class="score-big">${d.points}<small>PTS</small></div></div>
      </div>
      <div class="score-stats">
        <div class="score-stat">${ic('flame', 13)}<strong>${d.streakDays}</strong><span>DAY STREAK</span></div>
        <div class="score-stat">${ic('coins', 13)}<strong>${d.debtPoints}</strong><span>DEBT TO CLEAR</span></div>
        <div class="score-stat">${ic(d.leisureLocked ? 'lock' : 'unlock', 13)}<strong>${d.leisureLocked ? 'LOCKED' : 'FREE'}</strong><span>LEISURE</span></div>
      </div>
      <div class="debt-bar">
        <div class="score-label">${ic('coins', 10)} Debt clearance progress</div>
        <div class="progress"><span style="width:${Math.min(100, (d.debtPoints / maxDebt) * 100)}%"></span></div>
      </div>
      ${d.leisureLocked ? `<div style="margin-top:10px"><span class="badge-lock">${ic('lock', 11)} LEISURE LOCKED</span></div>` : ''}
    </section>

    <section class="card" data-region="rail-momentum">
      ${sectionHead('chart-no-axes-column', 'Momentum // 7D', `<span class="section-count">POINT DELTA</span>`)}
      <div class="chart-wrap chart-wrap--bar"><canvas id="momentum-chart"></canvas><div id="momentum-tooltip" class="chart-tip" hidden></div></div>
    </section>

    <section class="card" data-region="rail-balance">
      ${sectionHead('radar', 'Domain balance', `<span class="section-count">CLOSED WORK</span>`)}
      <div class="chart-wrap chart-wrap--radar"><canvas id="domain-chart"></canvas></div>
    </section>

    <section class="card" data-region="rail-domains">
      ${sectionHead('layers-3', 'Domain lanes')}
      <div class="nav-list">
        <button class="nav-item ${activeDomain === 'all' ? 'is-active' : ''}" data-action="domain-filter" data-value="all">${ic('layout-grid', 13)}<span>ALL LANES</span><span class="nav-count">${today.length}</span></button>
        <button class="nav-item ${activeDomain === 'mind' ? 'is-active' : ''}" data-action="domain-filter" data-value="mind">${ic('brain', 13)}<span>MIND LANES</span><span class="nav-count">${today.filter((b) => ['academics', 'reading', 'career'].includes(b.domain)).length}</span></button>
        ${counts.map(({ domain, count }) => `<button class="nav-item ${activeDomain === domain ? 'is-active' : ''}" data-action="domain-filter" data-value="${domain}">${ic(DOMAIN_ICONS[domain], 13)}<span>${esc(domain)}</span><span class="nav-count">${count}</span></button>`).join('')}
      </div>
    </section>

    <section class="card" data-region="rail-ledger">
      ${sectionHead('receipt-text', 'Ledger')}
      <div class="ledger-list scroll-y">${ledger || '<div class="empty-state">No rulings yet</div>'}</div>
      <div class="row" style="margin-top:9px">
        <button class="btn btn--sm grow" data-action="undo">${ic('undo-2', 12)} UNDO</button>
        <button class="btn btn--sm grow" data-action="redo">${ic('redo-2', 12)} REDO</button>
      </div>
    </section>
  </aside>`;
}

function blockCard(block, energy) {
  if (editingBlock === block.id) {
    return `<article class="block-card is-editing">
      <div class="domain-strip domain-${esc(block.domain)}"></div>
      <div class="block-card__body">
        <form class="entity-edit" data-form="block-edit" data-id="${esc(block.id)}">
          <div class="field"><label>Title</label><input name="title" value="${esc(block.title)}"></div>
          <div class="form-row">
            <div class="field"><label>Domain</label><select name="domain">${DOMAINS.map((d) => `<option value="${d}" ${block.domain === d ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
            <div class="field"><label>Energy</label><select name="energyWindow">${ENERGIES.map((e) => `<option value="${e}" ${block.energyWindow === e ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Minutes</label><input name="durationMinutes" type="number" value="${block.durationMinutes || 30}"></div>
            <div class="field"><label>Weight</label><input name="disciplineWeight" type="number" value="${block.disciplineWeight || 0}"></div>
          </div>
          <div class="field"><label>Recurrence</label>${recurrenceSelect(block.recurrence || 'once')}</div>
          ${dueField(`<div class="field"><label>Due</label><input name="dueAt" type="datetime-local" value="${esc(toLocalInput(block.dueAt))}"></div>`)}
          ${weekChecksField(block.weekDays || [])}
          <div class="row"><button class="btn btn--sm btn--primary" type="submit">${ic('save', 11)} SAVE</button><button type="button" class="btn btn--sm" data-action="block-edit-cancel">CANCEL</button></div>
        </form>
      </div>
    </article>`;
  }
  const matched = block.energyWindow === energy;
  const classes = [
    'block-card',
    matched ? 'is-matched' : '',
    block.status === 'locked' ? 'is-locked' : '',
    block.status === 'completed' ? 'is-done' : '',
    block.status === 'missed' ? 'is-missed' : ''
  ].filter(Boolean).join(' ');
  const actionable = block.status === 'pending';
  const status = STATUS_META[block.status] || STATUS_META.pending;
  return `
  <article class="${classes}" data-block-id="${esc(block.id)}">
    <div class="domain-strip domain-${esc(block.domain)}"></div>
    <div class="block-card__body">
      <div class="block-toprow">
        <span class="block-domain">${ic(DOMAIN_ICONS[block.domain] || 'circle', 12)} ${esc(block.domain.toUpperCase())}</span>
        <span class="chip chip--${block.energyWindow}">${ic(ENERGY_ICONS[block.energyWindow] || 'zap', 10)} ${esc(block.energyWindow.toUpperCase())}</span>
        ${block.recurrence && block.recurrence !== 'once'
          ? `<span class="chip chip--muted">${ic(RECURRENCE.find((r) => r.id === block.recurrence)?.icon || 'rotate-cw', 9)} ${esc((RECURRENCE.find((r) => r.id === block.recurrence) || RECURRENCE[0]).label)}</span>`
          : ''}
        <span class="chip ${block.dueAt && new Date(block.dueAt).getTime() < Date.now() ? 'chip--crimson' : 'chip--muted'}">${ic('clock-3', 9)} ${esc(dueLabel(block))}</span>
        ${block.domain === 'leisure' && block.status === 'locked' ? `<span class="lock-flag">${ic('lock', 10)} LOCKED</span>` : ''}
      </div>
      <h3 class="block-title">${esc(block.title)}</h3>
      <div class="block-metrics">
        <div class="metric">
          ${ic('clock-3', 13)}
          <span class="metric-value">${block.durationMinutes || 30}<small>min</small></span>
          <span class="metric-label">FOCUS</span>
        </div>
        <div class="metric">
          ${ic('target', 13)}
          <span class="metric-value">${Number(block.disciplineWeight) || 0}<small>pts</small></span>
          <span class="metric-label">AT STAKE</span>
        </div>
        ${block.isRecoveryTask ? `<div class="metric metric--recovery">${ic('heart-pulse', 13)}<span class="metric-value">REC</span><span class="metric-label">DEBT CUT</span></div>` : ''}
      </div>
      <div class="block-link-row">
        ${ic('link', 10)}
        <select data-change="block-link" data-id="${esc(block.id)}" title="Link this task to a roadmap">
          <option value="">NO PATH</option>
          ${getState().roadmaps.map((rm) => `<option value="${esc(rm.id)}" ${block.roadmapId === rm.id ? 'selected' : ''}>${esc(rm.title)}</option>`).join('')}
        </select>
      </div>
      <div class="block-foot">
        <div class="energy-pips" aria-label="Move block to energy window">
          ${ENERGIES.map((value) => `<button class="energy-pip ${value === block.energyWindow ? 'is-on' : ''}" data-action="block-energy" data-id="${esc(block.id)}" data-value="${value}" title="Move to ${value}">${ic(ENERGY_ICONS[value], 10)}<span>${value[0].toUpperCase()}</span></button>`).join('')}
        </div>
        <div class="block-actions">
          ${block.status === 'missed'
            ? `<button class="chip chip--crimson miss-pass-btn" data-action="block-miss" data-id="${esc(block.id)}" title="Request a late pass">${ic('circle-x', 10)} MISSED // LATE PASS?</button>`
            : actionable
            ? `<button class="icon-btn icon-btn--go" data-action="block-complete" data-id="${esc(block.id)}" title="Complete block">${ic('check', 14)}</button>
               <button class="icon-btn icon-btn--bad" data-action="block-missed-direct" data-id="${esc(block.id)}" title="Mark missed">${ic('x', 14)}</button>`
            : `<span class="chip ${status.cls}">${ic(status.icon, 10)} ${status.label}</span>`}
          <button class="icon-btn" data-action="block-edit" data-id="${esc(block.id)}" title="Edit block">${ic('pencil', 12)}</button>
          <button class="icon-btn" data-action="block-delete" data-id="${esc(block.id)}" title="Delete block">${ic('trash-2', 13)}</button>
        </div>
      </div>
    </div>
  </article>`;
}

function center(state, config) {
  const blocks = todayBlocks(state);
  const MIND_DOMAINS = ['academics', 'reading', 'career'];
  const visible = activeDomain === 'all'
    ? blocks
    : activeDomain === 'mind'
      ? blocks.filter((b) => MIND_DOMAINS.includes(b.domain))
      : blocks.filter((b) => b.domain === activeDomain);
  const mission = pickMission(state, config);
  const mismatch = mission ? '' : 'chip--muted';

  const missionHtml = mission ? `
    <div class="mission__title">${ic(DOMAIN_ICONS[mission.domain] || 'circle', 18)} ${esc(mission.title)}</div>
    <div class="mission__meta">
      ${chip(`${esc(mission.domain.toUpperCase())}`, 'chip--volt')}
      ${chip(`${esc(mission.energyWindow.toUpperCase())} FOCUS`, `chip--${mission.energyWindow}`)}
      ${chip(`${mission.durationMinutes || 30} min`, 'chip--outline')}
      ${chip(`${mission.disciplineWeight || 0} pts`, 'chip--outline')}
    </div>
    <div class="mission__actions">
      <button class="btn btn--primary" data-action="block-complete" data-id="${esc(mission.id)}">${ic('check', 14)} COMPLETE</button>
      <button class="btn" data-action="mission-next" data-id="${esc(mission.id)}">${ic('skip-forward', 13)} DEFER</button>
      <button class="btn btn--danger" data-action="block-missed-direct" data-id="${esc(mission.id)}">${ic('x', 13)} MISS</button>
    </div>` : `<div class="mission__empty">${ic('circle-check', 16)} No pending core missions. The board is clean — or you dodged the work. Check the timeline.</div>`;

  return `
  <main class="center scroll-y">
    <div class="today-head" id="today-section" data-region="today-head">
      <div>
        <h1>${ic('layout-dashboard', 22)} TODAY <em>COMMAND</em></h1>
        <div class="today-sub">${ic('circle-check', 10)} ${blocks.filter((b) => b.status === 'completed').length}/${blocks.length} BLOCKS CLOSED // ${activeDomain === 'all' ? 'ALL LANES' : activeDomain === 'mind' ? 'MIND LANES' : esc(activeDomain.toUpperCase())}</div>
      </div>
      <div class="row">
        <button class="btn btn--primary" data-action="reroute" title="Re-rank pending blocks by deadline, discipline weight and current energy; overflow Low-energy work past a 7h day cap gets pushed to tomorrow.">${ic('route', 13)} REROUTE DAY</button>
        ${state.discipline.leisureLocked ? `<span class="chip chip--crimson">${ic('lock', 10)} LEISURE LOCKED</span>` : `<span class="chip chip--volt">${ic('unlock', 10)} LEISURE OPEN</span>`}
      </div>
    </div>
    <div data-region="today-status" class="status-stack">
    <div class="info-strip">${ic('info', 12)} <strong>REROUTE DAY</strong> re-ranks pending blocks by deadline → weight → energy match, then pushes low-priority Low-energy overflow to tomorrow (7h cap).</div>
    ${state.discipline.leisureLocked ? `
    <div class="consequence-banner is-locked" data-lockout>
      ${ic('lock', 22)}
      <div><strong>LEISURE LOCKED</strong><span>DEBT ${state.discipline.debtPoints} PTS // CORE WORK ONLY UNTIL IT HITS ZERO. TWO MISSED CORE BLOCKS IN A DAY RESET YOUR STREAK.</span></div>
      ${ic('skull', 20)}
    </div>` : `
    <div class="consequence-banner is-open">
      ${ic('unlock', 20)}
      <div><strong>LEISURE UNLOCKED</strong><span>DEBT 0 // YOU BOUGHT BACK YOUR DOWNTIME. TRY NOT TO WASTE IT ON "JUST ONE MORE EPISODE".</span></div>
    </div>`}
    </div>

    <section class="mission" data-mission data-region="mission">
      <span class="section-title with-icon" style="color:#fff;margin:0">${ic('crosshair', 13)}<span>${mission ? 'CURRENT MISSION' : 'NO MISSION'}</span></span>
      ${missionHtml}
      <button class="mission__nuke" data-action="annihilate" title="Delete absolutely everything. Yes, really.">${ic('skull', 12)} DELETE ALL</button>
    </section>

    <section class="timeline" data-region="timeline">
      ${ENERGIES.map((energy) => {
        const lane = visible.filter((b) => b.energyWindow === energy).sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
        return `<div class="energy-lane" data-energy="${energy}">
          <div class="lane-head"><span>${ic(ENERGY_ICONS[energy], 12)} ${esc(energy.toUpperCase())}</span><span class="lane-count">${lane.length} BLOCKS</span></div>
          <div class="lane-list">
            ${lane.length ? lane.map((block) => blockCard(block, config.currentEnergyLevel)).join('') : '<div class="empty-state">Empty lane</div>'}
            <button class="lane-add" data-action="lane-add" data-value="${energy}">+ add ${energy} block</button>
          </div>
        </div>`;
      }).join('')}
    </section>

    <form class="card" data-form="add-block" data-region="add-block">
      ${sectionHead('plus', 'Inject block')}
      <div class="form-row">
        <div class="field"><label>Title</label><input name="title" data-draft="blockTitle" placeholder="What must get done?" required></div>
        <div class="field"><label>Domain</label><select name="domain">${DOMAINS.map((d) => `<option value="${d}">${d}</option>`).join('')}</select></div>
        <div class="field"><label>Energy</label><select name="energyWindow">${ENERGIES.map((e) => `<option value="${e}" ${e === addEnergy ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
        <div class="field"><label>Minutes</label><input name="durationMinutes" type="number" min="5" value="30"></div>
        <div class="field"><label>Weight</label><input name="disciplineWeight" type="number" min="0" value="10"></div>
        <div class="field"><label>Recurrence</label>${recurrenceSelect('once', 'addBlockRecurrence')}</div>
        ${dueField(`<div class="field"><label>Due (blank = smart predict)</label><input name="dueAt" type="datetime-local" data-draft="addBlockDue"></div>`)}
        ${weekChecksField()}
        <button class="btn btn--primary" type="submit">${ic('plus', 12)} ADD BLOCK</button>
      </div>
    </form>

    <section class="workspace" data-region="workspace">
      <div class="workspace-panel">${renderWorkspace(state)}</div>
    </section>
  </main>`;
}

function renderWorkspace(state) {
  return `<div class="workspace-grid">
    <section class="workspace-cell" id="ws-roadmaps">${sectionHead('map', 'Roadmap tree editor', `<span class="section-count">${state.roadmaps.length} PATHS</span>`)}${renderRoadmaps(state)}</section>
    <section class="workspace-cell" id="ws-training">${sectionHead('dumbbell', 'Workout split matrix', `<span class="section-count">${state.workouts.length} EXERCISES</span>`)}${renderTraining(state)}</section>
    <section class="workspace-cell workspace-cell--books" id="ws-books">${sectionHead('book-open', 'Reading queue', `<span class="section-count">${state.books.filter((b) => b.status !== 'finished').length} OPEN</span>`)}${renderBooks(state)}</section>
  </div>`;
}

function newMilestoneRow() {
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return `<div class="milestone-edit-row" data-ms-row data-ms-new="1">
    <input class="ms-title" name="ms_new_${suffix}" placeholder="Milestone title">
    <input class="ms-details" name="md_new_${suffix}" placeholder="Details → generates daily tasks">
    <input class="ms-due" type="date" name="due_new_${suffix}">
    <input class="ms-est" type="number" min="0" value="2" name="est_new_${suffix}" title="Estimated blocks">
    <label class="ms-done"><input type="checkbox" name="done_new_${suffix}"> Done</label>
    <button type="button" class="btn btn--sm btn--icon" data-action="ms-up" title="Move up">${ic('arrow-up', 11)}</button>
    <button type="button" class="btn btn--sm btn--icon" data-action="ms-down" title="Move down">${ic('arrow-down', 11)}</button>
    <button type="button" class="btn btn--sm btn--icon" data-action="ms-remove-row" title="Remove row">${ic('x', 11)}</button>
  </div>`;
}

function renderRoadmaps(state) {
  const linked = (id) => state.blocks.filter((b) => b.roadmapId === id).length;
  const linkedBlocks = (id) => state.blocks
    .filter((b) => b.roadmapId === id)
    .sort((a, b) => `${a.date}${a.order ?? 99}`.localeCompare(`${b.date}${b.order ?? 99}`));
  const linkableTasks = state.blocks
    .filter((b) => !b.roadmapId && b.status === 'pending')
    .sort((a, b) => a.date.localeCompare(b.date) || (a.order ?? 99) - (b.order ?? 99))
    .slice(0, 12);
  return `
    <form class="form-row" data-form="roadmap-form" style="margin-bottom:12px">
      <div class="field"><label>Title</label><input name="title" data-draft="rmTitle" placeholder="Roadmap title" required></div>
      <div class="field"><label>Domain</label><select name="domain">${ROADMAP_DOMAINS.map((d) => `<option value="${d}">${d}</option>`).join('')}</select></div>
      <div class="field"><label>Deadline</label><input name="deadline" type="date"></div>
      <div class="field" style="flex:2 1 260px"><label>Milestones (one per line)</label><textarea name="milestones" data-draft="rmMilestones" placeholder="Phase 1&#10;Phase 2"></textarea></div>
      <label class="auto-miss-row"><input class="auto-miss-check" type="checkbox" name="generateBlocks"> GENERATE DAILY TASKS</label>
      <button class="btn btn--dark" type="submit">${ic('plus', 12)} BUILD PATH</button>
    </form>
    <div class="list">
      ${state.roadmaps.length ? state.roadmaps.map((rm) => editingRoadmap === rm.id ? `
        <article class="roadmap-card is-editing">
          <div class="domain-strip domain-${esc(rm.domain)}"></div>
          <div class="roadmap-card__body">
            <form class="rm-edit-form" data-form="roadmap-edit" data-id="${esc(rm.id)}">
              <div class="field"><label>Title</label><input name="title" value="${esc(rm.title)}"></div>
              <div class="field"><label>Deadline</label><input name="deadline" type="date" value="${rm.deadline ? esc(rm.deadline.slice(0, 10)) : ''}"></div>
              <div class="field"><label>Milestones // title · details · due · blocks · done — reorder with arrows</label>
                <div class="ms-rows">
                ${rm.milestones.map((ms) => `<div class="milestone-edit-row" data-ms-row data-ms-id="${esc(ms.id)}">
                  <input class="ms-title" name="ms_${esc(ms.id)}" value="${esc(ms.title)}">
                  <input class="ms-details" name="md_${esc(ms.id)}" value="${esc(ms.details || '')}" placeholder="Details → generates daily tasks">
                  <input class="ms-due" type="date" name="due_${esc(ms.id)}" value="${ms.dueDate ? esc(String(ms.dueDate).slice(0, 10)) : ''}" title="Due date">
                  <input class="ms-est" type="number" min="0" name="est_${esc(ms.id)}" value="${ms.estimatedBlocks || 2}" title="Estimated blocks">
                  <label class="ms-done"><input type="checkbox" name="done_${esc(ms.id)}" ${ms.completed ? 'checked' : ''}> Done</label>
                  <button type="button" class="btn btn--sm btn--icon" data-action="ms-up" title="Move up">${ic('arrow-up', 11)}</button>
                  <button type="button" class="btn btn--sm btn--icon" data-action="ms-down" title="Move down">${ic('arrow-down', 11)}</button>
                  <button type="button" class="btn btn--sm btn--icon" data-action="milestone-delete" data-id="${esc(rm.id)}" data-milestone="${esc(ms.id)}" title="Remove milestone">${ic('trash-2', 11)}</button>
                </div>`).join('') || '<div class="empty-state">No milestones</div>'}
                </div>
                <button type="button" class="btn btn--sm" data-action="ms-add" data-id="${esc(rm.id)}">${ic('plus', 11)} MILESTONE</button>
              </div>
              <div class="row"><button class="btn btn--sm btn--primary" type="submit">${ic('save', 11)} SAVE PATH</button><button type="button" class="btn btn--sm" data-action="roadmap-edit-cancel">CANCEL</button></div>
            </form>
          </div>
        </article>` : `
        <article class="roadmap-card">
          <div class="domain-strip domain-${esc(rm.domain)}"></div>
          <div class="roadmap-card__body">
            <div class="row row--between">
              <div class="roadmap-title">${ic(DOMAIN_ICONS[rm.domain] || 'map', 14)} ${esc(rm.title)}</div>
              <div class="row">${deadlineChip(rm.deadline)}<button class="btn btn--sm btn--icon" data-action="roadmap-edit" data-id="${esc(rm.id)}" title="Edit roadmap">${ic('pencil', 12)}</button><button class="btn btn--sm btn--icon" data-action="roadmap-delete" data-id="${esc(rm.id)}" title="Delete">${ic('trash-2', 12)}</button></div>
            </div>
            <div class="roadmap-meta">${chip(rm.domain, 'chip--muted')}${chip(rm.createdBy, 'chip--muted')}${chip(`${linked(rm.id)} LINKED TASKS`, 'chip--volt')}</div>
            <div class="progress-line">${ic('activity', 10)} ${rm.progress || 0}% COMPLETE // ${rm.milestones.filter((m) => m.completed).length}/${rm.milestones.length} MILESTONES</div>
            <div class="progress"><span style="width:${rm.progress || 0}%"></span></div>
            <div class="milestone-list">
              ${rm.milestones.map((ms) => `<div class="milestone-row ${ms.completed ? 'is-done' : ''}">
                <button class="milestone-check ${ms.completed ? 'is-done' : ''}" data-action="milestone-toggle" data-id="${esc(rm.id)}" data-milestone="${esc(ms.id)}">${ms.completed ? ic('check', 10) : ''}</button>
                <span class="grow">${esc(ms.title)}</span>
                ${ms.dueDate ? chip(esc(ms.dueDate), 'chip--muted') : ''}
                ${chip(`${ms.estimatedBlocks || 0} blocks`, 'chip--muted')}
                ${ms.completed ? '' : `<button class="btn btn--sm btn--icon" data-action="milestone-generate" data-id="${esc(rm.id)}" data-milestone="${esc(ms.id)}" title="Generate daily tasks from details">${ic('sparkles', 11)}</button>`}
              </div>`).join('') || '<div class="empty-state">No milestones</div>'}
            </div>
            <div class="roadmap-linked">
              <div class="eyebrow">${ic('link', 10)} Linked tasks (${linkedBlocks(rm.id).length})</div>
              ${linkedBlocks(rm.id).length ? linkedBlocks(rm.id).map((b) => `
                <div class="linked-row">
                  ${chip(b.status.toUpperCase(), b.status === 'completed' ? 'chip--volt' : b.status === 'missed' ? 'chip--crimson' : 'chip--muted')}
                  <span class="grow truncate">${esc(b.title)}</span>
                  <span class="mono linked-meta">${esc(b.date.slice(5))} · ${esc(b.energyWindow)} · ${b.durationMinutes || 30}m</span>
                  <button class="btn btn--sm btn--icon" data-action="unlink-block" data-id="${esc(b.id)}" title="Unlink task">${ic('unlink', 11)}</button>
                </div>`).join('') : '<div class="empty-state">No linked tasks yet</div>'}
              <div class="row linked-tools">
                <select data-change="roadmap-link-task" data-id="${esc(rm.id)}">
                  <option value="">Link existing pending task…</option>
                  ${linkableTasks.map((b) => `<option value="${esc(b.id)}">${esc(b.title)}</option>`).join('')}
                </select>
              </div>
              <form class="row linked-new" data-form="roadmap-new-task" data-id="${esc(rm.id)}">
                <input name="title" placeholder="New linked task title" required>
                <select name="energyWindow">${ENERGIES.map((e) => `<option value="${e}">${e}</option>`).join('')}</select>
                <button class="btn btn--sm btn--primary" type="submit">${ic('plus', 11)} TASK</button>
              </form>
            </div>
          </div>
        </article>`).join('') : '<div class="empty-state">No paths yet. Build one above or ask the AI coach.</div>'}
    </div>`;
}

function weightField({ weight = 0, bodyweight = false, weightName = 'currentWeightKg', weightDraft = '', bodyDraft = '', showLabel = true }) {
  return `<div class="field weight-field ${bodyweight ? 'is-bodyweight' : ''}">
    <label>Weight (Kg)</label>
    <input class="kg-input" name="${weightName}" type="number" step="0.5" value="${bodyweight ? '' : weight}" data-draft="${weightDraft}">
    <span class="bw-value" aria-hidden="true">Bodyweight</span>
    <label class="bw-check">
      <input type="checkbox" name="isBodyweight" data-change="bodyweight-toggle" data-draft="${bodyDraft}" ${bodyweight ? 'checked' : ''}>
      <span class="bw-check__box">${ic('check', 11)}</span>
      <span>Use my own Bodyweight</span>
    </label>
  </div>`;
}

function syncWeightFields(rootElement) {
  rootElement.querySelectorAll('.weight-field').forEach((field) => {
    field.classList.toggle('is-bodyweight', Boolean(field.querySelector('input[type="checkbox"]')?.checked));
  });
}

function categorySelect(state, draftKey, level = 1, selected = '', exclude = []) {
  const categories = getWorkoutCategories().filter((category) => !exclude.includes(category));
  const name = level === 1 ? 'category' : `additionalCategory${level - 1}`;
  return `<select name="${name}" data-draft="${draftKey}" data-cat-level="${level}" data-change="wo-category" ${level === 1 ? 'required' : ''}>
    <option value="">${level === 1 ? '— SELECT CATEGORY —' : '— ADDITIONAL (OPTIONAL) —'}</option>
    ${selected && !categories.includes(selected) ? `<option value="${esc(selected)}" selected>${esc(selected.toUpperCase())}</option>` : ''}
    ${categories.map((category) => `<option value="${esc(category)}" ${category === selected ? 'selected' : ''}>${esc(String(category).toUpperCase())}</option>`).join('')}
    <option value="__new__" ${selected === '__new__' ? 'selected' : ''}>＋ ADD NEW CATEGORY</option>
  </select>`;
}

function newCategoryField(draftKey, level = 1) {
  const name = level === 1 ? 'newCategory' : `newCategory${level}`;
  return `<input class="wo-new-category" name="${name}" data-draft="${draftKey}" data-cat-new="${level}" placeholder="New category ${level}" hidden>`;
}

function categoryFields(state, prefix, selected = []) {
  return [1, 2, 3].map((level) => `
    <div class="field cat-field" data-cat-wrap="${level}" ${level > 1 ? 'hidden' : ''}>
      <label>${level === 1 ? 'Primary category' : level === 2 ? 'Supplementary category' : 'Final category'}</label>
      ${categorySelect(state, `${prefix}Cat${level}`, level, selected[level - 1] || '', selected.slice(0, level - 1))}
      ${newCategoryField(`${prefix}New${level}`, level)}
    </div>`).join('');
}

function syncCategoryFields(form) {
  if (!form) return;
  for (let level = 1; level <= 3; level += 1) {
    const select = form.querySelector(`select[data-cat-level="${level}"]`);
    const custom = form.querySelector(`input[data-cat-new="${level}"]`);
    const wrap = form.querySelector(`[data-cat-wrap="${level}"]`);
    if (custom) custom.hidden = select?.value !== '__new__';
    if (level > 1 && wrap) {
      const previous = form.querySelector(`select[data-cat-level="${level - 1}"]`);
      const previousCustom = form.querySelector(`input[data-cat-new="${level - 1}"]`);
      const value = previous?.value === '__new__'
        ? String(previousCustom?.value || '').trim()
        : String(previous?.value || '').trim();
      wrap.hidden = !value;
      if (!value && select) select.value = '';
      if (!value && custom) { custom.hidden = true; custom.value = ''; }
    }
  }
}

function resolvedCategories(data) {
  const categories = [];
  for (let level = 1; level <= 3; level += 1) {
    const key = level === 1 ? 'category' : `additionalCategory${level - 1}`;
    let value = String(data.get(key) || '').trim();
    if (value === '__new__') {
      value = String(data.get(level === 1 ? 'newCategory' : `newCategory${level}`) || '').trim();
    }
    if (value && !categories.includes(value)) categories.push(value);
  }
  return categories;
}

function renderCategoryChips(state) {
  const categories = ['all', ...getWorkoutCategories()];
  return categories.map((category) => `<button class="category-chip ${activeCategory === category ? 'is-active' : ''}" data-action="category-filter" data-value="${esc(category)}">${ic(category === 'all' ? 'layout-grid' : 'dumbbell', 11)} ${esc(category.toUpperCase())}</button>`).join('');
}

function renderWorkoutGrid(state) {
  const today = todayStr();
  const categoriesOf = (w) => [w.category, ...(w.additionalCategories || [])].filter(Boolean);
  const workouts = activeCategory === 'all'
    ? state.workouts
    : state.workouts.filter((w) => expandCategories(categoriesOf(w)).includes(activeCategory));
  return workouts.length ? workouts.map((w) => {
    const todaySets = (w.history || [])
      .filter((item) => item.date === today)
      .reduce((sum, item) => sum + (Number(item.sets) || 0), 0);
    return editingWorkout === w.id ? `
    <article class="workout-card is-editing">
      <form class="entity-edit" data-form="workout-edit" data-id="${esc(w.id)}">
        <div class="field"><label>Exercise</label><input name="name" value="${esc(w.name)}"></div>
        ${categoryFields(state, `woEdit_${w.id}`, [w.category, ...(w.additionalCategories || [])])}
        <div class="form-row">
          <div class="field"><label>Sets</label><input name="targetSets" type="number" value="${w.targetSets}"></div>
          <div class="sets-warning" hidden>4+ sets in one session hurts recovery and consistency — split across days.</div>
          <div class="field"><label>Reps</label><input name="targetReps" value="${esc(w.targetReps)}"></div>
          ${weightField({ weight: w.currentWeightKg, bodyweight: w.isBodyweight, weightDraft: `woEditWeight_${w.id}`, bodyDraft: `woEditBody_${w.id}` })}
        </div>
        <div class="row"><button class="btn btn--sm btn--primary" type="submit">${ic('save', 11)} SAVE</button><button type="button" class="btn btn--sm" data-action="workout-edit-cancel">CANCEL</button></div>
      </form>
    </article>` : `
    <article class="workout-card ${todaySets ? `is-logged is-logged-${Math.min(3, todaySets)}` : ''}">
      <div class="exercise-head">
        <div><div class="exercise-name">${ic('dumbbell', 13)} ${esc(w.name)}</div><div class="exercise-meta">${categoriesOf(w).map((c) => esc(String(c).toUpperCase())).join(' + ')} // ${w.targetSets} SETS × ${esc(w.targetReps)} REPS // ${w.isBodyweight ? 'Body' : `${w.currentWeightKg} KG`}</div></div>
        <div class="row">
          ${todaySets ? `<span class="chip chip--muted">${ic('check', 9)} ${todaySets} TODAY</span>` : ''}
          <button class="btn btn--sm btn--icon" data-action="workout-edit" data-id="${esc(w.id)}" title="Edit">${ic('pencil', 12)}</button>
          <button class="btn btn--sm btn--icon" data-action="workout-delete" data-id="${esc(w.id)}" title="Delete">${ic('trash-2', 12)}</button>
        </div>
      </div>
      <form class="log-row" data-form="log-set" data-id="${esc(w.id)}">
        <div class="field"><label>Sets</label><input name="sets" type="number" value="1" min="1"></div>
        <div class="field"><label>Reps</label><input name="reps" type="number" value="${parseInt(w.targetReps, 10) || 8}"></div>
        <div class="field weight-field is-readonly">
          <label>Weight (Kg)</label>
          <span class="bw-readonly">${w.isBodyweight ? 'Body' : `${w.currentWeightKg} KG`}</span>
          <input type="hidden" name="isBodyweight" value="${w.isBodyweight ? '1' : ''}">
        </div>
        <button class="btn btn--sm btn--primary" type="submit">${ic('plus', 11)} LOG SET</button>
      </form>
      <div class="history-line">${ic('calendar-days', 10)} LAST: ${w.lastPerformed || 'NEVER'} // ${todaySets} TODAY // ${(w.history || []).length} TOTAL</div>
    </article>`;
  }).join('') : '<div class="empty-state">No exercises in this category.</div>';
}

function renderTraining(state) {
  return `
    <div class="category-chips">${renderCategoryChips(state)}</div>
    <form class="form-row" data-form="workout-form" style="margin-bottom:12px">
      <div class="field"><label>Exercise</label><input name="name" data-draft="woName" placeholder="e.g. Incline dumbbell press" required></div>
      ${categoryFields(state, 'wo')}
      <div class="field"><label>Sets</label><input name="targetSets" type="number" value="3"></div>
      <div class="sets-warning" hidden>4+ sets in one session hurts recovery and consistency — split across days.</div>
      <div class="field"><label>Reps</label><input name="targetReps" value="8-10"></div>
      ${weightField({ weightDraft: 'woWeight', bodyDraft: 'woBodyweight' })}
      <button class="btn btn--dark" type="submit">${ic('plus', 12)} ADD EXERCISE</button>
    </form>
    <div class="workout-grid">${renderWorkoutGrid(state)}</div>`;
}

function pastBlocks(state) {
  const today = todayStr();
  return state.blocks
    .filter((block) => block.date < today)
    .sort((a, b) => b.date.localeCompare(a.date) || (a.order ?? 99) - (b.order ?? 99));
}

function renderGraveyard(state) {
  const buried = pastBlocks(state);
  const shown = buried.slice(0, graveyardShown);
  const tomb = (block) => {
    if (graveyardEditing === block.id) {
      return `<article class="tomb tomb--editing">
        <form class="entity-edit" data-form="graveyard-edit" data-id="${esc(block.id)}">
          <div class="field"><label>Title</label><input name="title" value="${esc(block.title)}"></div>
          <div class="form-row">
            <div class="field"><label>Domain</label><select name="domain">${DOMAINS.map((d) => `<option value="${d}" ${block.domain === d ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
            <div class="field"><label>Energy</label><select name="energyWindow">${ENERGIES.map((e) => `<option value="${e}" ${block.energyWindow === e ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Date</label><input name="date" type="date" value="${esc(block.date)}"></div>
            <div class="field"><label>Due</label><input name="dueAt" type="datetime-local" value="${esc(toLocalInput(block.dueAt))}"></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Minutes</label><input name="durationMinutes" type="number" value="${block.durationMinutes || 30}"></div>
            <div class="field"><label>Weight</label><input name="disciplineWeight" type="number" value="${block.disciplineWeight || 0}"></div>
            <div class="field"><label>Recurrence</label>${recurrenceSelect(block.recurrence || 'once')}</div>
          </div>
          <div class="row"><button class="btn btn--sm btn--primary" type="submit">${ic('save', 11)} SAVE</button><button type="button" class="btn btn--sm" data-action="graveyard-edit-cancel">CANCEL</button></div>
        </form>
      </article>`;
    }
    const statusIcon = block.status === 'completed' ? 'check' : block.status === 'missed' ? 'x' : 'ghost';
    return `<article class="tomb tomb--${esc(block.status)}">
      <span class="tomb__rip">RIP</span>
      <div class="tomb__icon">${ic(statusIcon, 16)}</div>
      <h4 class="tomb__title">${esc(block.title)}</h4>
      <div class="tomb__meta">${ic('calendar-days', 10)} ${esc(block.date)} · ${ic(DOMAIN_ICONS[block.domain] || 'circle', 10)} ${esc(block.domain.toUpperCase())} · ${ic('clock-3', 10)} ${block.durationMinutes || 30}m</div>
      <div class="tomb__actions">
        ${block.status === 'missed'
          ? `<button class="icon-btn icon-btn--bad" data-action="block-miss" data-id="${esc(block.id)}" title="Late pass">${ic('circle-x', 13)}</button>`
          : block.status !== 'completed'
            ? `<button class="icon-btn icon-btn--go" data-action="block-complete" data-id="${esc(block.id)}" title="Complete (late)">${ic('check', 13)}</button>
               <button class="icon-btn icon-btn--bad" data-action="block-missed-direct" data-id="${esc(block.id)}" title="Mark missed">${ic('x', 13)}</button>`
            : `<span class="chip chip--muted">${ic('check', 9)} DONE</span>`}
        <button class="icon-btn" data-action="graveyard-revive" data-id="${esc(block.id)}" title="Revive to today">${ic('rotate-ccw', 13)}</button>
        <button class="icon-btn" data-action="graveyard-edit" data-id="${esc(block.id)}" title="Edit">${ic('pencil', 12)}</button>
        <button class="icon-btn" data-action="block-delete" data-id="${esc(block.id)}" title="Delete forever">${ic('trash-2', 13)}</button>
      </div>
    </article>`;
  };

  return `<section class="graveyard">
    <div class="graveyard__head">
      <span class="graveyard__title">${ic('skull', 14)} TASK GRAVEYARD</span>
      <span class="section-count">${buried.length} BURIED</span>
    </div>
    ${buried.length ? `
      <div class="tomb-list">${shown.map(tomb).join('')}</div>
      ${shown.length < buried.length
        ? '<div class="tomb-sentinel" data-graveyard-sentinel><span>Digging…</span></div>'
        : '<div class="tomb-end">☠</div>'}
    ` : '<div class="empty-state">Nothing buried yet. Suspiciously clean.</div>'}
  </section>`;
}

function observeGraveyard() {
  graveyardObserver?.disconnect();
  graveyardObserver = null;
  const sentinel = root?.querySelector('[data-graveyard-sentinel]');
  if (!sentinel || typeof IntersectionObserver === 'undefined') return;
  graveyardObserver = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      graveyardShown += 5;
      ctx?.refresh();
    }
  }, { root: root.querySelector('.center'), threshold: 0.1 });
  graveyardObserver.observe(sentinel);
}

function renderBooks(state) {
  return `
    <form class="form-row" data-form="book-form" style="margin-bottom:12px">
      <div class="field book-search-field" style="flex:2 1 240px"><label>Book title (EN / FR / AR)</label><input name="title" data-draft="bookTitle" data-role="book-search" placeholder="Type a title — live matches appear below" autocomplete="off" required><div class="book-suggestions" data-book-suggestions hidden></div></div>
      <div class="field"><label>Language</label><select name="language"><option value="">auto</option><option value="ar">ar</option><option value="en">en</option><option value="fr">fr</option><option value="other">other</option></select></div>
      <button class="btn btn--dark" type="submit">${ic('plus', 12)} QUEUE BOOK</button>
    </form>
    <div class="book-list">
      ${state.books.length ? state.books.map((book) => editingBook === book.id ? `

        <article class="book-card is-editing">
          <form class="entity-edit" data-form="book-edit" data-id="${esc(book.id)}">
            <div class="field"><label>Title</label><input name="title" value="${esc(book.title)}"></div>
            <div class="field"><label>Authors</label><input name="authors" value="${esc((book.authors || []).join(', '))}"></div>
            <div class="form-row">
              <div class="field"><label>Language</label><select name="language">${['ar', 'en', 'fr', 'other'].map((l) => `<option value="${l}" ${book.language === l ? 'selected' : ''}>${l.toUpperCase()}</option>`).join('')}</select></div>
              <div class="field"><label>Status</label><select name="status">${['reading', 'queued', 'finished'].map((s) => `<option value="${s}" ${book.status === s ? 'selected' : ''}>${s.toUpperCase()}</option>`).join('')}</select></div>
            </div>
            <div class="form-row">
              <div class="field"><label>Pages read</label><input name="pagesRead" type="number" value="${book.pagesRead || 0}"></div>
              <div class="field"><label>Total pages</label><input name="pageCount" type="number" value="${book.pageCount || 0}"></div>
            </div>
            <div class="row"><button class="btn btn--sm btn--primary" type="submit">${ic('save', 11)} SAVE</button><button type="button" class="btn btn--sm" data-action="book-edit-cancel">CANCEL</button></div>
          </form>
        </article>` : `
        <article class="book-card ${book.status === 'finished' ? 'is-finished' : ''}">
          ${book.coverUrl
            ? `<img class="book-cover" src="${esc(book.coverUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
            : `<div class="book-cover book-cover--placeholder">${ic('book-open', 20)}</div>`}
          <div class="book-info">
            <div class="book-title">${ic('book-open', 12)} ${esc(book.title)}</div>
            <div class="book-authors">${esc((book.authors || []).join(', ') || 'UNKNOWN AUTHOR')} // ${esc(book.language.toUpperCase())} // ${esc(book.sourceApi)}</div>
            <div class="book-actions">
              <select data-change="book-status" data-id="${esc(book.id)}">
                ${['reading', 'queued', 'finished'].map((s) => `<option value="${s}" ${book.status === s ? 'selected' : ''}>${s.toUpperCase()}</option>`).join('')}
              </select>
              <span class="book-pages">${ic('book-open', 10)} ${book.pagesRead}/${book.pageCount || '?'} PAGES</span>
              <button class="btn btn--sm btn--icon" data-action="book-finish" data-id="${esc(book.id)}" title="Mark finished">${ic('check', 12)}</button>
              <button class="btn btn--sm btn--icon" data-action="book-edit" data-id="${esc(book.id)}" title="Edit book">${ic('pencil', 12)}</button>
              <button class="btn btn--sm btn--icon" data-action="book-delete" data-id="${esc(book.id)}" title="Delete">${ic('trash-2', 12)}</button>
            </div>
          </div>
        </article>`).join('') : '<div class="empty-state">Reading queue empty. That is suspicious.</div>'}
    </div>
    ${renderGraveyard(state)}`;
}

async function copyChatMessage(index, button) {
  const msg = ctx.getChat()[index];
  if (!msg) return;
  const text = String(msg.content ?? '');
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (_) { /* noop */ }
    ta.remove();
  }
  ctx.notify('COPIED TO CLIPBOARD', 'good');
  if (button) {
    button.classList.add('is-copied');
    button.innerHTML = ic('check', 12);
    window.lucide?.createIcons({ attrs: { 'stroke-width': 2.5 } });
    setTimeout(() => {
      button.innerHTML = ic('copy', 12);
      window.lucide?.createIcons({ attrs: { 'stroke-width': 2.5 } });
      button.classList.remove('is-copied');
    }, 1200);
  }
}

function dock(state, config) {
  const chat = ctx.getChat();
  const chatHtml = chat.length ? chat.map((msg, idx) => {
    const isEditing = editingChatIndex === idx && msg.role === 'user';
    const editCount = Number(msg.editCount) || 0;
    const bodyHtml = isEditing ? `
      <form class="chat-edit-form" data-form="chat-edit" data-index="${idx}">
        <textarea name="message">${esc(msg.content)}</textarea>
        <div class="chat-edit-row">
          <button class="btn btn--sm btn--primary" type="submit">SAVE &amp; RESEND</button>
          <button class="btn btn--sm" type="button" data-action="chat-edit-cancel">CANCEL</button>
        </div>
        <div class="chat-edit-hint">EDIT ${editCount}/3 // RESENDING UNDOES PREVIOUS AI ACTIONS</div>
      </form>` : `<div class="chat-msg__body">${msg.role === 'assistant' && msg.kind !== 'error' && msg.kind !== 'tool' ? renderMarkdown(msg.content) : esc(msg.content)}</div>`;
    const actions = isEditing ? '' : `<div class="chat-actions">
      <button type="button" class="chat-act" data-action="chat-copy" data-index="${idx}" title="Copy" aria-label="Copy">${ic('copy', 12)}</button>
      ${msg.role === 'user' && !ctx.isBusy() ? `
      <button type="button" class="chat-act" data-action="chat-edit" data-index="${idx}" title="Edit" aria-label="Edit" ${editCount >= 3 ? 'disabled' : ''}>${ic('pencil', 12)}</button>
      <button type="button" class="chat-act" data-action="chat-resend" data-index="${idx}" title="Resend" aria-label="Resend">${ic('refresh-ccw', 12)}</button>` : ''}
    </div>`;
    return `
    <div class="chat-msg chat-msg--${esc(msg.kind || msg.role)}">
      <strong>${ic(msg.kind === 'tool' ? 'wrench' : msg.kind === 'error' ? 'triangle-alert' : msg.role === 'user' ? 'user' : 'bot', 11)} ${esc(msg.kind === 'tool' ? 'TOOL OUTPUT' : msg.kind === 'error' ? 'ERROR' : msg.role === 'user' ? 'YOU' : 'COACH')}</strong>
      ${bodyHtml}
      ${actions}
    </div>`;
  }).join('') : '<div class="chat-empty">COACH ONLINE.<br>Ask for a plan, a reroute or a reality check.<br>Authority: FULL // Undo: ALWAYS</div>';

  const aiView = `
    <div class="chat-log scroll-y" id="desktop-chat-log">${chatHtml}</div>
    <div class="quick-row">
      <button class="btn" data-action="ai-quick" data-prompt="Plan my day around my current energy level. Be ruthless about priorities.">${ic('calendar-check', 11)} PLAN DAY</button>
      <button class="btn" data-action="ai-quick" data-prompt="Reroute what is left today and tell me what got cut and why.">${ic('route', 11)} REROUTE</button>
      <button class="btn" data-action="ai-quick" data-prompt="Audit my discipline standing. If leisure should be locked, lock it and add a recovery task.">${ic('shield-alert', 11)} AUDIT</button>
      <button class="btn" data-action="clear-chat">${ic('eraser', 11)} CLEAR</button>
    </div>
    <form class="chat-form" data-form="chat">
      <textarea name="message" data-draft="aiMessage" placeholder="Order the coach..." ${ctx.isBusy() ? 'disabled' : ''}></textarea>
      <div class="row">
        <span class="chat-hint">MAX 5 TOOL TURNS // UNDO ARMED</span>
        <button class="btn btn--primary" type="submit" ${ctx.isBusy() ? 'disabled' : ''}>${ic('send', 12)} SEND</button>
      </div>
    </form>`;

  const manualView = `
    <div class="dock-manual scroll-y">
      <form class="dock-form" data-form="dock-block">
        <div class="dock-form__head">${ic('list-checks', 13)} QUICK BLOCK</div>
        <input name="title" data-draft="dockBlock" placeholder="Block title" required>
        <div class="form-row">
          <div class="field"><label>Domain</label><select name="domain">${DOMAINS.map((d) => `<option value="${d}">${d}</option>`).join('')}</select></div>
          <div class="field"><label>Energy</label><select name="energyWindow">${ENERGIES.map((e) => `<option value="${e}" ${e === config.currentEnergyLevel ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
        </div>
        <div class="field"><label>Recurrence</label>${recurrenceSelect('once', 'dockBlockRecurrence')}</div>
        ${dueField(`<div class="field"><label>Due (blank = smart predict)</label><input name="dueAt" type="datetime-local" data-draft="dockBlockDue"></div>`)}
        ${weekChecksField()}
        <button class="btn btn--primary btn--block" type="submit">${ic('plus', 12)} ADD BLOCK</button>
      </form>
      <form class="dock-form" data-form="dock-path">
        <div class="dock-form__head">${ic('map', 13)} QUICK PATH</div>
        <input name="title" data-draft="dockPath" placeholder="Roadmap title" required>
        <div class="form-row"><div class="field"><label>Domain</label><select name="domain">${ROADMAP_DOMAINS.map((d) => `<option value="${d}">${d}</option>`).join('')}</select></div></div>
        <button class="btn btn--primary btn--block" type="submit">${ic('plus', 12)} BUILD PATH</button>
      </form>
      <form class="dock-form" data-form="dock-lift">
        <div class="dock-form__head">${ic('dumbbell', 13)} QUICK LIFT</div>
        <input name="name" data-draft="dockLift" placeholder="Exercise name" required>
        ${categoryFields(state, 'dockLift')}
        ${weightField({ weightDraft: 'dockLiftWeight', bodyDraft: 'dockLiftBody' })}
        <button class="btn btn--primary btn--block" type="submit">${ic('plus', 12)} ADD EXERCISE</button>
      </form>
      <form class="dock-form" data-form="dock-book">
        <div class="dock-form__head">${ic('book-open', 13)} QUICK BOOK</div>
        <input name="title" data-draft="dockBook" placeholder="Book title" required>
        <button class="btn btn--primary btn--block" type="submit">${ic('plus', 12)} QUEUE BOOK</button>
      </form>
    </div>`;

  const settings = `
    <details class="dock-settings" data-region="dock-settings" data-details="ai-settings">
      <summary>${ic('settings-2', 12)} AI SETTINGS / BYOK <span class="section-count">EXPAND / COLLAPSE</span><span class="summary-arrow">▾</span></summary>
      <div class="dock-settings__body">
        <div class="grid-3">
          <div class="field"><label>Provider</label><select data-change="ai-provider">
            ${Object.entries({ pollinations: 'POLLINATIONS (FREE)', groq: 'GROQ', gemini: 'GEMINI', openrouter: 'OPENROUTER' }).map(([key, label]) => `<option value="${key}" ${config.provider === key ? 'selected' : ''}>${label}</option>`).join('')}
          </select></div>
          <div class="field"><label>Model</label>${modelField(config.provider, config.models[config.provider] || '', 'aiModel')}
            ${config.provider === 'openrouter' ? `<button class="btn btn--sm btn--icon" data-action="refresh-models" title="Fetch live OpenRouter models">${ic('refresh-cw', 11)}</button>` : ''}
          </div>
        </div>
        <div class="field"><label>${PROVIDERS[config.provider]?.keyless ? 'API key — not needed for this provider' : 'BYOK API key (local only)'}</label><input type="password" data-draft="apiKey" placeholder="${PROVIDERS[config.provider]?.keyless ? 'no key required' : 'sk-...'}" value="${esc(config.apiKeys[config.provider] || '')}"></div>
        <div class="field"><label>Google Books key (optional)</label><input type="password" data-draft="googleKey" value="${esc(config.googleBooksKey || '')}"></div>
        <label class="auto-miss-row"><input class="auto-miss-check" type="checkbox" data-setting="autoMissEnabled" ${config.autoMissEnabled ? 'checked' : ''}> AUTO-MISS // 30 MIN GRACE</label>
        <div class="settings-grid-3">
          <div class="field"><label>Grace min</label><input type="number" min="0" data-setting="missGraceMinutes" value="${config.missGraceMinutes}"></div>
          <div class="field"><label>Escalate h</label><input type="number" min="1" data-setting="missEscalationHours" value="${config.missEscalationHours}"></div>
          <div class="field"><label>Daily cap</label><input type="number" min="1" data-setting="maxDailyEscalations" value="${config.maxDailyEscalations}"></div>
        </div>
        <div class="row">
          <button class="btn btn--sm" data-action="ai-settings-save">${ic('save', 12)} SAVE AI SETTINGS</button>
          <button class="btn btn--sm" data-action="test-ai">${ic('plug-zap', 12)} TEST CONNECTION</button>
        </div>
        <div class="settings-status" data-settings-status>${PROVIDERS[config.provider]?.keyless ? 'READY // NO KEY REQUIRED FOR THIS PROVIDER' : 'READY // ADD YOUR BYOK KEY, THEN TEST'}</div>
        <div class="chat-hint">${esc(PROVIDERS[config.provider]?.note || '')}</div>
      </div>
    </details>`;

  return `
  <aside class="ai-dock">
    <div class="dock-head" data-region="dock-head">
      <h2>${ic(dockView === 'ai' ? 'bot' : 'pencil', 14)} ${dockView === 'ai' ? 'AI // TACTICAL COACH' : 'MANUAL // ENTRY'}</h2>
      ${ctx.isBusy() ? chip('WORKING', 'chip--crimson') : chip('IDLE', 'chip--volt')}
    </div>
    <div class="dock-switch" data-region="dock-switch">
      <button class="${dockView === 'ai' ? 'is-active' : ''}" data-action="dock-view" data-value="ai">${ic('bot', 11)} AI COACH</button>
      <button class="${dockView === 'manual' ? 'is-active' : ''}" data-action="dock-view" data-value="manual">${ic('pencil', 11)} MANUAL ENTRY</button>
    </div>
    <div class="dock-body" data-region="dock-body">${dockView === 'ai' ? aiView : manualView}</div>
    ${settings}
  </aside>`;
}

function shell(state, config) {
  return `<div class="deck">${topbar(state, config)}<div class="deck-grid">${rail(state, config)}${center(state, config)}${dock(state, config)}</div></div>`;
}

/* ------------------------------- charts ---------------------------------- */

function drawCharts(state) {
  charts.forEach((chart) => chart.destroy?.());
  charts = [];
  if (!window.Chart) return;

  const ledger = state.discipline.ledger;
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date();
    date.setDate(date.getDate() - (6 - i));
    return date;
  });
  const deltas = days.map((day) => {
    const key = day.toISOString().slice(0, 10);
    return ledger.filter((item) => item.timestamp.slice(0, 10) === key)
      .reduce((sum, item) => sum + item.delta, 0);
  });
  const labels = days.map((day) => day.toLocaleDateString(undefined, { weekday: 'short' }));
  const entriesByDay = days.map((day) => {
    const key = day.toISOString().slice(0, 10);
    return ledger
      .filter((item) => item.timestamp.slice(0, 10) === key)
      .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  });

  const momentum = document.getElementById('momentum-chart');
  if (momentum) {
    charts.push(new window.Chart(momentum, {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          label: 'Δ points',
          data: deltas,
          backgroundColor: deltas.map((value) => value < 0 ? '#FF4D4D' : '#1F9D55'),
          borderColor: deltas.map((value) => value < 0 ? '#A31212' : '#0D6B36'),
          borderWidth: 2
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 280 },
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: false,
            external: (context) => {
              const tip = document.getElementById('momentum-tooltip');
              const { chart, tooltip } = context;
              // Sticky tooltip: hovering away does NOT dismiss it — only a click
              // anywhere outside the chart (or Escape) closes the detail view.
              if (!tip || !tooltip.dataPoints?.length) return;
              if (!document._momentumTipBound) {
                document._momentumTipBound = true;
                document.addEventListener('pointerdown', (event) => {
                  const current = document.getElementById('momentum-tooltip');
                  if (!current || current.hidden) return;
                  if (event.target.closest?.('#momentum-chart')) return;
                  current.hidden = true;
                });
                document.addEventListener('keydown', (event) => {
                  if (event.key !== 'Escape') return;
                  const current = document.getElementById('momentum-tooltip');
                  if (current) current.hidden = true;
                });
              }
              const index = tooltip.dataPoints[0].dataIndex;
              const day = days[index];
              const entries = entriesByDay[index] || [];
              const total = deltas[index] || 0;
              const shorten = (reason) => String(reason || '')
                .replace(/^Missed block called out:\s*/i, 'MISSED: ')
                .replace(/^AUTO-MISS \/\/ predicted deadline passed:\s*/i, 'AUTO-MISS: ')
                .replace(/^Late completion \(half momentum\):\s*/i, 'LATE: ')
                .replace(/^Miss reversed \(postponed\):\s*/i, 'REVERSED: ')
                .replace(/^Completed recovery:\s*/i, 'RECOVERY DONE: ')
                .replace(/^Completed:\s*/i, 'DONE: ')
                .replace(/^Training complete:\s*/i, 'TRAINED: ')
                .replace(/^Book finished:\s*/i, 'READ: ');
              const wrap = (text, width = 30) => {
                const words = String(text).split(/\s+/).filter(Boolean);
                const lines = [];
                let line = '';
                for (const word of words) {
                  if (line && line.length + 1 + word.length > width) { lines.push(line); line = word; }
                  else line = line ? `${line} ${word}` : word;
                }
                if (line) lines.push(line);
                return lines;
              };
              const title = day ? day.toLocaleDateString(undefined, { weekday: 'long', day: '2-digit', month: 'short' }).toUpperCase() : '';
              const bodyLines = entries.length
                ? entries.flatMap((entry) => wrap(`${entry.delta > 0 ? '+' : ''}${entry.delta} PTS · ${shorten(entry.reason)}`))
                : ['No point changes that day.'];
              tip.innerHTML = `<strong>${esc(title)}</strong><span>${bodyLines.map((line) => esc(line)).join('<br>')}</span><em>NET ${total > 0 ? '+' : ''}${total} PTS</em>`;
              tip.hidden = false;
              const wrapEl = chart.canvas.parentElement;
              const wr = wrapEl.getBoundingClientRect();
              const cr = chart.canvas.getBoundingClientRect();
              const tw = tip.offsetWidth;
              const th = tip.offsetHeight;
              const centerX = tooltip.x + cr.left - wr.left;
              const left = Math.max(0, Math.min(Math.max(0, wr.width - tw), centerX - tw / 2));
              let top = tooltip.y + cr.top - wr.top - th - 12;
              let below = false;
              if (top < 0) { top = tooltip.y + cr.top - wr.top + 14; below = true; }
              tip.style.left = `${left}px`;
              tip.style.top = `${top}px`;
              tip.classList.toggle('is-below', below);
              tip.style.setProperty('--arrow-x', `${Math.max(14, Math.min(Math.max(14, tw - 14), centerX - left))}px`);
            }
          }
        },
        scales: { x: { grid: { display: false }, ticks: { font: { size: 8 } } }, y: { ticks: { font: { size: 8 } }, grid: { color: '#ddd' } } }
      }
    }));
  }

  const domains = ['academics', 'training', 'reading', 'career', 'growth', 'community'];
  const exerciseDays = totalExerciseCompletions();
  const finishedBooks = state.books.filter((b) => b.status === 'finished').length;
  const counts = domains.map((domain) => state.blocks.filter((b) => b.domain === domain && b.status === 'completed').length +
    (domain === 'training' ? exerciseDays : domain === 'reading' ? finishedBooks : 0));
  const balance = document.getElementById('domain-chart');
  if (balance) {
    charts.push(new window.Chart(balance, {
      type: 'radar',
      data: {
        labels: domains,
        datasets: [{
          label: 'Completed work', data: counts,
          backgroundColor: 'rgba(216,255,62,.35)', borderColor: '#0D0D0D', borderWidth: 2,
          pointBackgroundColor: '#0D0D0D', pointRadius: 3
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 280 },
        plugins: { legend: { display: false } },
        scales: { r: { beginAtZero: true, ticks: { display: false, stepSize: 1 }, grid: { color: '#bbb' }, angleLines: { color: '#bbb' }, pointLabels: { font: { size: 9, weight: 'bold' } } } }
      }
    }));
  }
}

/* ---------------------------- lifecycle --------------------------------- */

export function mount(element, context) {
  root = element;
  ctx = context;
  loadBodySvg();
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  root.addEventListener('input', onInput);
  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointerover', onBodyPointerOver);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
}

export function unmount() {
  if (root) {
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('submit', onSubmit);
    root.removeEventListener('input', onInput);
    root.removeEventListener('pointerdown', onPointerDown);
    root.removeEventListener('pointerover', onBodyPointerOver);
  }
  graveyardObserver?.disconnect();
  graveyardObserver = null;
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerUp);
  if (drag) { cleanupDrag(drag); drag = null; }
  clearTimeout(bookSearchTimer);
  charts.forEach((chart) => chart.destroy?.());
  charts = [];
  root = null;
}

function afterRender(state) {
  observeGraveyard();
  root.querySelectorAll('form').forEach((form) => {
    if (form.querySelector('[data-cat-level]')) syncCategoryFields(form);
    if (form.querySelector('select[name="recurrence"]')) syncRecurrenceFields(form);
    syncWeightFields(form);
    form.querySelectorAll('input[name="targetSets"], input[name="sets"]').forEach((input) => {
      const warning = form.querySelector('.sets-warning');
      if (warning) warning.hidden = (Number(input.value) || 0) <= 3;
    });
  });
  drawCharts(state);
  const editTa = root.querySelector('[data-form="chat-edit"] textarea');
  if (editTa) {
    editTa.focus();
    editTa.setSelectionRange(editTa.value.length, editTa.value.length);
  }
  const log = document.getElementById('desktop-chat-log');
  if (log) log.scrollTop = log.scrollHeight;
  if (window.lucide?.createIcons) window.lucide.createIcons({ attrs: { 'stroke-width': 2.5 } });
}

/** Full mount — only used when switching UI mode. */
export function render(state, config, context) {
  if (!root) return;
  if (context) ctx = context;
  captureDrafts();
  root.innerHTML = shell(state, config);
  restoreDrafts();
  afterRender(state);
}

/** Incremental, AJAX-style update: only changed regions are touched. */
export function update(state, config, context) {
  if (!root) return;
  if (context) ctx = context;
  if (!root.querySelector('[data-region]')) { render(state, config, context); return; }
  const scroll = root.querySelector('.center')?.scrollTop || 0;
  captureDrafts();
  patchRegions(root, shell(state, config));
  restoreDrafts();
  const center = root.querySelector('.center');
  if (center) {
    center.scrollTop = scroll;
    // Defeat browser scroll anchoring after region replacement.
    setTimeout(() => { if (center.isConnected) center.scrollTop = scroll; }, 0);
  }
  afterRender(state);
}

/* ------------------------------ events ----------------------------------- */

function onClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button || !ctx) return;
  const { action, id, value, milestone, prompt } = button.dataset;
  event.preventDefault();

  switch (action) {
    case 'energy': ctx.setEnergy(value); break;
    case 'ui-mode': ctx.cycleUiMode(); break;
    case 'sound': ctx.toggleSound(); break;
    case 'motion': ctx.toggleMotion(); break;
    case 'tour': ctx.startOnboarding(); break;
    case 'export': ctx.exportBackup(); break;
    case 'import': ctx.importBackup(); break;
    case 'reroute': ctx.reroute(); break;
    case 'annihilate': ctx.requestAnnihilation(); break;
    case 'undo': ctx.undo(); break;
    case 'redo': ctx.redo(); break;
    case 'domain-filter': activeDomain = value; ctx.refresh(); break;
    case 'week-day': {
      const pressed = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(pressed));
      break;
    }
    case 'jump': {
      const target = document.getElementById(button.dataset.jump);
      const center = root.querySelector('.center');
      if (target && center) {
        const top = target.getBoundingClientRect().top - center.getBoundingClientRect().top + center.scrollTop - 8;
        // Instant jump: reliable even when the tab is backgrounded (smooth
        // scrolling relies on animation frames that hidden tabs do not run).
        center.scrollTo({ top, behavior: 'auto' });
      } else {
        target?.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
      break;
    }
    case 'lane-add': {
      addEnergy = value;
      ctx.refresh();
      const form = root.querySelector('form[data-form="add-block"]');
      const energySelect = form?.querySelector('select[name="energyWindow"]');
      if (energySelect) energySelect.value = value;
      form?.classList.add('lane-flash');
      setTimeout(() => form?.classList.remove('lane-flash'), 1600);
      // Delay past the view updater's deferred scroll-restore, which would
      // otherwise cancel this smooth scroll on the next tick.
      setTimeout(() => {
        const currentForm = root.querySelector('form[data-form="add-block"]');
        const center = root.querySelector('.center');
        if (currentForm && center) {
          const delta = currentForm.getBoundingClientRect().top - center.getBoundingClientRect().top - 110;
          center.scrollTo({ top: center.scrollTop + delta, behavior: 'smooth' });
        }
        setTimeout(() => currentForm?.querySelector('input[name="title"]')?.focus({ preventScroll: true }), 620);
      }, 80);
      break;
    }
    case 'category-filter': {
      activeCategory = value;
      const state = getState();
      const chips = root.querySelector('#ws-training .category-chips');
      const grid = root.querySelector('#ws-training .workout-grid');
      if (chips && grid) {
        chips.innerHTML = renderCategoryChips(state);
        grid.innerHTML = renderWorkoutGrid(state);
        if (window.lucide?.createIcons) window.lucide.createIcons({ attrs: { 'stroke-width': 2.5 } });
      } else {
        ctx.refresh();
      }
      break;
    }
    case 'block-complete': ctx.completeBlock(id); break;
    case 'block-miss': ctx.requestMiss(id); break;
    case 'block-missed-direct': ctx.missBlock(id); break;
    case 'graveyard-edit': graveyardEditing = id; ctx.refresh(); break;
    case 'graveyard-edit-cancel': graveyardEditing = null; ctx.refresh(); break;
    case 'graveyard-revive':
      ctx.updateBlock(id, { date: todayStr(), dueAt: new Date(Date.now() + 86400000).toISOString() });
      break;
    case 'block-edit': editingBlock = id; ctx.refresh(); break;
    case 'block-edit-cancel': editingBlock = null; ctx.refresh(); break;
    case 'block-delete': ctx.deleteBlock(id); break;
    case 'mission-next': ctx.nextMission(id); break;
    case 'block-energy': ctx.updateBlock(id, { energyWindow: value }); break;
    case 'milestone-toggle': ctx.toggleMilestone(id, milestone); break;
    case 'roadmap-edit': editingRoadmap = id; ctx.refresh(); break;
    case 'roadmap-edit-cancel': editingRoadmap = null; ctx.refresh(); break;
    case 'milestone-delete': ctx.deleteMilestone(id, milestone); break;
    case 'roadmap-delete': ctx.deleteRoadmap(id); break;
    case 'milestone-generate': ctx.generateMilestoneTasks(id, milestone); break;
    case 'unlink-block': ctx.linkBlock(id, null); break;
    case 'ms-add': {
      const rows = button.closest('.field')?.querySelector('.ms-rows');
      if (rows) {
        const holder = document.createElement('div');
        holder.innerHTML = newMilestoneRow();
        const row = holder.firstElementChild;
        rows.appendChild(row);
        row.querySelector('.ms-title')?.focus();
      }
      break;
    }
    case 'ms-up': {
      const row = button.closest('[data-ms-row]');
      if (row?.previousElementSibling) row.parentNode.insertBefore(row, row.previousElementSibling);
      break;
    }
    case 'ms-down': {
      const row = button.closest('[data-ms-row]');
      if (row?.nextElementSibling) row.parentNode.insertBefore(row.nextElementSibling, row);
      break;
    }
    case 'ms-remove-row': button.closest('[data-ms-row]')?.remove(); break;
    case 'workout-edit': editingWorkout = id; ctx.refresh(); break;
    case 'workout-edit-cancel': editingWorkout = null; ctx.refresh(); break;
    case 'workout-delete': ctx.deleteWorkout(id); break;
    case 'book-suggest': {
      const suggestion = bookSuggestions[Number(button.dataset.index)];
      if (!suggestion) break;
      ctx.addBookFromSuggestion(suggestion);
      drafts.bookTitle = '';
      const box = root.querySelector('[data-book-suggestions]');
      if (box) renderBookSuggestions(box, []);
      break;
    }
    case 'book-edit': editingBook = id; ctx.refresh(); break;
    case 'book-edit-cancel': editingBook = null; ctx.refresh(); break;
    case 'book-delete': ctx.deleteBook(id); break;
    case 'book-finish': ctx.updateBook(id, { status: 'finished', pagesRead: ctx.getBook(id)?.pageCount || 0 }); break;
    case 'dock-view': dockView = value; ctx.refresh(); break;
    case 'ai-send': ctx.sendAI(ctx.getDraft('aiMessage')); break;
    case 'ai-quick': ctx.sendAI(prompt); break;
    case 'clear-chat': ctx.clearChat(); break;
    case 'chat-copy': copyChatMessage(Number(button.dataset.index), button); break;
    case 'chat-edit': editingChatIndex = Number(button.dataset.index); ctx.refresh(); break;
    case 'chat-edit-cancel': editingChatIndex = null; ctx.refresh(); break;
    case 'chat-resend': editingChatIndex = null; ctx.resendUserMessage(Number(button.dataset.index)); break;
    case 'refresh-models': refreshModelOptions('openrouter', 'aiModel'); break;
    case 'test-ai': testAiSettings(); break;
    case 'ai-settings-save': saveAiSettings(); break;
    default: break;
  }
}

function onChange(event) {
  const node = event.target;
  if (!ctx) return;
  if (node.dataset.change === 'book-status') ctx.updateBook(node.dataset.id, { status: node.value });
  if (node.dataset.change === 'block-link') ctx.linkBlock(node.dataset.id, node.value || null);
  if (node.dataset.change === 'roadmap-link-task' && node.value) ctx.linkBlock(node.value, node.dataset.id);
  if (node.dataset.change === 'wo-category') syncCategoryFields(node.closest('form'));
  if (node.dataset.change === 'recurrence-toggle') syncRecurrenceFields(node.closest('form'));
  if (node.dataset.change === 'bodyweight-toggle') syncWeightFields(node.closest('form'));
  if (node.dataset.change === 'ai-provider') {
    saveConfig({ provider: node.value });
    if (node.value === 'openrouter') refreshModelOptions('openrouter', 'aiModel');
  }
}

function onSubmit(event) {
  if (!ctx) return;
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  const get = (key) => String(data.get(key) ?? '').trim();

  switch (form.dataset.form) {
    case 'add-block':
      ctx.addBlock({
        title: get('title'), domain: get('domain'), energyWindow: get('energyWindow'),
        durationMinutes: Number(get('durationMinutes')) || 30,
        disciplineWeight: Number(get('disciplineWeight')) || 0,
        recurrence: get('recurrence') || 'once',
        dueAt: get('dueAt') ? new Date(get('dueAt')).toISOString() : undefined,
        weekDays: collectedWeekDays(form),
        autoMiss: true
      });
      drafts.blockTitle = ''; drafts.addBlockDue = '';
      break;
    case 'roadmap-edit': {
      const original = ctx.getRoadmap(form.dataset.id);
      if (original) {
        const milestones = [...form.querySelectorAll('[data-ms-row]')].map((row) => {
          const existingId = row.dataset.msId || null;
          const base = existingId ? (original.milestones.find((m) => m.id === existingId) || {}) : {};
          const titleInput = row.querySelector('.ms-title');
          const detailsInput = row.querySelector('.ms-details');
          const dueInput = row.querySelector('.ms-due');
          const estInput = row.querySelector('.ms-est');
          const doneInput = row.querySelector('input[type="checkbox"]');
          return {
            ...base,
            id: existingId || `ms_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
            title: String(titleInput?.value || '').trim() || base.title || 'Untitled milestone',
            details: String(detailsInput?.value || '').trim(),
            dueDate: dueInput?.value || null,
            estimatedBlocks: Math.max(0, Number(estInput?.value) || 0),
            completed: Boolean(doneInput?.checked)
          };
        }).filter((m) => m.title);
        ctx.updateRoadmap(original.id, {
          title: String(data.get('title') ?? '').trim() || original.title,
          deadline: String(data.get('deadline') ?? '') || null,
          milestones
        });
      }
      editingRoadmap = null;
      break;
    }
    case 'roadmap-new-task': {
      const roadmap = ctx.getRoadmap(form.dataset.id);
      ctx.addBlock({
        title: get('title'), domain: roadmap?.domain || 'academics',
        energyWindow: get('energyWindow') || 'steady', roadmapId: form.dataset.id
      });
      break;
    }
    case 'roadmap-form':
      ctx.addRoadmap({
        title: get('title'), domain: get('domain'), deadline: get('deadline') || null,
        milestones: get('milestones').split('\n').map((line) => line.trim()).filter(Boolean),
        generateBlocks: data.has('generateBlocks')
      });
      drafts.rmTitle = ''; drafts.rmMilestones = '';
      break;
    case 'workout-form': {
      const categories = resolvedCategories(data);
      ctx.addWorkout({
        name: get('name'), category: categories[0] || 'custom', additionalCategories: categories.slice(1),
        targetSets: Number(get('targetSets')) || 3, targetReps: get('targetReps') || '8-10',
        currentWeightKg: Number(get('currentWeightKg')) || 0,
        isBodyweight: data.has('isBodyweight')
      });
      drafts.woName = '';
      break;
    }
      break;
    case 'graveyard-edit':
      ctx.updateBlock(form.dataset.id, {
        title: get('title'), domain: get('domain'), energyWindow: get('energyWindow'),
        date: get('date') || undefined,
        durationMinutes: Number(get('durationMinutes')) || 30,
        disciplineWeight: Number(get('disciplineWeight')) || 0,
        recurrence: get('recurrence') || 'once',
        dueAt: get('dueAt') ? new Date(get('dueAt')).toISOString() : null,
        autoMiss: true
      });
      graveyardEditing = null;
      break;
    case 'block-edit':
      ctx.updateBlock(form.dataset.id, {
        title: get('title'), domain: get('domain'), energyWindow: get('energyWindow'),
        durationMinutes: Number(get('durationMinutes')) || 30,
        disciplineWeight: Number(get('disciplineWeight')) || 0,
        recurrence: get('recurrence') || 'once',
        dueAt: get('dueAt') ? new Date(get('dueAt')).toISOString() : null,
        weekDays: collectedWeekDays(form),
        autoMiss: true
      });
      editingBlock = null;
      break;
    case 'workout-edit': {
      const categories = resolvedCategories(data);
      ctx.updateWorkout(form.dataset.id, {
        name: get('name'), category: categories[0] || 'custom', additionalCategories: categories.slice(1),
        targetSets: Number(get('targetSets')) || 3, targetReps: get('targetReps') || '8-10',
        currentWeightKg: Number(get('currentWeightKg')) || 0,
        isBodyweight: data.has('isBodyweight')
      });
      editingWorkout = null;
      break;
    }
      break;
    case 'book-edit':
      ctx.updateBook(form.dataset.id, {
        title: get('title'),
        authors: get('authors').split(',').map((value) => value.trim()).filter(Boolean),
        language: get('language'), status: get('status'),
        pagesRead: Number(get('pagesRead')) || 0,
        pageCount: Number(get('pageCount')) || null
      });
      editingBook = null;
      break;
    case 'log-set':
      ctx.logSet(form.dataset.id, {
        sets: Number(get('sets')) || 1, reps: Number(get('reps')) || 0,
        weightKg: Number(get('weightKg')) || 0,
        isBodyweight: get('isBodyweight') === '1'
      });
      break;
    case 'book-form':
      ctx.addBook({ title: get('title'), language: get('language') || undefined });
      drafts.bookTitle = '';
      break;
    case 'dock-block':
      ctx.addBlock({
        title: get('title'), domain: get('domain'), energyWindow: get('energyWindow'),
        durationMinutes: 30, disciplineWeight: 10,
        recurrence: get('recurrence') || 'once',
        dueAt: get('dueAt') ? new Date(get('dueAt')).toISOString() : undefined,
        weekDays: collectedWeekDays(form),
        autoMiss: true
      });
      drafts.dockBlock = ''; drafts.dockBlockDue = '';
      break;
    case 'dock-path':
      ctx.addRoadmap({ title: get('title'), domain: get('domain'), deadline: null, milestones: [] });
      drafts.dockPath = '';
      break;
    case 'dock-lift': {
      const categories = resolvedCategories(data);
      ctx.addWorkout({ name: get('name'), category: categories[0] || 'custom', additionalCategories: categories.slice(1), targetSets: 3, targetReps: '8-10', currentWeightKg: 0, isBodyweight: data.has('isBodyweight') });
      drafts.dockLift = '';
      break;
    }
      break;
    case 'dock-book':
      ctx.addBook({ title: get('title') });
      drafts.dockBook = '';
      break;
    case 'chat': {
      const message = get('message');
      if (message) ctx.sendAI(message);
      drafts.aiMessage = '';
      break;
    }
    case 'chat-edit': {
      const message = get('message');
      const index = Number(form.dataset.index);
      editingChatIndex = null;
      if (message) ctx.editUserMessage(index, message);
      break;
    }
    default: break;
  }
}

async function testAiSettings() {
  const settings = currentAiSettings();
  if (!settings.model) { setSettingsFeedback('ERROR // PICK A MODEL FIRST', 'bad'); return; }
  if (!PROVIDERS[settings.provider]?.keyless && !settings.apiKey) {
    setSettingsFeedback(`ERROR // ADD A KEY FOR ${settings.provider.toUpperCase()}`, 'bad');
    return;
  }
  const button = root.querySelector('[data-action="test-ai"]');
  if (button) button.disabled = true;
  setSettingsFeedback(`TESTING // ${settings.provider.toUpperCase()} / ${settings.model}...`, 'busy');
  try {
    const result = await testProviderConnection({
      provider: settings.provider,
      apiKey: settings.apiKey,
      model: settings.model
    });
    setSettingsFeedback(`CONNECTED // ${settings.provider.toUpperCase()} // ${settings.model} // ${result.ms}ms${result.reply ? ` // "${result.reply}"` : ''}`, 'ok');
    ctx?.notify('AI CONNECTION VERIFIED', 'good');
  } catch (error) {
    setSettingsFeedback(`FAILED // ${error.message || String(error)}`, 'bad');
    ctx?.notify('AI TEST FAILED // SEE SETTINGS', 'bad');
  } finally {
    if (button) button.disabled = false;
  }
}

function saveAiSettings() {
  const { provider, model, apiKey, googleBooksKey, autoMissEnabled, missGraceMinutes, missEscalationHours, maxDailyEscalations } = currentAiSettings();
  if (!model) { setSettingsFeedback('ERROR // PICK A MODEL BEFORE SAVING', 'bad'); return; }
  if (!PROVIDERS[provider]?.keyless && !apiKey) {
    setSettingsFeedback(`ERROR // ${provider.toUpperCase()} NEEDS AN API KEY`, 'bad');
    return;
  }
  const config = getConfig();
  saveConfig({
    provider,
    models: { ...config.models, [provider]: model },
    apiKeys: { ...config.apiKeys, [provider]: apiKey },
    googleBooksKey,
    autoMissEnabled,
    missGraceMinutes,
    missEscalationHours,
    maxDailyEscalations
  });
  setSettingsFeedback('SAVED ON THIS DEVICE // KEYS NEVER LEAVE YOUR BROWSER', 'ok');
  ctx?.notify('AI SETTINGS SAVED LOCALLY', 'good');
}
