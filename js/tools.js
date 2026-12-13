/**
 * tools.js — JSON Schema tool registry and autonomous client-side mutators.
 * Every write tool is snapshot-guarded by app.js before execution (Undo stack).
 */

import {
  getState, getConfig, getRecord, upsert, upsertMany, removeRecord,
  batch, uid, todayStr, addDays, addWorkoutCategory
} from './store.js';
import { rerouteDay, applyDisciplineAction, predictDueAt, awardTrainingCompletion, refundMissPenalty, deleteBlockWithRefund } from './discipline.js';
import { addBook } from './books-api.js';

export const WRITE_TOOLS = new Set([
  'create_or_update_roadmap',
  'manage_today_blocks',
  'manage_workout',
  'add_book',
  'apply_discipline_action'
]);

const DOMAINS = ['academics', 'training', 'reading', 'career', 'growth', 'community'];
const ENERGY = ['peak', 'steady', 'low'];

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'inspect_domain_data',
      description: 'Read the full current state of a life domain: roadmaps, blocks, workouts or books.',
      parameters: {
        type: 'object',
        properties: {
          domain: { type: 'string', enum: [...DOMAINS, 'leisure', 'all'], description: 'Domain to inspect.' }
        },
        required: ['domain']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_or_update_roadmap',
      description: 'Create or edit a multi-step roadmap with milestones. Can also generate today energy blocks from its milestones.',
      parameters: {
        type: 'object',
        properties: {
          id: str('Existing roadmap id to update; omit to create a new one.'),
          domain: { type: 'string', enum: ['academics', 'career', 'growth', 'community'], description: 'Roadmap domain.' },
          title: str('Roadmap title.'),
          deadline: str('ISO8601 deadline or null.'),
          generateBlocks: bool('If true, generate linked daily task blocks from milestone details.'),
          milestones: {
            type: 'array',
            description: 'Ordered milestone steps.',
            items: {
              type: 'object',
              properties: {
                id: str('Existing milestone id.'),
                title: str('Short outcome node, 3–8 words. NO dates, prose or lists.'),
                details: str('Optional long detail. Daily blocks are generated from this, never from title.'),
                dueDate: str('YYYY-MM-DD or null.'),
                completed: bool('Completion flag.'),
                estimatedBlocks: num('Estimated deep-work blocks.')
              },
              required: ['title']
            }
          }
        },
        required: ['domain', 'title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_today_blocks',
      description: 'Add, update, delete or deterministically reroute today fluid energy blocks.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'update', 'delete', 'reroute'], description: 'Operation.' },
          energy: { type: 'string', enum: ENERGY, description: 'Current energy level used when rerouting.' },
          blocks: {
            type: 'array',
            description: 'Block payloads. For update/delete provide id (or title for update).',
            items: {
              type: 'object',
              properties: {
                id: str('Existing block id.'),
                title: str('Block title.'),
                domain: { type: 'string', enum: [...DOMAINS, 'leisure'] },
                energyWindow: { type: 'string', enum: ENERGY },
                durationMinutes: num('Duration in minutes.'),
                status: { type: 'string', enum: ['pending', 'active', 'completed', 'missed', 'locked'] },
                roadmapId: str('Linked roadmap id.'),
                disciplineWeight: num('Penalty weight.'),
                isRecoveryTask: bool('Recovery tasks burn 15 debt instead of 10.'),
                recurrence: { type: 'string', enum: ['once', 'daily', 'weekly'], description: 'once (default), daily or weekly rollover.' }
              },
              required: ['title']
            }
          }
        },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_workout',
      description: 'Full CRUD over custom workout categories/exercises plus set logging.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add_exercise', 'update_exercise', 'delete_exercise', 'log_set'], description: 'Operation.' },
          category: str('Muscle/category: biceps, chest, legs, cardio, shoulders or any custom name.'),
          exerciseData: {
            type: 'object',
            description: 'Exercise payload. Use id or name+category to target existing records.',
            properties: {
              id: str('Existing exercise id.'),
              name: str('Exercise name.'),
              category: str('Primary muscle/category.'),
              additionalCategories: {
                type: 'array',
                description: 'Up to 2 supplementary muscles/categories for multi-muscle exercises.',
                items: { type: 'string' }
              },
              isBodyweight: bool('Bodyweight / calisthenics exercise — weight is irrelevant.'),
              targetSets: num('Target sets.'),
              targetReps: str('Target rep scheme, e.g. 8-10.'),
              currentWeightKg: num('Current working weight.'),
              notes: str('Notes.'),
              sets: num('Logged sets (log_set).'),
              reps: num('Logged reps (log_set).'),
              weightKg: num('Logged weight in kg (log_set).')
            }
          }
        },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_book',
      description: 'Add a book title to the reading queue. Enrichment (cover, authors, pages, Arabic support) runs asynchronously.',
      parameters: {
        type: 'object',
        properties: {
          title: str('Book title (English, French or Arabic).'),
          language: { type: 'string', enum: ['ar', 'en', 'fr', 'other'], description: 'Optional language hint.' }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'apply_discipline_action',
      description: 'Award/deduct points, toggle leisure lockout and inject a mandatory recovery task.',
      parameters: {
        type: 'object',
        properties: {
          deltaPoints: num('Positive reward or negative penalty.'),
          reason: str('Short reason for the ledger.'),
          lockLeisure: bool('Force leisure lockout on.'),
          addRecoveryTask: str('Optional title of a mandatory recovery block; empty for none.')
        },
        required: ['deltaPoints', 'reason']
      }
    }
  }
];

function findExercise(exerciseData = {}, category = '') {
  if (exerciseData.id) return getRecord('workouts', exerciseData.id);
  const name = String(exerciseData.name || '').toLowerCase().trim();
  return getState().workouts.find((w) =>
    w.name.toLowerCase() === name && (!category || w.category === category)
  ) || null;
}

function summary(label, record) {
  return { label, id: record?.id || null, title: record?.title || record?.name || null };
}

/* ------------------------------ mutators --------------------------------- */

async function inspectDomainData(domain = 'all') {
  const state = getState();
  const today = todayStr();
  const blocksFor = (d) => state.blocks
    .filter((b) => d === 'all' || b.domain === d)
    .map(({ id, title, date, domain: dom, energyWindow, durationMinutes, status, disciplineWeight, isRecoveryTask }) =>
      ({ id, title, date, domain: dom, energyWindow, durationMinutes, status, disciplineWeight, isRecoveryTask }));

  if (domain === 'all') {
    return {
      domain: 'all',
      discipline: { ...state.discipline, ledger: state.discipline.ledger.slice(0, 12) },
      roadmaps: state.roadmaps.map((r) => ({ id: r.id, title: r.title, domain: r.domain, deadline: r.deadline, progress: r.progress, milestones: r.milestones })),
      blocks: blocksFor('all'),
      workouts: state.workouts,
      books: state.books
    };
  }
  if (domain === 'training') return { domain, workouts: state.workouts, blocks: blocksFor(domain) };
  if (domain === 'reading') return { domain, books: state.books, blocks: blocksFor(domain) };
  if (domain === 'leisure') return { domain, blocks: blocksFor(domain), discipline: state.discipline };
  if (DOMAINS.includes(domain)) {
    return {
      domain,
      roadmaps: state.roadmaps.filter((r) => r.domain === domain),
      blocks: blocksFor(domain),
      todayCount: blocksFor(domain).filter((b) => b.date === today).length
    };
  }
  throw new Error(`Unknown domain: ${domain}`);
}

const ACTION_VERB = /^(draft|write|build|review|test|refine|ship|log|read|check|list|note|run|fix|prepare|create|define|implement|validate|package|scope|compare|record|update|configure|design|extract|map|clean|measure|deploy|install|outline|sketch|prototype)\b/i;

function shortTitle(raw, fallback = 'Untitled milestone') {
  let text = String(raw || '').trim()
    .replace(/^day\s*\d+\s*[-–—:]\s*/i, '')
    .replace(/^\d+[.)]\s*/, '');
  text = text.split(/[;•\n]/)[0].replace(/[,:]\s+.+$/, '').replace(/\s+/g, ' ').trim();
  return text.split(' ').slice(0, 8).join(' ').slice(0, 70) || fallback;
}

function toAction(text) {
  const clean = shortTitle(text, 'Define next step');
  const capitalized = clean.charAt(0).toUpperCase() + clean.slice(1);
  return ACTION_VERB.test(capitalized)
    ? capitalized
    : `Work on ${capitalized.charAt(0).toLowerCase()}${capitalized.slice(1)}`;
}

function splitActions(text, count) {
  const parts = String(text || '')
    .split(/[;\n•]/)
    .map((part) => part.replace(/^\d+[.)]\s*/i, '').replace(/^day\s*\d+\s*[-–—:]\s*/i, '').trim())
    .filter((part) => part.length > 3);
  const actions = [];
  for (const part of parts) {
    actions.push(toAction(part));
    if (actions.length >= count) break;
  }
  return actions;
}

function generatedBlocks(milestones, roadmapId, domain) {
  const today = todayStr();
  const energy = getConfig().currentEnergyLevel || 'steady';
  const used = getState().blocks
    .filter((block) => block.date === today && block.status === 'pending')
    .reduce((sum, block) => sum + (Number(block.durationMinutes) || 30), 0);
  let remaining = Math.max(0, 420 - used);
  let order = getState().blocks.filter((block) => block.date === today).length + 1;
  const blocks = [];
  const verbs = ['Draft', 'Build', 'Review', 'Test', 'Refine', 'Ship'];

  for (const milestone of milestones.filter((item) => !item.completed).slice(0, 5)) {
    const count = Math.max(1, Math.min(6, Number(milestone.estimatedBlocks) || 2));
    const actions = splitActions(milestone.details, count);
    while (actions.length < count) {
      actions.push(toAction(`${verbs[actions.length % verbs.length]} ${milestone.title}`));
    }
    for (const action of actions.slice(0, count)) {
      const date = remaining >= 25 ? today : addDays(today, 1);
      if (date === today) remaining -= 25;
      const draft = {
        id: uid('blk'), date, title: action, domain, energyWindow: energy,
        durationMinutes: 25, status: 'pending', roadmapId,
        disciplineWeight: 10, isRecoveryTask: false, recurrence: 'once',
        autoMiss: true, missLevel: 0, lastEscalatedAt: null, completedAt: null,
        order: date === today ? order++ : 90 + blocks.length
      };
      draft.dueAt = predictDueAt(draft);
      blocks.push(draft);
    }
  }
  return blocks;
}

/** Build concrete daily blocks for ONE milestone (manual UI "generate tasks" action). */
export function buildMilestoneBlocks(roadmap, milestone) {
  const count = Math.max(1, Math.min(6, Number(milestone.estimatedBlocks) || 2));
  const actions = splitActions(milestone.details, count);
  const verbs = ['Draft', 'Build', 'Review', 'Test', 'Refine', 'Ship'];
  while (actions.length < count) {
    actions.push(toAction(`${verbs[actions.length % verbs.length]} ${milestone.title}`));
  }
  const today = todayStr();
  const energy = getConfig().currentEnergyLevel || 'steady';
  const used = getState().blocks
    .filter((block) => block.date === today && block.status === 'pending')
    .reduce((sum, block) => sum + (Number(block.durationMinutes) || 30), 0);
  let remaining = Math.max(0, 420 - used);
  let order = getState().blocks.filter((block) => block.date === today).length + 1;
  return actions.slice(0, count).map((action) => {
    const date = remaining >= 25 ? today : addDays(today, 1);
    if (date === today) remaining -= 25;
    const draft = {
      id: uid('blk'), date, title: action, domain: roadmap.domain, energyWindow: energy,
      durationMinutes: 25, status: 'pending', roadmapId: roadmap.id,
      disciplineWeight: 10, isRecoveryTask: false, recurrence: 'once',
      autoMiss: true, missLevel: 0, lastEscalatedAt: null, completedAt: null,
      order: date === today ? order++ : 90
    };
    draft.dueAt = predictDueAt(draft);
    return draft;
  });
}

async function createOrUpdateRoadmap(args = {}) {
  const id = args.id || uid('rm');
  const existing = getRecord('roadmaps', id);
  const milestones = (Array.isArray(args.milestones) ? args.milestones : []).map((m, index) => {
    const rawTitle = String(m.title || '').trim();
    const isProse = rawTitle.length > 60 || /[;•\n]/i.test(rawTitle) || /^day\s*\d+/i.test(rawTitle);
    return {
      id: m.id || uid('ms'),
      title: isProse ? shortTitle(rawTitle, `Milestone ${index + 1}`) : (rawTitle || `Milestone ${index + 1}`).slice(0, 70),
      details: String(m.details || '').trim() || (isProse ? rawTitle : ''),
      dueDate: m.dueDate || null,
      completed: Boolean(m.completed),
      estimatedBlocks: Number(m.estimatedBlocks) || 2
    };
  });
  const record = {
    id,
    domain: ['academics', 'career', 'growth', 'community'].includes(args.domain) ? args.domain : 'academics',
    title: args.title || 'Untitled roadmap',
    deadline: args.deadline || null,
    status: existing?.status || 'active',
    createdBy: existing?.createdBy || 'ai',
    milestones,
    progress: milestones.length
      ? Math.round((milestones.filter((m) => m.completed).length / milestones.length) * 100)
      : (existing?.progress || 0)
  };

  const spawned = args.generateBlocks ? generatedBlocks(milestones, id, record.domain) : [];
  await batch(async () => {
    await upsert('roadmaps', record);
    if (spawned.length) await upsertMany('blocks', spawned);
  });
  return { ...summary(existing ? 'Roadmap updated' : 'Roadmap created', record), milestones: milestones.length, blocksGenerated: spawned.length };
}

async function manageTodayBlocks(args = {}) {
  const action = args.action;
  const payloads = Array.isArray(args.blocks) ? args.blocks : [];
  const today = todayStr();

  if (action === 'reroute') {
    const result = await rerouteDay({ energy: args.energy });
    return { label: 'Day rerouted', ...result };
  }
  if (action === 'add') {
    const created = [];
    await batch(async () => {
      let order = getState().blocks.filter((b) => b.date === today).length + 1;
      for (const payload of payloads) {
        const block = {
          id: payload.id || uid('blk'),
          date: payload.date || today,
          title: payload.title || 'Untitled block',
          domain: [...DOMAINS, 'leisure'].includes(payload.domain) ? payload.domain : 'academics',
          energyWindow: ENERGY.includes(payload.energyWindow) ? payload.energyWindow : 'steady',
          durationMinutes: Number(payload.durationMinutes) || 30,
          status: (payload.domain === 'leisure' && getState().discipline.leisureLocked)
            ? 'locked'
            : (payload.status || 'pending'),
          roadmapId: payload.roadmapId || null,
          disciplineWeight: Number(payload.disciplineWeight) ?? 10,
          isRecoveryTask: Boolean(payload.isRecoveryTask),
          recurrence: ['once', 'daily', 'weekly'].includes(payload.recurrence) ? payload.recurrence : 'once',
          autoMiss: payload.autoMiss !== false,
          missLevel: 0,
          lastEscalatedAt: null,
          completedAt: null,
          order: order++
        };
        block.dueAt = payload.dueAt || predictDueAt(block);
        created.push(block);
      }
      if (created.length) await upsertMany('blocks', created);
    });
    return { label: 'Blocks added', count: created.length, ids: created.map((b) => b.id) };
  }
  if (action === 'update') {
    const updated = [];
    const resurrectSources = [];
    await batch(async () => {
      for (const payload of payloads) {
        const target = (payload.id && getRecord('blocks', payload.id)) ||
          getState().blocks.find((b) => b.title.toLowerCase() === String(payload.title || '').toLowerCase());
        if (target) {
          const merged = { ...target, ...payload, id: target.id };
          const recurrence = merged.recurrence || 'once';
          if (merged.status === 'missed' && recurrence === 'once' && !payload.status && merged.dueAt &&
              new Date(merged.dueAt).getTime() > Date.now()) {
            merged.status = 'pending';
            merged.missLevel = 0;
            merged.lastEscalatedAt = null;
            merged.missRefunded = true;
            resurrectSources.push(target);
          }
          updated.push(merged);
        }
      }
      if (updated.length) await upsertMany('blocks', updated);
    });
    for (const source of resurrectSources) await refundMissPenalty(source);
    return { label: 'Blocks updated', count: updated.length, ids: updated.map((b) => b.id) };
  }
  if (action === 'delete') {
    const ids = [];
    const refundedIds = [];
    for (const payload of payloads) {
      const target = (payload.id && getRecord('blocks', payload.id)) ||
        getState().blocks.find((b) => b.title.toLowerCase() === String(payload.title || '').toLowerCase());
      if (target) {
        ids.push(target.id);
        const result = await deleteBlockWithRefund(target.id);
        if (result.refunded) refundedIds.push(target.id);
      }
    }
    return { label: 'Blocks deleted', count: ids.length, ids, refunded: refundedIds.length, refundedIds };
  }
  throw new Error(`Unknown block action: ${action}`);
}

async function manageWorkout(args = {}) {
  const action = args.action;
  const data = args.exerciseData || {};
  const category = args.category || data.category || 'custom';

  if (action === 'add_exercise') {
    const record = {
      id: data.id || uid('wo'), category,
      additionalCategories: (Array.isArray(data.additionalCategories) ? data.additionalCategories : []).slice(0, 2),
      name: data.name || 'New exercise',
      targetSets: Number(data.targetSets) || 3,
      targetReps: data.targetReps || '8-10',
      currentWeightKg: Number(data.currentWeightKg) || 0,
      isBodyweight: Boolean(data.isBodyweight),
      notes: data.notes || '', lastPerformed: null, history: []
    };
    await upsert('workouts', record);
    [category, ...record.additionalCategories].forEach(addWorkoutCategory);
    return { ...summary('Exercise created', record), category, additionalCategories: record.additionalCategories };
  }
  const target = findExercise(data, args.category);
  if (!target) throw new Error('Exercise not found. Add it first with add_exercise.');

  if (action === 'update_exercise') {
    const record = {
      ...target, ...data, id: target.id, category: args.category || data.category || target.category,
      additionalCategories: data.additionalCategories !== undefined
        ? data.additionalCategories.slice(0, 2)
        : (target.additionalCategories || [])
    };
    await upsert('workouts', record);
    [record.category, ...record.additionalCategories].filter(Boolean).forEach(addWorkoutCategory);
    return { ...summary('Exercise updated', record), category: record.category, additionalCategories: record.additionalCategories };
  }
  if (action === 'delete_exercise') {
    await removeRecord('workouts', target.id);
    return { label: 'Exercise deleted', id: target.id };
  }
  if (action === 'log_set') {
    const sets = Number(data.sets) || 1;
    const reps = Number(data.reps) || 0;
    const bodyweight = Boolean(data.isBodyweight || target.isBodyweight);
    const weight = bodyweight ? null : (Number(data.weightKg ?? data.currentWeightKg ?? target.currentWeightKg) || 0);
    const record = {
      ...target,
      isBodyweight: bodyweight,
      currentWeightKg: bodyweight ? target.currentWeightKg : (weight || target.currentWeightKg),
      lastPerformed: todayStr(),
      history: [...(target.history || []), { date: todayStr(), sets, reps, weightKg: weight, bodyweight }]
    };
    await upsert('workouts', record);
    const trainingComplete = await awardTrainingCompletion(target, sets);
    return { ...summary('Set logged', record), sets, reps, weightKg: weight, bodyweight, trainingComplete, momentumPoints: trainingComplete ? 1 : 0 };
  }
  throw new Error(`Unknown workout action: ${action}`);
}

/* ------------------------------ dispatcher -------------------------------- */

export async function executeTool(name, args = {}, ctx = {}) {
  try {
    if (WRITE_TOOLS.has(name) && !ctx.snapshotTaken) {
      ctx.snapshotTaken = true;
      if (typeof ctx.onBeforeWrite === 'function') ctx.onBeforeWrite();
    }
    let data;
    switch (name) {
      case 'inspect_domain_data': data = await inspectDomainData(args.domain); break;
      case 'create_or_update_roadmap': data = await createOrUpdateRoadmap(args); break;
      case 'manage_today_blocks': data = await manageTodayBlocks(args); break;
      case 'manage_workout': data = await manageWorkout(args); break;
      case 'add_book': data = await addBook(args); break;
      case 'apply_discipline_action': data = await applyDisciplineAction(args); break;
      default: throw new Error(`Unknown tool: ${name}`);
    }
    return { ok: true, data };
  } catch (error) {
    console.error('[LifeOS] tool error', name, error);
    return { ok: false, error: error.message || String(error) };
  }
}
