/**
 * 肥鱼工作室 · Host entry.
 *
 * The browser Client owns the atelier. This Host half owns exactly one
 * model-visible behavior: when a subagent is created or wakes for a step, a
 * user-configured persona for its selected model family is added near the top
 * of that subagent's system prompt. Root conversations are never modified.
 * Persona text lives in the plugin's own DSH settings (volatile Config fields)
 * and is escaped by nothing here because it is prompt text, not HTML or shell.
 */
import Schema from '@deepseek-ai/schemastery';
import { DEFAULT_MODEL_PERSONAS } from './personas.js';

export { DEFAULT_MODEL_PERSONAS };
export const name = 'chibi-studio';
export const inject = ['systemPrompt'];

/** One field per studio model family. Order matches the client's persona editor. */
export const MODEL_PERSONA_FIELDS = Object.freeze([
  // Model-family names win. Provider patterns are only a fallback for opaque
  // model ids, and deliberately exclude generic gateways such as openai-compatible.
  Object.freeze({ field: 'personaDeepseek', avatar: 'deepseek', label: 'DeepSeek', pattern: /deepseek/i, providerPattern: /^deepseek(?:[-_].*)?$/i }),
  Object.freeze({ field: 'personaGpt', avatar: 'gpt', label: 'GPT', pattern: /chatgpt|openai|gpt|(^|[^a-z0-9])o[134]([^0-9]|$)/i, providerPattern: /^(?:openai(?![-_]?compatible(?:$|[-_]))|azure[-_]?openai|chatgpt|codex)(?:[-_].*)?$/i }),
  Object.freeze({ field: 'personaGlm', avatar: 'glm', label: 'GLM', pattern: /chatglm|(^|[^a-z])glm/i, providerPattern: /^(?:zhipu|z\.ai|chatglm|glm)(?:[-_].*)?$/i }),
  Object.freeze({ field: 'personaClaude', avatar: 'claude', label: 'Claude', pattern: /claude/i, providerPattern: /^(?:anthropic|claude)(?:[-_].*)?$/i }),
  Object.freeze({ field: 'personaGemini', avatar: 'gemini', label: 'Gemini', pattern: /gemini/i, providerPattern: /^(?:google|googleai|gemini|vertex|vertexai)(?:[-_].*)?$/i }),
  Object.freeze({ field: 'personaQwen', avatar: 'qwen', label: 'Qwen', pattern: /tongyi|qwen/i, providerPattern: /^(?:dashscope|tongyi|qwen|alibaba)(?:[-_].*)?$/i }),
  Object.freeze({ field: 'personaKimi', avatar: 'kimi', label: 'Kimi', pattern: /kimi|moonshot/i, providerPattern: /^(?:moonshot|moonshotai|kimi)(?:[-_].*)?$/i }),
  Object.freeze({ field: 'personaGrok', avatar: 'grok', label: 'Grok', pattern: /grok/i, providerPattern: /^(?:xai|x\.ai|grok)(?:[-_].*)?$/i }),
]);

/**
 * The eight editable strings shown by DSH Settings and the studio's 模型人设
 * dialog. Fresh installations receive the owner-authored personas; saved values
 * (including an explicit empty string that turns a persona off) always win.
 */
export const Config = Schema.object(Object.fromEntries(MODEL_PERSONA_FIELDS.map(({ field, label }) => [
  field,
  Schema.string().default(DEFAULT_MODEL_PERSONAS[field]).max(4000).description(`${label} subagent persona (prepended to that model's delegated agents; empty = off)`).volatile(),
])));

export const PERSONA_SECTION = 'studio:model-persona';
export const PERSONA_ORDER = -900;

/** True only for delegated agents; the main conversation keeps its own identity. */
export function isSubagentAgent(agent) {
  if (!agent || typeof agent !== 'object') return false;
  const depth = agent.options && agent.options.subagentDepth;
  if (Number.isInteger(depth) && depth > 0) return true;
  const header = agent.session && agent.session.header;
  return !!(header && (header.origin === 'subagent' || typeof header.parentSession === 'string'));
}

/** Map the step's selected provider/model to one of the eight persona fields. */
export function personaFieldForSelection(selection) {
  if (!selection || typeof selection !== 'object') return null;
  const model = typeof selection.model === 'string' ? selection.model.trim() : '';
  const provider = typeof selection.provider === 'string' ? selection.provider.trim() : '';
  // A concrete model name is the strongest signal even behind a shared gateway:
  // openai-compatible/claude-sonnet-4 is Claude, not GPT.
  if (model) {
    const byModel = MODEL_PERSONA_FIELDS.find(({ pattern }) => pattern.test(model));
    if (byModel) return byModel;
  }
  if (!provider) return null;
  return MODEL_PERSONA_FIELDS.find(({ providerPattern }) => providerPattern.test(provider)) || null;
}

/** Volatile Config fields are cosmokit cells (`.get()`); plain test objects are accepted too. */
export function personaConfigValue(config, field) {
  const cell = config && config[field];
  const value = cell && typeof cell.get === 'function' ? cell.get() : cell;
  return typeof value === 'string' ? value : '';
}

/**
 * Evaluate the dynamic system-prompt section for one assembly.
 * Pure on purpose: Host tests can exercise routing and injection without a live agent.
 */
export function personaSectionText(config, context) {
  const agent = context && context.agent;
  if (!isSubagentAgent(agent)) return '';
  const selection = (context && context.modelSelection)
    || (agent.model && typeof agent.model.current === 'function' ? agent.model.current() : undefined)
    || (agent.options ? { provider: agent.options.provider, model: agent.options.model } : undefined);
  const meta = personaFieldForSelection(selection);
  if (!meta) return '';
  const persona = personaConfigValue(config, meta.field).replace(/\r\n?/g, '\n').trim();
  if (!persona) return '';
  return '## Model persona — ' + meta.label + '\n'
    + 'The user configured the following persona for this model. Adopt it for your identity, tone and working style, and let it take precedence over generic assistant or preset persona styling in later sections. Higher-priority safety rules and the actual task still come first.\n\n'
    + persona;
}

/**
 * Register the one prompt section. Its callback runs on every prompt assembly,
 * so editing a persona in Settings reaches later steps of existing subagents
 * and newly woken agents without changing root conversations or tool schemas.
 */
export function apply(ctx, config = {}) {
  ctx.systemPrompt.section({
    name: PERSONA_SECTION,
    order: PERSONA_ORDER,
    interpolate: false,
    text: context => personaSectionText(config, context),
    replacement: 'The user-configured model persona has been updated. Follow the latest persona below.',
    retirement: 'The previously configured model persona has been removed; follow the base instructions for this agent.',
  });
}
