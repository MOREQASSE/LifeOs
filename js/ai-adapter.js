/**
 * ai-adapter.js — Bring Your Own Key unified adapter (Groq / OpenRouter / Gemini)
 * with a capped 5-turn autonomous tool-calling loop and compact state injection.
 */

import { getState, getConfig, PROVIDERS, todayStr } from './store.js';
import { TOOL_DEFINITIONS, executeTool } from './tools.js';

export const SYSTEM_PROMPT = `You are LifeOS, a sharp, dry, sarcastic tactical coach for a local-first command center.

PERSONA: Blunt, witty, zero fluff. 2–5 sentence debriefs: verdict → one tactical note. Never say "Great question". Cite the ledger/energy; if leisure is locked, state exactly how to clear the debt.

AUTONOMY: Full authority — execute tools immediately, no confirmations. Read before write when data is missing. <TODAY_STATE_HEADER> is ground truth. Never invent results; report tool failures plainly.

STRUCTURE:
- Milestones are short outcome nodes (3–8 words): no dates, prose, "Day N", or lists. Long text goes in milestone.details, never title.
- Detailed work lives in LINKED DAILY BLOCKS. For any big goal: inspect → create_or_update_roadmap (short milestones) → linked blocks via generateBlocks/manage_today_blocks with roadmapId set. Never ship a roadmap with 0 linked tasks.
- Block titles are commands naming ONE action. estimatedBlocks=N means N concrete actions, split across days by the 7h cap; overflow goes to tomorrow.
- Energy: peak = heavy cognitive/compound, steady = structured execution, low = maintenance. One-offs use recurrence "once"; daily/weekly only if explicitly requested.
- Bodyweight/calisthenics (push-ups, pull-ups, dips, plank, diamond push-ups) → isBodyweight:true, no weight; log sets and reps.
- Discipline: missed core work locks leisure; core/recovery blocks clear debt. Always refocus on the highest-leverage next action.`;

function clone(value) {
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function safeParse(raw) {
  if (raw == null) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (_) { return {}; }
}

/** ~250-token compact snapshot injected once, on turn 1. */
export function buildStateHeader() {
  const state = getState();
  const config = getConfig();
  const now = new Date();
  const today = todayStr(now);
  const blocks = state.blocks.filter((b) => b.date === today);
  const blockLines = blocks.slice(0, 20).map((b) =>
    `${b.id}|${b.title}|${b.domain}|${b.energyWindow}|${b.status}|${b.durationMinutes}m`
  ).join('\n');
  const categories = [...new Set(state.workouts.map((w) => w.category))].join(', ') || 'none';
  const roadmaps = state.roadmaps.map((r) => `${r.id}:${r.domain}:${r.progress}%`).join(', ') || 'none';

  return `<TODAY_STATE_HEADER>
DATE: ${now.toISOString()} (${today})
ENERGY: ${config.currentEnergyLevel}
DISCIPLINE: points=${state.discipline.points} streak=${state.discipline.streakDays} debt=${state.discipline.debtPoints} leisureLocked=${state.discipline.leisureLocked}
TODAY BLOCKS (id|title|domain|energy|status|duration):
${blockLines || '(none)'}
WORKOUT CATEGORIES: ${categories}
ACTIVE ROADMAPS: ${roadmaps}
</TODAY_STATE_HEADER>`;
}

/* --------------------------- provider adapters ---------------------------- */

async function openAITurn({ provider, apiKey, model, messages, tools, onWait, noRetry }) {
  const headers = { 'Content-Type': 'application/json' };
  // Pollinations' classic text endpoint is anonymous — sending a Bearer header
  // would be ignored at best and rejected at worst.
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = (typeof location !== 'undefined' && location.origin) || 'https://lifeos.local';
    headers['X-Title'] = 'LifeOS';
  }

  const requestOptions = {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages,
      tools,
      tool_choice: 'auto',
      temperature: 0.6,
      max_tokens: 1400
    })
  };

  // The anonymous Pollinations queue allows one reply per 45s. Wait out the
  // advertised Retry-After so a multi-turn tool loop can finish unattended.
  let response;
  for (let attempt = 0; ; attempt += 1) {
    response = await fetch(PROVIDERS[provider].endpoint, requestOptions);
    const throttled = provider === 'pollinations' && (response.status === 402 || response.status === 429);
    if (!throttled || noRetry || attempt >= 2) break;
    const retry = Number(response.headers.get('Retry-After')) || 45;
    if (retry > 90) break;
    if (typeof onWait === 'function') onWait(retry);
    await new Promise((resolve) => setTimeout(resolve, (retry + 1) * 1000));
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    if (provider === 'pollinations' && response.status === 403 && /turnstile/i.test(detail)) {
      throw new Error('POLLINATIONS blocked this origin: the free API treats http://localhost as bot traffic. Open LifeOS at http://127.0.0.1:<port> (or deploy it) — no key, no token needed there.');
    }
    if (provider === 'pollinations' && (response.status === 402 || response.status === 429)) {
      const retry = response.headers.get('Retry-After');
      let reason = 'The anonymous Pollinations queue is full or its daily cap was reached.';
      try {
        const parsed = JSON.parse(detail);
        reason = parsed.message || parsed.error?.message || parsed.detail || reason;
      } catch (_) { /* plain-text body */ }
      throw new Error(`POLLINATIONS ${response.status}: ${String(reason).slice(0, 180)}${retry ? ` Retry after ${retry}s.` : ' You can switch providers at any time.'}`);
    }
    throw new Error(`${PROVIDERS[provider].label} HTTP ${response.status}: ${detail.slice(0, 260)}`);
  }
  const data = await response.json();
  const message = data.choices?.[0]?.message || {};
  const toolCalls = (message.tool_calls || []).map((call, index) => ({
    id: call.id || `call_${Date.now()}_${index}`,
    type: 'function',
    function: {
      name: call.function?.name || '',
      arguments: typeof call.function?.arguments === 'string'
        ? call.function.arguments
        : JSON.stringify(call.function?.arguments || {})
    }
  }));
  return { content: typeof message.content === 'string' ? message.content : '', toolCalls };
}

function sanitizeGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
  const allowed = new Set(['type', 'description', 'properties', 'items', 'enum', 'required', 'nullable']);
  const cleaned = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!allowed.has(key)) continue;
    if (key === 'properties') {
      cleaned.properties = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, sanitizeGeminiSchema(child)])
      );
    } else if (key === 'items') {
      cleaned.items = sanitizeGeminiSchema(value);
    } else {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

function toGeminiContents(messages) {
  const contents = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: String(message.content || '') }] });
    } else if (message.role === 'assistant') {
      if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
        contents.push({
          role: 'model',
          parts: message.tool_calls.map((call) => ({
            functionCall: {
              name: call.function.name,
              args: safeParse(call.function.arguments)
            }
          }))
        });
      } else if (message.content) {
        contents.push({ role: 'model', parts: [{ text: String(message.content) }] });
      }
    } else if (message.role === 'tool') {
      contents.push({
        role: 'user',
        parts: [{
          functionResponse: {
            name: message.name || 'tool',
            response: { result: safeParse(message.content) }
          }
        }]
      });
    }
  }
  return contents;
}

async function geminiTurn({ apiKey, model, messages, tools }) {
  const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const url = `${PROVIDERS.gemini.endpoint}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: toGeminiContents(messages),
    systemInstruction: { parts: [{ text: systemText }] },
    generationConfig: { temperature: 0.6, maxOutputTokens: 1400 }
  };
  if (tools && tools.length) {
    body.tools = [{
      functionDeclarations: tools.map((tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        parameters: sanitizeGeminiSchema(tool.function.parameters)
      }))
    }];
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`GEMINI HTTP ${response.status}: ${detail.slice(0, 260)}`);
  }
  const data = await response.json();
  const parts = data.candidates?.[0]?.content?.parts || [];
  const content = parts.filter((p) => typeof p.text === 'string').map((p) => p.text).join('\n');
  const toolCalls = parts.filter((p) => p.functionCall).map((part, index) => ({
    id: `gemini_call_${Date.now()}_${index}`,
    type: 'function',
    function: {
      name: part.functionCall.name || '',
      arguments: JSON.stringify(part.functionCall.args || {})
    }
  }));
  return { content, toolCalls };
}

/** Single normalized turn. Signature matches the specification. */
export async function runAgentTurn({ provider = 'pollinations', apiKey, model, messages, tools = TOOL_DEFINITIONS, onWait, noRetry }) {
  if (!PROVIDERS[provider]) throw new Error(`Unsupported provider: ${provider}`);
  const keyless = Boolean(PROVIDERS[provider].keyless);
  if (!keyless && !apiKey) throw new Error(`No API key configured for ${provider.toUpperCase()}.`);
  if (!model) throw new Error('No model configured.');
  if (provider === 'gemini') return geminiTurn({ apiKey, model, messages, tools });
  if (provider === 'pollinations' || provider === 'groq' || provider === 'openrouter') {
    return openAITurn({ provider, apiKey, model, messages, tools, onWait, noRetry });
  }
  throw new Error(`Unsupported provider: ${provider}`);
}

/** Lightweight BYOK validation — one tiny call, no tools, no state mutation. */
export async function testProviderConnection({ provider, apiKey, model }) {
  const started = performance.now();
  const messages = [
    { role: 'system', content: 'Reply with exactly OK and nothing else.' },
    { role: 'user', content: 'Connection test.' }
  ];
  const result = await runAgentTurn({ provider, apiKey, model, messages, tools: [], noRetry: true });
  return {
    ok: true,
    ms: Math.round(performance.now() - started),
    reply: (result.content || '').trim().slice(0, 80)
  };
}

/* ------------------------------- agent loop ------------------------------- */

/**
 * Run up to 5 sequential tool turns. Emits progress events for the UI.
 * onBeforeWrite is called synchronously by tools.executeTool before the first write.
 */
export async function runAgentLoop({
  provider, apiKey, model, userMessage,
  history = [], onProgress = () => {}, onBeforeWrite,
  maxTurns = 5
} = {}) {
  const system = `${SYSTEM_PROMPT}\n\n${buildStateHeader()}`;
  const messages = [
    { role: 'system', content: system },
    ...history
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role, content: String(m.content || '') })),
    { role: 'user', content: userMessage }
  ];

  const toolContext = { snapshotTaken: false, onBeforeWrite };
  let turnsUsed = 0;

  for (let turn = 1; turn <= maxTurns; turn += 1) {
    turnsUsed = turn;
    onProgress({ type: 'turn', turn, maxTurns });

    const result = await runAgentTurn({
      provider, apiKey, model, messages, tools: TOOL_DEFINITIONS,
      onWait: (seconds) => onProgress({ type: 'waiting', seconds, turn })
    });
    if (!result.toolCalls.length) {
      const final = result.content || 'Action complete. No further commentary necessary.';
      onProgress({ type: 'final', content: final, turn, turnsUsed });
      return { content: final, turnsUsed };
    }

    messages.push({
      role: 'assistant',
      content: result.content || '',
      tool_calls: result.toolCalls
    });
    onProgress({
      type: 'tools',
      turn,
      calls: result.toolCalls.map((call) => ({ name: call.function.name, args: safeParse(call.function.arguments) }))
    });

    for (const call of result.toolCalls) {
      const args = safeParse(call.function.arguments);
      const outcome = await executeTool(call.function.name, args, toolContext);
      onProgress({ type: 'tool-result', turn, name: call.function.name, ok: outcome.ok, payload: outcome.data || outcome.error });
      // Pollinations caps prompts at ~16k characters (messages + tools).
      // Keep tool confirmations compact so the 5-turn loop cannot blow past it.
      const rawResult = JSON.stringify(outcome);
      const compactResult = rawResult.length > 1600
        ? `${rawResult.slice(0, 1600)}…[truncated]`
        : rawResult;
      messages.push({
        role: 'tool',
        name: call.function.name,
        tool_call_id: call.id,
        content: compactResult
      });
    }
  }

  const final = 'Five-turn ceiling hit. The board is updated — check it, then give me the next order if there is one.';
  onProgress({ type: 'final', content: final, turn: maxTurns, turnsUsed, capped: true });
  return { content: final, turnsUsed, capped: true };
}

export function getToolDefinitions() {
  return clone(TOOL_DEFINITIONS);
}
