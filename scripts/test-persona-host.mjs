// Host-only contract for v20 model personas. Run with node: `node scripts/test-persona-host.mjs`.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { apply, Config, DEFAULT_MODEL_PERSONAS, MODEL_PERSONA_FIELDS, PERSONA_ORDER, PERSONA_SECTION, isSubagentAgent, personaConfigValue, personaFieldForSelection, personaSectionText } from '../index.js';

assert.equal(MODEL_PERSONA_FIELDS.length, 8);
assert.deepEqual(MODEL_PERSONA_FIELDS.map(m => m.avatar), ['deepseek', 'gpt', 'glm', 'claude', 'gemini', 'qwen', 'kimi', 'grok']);
assert.deepEqual(Object.keys(DEFAULT_MODEL_PERSONAS), MODEL_PERSONA_FIELDS.map(m => m.field), 'defaults cover all eight editable fields');
// v23.6 pins the owner-authored personas byte-for-byte as packaged defaults.
const defaultSignatures = {
  personaDeepseek: ['22bdfa9f50734c506571f5b084e6e75640c8fef662fe9350939072f859d1724a', 135],
  personaGpt: ['fd33deddc4d65e8e3e651e140736a27556ff5928bcf800677eddcd72264da8d7', 131],
  personaGlm: ['eecef74f333d34ea0d9e8248b9c4de6a37f8a721675ab5ff7728a18e4468ea08', 94],
  personaClaude: ['3b31740d1364461fa6238902441e0d2bcb061c2f8a820c82de4b0911fa6b92b7', 122],
  personaGemini: ['da56a9fcaa20689f041445749c060ac37c8b61864dd77b8683398fc06a28e7a0', 105],
  personaQwen: ['93f756f5267d1b98b6f0b35f30ebf0124ac79d87990e132205bfb670cf562368', 116],
  personaKimi: ['8c4e1c835c8bc56eeeb48acc5740650e05f733b22b74c1cc95042329d78b02f0', 119],
  personaGrok: ['d71e4a3c8b13974dfaf361b441af0b0c7aa3cf08f43b3917153c2a8b09aaaec6', 128],
};
for (const { field } of MODEL_PERSONA_FIELDS) {
  const text = DEFAULT_MODEL_PERSONAS[field];
  assert.equal(typeof text, 'string');
  assert.ok(text.length > 0 && text.length <= 4000 && !text.endsWith('\n'), `${field} has the exact bounded paragraph form`);
  assert.match(text, /^请在保证任务完成质量的同时，(?:按|遵守)下方提示词进行角色扮演；\n-roleKey：.+\n-roleDesc：.+$/);
  assert.equal(createHash('sha256').update(text, 'utf8').digest('hex'), defaultSignatures[field][0], `${field} default text changed`);
  assert.equal(Array.from(text).length, defaultSignatures[field][1], `${field} default length changed`);
}
const defaults = Config({});
for (const { field } of MODEL_PERSONA_FIELDS) assert.equal(personaConfigValue(defaults, field), DEFAULT_MODEL_PERSONAS[field], `${field} schema default is the packaged owner text`);
assert.equal(personaConfigValue(Config({ personaGpt: 'x'.repeat(4000) }), 'personaGpt').length, 4000);
assert.equal(personaConfigValue(Config({ personaGpt: '我保存过的自定义人设' }), 'personaGpt'), '我保存过的自定义人设', 'a saved custom value overrides the packaged default');
assert.equal(personaConfigValue(Config({ personaGpt: '' }), 'personaGpt'), '', 'an explicitly saved empty string still opts out');
assert.equal(personaConfigValue(Config({ personaGpt: '   ' }), 'personaGpt'), '   ', 'explicit whitespace can intentionally silence the default');
assert.throws(() => Config({ personaGpt: 'x'.repeat(4001) }), /4000|max|length/i, 'schema caps a persona at 4000 chars');
assert.ok(personaSectionText(defaults, { agent: { options: { subagentDepth: 1 }, model: { current: () => ({ provider: 'moyu', model: 'gpt-6.3-astra' }) } } }).includes(DEFAULT_MODEL_PERSONAS.personaGpt), 'fresh installs inject the packaged GPT persona into GPT subagents');
assert.equal(personaSectionText(Config({ personaGpt: '' }), { agent: { options: { subagentDepth: 1 }, model: { current: () => ({ provider: 'moyu', model: 'gpt-6.3-astra' }) } } }), '', 'explicit blank disables the packaged default');

// Route mapping covers the real route ids used by this machine and common vendor ids.
const routes = [
  [{ provider: 'deepseek-official', model: 'deepseek-chat' }, 'personaDeepseek'],
  [{ provider: 'deepseek-official', model: 'deepseek-flash' }, 'personaDeepseek'],
  [{ provider: 'moyu', model: 'gpt-6.3-astra' }, 'personaGpt'],
  [{ provider: 'openai', model: 'gpt-5' }, 'personaGpt'],
  [{ provider: 'moyu', model: 'glm-5.3-flash' }, 'personaGlm'],
  [{ provider: 'moyu', model: 'claude-opus-5' }, 'personaClaude'],
  [{ provider: 'moyu-as', model: 'gemini-4-hydrogen_as' }, 'personaGemini'],
  [{ provider: 'moyu-as', model: 'gemini-3.8-flash_as' }, 'personaGemini'],
  [{ provider: 'dashscope', model: 'qwen3-max' }, 'personaQwen'],
  [{ provider: 'moonshot', model: 'kimi-k2' }, 'personaKimi'],
  [{ provider: 'xai', model: 'grok-4' }, 'personaGrok'],
  [{ provider: 'acme', model: 'mystery-1' }, null],
  // v21.3: concrete model family beats a shared provider/gateway label.
  [{ provider: 'openai-compatible', model: 'claude-sonnet-4' }, 'personaClaude'],
  [{ provider: 'openai-compatible', model: 'gemini-2.5-pro' }, 'personaGemini'],
  [{ provider: 'openai-compatible', model: 'deepseek-chat' }, 'personaDeepseek'],
  [{ provider: 'anthropic', model: 'gpt-5' }, 'personaGpt'],
  [{ provider: 'google', model: 'glm-4.6' }, 'personaGlm'],
  [{ provider: 'openrouter', model: 'qwen3-coder' }, 'personaQwen'],
  [{ provider: 'moyu', model: 'grok-4-fast' }, 'personaGrok'],
  // Unknown opaque model ids fall back to an explicitly known vendor provider.
  [{ provider: 'anthropic', model: 'opus-5' }, 'personaClaude'],
  [{ provider: 'google-ai', model: 'mystery-next' }, 'personaGemini'],
  [{ provider: 'openai', model: 'mystery-next' }, 'personaGpt'],
  [{ provider: 'deepseek-official', model: 'mystery-next' }, 'personaDeepseek'],
  [{ provider: 'moonshot', model: 'mystery-next' }, 'personaKimi'],
  // Generic gateways are not a model family; they must not misroute opaque ids.
  [{ provider: 'openai-compatible', model: 'mystery-1' }, null],
  [{ provider: 'moyu', model: 'mystery-1' }, null],
];
for (const [selection, expected] of routes) assert.equal(personaFieldForSelection(selection)?.field ?? null, expected, JSON.stringify(selection));

const root = { id: 'root', options: { provider: 'deepseek-official', model: 'deepseek-chat', subagentDepth: 0 }, session: { header: { id: 'root', origin: 'user' } }, model: { current: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }) } };
const child = { id: 'gpt-child', options: { provider: 'moyu', model: 'gpt-6.3-astra', subagentDepth: 1 }, session: { header: { id: 'gpt-child', origin: 'subagent', parentSession: 'root' } }, model: { current: () => ({ provider: 'moyu', model: 'gpt-6.3-astra' }) } };
const nested = { id: 'grand', options: { subagentDepth: 2 }, session: { header: { id: 'grand', parentSession: 'gpt-child' } }, model: { current: () => ({ provider: 'moyu', model: 'glm-5.3-flash' }) } };
assert.equal(isSubagentAgent(root), false);
assert.equal(isSubagentAgent(child), true);
assert.equal(isSubagentAgent(nested), true, 'nested delegated agents qualify even without an origin field');
assert.equal(isSubagentAgent(null), false);

const config = Object.fromEntries(MODEL_PERSONA_FIELDS.map(({ field }) => [field, '']));
config.personaGpt = '  你是毒舌但靠谱的代码审查员。\n只回结论。 {{model}}  ';
config.personaDeepseek = 'ROOT PERSONA SHOULD NOT APPLY';
config.personaGlm = '你是细心的归档员。';
assert.equal(personaSectionText(config, { agent: root, modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' } }), '', 'root/main agents never receive a model persona');
assert.equal(personaSectionText({ ...config, personaGpt: '   ' }, { agent: child }), '', 'blank persona is off');
const gptText = personaSectionText(config, { agent: child });
assert.ok(gptText.startsWith('## Model persona — GPT\n'), gptText);
assert.ok(gptText.includes('你是毒舌但靠谱的代码审查员。\n只回结论。 {{model}}'), 'persona body is verbatim and double braces stay literal');
assert.ok(!gptText.includes('ROOT PERSONA'));
assert.ok(gptText.includes('Higher-priority safety rules'), 'keeps higher-priority rules above the persona');
assert.ok(personaSectionText(config, { agent: nested }).includes('你是细心的归档员。'), 'nested GLM child gets GLM persona');
assert.ok(!personaSectionText(config, { agent: nested }).includes('毒舌'), 'wrong family not injected');
// The captured step model selection wins over a stale live model accessor.
assert.ok(personaSectionText(config, { agent: child, modelSelection: { provider: 'moyu', model: 'glm-5.3-flash' } }).includes('细心'));
assert.equal(personaSectionText(config, { agent: { ...child, model: { current: () => undefined } } }).includes('毒舌'), true, 'agent.model.current fallback');
assert.equal(personaSectionText(config, { agent: { ...child, model: { current: () => undefined } }, modelSelection: undefined }).includes('毒舌'), true, 'agent.options fallback');
// Volatile config object can change between assemblies.
const live = { ...config };
assert.ok(personaSectionText(live, { agent: child }).includes('毒舌'));
live.personaGpt = '温柔的新人设';
const updated = personaSectionText(live, { agent: child });
assert.ok(updated.includes('温柔的新人设') && !updated.includes('毒舌'));

const sections = [];
const ctx = { systemPrompt: { section(def) { sections.push(def); return () => {}; } } };
apply(ctx, live);
assert.equal(sections.length, 1);
const section = sections[0];
assert.equal(section.name, PERSONA_SECTION);
assert.equal(section.order, PERSONA_ORDER);
assert.ok(section.order > -1000 && section.order < 0, 'after harness identity, before deployment persona and tool guidance');
assert.equal(section.interpolate, false, 'persona is literal text, not template expansion');
assert.equal(typeof section.text, 'function');
assert.ok(section.replacement && section.retirement, 'updates and removal have transition notices');
assert.ok(section.text({ agent: child }).includes('温柔的新人设'));
assert.equal(section.text({ agent: root }), '');
console.log('PERSONA HOST OK: 8 packaged owner defaults with custom/blank overrides, model routing, subagent-only head section, literal update/removal');
