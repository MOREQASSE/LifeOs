/**
 * tools.js — JSON Schema tool registry and autonomous client-side mutators.
 * Every write tool is snapshot-guarded by app.js before execution (Undo stack).
 */

import {
  getState, getRecord, upsert, upsertMany, removeRecord,
  batch, uid, todayStr, addWorkoutCategory
} from './store.js';
import { rerouteDay, applyDisciplineAction } from './discipline.js';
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
          generateBlocks: bool('If true, create today blocks for incomplete milestones.'),
          milestones: {
            type: 'array',
            description: 'Ordered milestone steps.',
            items: {
              type: 'object',
              properties: {
                id: str('Existing milestone id.'),
                title: str('Milestone title.'),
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
              category: str('Category override.'),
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

const energyForDomain = (domain) => {
  if (domain === 'academics' || domain === 'career' || domain === 'training') return 'peak';
  if (domain === 'reading') return 'steady';
  return 'steady';
};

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

async function createOrUpdateRoadmap(args = {}) {
  const id = args.id || uid('rm');
  const existing = getRecord('roadmaps', id);
  const milestones = (Array.isArray(args.milestones) ? args.milestones : []).map((m, index) => ({
    id: m.id || uid('ms'),
    title: m.title || `Milestone ${index + 1}`,
    dueDate: m.dueDate || null,
    completed: Boolean(m.completed),
    estimatedBlocks: Number(m.estimatedBlocks) || 2
  }));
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

  const spawned = [];
  await batch(async () => {
    await upsert('roadmaps', record);
    if (args.generateBlocks) {
      let order = getState().blocks.filter((b) => b.date === todayStr()).length + 1;
      for (const milestone of milestones.filter((m) => !m.completed).slice(0, 5)) {
        const block = {
          id: uid('blk'), date: todayStr(), title: milestone.title, domain: record.domain,
          energyWindow: energyForDomain(record.domain), durationMinutes: Math.max(20, (milestone.estimatedBlocks || 2) * 25),
          status: 'pending', roadmapId: id, disciplineWeight: 10, isRecoveryTask: false, order: order++
        };
        spawned.push(block);
      }
      if (spawned.length) await upsertMany('blocks', spawned);
    }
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
          status: payload.status || 'pending',
          roadmapId: payload.roadmapId || null,
          disciplineWeight: Number(payload.disciplineWeight) ?? 10,
          isRecoveryTask: Boolean(payload.isRecoveryTask),
          recurrence: ['once', 'daily', 'weekly'].includes(payload.recurrence) ? payload.recurrence : 'once',
          order: order++
        };
        created.push(block);
      }
      if (created.length) await upsertMany('blocks', created);
    });
    return { label: 'Blocks added', count: created.length, ids: created.map((b) => b.id) };
  }
  if (action === 'update') {
    const updated = [];
    await batch(async () => {
      for (const payload of payloads) {
        const target = (payload.id && getRecord('blocks', payload.id)) ||
          getState().blocks.find((b) => b.title.toLowerCase() === String(payload.title || '').toLowerCase());
        if (target) { updated.push({ ...target, ...payload, id: target.id }); }
      }
      if (updated.length) await upsertMany('blocks', updated);
    });
    return { label: 'Blocks updated', count: updated.length, ids: updated.map((b) => b.id) };
  }
  if (action === 'delete') {
    const ids = [];
    await batch(async () => {
      for (const payload of payloads) {
        const target = (payload.id && getRecord('blocks', payload.id)) ||
          getState().blocks.find((b) => b.title.toLowerCase() === String(payload.title || '').toLowerCase());
        if (target) { ids.push(target.id); await removeRecord('blocks', target.id); }
      }
    });
    return { label: 'Blocks deleted', count: ids.length, ids };
  }
  throw new Error(`Unknown block action: ${action}`);
}

async function manageWorkout(args = {}) {
  const action = args.action;
  const data = args.exerciseData || {};
  const category = args.category || data.category || 'custom';

  if (action === 'add_exercise') {
    const record = {
      id: data.id || uid('wo'), category, name: data.name || 'New exercise',
      targetSets: Number(data.targetSets) || 3,
      targetReps: data.targetReps || '8-10',
      currentWeightKg: Number(data.currentWeightKg) || 0,
      notes: data.notes || '', lastPerformed: null, history: []
    };
    await upsert('workouts', record);
    addWorkoutCategory(category);
    return { ...summary('Exercise created', record), category };
  }
  const target = findExercise(data, args.category);
  if (!target) throw new Error('Exercise not found. Add it first with add_exercise.');

  if (action === 'update_exercise') {
    const record = { ...target, ...data, id: target.id, category: args.category || data.category || target.category };
    await upsert('workouts', record);
    return { ...summary('Exercise updated', record), category: record.category };
  }
  if (action === 'delete_exercise') {
    await removeRecord('workouts', target.id);
    return { label: 'Exercise deleted', id: target.id };
  }
  if (action === 'log_set') {
    const sets = Number(data.sets) || 1;
    const reps = Number(data.reps) || 0;
    const weight = Number(data.weightKg ?? data.currentWeightKg ?? target.currentWeightKg) || 0;
    const record = {
      ...target,
      currentWeightKg: weight || target.currentWeightKg,
      lastPerformed: todayStr(),
      history: [...(target.history || []), { date: todayStr(), sets, reps, weightKg: weight }]
    };
    await upsert('workouts', record);
    return { ...summary('Set logged', record), sets, reps, weightKg: weight };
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
