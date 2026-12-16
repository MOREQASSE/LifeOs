/**
 * mobile-ui.js — Mobile Tactical View renderer & thumb/touch event bindings.
 * Hero mission card, gym-ready logging and a slide-up AI drawer.
 */

import {
  getState, getConfig, saveConfig, todayStr, PROVIDERS,
  PROVIDER_MODELS, fetchProviderModels, getWorkoutCategories
} from './store.js';
import { testProviderConnection } from './ai-adapter.js';
import { searchBookSuggestions } from './books-api.js';
import { renderMarkdown } from './markdown.js';
import { trainingStatsFor } from './discipline.js';

const ENERGIES = ['peak', 'steady', 'low'];
const DOMAINS = ['academics', 'training', 'reading', 'career', 'growth', 'community', 'leisure'];
const ROADMAP_DOMAINS = ['academics', 'career', 'growth', 'community'];

let root = null;
let ctx = null;
let activeTab = 'today';
let gymTab = 'gym';
let sheetOpen = false;
let sheetView = 'ai';
let editingRoadmap = null;
let editingBlock = null;
let editingChatIndex = null;
let editingWorkout = null;
let editingBook = null;
let graveyardEditing = null;
let graveyardShown = 5;
let graveyardObserver = null;
let bookSearchTimer = null;
let bookSuggestions = [];
let mainScroll = 0;
let chatScroll = 0;
const drafts = {};
const steppers = {};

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

function modelField(provider, current, draftKey) {
  if (provider === 'pollinations') {
    return `<input class="m-input" data-draft="${draftKey}" placeholder="model id" value="${esc(current)}">`;
  }
  const options = PROVIDER_MODELS[provider] || [];
  const known = options.some((model) => model.id === current);
  return `<select class="m-select" data-model-select="${draftKey}">
    ${!known && current ? `<option value="${esc(current)}">${esc(current)} (current / custom)</option>` : ''}
    ${options.map((model) => `<option value="${esc(model.id)}" ${model.id === current ? 'selected' : ''}>${esc(model.label)}</option>`).join('')}
  </select>`;
}

function dueLabel(block) {
  if (!block.dueAt) return 'NO DEADLINE';
  const diff = new Date(block.dueAt).getTime() - Date.now();
  if (diff < 0) return `OVERDUE ${Math.max(1, Math.ceil(-diff / 3600000))}H`;
  if (diff < 86400000) return `DUE ${new Date(block.dueAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return `DUE ${new Date(block.dueAt).toLocaleDateString([], { day: '2-digit', month: 'short' })}`;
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
  return `<select class="m-select" name="recurrence" data-change="recurrence-toggle" ${draftKey ? `data-draft="${draftKey}"` : ''}>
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
  form.querySelector('.due-wrap')?.classList.toggle('is-collapsed', value !== 'once');
  form.querySelector('.week-wrap')?.classList.toggle('is-collapsed', value !== 'weekly');
  form.classList.toggle('is-weekly', value === 'weekly');
  const dueInput = form.querySelector('input[name="dueAt"]');
  if (dueInput) dueInput.disabled = value !== 'once';
}

function collectedWeekDays(form) {
  return [...form.querySelectorAll('.week-day[aria-pressed="true"]')]
    .map((button) => Number(button.dataset.day));
}

function weightField({ weight = 0, bodyweight = false, weightName = 'currentWeightKg', weightDraft = '', bodyDraft = '', showLabel = true }) {
  return `<div class="m-field weight-field ${bodyweight ? 'is-bodyweight' : ''}">
    <label>Weight (Kg)</label>
    <input class="m-input kg-input" name="${weightName}" type="number" step="0.5" value="${bodyweight ? '' : weight}" data-draft="${weightDraft}">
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
  if (rootElement.classList?.contains('exercise-m')) {
    rootElement.classList.toggle('is-bodyweight', Boolean(rootElement.querySelector('input[name="isBodyweight"]')?.checked));
  }
}

function categorySelect(state, draftKey, level = 1, selected = '', exclude = []) {
  const categories = getWorkoutCategories().filter((category) => !exclude.includes(category));
  const name = level === 1 ? 'category' : `additionalCategory${level - 1}`;
  return `<select class="m-select" name="${name}" data-draft="${draftKey}" data-cat-level="${level}" data-change="wo-category" ${level === 1 ? 'required' : ''}>
    <option value="">${level === 1 ? '— SELECT CATEGORY —' : '— ADDITIONAL (OPTIONAL) —'}</option>
    ${selected && !categories.includes(selected) ? `<option value="${esc(selected)}" selected>${esc(selected.toUpperCase())}</option>` : ''}
    ${categories.map((category) => `<option value="${esc(category)}" ${category === selected ? 'selected' : ''}>${esc(String(category).toUpperCase())}</option>`).join('')}
    <option value="__new__" ${selected === '__new__' ? 'selected' : ''}>＋ ADD NEW CATEGORY</option>
  </select>`;
}

function newCategoryField(draftKey, level = 1) {
  const name = level === 1 ? 'newCategory' : `newCategory${level}`;
  return `<input class="m-input wo-new-category" name="${name}" data-draft="${draftKey}" data-cat-new="${level}" placeholder="New category ${level}" hidden>`;
}

function categoryFields(state, prefix, selected = []) {
  return [1, 2, 3].map((level) => `
    <div class="m-field cat-field" data-cat-wrap="${level}" ${level > 1 ? 'hidden' : ''}>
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
    if (value === '__new__') value = String(data.get(level === 1 ? 'newCategory' : `newCategory${level}`) || '').trim();
    if (value && !categories.includes(value)) categories.push(value);
  }
  return categories;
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

function setSettingsFeedback(message, kind) {
  const status = root?.querySelector('[data-settings-status]');
  if (!status) return;
  status.className = `settings-status settings-status--${kind}`;
  status.textContent = message;
}

function currentAiSettings() {
  const provider = root?.querySelector('[data-change="ai-provider"]')?.value || 'groq';
  const field = root?.querySelector('[data-model-select="mModel"]') || root?.querySelector('[data-draft="mModel"]');
  return {
    provider,
    model: field?.value.trim() || '',
    apiKey: root?.querySelector('[data-draft="mApiKey"]')?.value.trim() || '',
    googleBooksKey: root?.querySelector('[data-draft="mGoogleKey"]')?.value.trim() || '',
    autoMissEnabled: root?.querySelector('[data-setting="autoMissEnabled"]')?.checked ?? true,
    missGraceMinutes: Number(root?.querySelector('[data-setting="missGraceMinutes"]')?.value) || 30,
    missEscalationHours: Number(root?.querySelector('[data-setting="missEscalationHours"]')?.value) || 4,
    maxDailyEscalations: Number(root?.querySelector('[data-setting="maxDailyEscalations"]')?.value) || 3
  };
}

async function refreshModelOptions(provider, draftKey) {
  const select = root?.querySelector(`[data-model-select="${draftKey}"]`);
  if (!select || provider !== 'openrouter') return;
  const current = select.value;
  const models = await fetchProviderModels('openrouter');
  select.innerHTML = models
    .map((model) => `<option value="${esc(model.id)}" ${model.id === current ? 'selected' : ''}>${esc(model.label)}</option>`)
    .join('');
  ctx?.notify(`OPENROUTER MODELS // ${models.length} AVAILABLE`, 'good');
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

function captureDrafts() {
  if (!root) return;
  root.querySelectorAll('[data-draft]').forEach((node) => { drafts[node.dataset.draft] = node.value; });
  mainScroll = root.querySelector('.tactical-main')?.scrollTop || mainScroll;
  chatScroll = root.querySelector('.chat-log-m')?.scrollTop || chatScroll;
  root.querySelectorAll('[data-step-field]').forEach((node) => {
    const id = node.dataset.stepId;
    const field = node.dataset.stepField;
    if (!steppers[id]) steppers[id] = {};
    steppers[id][field] = Number(node.textContent) || 0;
  });
}

function restoreDrafts() {
  if (!root) return;
  root.querySelectorAll('[data-draft]').forEach((node) => {
    const key = node.dataset.draft;
    if (Object.prototype.hasOwnProperty.call(drafts, key)) node.value = drafts[key];
  });
  const main = root.querySelector('.tactical-main');
  if (main) main.scrollTop = mainScroll;
  const chat = root.querySelector('.chat-log-m');
  if (chat) chat.scrollTop = chat.scrollHeight + chatScroll;
}

function ensureSteppers(state) {
  for (const workout of state.workouts) {
    if (!steppers[workout.id]) {
      steppers[workout.id] = {
        sets: 1,
        reps: parseInt(workout.targetReps, 10) || 8,
        weightKg: Number(workout.currentWeightKg) || 0
      };
    }
  }
}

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
  clone.querySelectorAll('.fx-shake, .fx-stamp').forEach((node) => node.classList.remove('fx-shake', 'fx-stamp'));
  return clone.outerHTML;
}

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

/* --------------------------- status & shell ------------------------------- */

function statusStrip(state, config) {
  const d = state.discipline;
  return `
  <header class="status-strip" data-region="status-strip">
    <div class="brand-mini">${ic('zap', 16)}</div>
    <div class="score-mini">
      <div class="score-mini__num">${ic('shield', 13)} ${d.points}<small>PTS</small></div>
      <div class="score-mini__label">${ic('flame', 8)} ${d.streakDays} STRK // ${ic('coins', 8)} ${d.debtPoints} DEBT</div>
    </div>
    <div class="energy-seg">
      ${ENERGIES.map((energy) => `<button class="seg-btn ${config.currentEnergyLevel === energy ? 'is-active' : ''}" data-action="energy" data-value="${energy}">${ic(ENERGY_ICONS[energy], 10)} ${energy[0].toUpperCase()}</button>`).join('')}
    </div>
    ${d.leisureLocked ? `<span class="lockout-badge" data-lockout>${ic('lock', 9)} LOCKED</span>` : ''}
    <div class="strip-actions">
      <button class="strip-btn" data-action="tour" title="Replay tour">?</button>
      <button class="strip-btn" data-action="ui-mode" title="UI preview">${ic('monitor', 10)} ${config.uiMode === 'auto' ? 'AUTO' : config.uiMode.toUpperCase().slice(0, 3)}</button>
      <button class="strip-btn ${config.soundEnabled ? 'is-on' : ''}" data-action="sound">${ic(config.soundEnabled ? 'volume-2' : 'volume-x', 10)}</button>
    </div>
  </header>`;
}

function thumbBar() {
  const tabs = [
    ['today', 'list-checks', 'TODAY'], ['paths', 'map', 'PATHS'],
    ['gym', 'dumbbell', 'GYM/BOOKS'], ['ai', 'bot', 'AI COACH']
  ];
  return `<nav class="thumb-bar" data-region="thumb-bar">
    ${tabs.map(([key, icon, label]) => `<button class="thumb-btn ${activeTab === key ? 'is-active' : ''}" data-action="tab" data-value="${key}">
      <span class="thumb-icon">${ic(icon, 19)}</span><span class="thumb-label">${label}</span>
    </button>`).join('')}
  </nav>`;
}

/* ------------------------------ panels ----------------------------------- */

function todayPanel(state, config) {
  const blocks = todayBlocks(state);
  const mission = pickMission(state, config);
  const completed = blocks.filter((b) => b.status === 'completed').length;

  const hero = mission ? `
    <section class="hero-mission">
      <span class="hero-mission__label">${ic('crosshair', 11)} CURRENT MISSION</span>
      <div class="hero-title">${ic(DOMAIN_ICONS[mission.domain] || 'circle', 19)} ${esc(mission.title)}</div>
      <div class="m-metrics">
        <div class="m-metric">${ic('clock-3', 14)}<span class="m-metric__value">${mission.durationMinutes || 30}<small>min</small></span><span class="m-metric__key">FOCUS</span></div>
        <div class="m-metric">${ic('target', 14)}<span class="m-metric__value">${mission.disciplineWeight || 0}<small>pts</small></span><span class="m-metric__key">AT STAKE</span></div>
        <div class="m-metric">${ic(ENERGY_ICONS[mission.energyWindow], 14)}<span class="m-metric__value">${esc(mission.energyWindow.toUpperCase())}</span><span class="m-metric__key">ENERGY</span></div>
      </div>
      <div class="hero-actions">
        <button class="giant-btn giant-btn--go" data-action="block-complete" data-id="${esc(mission.id)}">${ic('check', 16)} COMPLETE</button>
        <button class="giant-btn giant-btn--reroute" data-action="reroute" title="Re-rank pending work by deadline, weight and energy; defer Low-energy overflow to tomorrow.">${ic('route', 15)} REROUTE</button>
        <button class="giant-btn giant-btn--wide" data-action="block-missed-direct" data-id="${esc(mission.id)}">${ic('x', 14)} MISS THIS BLOCK</button>
      </div>
      <div class="hero-hint">${ic('info', 10)} REROUTE re-ranks pending work and pushes Low-energy overflow to tomorrow.</div>
      <button class="hero-nuke" data-action="annihilate">${ic('skull', 12)} DELETE ALL</button>
    </section>` : `<section class="hero-mission"><span class="hero-mission__label">${ic('circle-check', 11)} NO MISSION</span>
      <div class="hero-title">Board is clear.</div>
      <div class="hero-empty">Nothing pending. Either you executed everything, or you dodged the work. The ledger knows.</div>
      <div class="hero-actions"><button class="giant-btn giant-btn--reroute giant-btn--wide" data-action="reroute">${ic('route', 15)} REROUTE DAY</button></div>
      <button class="hero-nuke" data-action="annihilate">${ic('skull', 12)} DELETE ALL</button>
    </section>`;

  const lanes = ENERGIES.map((energy) => {
    const lane = blocks.filter((b) => b.energyWindow === energy);
    return `<div class="m-section-title">${energy} // ${lane.length}</div>
      ${lane.length ? lane.map((block) => {
        if (editingBlock === block.id) {
          return `<article class="m-block is-editing">
            <form class="entity-edit m-form" data-form="block-edit" data-id="${esc(block.id)}">
              <div class="m-field"><label>Title</label><input class="m-input" name="title" value="${esc(block.title)}"></div>
              <div class="m-form-row">
                <div class="m-field"><label>Domain</label><select class="m-select" name="domain">${DOMAINS.map((d) => `<option value="${d}" ${block.domain === d ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
                <div class="m-field"><label>Energy</label><select class="m-select" name="energyWindow">${ENERGIES.map((e) => `<option value="${e}" ${block.energyWindow === e ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
              </div>
              <div class="m-form-row">
                <div class="m-field"><label>Minutes</label><input class="m-input" name="durationMinutes" type="number" value="${block.durationMinutes || 30}"></div>
                <div class="m-field"><label>Weight</label><input class="m-input" name="disciplineWeight" type="number" value="${block.disciplineWeight || 0}"></div>
              </div>
              <div class="m-field"><label>Recurrence</label>${recurrenceSelect(block.recurrence || 'once')}</div>
              ${dueField(`<div class="m-field"><label>Due</label><input class="m-input" name="dueAt" type="datetime-local" value="${esc(toLocalInput(block.dueAt))}"></div>`)}
              ${weekChecksField(block.weekDays || [])}
              <div class="row"><button class="tap-btn" type="submit">${ic('save', 12)} SAVE</button><button type="button" class="tap-btn tap-btn--mini" data-action="block-edit-cancel">CANCEL</button></div>
            </form>
          </article>`;
        }
        const classes = ['m-block',
          block.energyWindow === config.currentEnergyLevel ? 'is-matched' : '',
          block.status === 'locked' ? 'is-locked' : '',
          block.status === 'completed' ? 'is-done' : '',
          block.status === 'missed' ? 'is-missed' : ''].filter(Boolean).join(' ');
        return `<article class="${classes}">
          <div class="domain-strip domain-${esc(block.domain)}"></div>
          <div class="m-block__body">
            <div class="m-block__domain">${ic(DOMAIN_ICONS[block.domain] || 'circle', 11)} ${esc(block.domain.toUpperCase())} ${chip(block.energyWindow.toUpperCase(), `chip--${block.energyWindow}`)}</div>
            <div class="m-block__title">${esc(block.title)}</div>
            <div class="m-block__meta">
              <span>${ic('clock-3', 11)} ${esc(dueLabel(block))}</span>
              <span>${ic('timer', 11)} ${block.durationMinutes || 30} MIN</span>
              <span>${ic('target', 11)} ${block.disciplineWeight || 0} PTS AT STAKE</span>
              ${block.recurrence && block.recurrence !== 'once'
                ? `<span>${ic(RECURRENCE.find((r) => r.id === block.recurrence)?.icon || 'rotate-cw', 10)} ${esc((RECURRENCE.find((r) => r.id === block.recurrence) || RECURRENCE[0]).label)}</span>`
                : ''}
              ${block.isRecoveryTask ? chip('RECOVERY', 'chip--volt') : ''}
            </div>
          </div>
          <div class="m-block__actions">
            ${block.status === 'missed'
              ? `<button class="chip chip--crimson miss-pass-btn" data-action="block-miss" data-id="${esc(block.id)}">${ic('circle-x', 10)} MISSED // LATE PASS?</button>`
              : block.status === 'pending'
              ? `<button class="tap-btn" data-action="block-complete" data-id="${esc(block.id)}">${ic('check', 14)} DONE</button>
                 <button class="tap-btn tap-btn--miss" data-action="block-missed-direct" data-id="${esc(block.id)}">${ic('x', 13)} MISS</button>`
              : chip(block.status.toUpperCase(), block.status === 'completed' ? 'chip--volt' : 'chip--muted')}
            <button class="tap-btn tap-btn--mini" data-action="block-edit" data-id="${esc(block.id)}">${ic('pencil', 12)}</button>
            <button class="tap-btn tap-btn--mini" data-action="block-delete" data-id="${esc(block.id)}">${ic('trash-2', 12)}</button>
          </div>
        </article>`;
      }).join('') : '<div class="empty-state" style="margin-top:6px">Empty lane</div>'}`;
  }).join('');

  return `<div class="panel">
    <div class="panel-head">
      <div><h1 class="panel-title">${ic('layout-dashboard', 17)} TODAY // COMMAND</h1><div class="panel-sub">${ic('circle-check', 9)} ${completed}/${blocks.length} CLOSED // ${ic(ENERGY_ICONS[config.currentEnergyLevel], 9)} ${esc(config.currentEnergyLevel.toUpperCase())}</div></div>
      <div class="row">
        <button class="tap-btn tap-btn--mini" data-action="undo">UNDO</button>
        <button class="tap-btn tap-btn--mini" data-action="redo">REDO</button>
        <button class="tap-btn tap-btn--mini" data-action="export">JSON</button>
        <button class="tap-btn tap-btn--mini" data-action="import">LOAD</button>
      </div>
    </div>
    ${hero}
    ${state.discipline.leisureLocked ? `
    <div class="consequence-banner is-locked" data-lockout>
      ${ic('lock', 18)}
      <div><strong>LEISURE LOCKED</strong><span>DEBT ${state.discipline.debtPoints} PTS // CORE WORK ONLY UNTIL ZERO. TWO MISSED CORE BLOCKS RESET YOUR STREAK.</span></div>
    </div>` : `
    <div class="consequence-banner is-open">
      ${ic('unlock', 18)}
      <div><strong>LEISURE UNLOCKED</strong><span>DEBT 0 // YOU BOUGHT BACK YOUR DOWNTIME. DON'T BLOW IT.</span></div>
    </div>`}
    <div class="m-section-title">Execution queue</div>
    ${lanes}
    <form class="m-card m-form" data-form="add-block">
      <div class="m-section-title">Inject block</div>
      <div class="m-field"><label>Block title</label><input class="m-input" name="title" data-draft="mBlockTitle" placeholder="What gets done?" required></div>
      <div class="m-form-row">
        <div class="m-field"><label>Domain</label><select class="m-select" name="domain">${DOMAINS.map((d) => `<option value="${d}">${d}</option>`).join('')}</select></div>
        <div class="m-field"><label>Energy</label><select class="m-select" name="energyWindow">${ENERGIES.map((e) => `<option value="${e}" ${e === config.currentEnergyLevel ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
      </div>
      <div class="m-form-row">
        <div class="m-field"><label>Minutes</label><input class="m-input" name="durationMinutes" type="number" value="30"></div>
        <div class="m-field"><label>Weight</label><input class="m-input" name="disciplineWeight" type="number" value="10"></div>
      </div>
      <div class="m-field"><label>Recurrence</label>${recurrenceSelect('once', 'mBlockRecurrence')}</div>
      ${dueField(`<div class="m-field"><label>Due (blank = smart predict)</label><input class="m-input" name="dueAt" type="datetime-local" data-draft="mBlockDue"></div>`)}
      ${weekChecksField()}
      <button class="tap-btn m-submit" type="submit">+ ADD BLOCK</button>
    </form>
  </div>`;
}

function newMilestoneRow() {
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return `<div class="milestone-edit-row-m" data-ms-row data-ms-new="1">
    <input class="m-input ms-title" name="ms_new_${suffix}" placeholder="Milestone title">
    <input class="m-input ms-details" name="md_new_${suffix}" placeholder="Details → generates daily tasks">
    <div class="m-form-row">
      <input class="m-input ms-due" type="date" name="due_new_${suffix}">
      <input class="m-input ms-est" type="number" min="0" value="2" name="est_new_${suffix}" title="Estimated blocks">
    </div>
    <div class="row">
      <label class="ms-done"><input type="checkbox" name="done_new_${suffix}"> Done</label>
      <button type="button" class="tap-btn tap-btn--mini" data-action="ms-up">${ic('arrow-up', 12)}</button>
      <button type="button" class="tap-btn tap-btn--mini" data-action="ms-down">${ic('arrow-down', 12)}</button>
      <button type="button" class="tap-btn tap-btn--mini" data-action="ms-remove-row">${ic('x', 12)}</button>
    </div>
  </div>`;
}

function pathsPanel(state) {
  return `<div class="panel">
    <div class="panel-head"><div><h1 class="panel-title">${ic('map', 17)} PATHS</h1><div class="panel-sub">LONG-GAME ROADMAPS // ${state.roadmaps.length} ACTIVE</div></div></div>
    <div class="list">
      ${state.roadmaps.length ? state.roadmaps.map((rm) => editingRoadmap === rm.id ? `
        <article class="roadmap-m">
          <form data-form="m-roadmap-edit" data-id="${esc(rm.id)}" class="m-form">
            <div class="m-field"><label>Title</label><input class="m-input" name="title" value="${esc(rm.title)}"></div>
            <div class="m-field"><label>Deadline</label><input class="m-input" name="deadline" type="date" value="${rm.deadline ? esc(rm.deadline.slice(0, 10)) : ''}"></div>
            <div class="m-field"><label>Milestones // title · details · due · blocks</label>
              <div class="ms-rows">
              ${rm.milestones.map((ms) => `<div class="milestone-edit-row-m" data-ms-row data-ms-id="${esc(ms.id)}">
                <input class="m-input ms-title" name="ms_${esc(ms.id)}" value="${esc(ms.title)}">
                <input class="m-input ms-details" name="md_${esc(ms.id)}" value="${esc(ms.details || '')}" placeholder="Details → daily tasks">
                <div class="m-form-row">
                  <input class="m-input ms-due" type="date" name="due_${esc(ms.id)}" value="${ms.dueDate ? esc(String(ms.dueDate).slice(0, 10)) : ''}">
                  <input class="m-input ms-est" type="number" min="0" name="est_${esc(ms.id)}" value="${ms.estimatedBlocks || 2}" title="Estimated blocks">
                </div>
                <div class="row">
                  <label class="ms-done"><input type="checkbox" name="done_${esc(ms.id)}" ${ms.completed ? 'checked' : ''}> Done</label>
                  <button type="button" class="tap-btn tap-btn--mini" data-action="ms-up">${ic('arrow-up', 12)}</button>
                  <button type="button" class="tap-btn tap-btn--mini" data-action="ms-down">${ic('arrow-down', 12)}</button>
                  <button type="button" class="tap-btn tap-btn--mini" data-action="milestone-delete" data-id="${esc(rm.id)}" data-milestone="${esc(ms.id)}">${ic('trash-2', 12)}</button>
                </div>
              </div>`).join('')}
              </div>
              <button type="button" class="tap-btn tap-btn--mini" data-action="ms-add" data-id="${esc(rm.id)}">${ic('plus', 11)} MILESTONE</button>
            </div>
            <div class="row"><button class="tap-btn" type="submit">${ic('save', 12)} SAVE</button><button type="button" class="tap-btn tap-btn--mini" data-action="roadmap-edit-cancel">CANCEL</button></div>
          </form>
        </article>` : `
        <article class="roadmap-m">
          <div class="roadmap-m__head">
            <div><div class="roadmap-m__title">${esc(rm.title)}</div><div class="panel-sub">${esc(rm.domain)} // ${rm.deadline ? esc(rm.deadline.slice(0, 10)) : 'NO DEADLINE'}</div></div>
            <div class="row">
              <button class="tap-btn tap-btn--mini" data-action="roadmap-edit" data-id="${esc(rm.id)}">${ic('pencil', 12)}</button>
              <button class="tap-btn tap-btn--mini" data-action="roadmap-delete" data-id="${esc(rm.id)}">${ic('trash-2', 12)}</button>
            </div>
          </div>
          <div class="progress-line">${ic('activity', 10)} ${rm.progress || 0}% COMPLETE // ${state.blocks.filter((b) => b.roadmapId === rm.id).length} LINKED TASKS</div>
          <div class="progress" style="margin:9px 0"><span style="width:${rm.progress || 0}%"></span></div>
          ${rm.milestones.map((ms) => `<div class="milestone-m ${ms.completed ? 'is-done' : ''}">
            <button class="check-m ${ms.completed ? 'is-done' : ''}" data-action="milestone-toggle" data-id="${esc(rm.id)}" data-milestone="${esc(ms.id)}">${ms.completed ? ic('check', 10) : ''}</button>
            <span class="grow">${esc(ms.title)}</span>${chip(`${ms.estimatedBlocks || 0}b`, 'chip--muted')}
            ${ms.completed ? '' : `<button class="tap-btn tap-btn--mini" data-action="milestone-generate" data-id="${esc(rm.id)}" data-milestone="${esc(ms.id)}" title="Generate daily tasks">${ic('sparkles', 11)}</button>`}
          </div>`).join('')}
          <div class="roadmap-linked-m">
            <div class="eyebrow">${ic('link', 10)} Linked tasks (${state.blocks.filter((b) => b.roadmapId === rm.id).length})</div>
            ${state.blocks.filter((b) => b.roadmapId === rm.id).sort((a, b) => (a.order ?? 99) - (b.order ?? 99)).map((b) => `
              <div class="linked-row-m">
                ${chip(b.status.toUpperCase(), b.status === 'completed' ? 'chip--volt' : b.status === 'missed' ? 'chip--crimson' : 'chip--muted')}
                <span class="grow truncate">${esc(b.title)}</span>
                <button class="tap-btn tap-btn--mini" data-action="unlink-block" data-id="${esc(b.id)}">${ic('unlink', 11)}</button>
              </div>`).join('')}
            <select class="m-select" data-change="roadmap-link-task" data-id="${esc(rm.id)}">
              <option value="">Link existing pending task…</option>
              ${state.blocks.filter((b) => !b.roadmapId && b.status === 'pending').slice(0, 12).map((b) => `<option value="${esc(b.id)}">${esc(b.title)}</option>`).join('')}
            </select>
            <form class="linked-new-m" data-form="roadmap-new-task" data-id="${esc(rm.id)}">
              <input class="m-input" name="title" placeholder="New linked task" required>
              <select class="m-select" name="energyWindow">${ENERGIES.map((e) => `<option value="${e}">${e}</option>`).join('')}</select>
              <button class="tap-btn tap-btn--mini" type="submit">${ic('plus', 11)} TASK</button>
            </form>
          </div>
        </article>`).join('') : '<div class="empty-state">No paths. Build one or ask the coach.</div>'}
    </div>
    <form class="m-card m-form" data-form="roadmap-form">
      <div class="m-section-title">New path</div>
      <div class="m-field"><label>Title</label><input class="m-input" name="title" data-draft="mRmTitle" placeholder="Roadmap title" required></div>
      <div class="m-form-row">
        <div class="m-field"><label>Domain</label><select class="m-select" name="domain">${ROADMAP_DOMAINS.map((d) => `<option value="${d}">${d}</option>`).join('')}</select></div>
        <div class="m-field"><label>Deadline</label><input class="m-input" name="deadline" type="date"></div>
      </div>
      <div class="m-field"><label>Milestones (one per line)</label><textarea class="m-textarea" name="milestones" data-draft="mRmMilestones" placeholder="Phase 1&#10;Phase 2"></textarea></div>
      <label class="auto-miss-row"><input class="auto-miss-check" type="checkbox" name="generateBlocks"> GENERATE DAILY TASKS</label>
      <button class="tap-btn m-submit" type="submit">+ BUILD PATH</button>
    </form>
  </div>`;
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
      return `<article class="tomb-m tomb--editing">
        <form class="entity-edit m-form" data-form="graveyard-edit" data-id="${esc(block.id)}">
          <div class="m-field"><label>Title</label><input class="m-input" name="title" value="${esc(block.title)}"></div>
          <div class="m-form-row">
            <div class="m-field"><label>Domain</label><select class="m-select" name="domain">${DOMAINS.map((d) => `<option value="${d}" ${block.domain === d ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
            <div class="m-field"><label>Energy</label><select class="m-select" name="energyWindow">${ENERGIES.map((e) => `<option value="${e}" ${block.energyWindow === e ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
          </div>
          <div class="m-form-row">
            <div class="m-field"><label>Date</label><input class="m-input" name="date" type="date" value="${esc(block.date)}"></div>
            <div class="m-field"><label>Due</label><input class="m-input" name="dueAt" type="datetime-local" value="${esc(toLocalInput(block.dueAt))}"></div>
          </div>
          <div class="m-form-row">
            <div class="m-field"><label>Minutes</label><input class="m-input" name="durationMinutes" type="number" value="${block.durationMinutes || 30}"></div>
            <div class="m-field"><label>Recurrence</label>${recurrenceSelect(block.recurrence || 'once')}</div>
          </div>
          <div class="row"><button class="tap-btn" type="submit">${ic('save', 12)} SAVE</button><button type="button" class="tap-btn tap-btn--mini" data-action="graveyard-edit-cancel">CANCEL</button></div>
        </form>
      </article>`;
    }
    const statusIcon = block.status === 'completed' ? 'check' : block.status === 'missed' ? 'x' : 'ghost';
    return `<article class="tomb-m tomb--${esc(block.status)}">
      <span class="tomb__rip">RIP</span>
      <div class="tomb-m__icon">${ic(statusIcon, 16)}</div>
      <h4 class="tomb-m__title">${esc(block.title)}</h4>
      <div class="tomb-m__meta">${esc(block.date)} · ${esc(block.domain.toUpperCase())} · ${block.durationMinutes || 30}m</div>
      <div class="tomb-m__actions">
        ${block.status === 'missed'
          ? `<button class="tap-btn tap-btn--mini" data-action="block-miss" data-id="${esc(block.id)}" title="Late pass">${ic('circle-x', 12)}</button>`
          : block.status !== 'completed'
            ? `<button class="tap-btn tap-btn--mini" data-action="block-complete" data-id="${esc(block.id)}">${ic('check', 12)}</button>
               <button class="tap-btn tap-btn--mini" data-action="block-missed-direct" data-id="${esc(block.id)}">${ic('x', 12)}</button>`
            : `<span class="chip chip--muted">${ic('check', 9)} DONE</span>`}
        <button class="tap-btn tap-btn--mini" data-action="graveyard-revive" data-id="${esc(block.id)}" title="Revive to today">${ic('rotate-ccw', 12)}</button>
        <button class="tap-btn tap-btn--mini" data-action="graveyard-edit" data-id="${esc(block.id)}">${ic('pencil', 12)}</button>
        <button class="tap-btn tap-btn--mini" data-action="block-delete" data-id="${esc(block.id)}">${ic('trash-2', 12)}</button>
      </div>
    </article>`;
  };

  return `<section class="graveyard-m">
    <div class="graveyard-m__head">
      <span>${ic('skull', 14)} TASK GRAVEYARD</span>
      <span class="section-count">${buried.length} BURIED</span>
    </div>
    ${buried.length ? `
      <div class="tomb-list-m">${shown.map(tomb).join('')}</div>
      ${shown.length < buried.length
        ? '<div class="tomb-sentinel" data-graveyard-sentinel>Digging…</div>'
        : '<div class="tomb-end">☠</div>'}
    ` : '<div class="empty-state">Nothing buried yet.</div>'}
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
  }, { root: root.querySelector('.tactical-main'), threshold: 0.1 });
  graveyardObserver.observe(sentinel);
}

function gymPanel(state) {
  const workouts = state.workouts;
  return `<div class="panel">
    <div class="panel-head"><div><h1 class="panel-title">${ic('dumbbell', 17)} GYM / BOOKS</h1><div class="panel-sub">LOG SETS // QUEUE READING</div></div></div>
    ${(() => { const t = trainingStatsFor(todayStr()); return `<div class="training-status ${t.remaining ? 'is-bad' : 'is-good'}">${ic('dumbbell', 11)} TODAY ${t.done}/${t.total} EXERCISES // ${t.percent}% LEFT</div>`; })()}
    <div class="gym-tabs">
      <button class="gym-tab ${gymTab === 'gym' ? 'is-active' : ''}" data-action="gym-tab" data-value="gym">${ic('dumbbell', 12)} GYM</button>
      <button class="gym-tab ${gymTab === 'books' ? 'is-active' : ''}" data-action="gym-tab" data-value="books">${ic('book-open', 12)} BOOKS</button>
    </div>
    ${gymTab === 'gym' ? `
      <div class="list">
        ${workouts.length ? workouts.map((w) => {
          if (editingWorkout === w.id) {
            return `<article class="exercise-m is-editing">
              <form class="entity-edit m-form" data-form="workout-edit" data-id="${esc(w.id)}">
                <div class="m-field"><label>Exercise</label><input class="m-input" name="name" value="${esc(w.name)}"></div>
                ${categoryFields(state, `mWoEdit_${w.id}`, [w.category, ...(w.additionalCategories || [])])}
                <div class="m-form-row">
                  <div class="m-field"><label>Sets</label><input class="m-input" name="targetSets" type="number" value="${w.targetSets}"></div>
                  <div class="m-field"><label>Reps</label><input class="m-input" name="targetReps" value="${esc(w.targetReps)}"></div>
                </div>
                <div class="sets-warning" hidden>4+ sets in one session hurts recovery and consistency — split across days.</div>
                ${weightField({ weight: w.currentWeightKg, bodyweight: w.isBodyweight, weightDraft: `mWoEditWeight_${w.id}`, bodyDraft: `mWoEditBody_${w.id}` })}
                <div class="row"><button class="tap-btn" type="submit">${ic('save', 12)} SAVE</button><button type="button" class="tap-btn tap-btn--mini" data-action="workout-edit-cancel">CANCEL</button></div>
              </form>
            </article>`;
          }
          const values = steppers[w.id] || { sets: 1, reps: 8, weightKg: 0 };
          const todaySets = (w.history || [])
            .filter((item) => item.date === todayStr())
            .reduce((sum, item) => sum + (Number(item.sets) || 0), 0);
          const categoriesOf = [w.category, ...(w.additionalCategories || [])].filter(Boolean).map((c) => String(c).toUpperCase()).join(' + ');
          return `<article class="exercise-m ${todaySets ? `is-logged is-logged-${Math.min(3, todaySets)}` : ''} ${w.isBodyweight ? 'is-bodyweight' : ''}">
            <div class="exercise-m__head">
              <div><div class="exercise-m__name">${ic('dumbbell', 13)} ${esc(w.name)}</div><div class="exercise-m__cat">${esc(categoriesOf)} // ${todaySets} SETS TODAY // ${w.isBodyweight ? 'Body' : `${w.currentWeightKg}KG`} // LAST ${esc(w.lastPerformed || 'NEVER')}</div></div>
              <div class="row">
                <button class="tap-btn tap-btn--mini" data-action="workout-edit" data-id="${esc(w.id)}">${ic('pencil', 12)}</button>
                <button class="tap-btn tap-btn--mini" data-action="workout-delete" data-id="${esc(w.id)}">${ic('trash-2', 12)}</button>
              </div>
            </div>
            <div class="weight-readonly">
              <span>Weight (Kg)</span>
              <strong>${w.isBodyweight ? 'Body' : `${values.weightKg ?? w.currentWeightKg} KG`}</strong>
              <input type="hidden" name="isBodyweight" value="${w.isBodyweight ? '1' : ''}">
            </div>
            <div class="stepper-row">
              ${[['sets', 'SETS'], ['reps', 'REPS']].map(([field, label]) => `
                <div class="stepper">
                  <div class="stepper-label">${label}</div>
                  <div class="stepper-val" data-step-id="${esc(w.id)}" data-step-field="${field}">${values[field]}</div>
                  <div class="stepper-btns">
                    <button class="stepper-btn" data-action="step" data-id="${esc(w.id)}" data-field="${field}" data-delta="-1">−</button>
                    <button class="stepper-btn" data-action="step" data-id="${esc(w.id)}" data-field="${field}" data-delta="1">+</button>
                  </div>
                </div>`).join('')}
            </div>
            <button class="tap-btn log-set-btn" data-action="log-set" data-id="${esc(w.id)}">${ic('plus', 15)} LOG SET</button>
          </article>`;
        }).join('') : '<div class="empty-state">No exercises yet.</div>'}
      </div>
      <form class="m-card m-form" data-form="workout-form">
        <div class="m-section-title">Add exercise</div>
        <div class="m-field"><label>Name</label><input class="m-input" name="name" data-draft="mWoName" placeholder="e.g. Lat pulldown" required></div>
        ${categoryFields(state, 'mWo')}
        <div class="m-form-row">
          <div class="m-field"><label>Sets</label><input class="m-input" name="targetSets" type="number" value="3"></div>
          <div class="m-field"><label>Reps</label><input class="m-input" name="targetReps" value="8-10"></div>
        </div>
        <div class="sets-warning" hidden>4+ sets in one session hurts recovery and consistency — split across days.</div>
        ${weightField({ weightDraft: 'mWoWeight', bodyDraft: 'mWoBodyweight' })}
        <button class="tap-btn m-submit" type="submit">+ ADD EXERCISE</button>
      </form>` : `
      <form class="m-card m-form" data-form="book-form">
        <div class="m-section-title">Queue a book</div>
        <div class="m-field book-search-field"><label>Title (EN / FR / AR)</label><input class="m-input" name="title" data-draft="mBookTitle" data-role="book-search" placeholder="Type a title — live matches appear below" autocomplete="off" required><div class="book-suggestions" data-book-suggestions hidden></div></div>
        <button class="tap-btn m-submit" type="submit">+ ADD BOOK</button>
      </form>
      <div class="list">
        ${state.books.length ? state.books.map((book) => editingBook === book.id ? `
          <article class="book-m is-editing">
            <form class="entity-edit m-form" data-form="book-edit" data-id="${esc(book.id)}">
              <div class="m-field"><label>Title</label><input class="m-input" name="title" value="${esc(book.title)}"></div>
              <div class="m-field"><label>Authors</label><input class="m-input" name="authors" value="${esc((book.authors || []).join(', '))}"></div>
              <div class="m-form-row">
                <div class="m-field"><label>Language</label><select class="m-select" name="language">${['ar', 'en', 'fr', 'other'].map((l) => `<option value="${l}" ${book.language === l ? 'selected' : ''}>${l.toUpperCase()}</option>`).join('')}</select></div>
                <div class="m-field"><label>Status</label><select class="m-select" name="status">${['reading', 'queued', 'finished'].map((s) => `<option value="${s}" ${book.status === s ? 'selected' : ''}>${s.toUpperCase()}</option>`).join('')}</select></div>
              </div>
              <div class="m-form-row">
                <div class="m-field"><label>Pages read</label><input class="m-input" name="pagesRead" type="number" value="${book.pagesRead || 0}"></div>
                <div class="m-field"><label>Total pages</label><input class="m-input" name="pageCount" type="number" value="${book.pageCount || 0}"></div>
              </div>
              <div class="row"><button class="tap-btn" type="submit">${ic('save', 12)} SAVE</button><button type="button" class="tap-btn tap-btn--mini" data-action="book-edit-cancel">CANCEL</button></div>
            </form>
          </article>` : `
          <article class="book-m ${book.status === 'finished' ? 'is-finished' : ''}">
            ${book.coverUrl ? `<img class="book-m__cover" src="${esc(book.coverUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
              : `<div class="book-m__cover book-m__cover--placeholder">${ic('book-open', 20)}</div>`}
            <div class="book-m__body">
              <div class="book-m__title">${ic('book-open', 12)} ${esc(book.title)}</div>
              <div class="book-m__authors">${esc((book.authors || []).join(', ') || 'UNKNOWN AUTHOR')} // ${esc(book.language.toUpperCase())} // ${book.pagesRead}/${book.pageCount || '?'} PAGES</div>
              <div class="book-m__actions">
                <select data-change="book-status" data-id="${esc(book.id)}">
                  ${['reading', 'queued', 'finished'].map((s) => `<option value="${s}" ${book.status === s ? 'selected' : ''}>${s.toUpperCase()}</option>`).join('')}
                </select>
                <button class="tap-btn tap-btn--mini" data-action="book-edit" data-id="${esc(book.id)}">${ic('pencil', 12)}</button>
                <button class="tap-btn tap-btn--mini" data-action="book-delete" data-id="${esc(book.id)}">${ic('trash-2', 12)}</button>
              </div>
            </div>
          </article>`).join('') : '<div class="empty-state">Reading queue empty.</div>'}
      </div>
      ${renderGraveyard(state)}`}
  </div>`;
}

/* -------------------------------- AI sheet -------------------------------- */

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

function aiSheet(state, config) {
  const chat = ctx.getChat();
  const messages = chat.length ? chat.map((msg, idx) => {
    const isEditing = editingChatIndex === idx && msg.role === 'user';
    const editCount = Number(msg.editCount) || 0;
    const bodyHtml = isEditing ? `
      <form class="chat-edit-form" data-form="chat-edit" data-index="${idx}">
        <textarea name="message">${esc(msg.content)}</textarea>
        <div class="chat-edit-row">
          <button class="tap-btn tap-btn--mini" type="submit">SAVE &amp; RESEND</button>
          <button class="tap-btn tap-btn--mini" type="button" data-action="chat-edit-cancel">CANCEL</button>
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
    <div class="chat-msg-m chat-msg-m--${esc(msg.kind || msg.role)}">
      <strong>${ic(msg.kind === 'tool' ? 'wrench' : msg.kind === 'error' ? 'triangle-alert' : msg.role === 'user' ? 'user' : 'bot', 10)} ${esc(msg.kind === 'tool' ? 'TOOL' : msg.kind === 'error' ? 'ERROR' : msg.role === 'user' ? 'YOU' : 'COACH')}</strong>
      ${bodyHtml}
      ${actions}
    </div>`;
  }).join('') : '<div class="chat-empty">COACH READY. FULL AUTHORITY. UNDO ARMED.</div>';

  const aiView = `
    <div class="chat-log-m">${messages}</div>
    <div class="quick-m">
      <button class="tap-btn" data-action="ai-quick" data-prompt="Plan my day around my current energy level. Be ruthless about priorities.">${ic('calendar-check', 12)} PLAN DAY</button>
      <button class="tap-btn" data-action="ai-quick" data-prompt="Reroute what is left today and tell me what got cut and why.">${ic('route', 12)} REROUTE</button>
      <button class="tap-btn" data-action="ai-quick" data-prompt="Audit my discipline. Lock leisure if needed and add a recovery task.">${ic('shield-alert', 12)} AUDIT</button>
      <button class="tap-btn" data-action="ai-quick" data-prompt="Log a 4×8 bench press set at my current weight.">${ic('dumbbell', 12)} LOG SET</button>
    </div>
    <form class="chat-form-m" data-form="chat">
      <textarea name="message" data-draft="mChatMessage" placeholder="Order the coach..." ${ctx.isBusy() ? 'disabled' : ''}></textarea>
      <button class="tap-btn" type="submit" ${ctx.isBusy() ? 'disabled' : ''}>${ic('send', 14)}</button>
    </form>
    <details class="sheet-settings" data-details="mobile-settings">
      <summary>${ic('settings-2', 12)} AI SETTINGS / BYOK <span class="section-count">EXPAND / COLLAPSE</span><span class="summary-arrow">▾</span></summary>
      <div class="sheet-settings__body">
        <div class="m-field"><label>Provider</label><select class="m-select" data-change="ai-provider">
          ${[['pollinations', 'POLLINATIONS (FREE)'], ['groq', 'GROQ'], ['gemini', 'GEMINI'], ['openrouter', 'OPENROUTER']].map(([key, label]) => `<option value="${key}" ${config.provider === key ? 'selected' : ''}>${label}</option>`).join('')}
        </select></div>
        <div class="m-field"><label>Model</label>${modelField(config.provider, config.models[config.provider] || '', 'mModel')}
          ${config.provider === 'openrouter' ? `<button class="tap-btn tap-btn--mini" data-action="refresh-models">${ic('refresh-cw', 11)} LIVE MODELS</button>` : ''}
        </div>
        <div class="m-field span-2"><label>BYOK API key</label><input class="m-input" type="password" data-draft="mApiKey" value="${esc(config.apiKeys[config.provider] || '')}"></div>
        <div class="m-field span-2"><label>Google Books key (optional)</label><input class="m-input" type="password" data-draft="mGoogleKey" value="${esc(config.googleBooksKey || '')}"></div>
        <label class="auto-miss-row span-2"><input class="auto-miss-check" type="checkbox" data-setting="autoMissEnabled" ${config.autoMissEnabled ? 'checked' : ''}> AUTO-MISS // 30 MIN GRACE</label>
        <div class="m-field"><label>Grace min</label><input class="m-input" type="number" min="0" data-setting="missGraceMinutes" value="${config.missGraceMinutes}"></div>
        <div class="m-field"><label>Escalate h</label><input class="m-input" type="number" min="1" data-setting="missEscalationHours" value="${config.missEscalationHours}"></div>
        <div class="m-field"><label>Daily cap</label><input class="m-input" type="number" min="1" data-setting="maxDailyEscalations" value="${config.maxDailyEscalations}"></div>
        <button class="tap-btn tap-btn--mini" data-action="ai-settings-save">${ic('save', 11)} SAVE KEY</button>
        <button class="tap-btn tap-btn--mini" data-action="test-ai">${ic('plug-zap', 11)} TEST</button>
        <button class="tap-btn tap-btn--mini" data-action="clear-chat">${ic('eraser', 11)} CLEAR CHAT</button>
        <div class="settings-status span-2" data-settings-status>${PROVIDERS[config.provider]?.keyless ? 'READY // NO KEY REQUIRED FOR THIS PROVIDER' : 'READY // ADD YOUR BYOK KEY, THEN TEST'}</div>
        <div class="panel-sub span-2">${esc(PROVIDERS[config.provider]?.note || '')}</div>
      </div>
    </details>`;

  const manualView = `
    <div class="manual-grid">
      <form class="manual-form" data-form="m-quick-block">
        <div class="manual-form__head">${ic('list-checks', 13)} QUICK BLOCK</div>
        <input class="m-input" name="title" data-draft="mQuickBlock" placeholder="Task title" required>
        <div class="m-form-row">
          <select class="m-select" name="domain">${DOMAINS.map((d) => `<option value="${d}">${d}</option>`).join('')}</select>
          <select class="m-select" name="energyWindow">${ENERGIES.map((e) => `<option value="${e}" ${e === config.currentEnergyLevel ? 'selected' : ''}>${e}</option>`).join('')}</select>
        </div>
        ${recurrenceSelect('once', 'mQuickBlockRecurrence')}
        ${dueField(`<div class="m-field"><label>Due (blank = smart predict)</label><input class="m-input" name="dueAt" type="datetime-local" data-draft="mQuickBlockDue"></div>`)}
        ${weekChecksField()}
        <button class="tap-btn" type="submit">${ic('plus', 13)} ADD BLOCK</button>
      </form>
      <form class="manual-form" data-form="m-quick-path">
        <div class="manual-form__head">${ic('map', 13)} QUICK PATH</div>
        <input class="m-input" name="title" data-draft="mQuickPath" placeholder="Roadmap title" required>
        <select class="m-select" name="domain">${['academics', 'career', 'growth', 'community'].map((d) => `<option value="${d}">${d}</option>`).join('')}</select>
        <button class="tap-btn" type="submit">${ic('plus', 13)} BUILD PATH</button>
      </form>
      <form class="manual-form" data-form="m-quick-lift">
        <div class="manual-form__head">${ic('dumbbell', 13)} QUICK LIFT</div>
        <input class="m-input" name="name" data-draft="mQuickLift" placeholder="Exercise name" required>
        ${categoryFields(state, 'mQuickLift')}
        ${weightField({ weightDraft: 'mQuickLiftWeight', bodyDraft: 'mQuickLiftBody' })}
        <button class="tap-btn" type="submit">${ic('plus', 13)} ADD EXERCISE</button>
      </form>
      <form class="manual-form" data-form="m-quick-book">
        <div class="manual-form__head">${ic('book-open', 13)} QUICK BOOK</div>
        <input class="m-input" name="title" data-draft="mQuickBook" placeholder="Book title" required>
        <button class="tap-btn" type="submit">${ic('plus', 13)} QUEUE BOOK</button>
      </form>
    </div>`;

  return `<div class="ai-sheet ${sheetOpen ? 'is-open' : ''}" id="mobile-ai-sheet" data-region="ai-sheet">
    <div class="ai-backdrop" data-action="sheet-close"></div>
    <div class="sheet-body">
      <div class="sheet-drag"></div>
      <div class="sheet-head">
        <h2>${ic('bot', 14)} AI TACTICAL COACH</h2>
        <div class="row">
          ${ctx.isBusy() ? chip('WORKING', 'chip--crimson') : chip('IDLE', 'chip--volt')}
          <button class="strip-btn" data-action="sheet-close">CLOSE</button>
        </div>
      </div>
      <div class="sheet-switch">
        <button data-action="sheet-view" data-value="ai" class="${sheetView === 'ai' ? 'is-active' : ''}">${ic('bot', 12)} AI COACH</button>
        <button data-action="sheet-view" data-value="manual" class="${sheetView === 'manual' ? 'is-active' : ''}">${ic('pencil', 12)} MANUAL BUILD</button>
      </div>
      ${sheetView === 'ai' ? aiView : manualView}
    </div>
  </div>`;
}

/* ---------------------------- lifecycle ---------------------------------- */

export function mount(element, context) {
  root = element;
  ctx = context;
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  root.addEventListener('input', onInput);
}

export function unmount() {
  if (root) {
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('submit', onSubmit);
    root.removeEventListener('input', onInput);
  }
  clearTimeout(bookSearchTimer);
  graveyardObserver?.disconnect();
  graveyardObserver = null;
  root = null;
}

/** Open the slide-up AI drawer (used by the PWA shortcut). */
export function openSheet() {
  sheetOpen = true;
  activeTab = 'today';
}

function buildShell(state, config) {
  ensureSteppers(state);
  const panel = activeTab === 'today' ? todayPanel(state, config)
    : activeTab === 'paths' ? pathsPanel(state)
      : activeTab === 'gym' ? gymPanel(state)
        : todayPanel(state, config);
  return `<div class="tactical">
    ${statusStrip(state, config)}
    <main class="tactical-main scroll-y"><div data-region="panel">${panel}</div></main>
    <button class="ai-fab" data-action="sheet-open">${ic('bot', 18)}</button>
    ${aiSheet(state, config)}
    ${thumbBar()}
  </div>`;
}

function afterRender() {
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
  const editTa = root.querySelector('[data-form="chat-edit"] textarea');
  if (editTa) {
    editTa.focus();
    editTa.setSelectionRange(editTa.value.length, editTa.value.length);
  }
  if (window.lucide?.createIcons) window.lucide.createIcons({ attrs: { 'stroke-width': 2.5 } });
}

/** Full mount — only used when switching UI mode. */
export function render(state, config, context) {
  if (!root) return;
  if (context) ctx = context;
  captureDrafts();
  root.innerHTML = buildShell(state, config);
  restoreDrafts();
  afterRender();
}

/** Incremental, AJAX-style update: only changed regions are touched. */
export function update(state, config, context) {
  if (!root) return;
  if (context) ctx = context;
  if (!root.querySelector('[data-region]')) { render(state, config, context); return; }
  const scroll = root.querySelector('.tactical-main')?.scrollTop || 0;
  captureDrafts();
  patchRegions(root, buildShell(state, config));
  restoreDrafts();
  const main = root.querySelector('.tactical-main');
  if (main) {
    main.scrollTop = scroll;
    setTimeout(() => { if (main.isConnected) main.scrollTop = scroll; }, 0);
  }
  afterRender();
}

/* ------------------------------ events ----------------------------------- */

function onClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button || !ctx) return;
  const { action, id, value, milestone, prompt, field, delta } = button.dataset;
  event.preventDefault();

  switch (action) {
    case 'energy': ctx.setEnergy(value); break;
    case 'week-day': {
      const pressed = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(pressed));
      break;
    }
    case 'ui-mode': ctx.cycleUiMode(); break;
    case 'sound': ctx.toggleSound(); break;
    case 'tab':
      activeTab = value;
      if (value === 'ai') { sheetOpen = true; activeTab = 'today'; }
      ctx.refresh();
      break;
    case 'gym-tab': gymTab = value; mainScroll = 0; ctx.refresh(); break;
    case 'sheet-open': sheetOpen = true; ctx.refresh(); break;
    case 'sheet-close': sheetOpen = false; ctx.refresh(); break;
    case 'sheet-view': sheetView = value; ctx.refresh(); break;
    case 'reroute': ctx.reroute(); break;
    case 'annihilate': ctx.requestAnnihilation(); break;
    case 'undo': ctx.undo(); break;
    case 'redo': ctx.redo(); break;
    case 'tour': ctx.startOnboarding(); break;
    case 'export': ctx.exportBackup(); break;
    case 'import': ctx.importBackup(); break;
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
    case 'milestone-toggle': ctx.toggleMilestone(id, milestone); break;
    case 'roadmap-edit': editingRoadmap = id; ctx.refresh(); break;
    case 'roadmap-edit-cancel': editingRoadmap = null; ctx.refresh(); break;
    case 'milestone-delete': ctx.deleteMilestone(id, milestone); break;
    case 'roadmap-delete': ctx.deleteRoadmap(id); break;
    case 'milestone-generate': ctx.generateMilestoneTasks(id, milestone); break;
    case 'unlink-block': ctx.linkBlock(id, null); break;
    case 'ms-add': {
      const rows = button.closest('.m-field')?.querySelector('.ms-rows');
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
      drafts.mBookTitle = '';
      const box = root.querySelector('[data-book-suggestions]');
      if (box) renderBookSuggestions(box, []);
      break;
    }
    case 'book-edit': editingBook = id; ctx.refresh(); break;
    case 'book-edit-cancel': editingBook = null; ctx.refresh(); break;
    case 'book-delete': ctx.deleteBook(id); break;
    case 'step': {
      if (!steppers[id]) steppers[id] = { sets: 1, reps: 8, weightKg: 0 };
      const amount = Number(delta) || 1;
      const step = field === 'weightKg' ? 2.5 : 1;
      steppers[id][field] = Math.max(0, Number(steppers[id][field] || 0) + amount * step);
      ctx.refresh();
      break;
    }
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
        weekDays: collectedWeekDays(form),
        dueAt: get('dueAt') ? new Date(get('dueAt')).toISOString() : null,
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
    case 'log-set': {
      const card = button.closest('.exercise-m');
      ctx.logSet(id, {
        ...(steppers[id] || { sets: 1, reps: 8, weightKg: 0 }),
        isBodyweight: card?.querySelector('input[name="isBodyweight"]')?.value === '1'
      });
      break;
    }
    case 'ai-quick': ctx.sendAI(prompt); break;
    case 'clear-chat': ctx.clearChat(); break;
    case 'chat-copy': copyChatMessage(Number(button.dataset.index), button); break;
    case 'chat-edit': editingChatIndex = Number(button.dataset.index); ctx.refresh(); break;
    case 'chat-edit-cancel': editingChatIndex = null; ctx.refresh(); break;
    case 'chat-resend': editingChatIndex = null; ctx.resendUserMessage(Number(button.dataset.index)); break;
    case 'refresh-models': refreshModelOptions('openrouter', 'mModel'); break;
    case 'test-ai': testAiSettings(); break;
    case 'ai-settings-save': saveAiSettings(); break;
    default: break;
  }
}

function onChange(event) {
  const node = event.target;
  if (!ctx) return;
  if (node.dataset.change === 'book-status') ctx.updateBook(node.dataset.id, { status: node.value });
  if (node.dataset.change === 'roadmap-link-task' && node.value) ctx.linkBlock(node.value, node.dataset.id);
  if (node.dataset.change === 'wo-category') syncCategoryFields(node.closest('form'));
  if (node.dataset.change === 'recurrence-toggle') syncRecurrenceFields(node.closest('form'));
  if (node.dataset.change === 'ai-provider') {
    saveConfig({ provider: node.value });
    if (node.value === 'openrouter') refreshModelOptions('openrouter', 'mModel');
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
        disciplineWeight: Number(get('disciplineWeight')) || 10,
        recurrence: get('recurrence') || 'once',
        weekDays: collectedWeekDays(form),
        dueAt: get('dueAt') ? new Date(get('dueAt')).toISOString() : undefined,
        autoMiss: true
      });
      drafts.mBlockTitle = ''; drafts.mBlockDue = '';
      break;
    case 'm-roadmap-edit': {
      const original = ctx.getRoadmap(form.dataset.id);
      if (original) {
        const milestones = [...form.querySelectorAll('[data-ms-row]')].map((row) => {
          const existingId = row.dataset.msId || null;
          const base = existingId ? (original.milestones.find((m) => m.id === existingId) || {}) : {};
          return {
            ...base,
            id: existingId || `ms_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
            title: String(row.querySelector('.ms-title')?.value || '').trim() || base.title || 'Untitled milestone',
            details: String(row.querySelector('.ms-details')?.value || '').trim(),
            dueDate: row.querySelector('.ms-due')?.value || null,
            estimatedBlocks: Math.max(0, Number(row.querySelector('.ms-est')?.value) || 0),
            completed: Boolean(row.querySelector('input[type="checkbox"]')?.checked)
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
      drafts.mRmTitle = ''; drafts.mRmMilestones = '';
      break;
    case 'workout-form': {
      const categories = resolvedCategories(data);
      ctx.addWorkout({
        name: get('name'), category: categories[0] || 'custom', additionalCategories: categories.slice(1),
        targetSets: Number(get('targetSets')) || 3, targetReps: get('targetReps') || '8-10',
        currentWeightKg: 0, isBodyweight: data.has('isBodyweight')
      });
      drafts.mWoName = '';
      break;
    }
    case 'book-form':
      ctx.addBook({ title: get('title') });
      drafts.mBookTitle = '';
      break;
    case 'm-quick-block':
      ctx.addBlock({
        title: get('title'), domain: get('domain'), energyWindow: get('energyWindow'),
        durationMinutes: 30, disciplineWeight: 10,
        recurrence: get('recurrence') || 'once',
        weekDays: collectedWeekDays(form),
        dueAt: get('dueAt') ? new Date(get('dueAt')).toISOString() : undefined,
        autoMiss: true
      });
      drafts.mQuickBlock = ''; drafts.mQuickBlockDue = '';
      break;
    case 'm-quick-path':
      ctx.addRoadmap({
        title: get('title'), domain: get('domain'), deadline: null, milestones: []
      });
      drafts.mQuickPath = '';
      break;
    case 'm-quick-lift': {
      const categories = resolvedCategories(data);
      ctx.addWorkout({
        name: get('name'), category: categories[0] || 'custom', additionalCategories: categories.slice(1),
        targetSets: 3, targetReps: '8-10', currentWeightKg: 0,
        isBodyweight: data.has('isBodyweight')
      });
      drafts.mQuickLift = '';
      break;
    }
    case 'm-quick-book':
      ctx.addBook({ title: get('title') });
      drafts.mQuickBook = '';
      break;
    case 'chat': {
      const message = get('message');
      if (message) ctx.sendAI(message);
      drafts.mChatMessage = '';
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
    setSettingsFeedback(`CONNECTED // ${settings.provider.toUpperCase()} // ${result.ms}ms${result.reply ? ` // "${result.reply}"` : ''}`, 'ok');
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
  ctx?.notify('KEY SAVED ON THIS DEVICE', 'good');
}
