import fs from 'node:fs';
import assert from 'node:assert/strict';

const source = fs.readFileSync(new URL('../src/client/runtime.js', import.meta.url), 'utf8');
const runtime = new Function(source + '\nreturn { createChibiUiStateStore, planChibiSeats, chibiUpdateSeatActivity, chibiUpdateQuietSince, planChibiArchive, CHIBI_ARCHIVE_MS, normalizeChibiChat, normalizeChibiWaiting, resolveChibiRecipient, diffChibiLive, normalizeChibiTasks, deriveChibiLiveRoster, enqueueChibiCues, chibiCueSpacing, chibiMessageHold, normalizeChibiWork, normalizeChibiLedger, normalizeChibiGroupChat, chibiSafeCrewUrl, chibiCrewRichText, chibiToolDetail, chibiTokenCount, createChibiInspection, CHIBI_ACTING, CHIBI_REST_FRAMES, CHIBI_FINISH_FRAMES, CHIBI_FRAME_ROLES, chibiMotionSeed, chibiBeatDelay, createChibiPersonaState, chibiPersonaSync, chibiPersonaChanges, chibiPersonaResolve, chibiPersonaApplySaved };')();

// v21 unified acting atlas: every redrawn pack uses the same eight frame roles
// and the same idle/work/finish rhythm; only the leading prop temperament differs.
const actingKeys = ['claude', 'deepseek', 'gemini', 'glm', 'gpt', 'grok', 'kimi', 'qwen'];
assert.deepEqual(Object.keys(runtime.CHIBI_ACTING).sort(), actingKeys);
assert.deepEqual([...runtime.CHIBI_FRAME_ROLES], ['neutral', 'blink', 'smile', 'happy', 'work', 'work_blink', 'sleepy', 'celebrate']);
const expectedPrimary = { deepseek: 'daze', gpt: 'daze', glm: 'doze', claude: 'hum', gemini: 'doze', qwen: 'tea', kimi: 'daze', grok: 'snack' };
const knownIdleActs = new Set(['daze', 'snack', 'doze', 'hum', 'tea', 'calm']);
const locales = JSON.parse(fs.readFileSync(new URL('../src/client/locales.json', import.meta.url), 'utf8'));
for (const key of actingKeys) {
  const cast = runtime.CHIBI_ACTING[key];
  assert.ok(cast.idle.length >= 8 && cast.idle.length <= 12, key + ' needs a full blink + expression idle cycle');
  assert.equal(cast.idle[0].act, expectedPrimary[key], key + ' primary idle temperament');
  const idleFrames = new Set();
  let blinkBeats = 0;
  for (let i = 0; i < cast.idle.length; i++) {
    const beat = cast.idle[i], prev = cast.idle[(i + cast.idle.length - 1) % cast.idle.length];
    assert.ok(runtime.CHIBI_REST_FRAMES[key].includes(beat.frame), key + ' idle frame outside rest set: ' + beat.frame);
    idleFrames.add(beat.frame);
    if (beat.blink) {
      blinkBeats++;
      assert.equal(beat.frame, 1, key + ' blink must use its own closed-eye frame');
      assert.equal(prev.frame, 0, key + ' blink must return to the matching neutral-open pose');
      assert.ok(beat.hold >= 120 && beat.hold <= 240, key + ' blink should be brief');
    } else {
      assert.ok(knownIdleActs.has(beat.act), key + ' unknown idle act ' + beat.act);
      assert.ok(beat.hold >= 1500 && beat.hold <= 4000, key + ' idle beat hold out of range');
      assert.notEqual(beat.frame, 1, key + ' closed-eye frame only via blink beats');
    }
  }
  assert.ok(blinkBeats >= 2, key + ' must visibly blink during idle');
  assert.deepEqual([...idleFrames].sort((a, b) => a - b), [0, 1, 2, 3, 6], key + ' idle must show neutral, blink, smile, happy and sleepy frames');
  assert.deepEqual(cast.idle.map(b => b.frame), runtime.CHIBI_ACTING.deepseek.idle.map(b => b.frame), key + ' idle frame rhythm must match the unified cast');
  assert.deepEqual(cast.work, runtime.CHIBI_ACTING.deepseek.work, key + ' work rhythm must be unified');
  assert.deepEqual(cast.finish, runtime.CHIBI_ACTING.deepseek.finish, key + ' finale rhythm must be unified');
  assert.deepEqual([...new Set(cast.work.map(b => b.frame))].sort(), [4, 5], key + ' work uses focused open + focused blink');
  assert.ok(cast.work.filter(b => b.frame === 5).every(b => b.blink === true), key + ' work blink beats must be marked short');
  for (const beat of cast.work) {
    if (beat.frame === 5) {
      assert.ok(beat.hold >= 120 && beat.hold <= 250, key + ' work blink config should be brief');
      for (const random of [0, 0.5, 1]) {
        const actual = runtime.chibiBeatDelay(beat, random, 500);
        assert.ok(actual >= 120 && actual <= 200, key + ' work blink actual delay leaked the 500ms work floor: ' + actual);
      }
    } else {
      assert.ok(beat.hold >= 900 && beat.hold <= 2500, key + ' work open-eyed hold out of range');
      assert.equal(runtime.chibiBeatDelay(beat, 0.5, 500), beat.hold, key + ' open-eyed work beat should not be shortened');
    }
  }
  for (const beat of cast.finish) {
    assert.ok(runtime.CHIBI_FINISH_FRAMES[key].includes(beat.frame), key + ' finale uses an unvetted frame ' + beat.frame);
    assert.ok(beat.hold >= 220 && beat.hold <= 600, key + ' finale hold out of range');
  }
  assert.ok([...new Set(cast.finish.map(b => b.frame))].includes(7), key + ' finale must reach celebrate');
  for (const act of new Set(cast.idle.filter(b => !b.blink).map(beat => beat.act))) {
    if (act === 'calm') continue;
    assert.ok(locales.zh['status.' + act] && locales.en['status.' + act], 'missing idle activity locale ' + act);
  }
}
assert.deepEqual([...new Set(actingKeys.map(key => runtime.CHIBI_ACTING[key].idle[0].act))].sort(), ['daze', 'doze', 'hum', 'snack', 'tea']);
assert.deepEqual(actingKeys.filter(key => runtime.CHIBI_ACTING[key].idle.some(beat => beat.act === 'snack')), ['grok'], 'only Grok keeps the snack prop temperament');
assert.notEqual(runtime.chibiMotionSeed('lead|deepseek'), runtime.chibiMotionSeed('researcher|gpt'));
assert.equal(runtime.chibiMotionSeed('same-actor'), runtime.chibiMotionSeed('same-actor'), 'deterministic pacing seed');

// v21.3 — persona drafts merge per field, survive rebuilds outside bootStudio, and only submit real changes.
{
  const state = runtime.createChibiPersonaState();
  const fields = ['personaDeepseek', 'personaGpt', 'personaGlm', 'personaClaude', 'personaGemini', 'personaQwen', 'personaKimi', 'personaGrok'];
  const snap = overrides => Object.fromEntries(fields.map(field => [field, overrides[field] ?? '']));
  runtime.chibiPersonaSync(state, snap({ personaGpt: 'old gpt', personaClaude: 'claude old' }));
  assert.deepEqual(runtime.chibiPersonaChanges(state), [], 'initial snapshot is clean');
  assert.equal(state.drafts.personaGlm, '', 'every configured field is initialized');
  state.drafts.personaGpt = 'my gpt';
  assert.deepEqual(runtime.chibiPersonaChanges(state), ['personaGpt'], 'only edited field is dirty');
  runtime.chibiPersonaSync(state, snap({ personaGpt: 'old gpt', personaClaude: 'claude new' }));
  assert.equal(state.drafts.personaClaude, 'claude new', 'clean field follows an external update');
  assert.equal(state.drafts.personaGpt, 'my gpt', 'dirty field draft is preserved');
  assert.equal(state.base.personaClaude, 'claude new');
  assert.equal(state.conflicts.size, 0, 'changing a different field is not a conflict');
  // Saving GPT: the request carries only GPT, and user types a newer GPT value while it is in flight.
  state.saving = true; state.submitted = { personaGpt: 'my gpt' }; state.saveBase = { personaGpt: 'old gpt' };
  state.drafts.personaGpt = 'my gpt v2';
  runtime.chibiPersonaSync(state, snap({ personaGpt: 'my gpt', personaClaude: 'claude new' }));
  assert.equal(state.drafts.personaGpt, 'my gpt v2', 'own save echo never overwrites newer typing');
  assert.equal(state.conflicts.size, 0, 'own save echo is not an external conflict');
  runtime.chibiPersonaApplySaved(state, ['personaGpt']);
  assert.equal(state.saving, false); assert.equal(state.base.personaGpt, 'my gpt');
  assert.deepEqual(runtime.chibiPersonaChanges(state), ['personaGpt'], 'newer typing remains unsaved after old save succeeds');
  assert.equal(state.statusKey, '', 'state helper itself does not fabricate saved status');
  // Same-field external update while locally dirty is a conflict until explicitly resolved.
  runtime.chibiPersonaSync(state, snap({ personaGpt: 'other gpt', personaClaude: 'claude new' }));
  assert.ok(state.conflicts.has('personaGpt'), 'same-field outside change conflicts with local draft');
  assert.equal(state.drafts.personaGpt, 'my gpt v2'); assert.equal(state.base.personaGpt, 'other gpt');
  runtime.chibiPersonaSync(state, snap({ personaGpt: 'third gpt', personaClaude: 'claude new' }));
  assert.ok(state.conflicts.has('personaGpt'), 'conflict survives further outside changes until user decides');
  runtime.chibiPersonaResolve(state, 'personaGpt', 'draft');
  assert.equal(state.conflicts.size, 0); assert.equal(state.drafts.personaGpt, 'my gpt v2');
  assert.ok(runtime.chibiPersonaChanges(state).includes('personaGpt'), 'keeping mine remains a dirty change');
  // Partial sequential-save failure only advances successful fields.
  state.drafts.personaGlm = 'my glm'; state.drafts.personaKimi = 'my kimi';
  state.saving = true; state.submitted = { personaGlm: 'my glm', personaKimi: 'my kimi' }; state.saveBase = { personaGlm: '', personaKimi: '' };
  runtime.chibiPersonaApplySaved(state, ['personaGlm']);
  assert.equal(state.base.personaGlm, 'my glm'); assert.equal(state.base.personaKimi, '');
  assert.ok(runtime.chibiPersonaChanges(state).includes('personaKimi'), 'failed field stays dirty');
  assert.ok(runtime.chibiPersonaApplySaved(state, ['personaKimi']).saving === false);
  assert.equal(state.base.personaKimi, '', 'a second call after saving cleared is inert');
  // External resolution adopts the authoritative snapshot.
  state.drafts.personaQwen = 'local qwen';
  runtime.chibiPersonaSync(state, snap({ personaGpt: 'third gpt', personaGlm: 'my glm', personaQwen: 'outside qwen' }));
  runtime.chibiPersonaResolve(state, 'personaQwen', 'external');
  assert.equal(state.drafts.personaQwen, 'outside qwen'); assert.equal(state.conflicts.size, 0);
  assert.ok(!runtime.chibiPersonaChanges(state).includes('personaQwen'));
}

// v21.3 — a later completion supersedes an older pending completion for the same member.
{
  const queue = { items: [], nextId: 1, nextAt: 0, runningUntil: 0 };
  const [first] = runtime.enqueueChibiCues(queue, [{ type: 'done', id: 'agent-a', name: 'A' }], 1000);
  const [other] = runtime.enqueueChibiCues(queue, [{ type: 'done', id: 'agent-b', name: 'B' }], 1100);
  const [newer] = runtime.enqueueChibiCues(queue, [{ type: 'done', id: 'agent-a', name: 'A2' }], 1500);
  assert.notEqual(first.cueId, newer.cueId);
  assert.ok(!queue.items.includes(first), 'old pending completion is superseded');
  assert.ok(queue.items.includes(other) && queue.items.includes(newer), 'other members and newer completion remain queued');
}

// v21 redraw: every pack is normalised to the same visible height and baseline,
// so the old per-model display-height fudge factors are gone.
const avatarHeights = Object.fromEntries(Array.from(source.matchAll(/(?:^|\n)\s*(deepseek|gpt|glm|claude|gemini|qwen|kimi|grok): \{ labelKey: 'avatar\.\w+', accent: '#[0-9a-f]+', height: (\d+), images:/g), match => [match[1], Number(match[2])]));
assert.deepEqual(avatarHeights, { deepseek: 360, gpt: 360, glm: 360, claude: 360, gemini: 360, qwen: 360, kimi: 360, grok: 360 });

// v23.3: owner-corrected persona themes. GPT is pale blush pink, GLM is ink black,
// Kimi is cool grey-white, Grok is golden yellow. Runtime accents are readable UI
// tints (GLM text is lifted to smoky violet-grey on the dark studio); the icon seats
// are ALL the same treatment: equal-radius flat solid fills, with no gradients,
// glints, shadows or strokes. Only the central chat bubble keeps its brand gradient.
const avatarAccents = Object.fromEntries(Array.from(source.matchAll(/(?:^|\n)\s*(deepseek|gpt|glm|claude|gemini|qwen|kimi|grok): \{ labelKey: 'avatar\.\w+', accent: '(#[0-9a-fA-F]{6})', height:/g), match => [match[1], match[2].toLowerCase()]));
const expectedAccents = { deepseek: '#2eb9f2', gpt: '#f7b5ce', glm: '#9a8fb3', claude: '#f0875d', gemini: '#e469d1', qwen: '#4c8df6', kimi: '#d5dce6', grok: '#f4c542' };
assert.deepEqual(avatarAccents, expectedAccents, 'avatar theme accents drifted from the owner palette');
const iconSource = fs.readFileSync(new URL('../src/icon.svg', import.meta.url), 'utf8');
const iconSeats = Object.fromEntries(Array.from(iconSource.matchAll(/<circle data-model="(\w+)"[^>]*fill="([^"]+)"/g), match => [match[1], match[2].toLowerCase()]));
assert.deepEqual(iconSeats, {
  deepseek: '#2eb9f2', gpt: '#f7b5ce', glm: '#2b2738', claude: '#f0875d',
  gemini: '#e469d1', qwen: '#4c8df6', kimi: '#d5dce6', grok: '#f4c542',
}, 'icon seats do not match the corrected flat persona palette');
const seatCircles = iconSource.match(/<circle data-model="[^"]+"[^>]*\/>/g) || [];
assert.equal(seatCircles.length, 8, 'expected eight persona seats');
for (const seat of seatCircles) {
  assert.ok(!/url\(|gradient|opacity|filter|stroke|drop-shadow/i.test(seat), 'seat must be a pure flat solid circle: ' + seat);
  assert.match(seat, /r="2\.45"/, 'seat radius drifted: ' + seat);
}
assert.ok(!iconSource.includes('<radialGradient'), 'flat seats must not define glossy radial gradients');
assert.ok(iconSource.includes('<linearGradient id="feiyu-chat-bubble"'), 'central chat bubble should keep its brand gradient');
assert.ok(!/<radialGradient|<filter|feGaussianBlur|drop-shadow/.test(iconSource), 'icon must stay flat with no gloss or shadows');
console.log('ICON PALETTE OK: all eight seats are pure flat equal-radius circles; GPT pink, GLM ink black, Kimi grey-white, Grok gold and runtime UI tints pinned');

// The lead's workstation is deepest into the scene, so their baseline must be
// highest on the stage plane and their perspective scale smallest. Dense teams
// keep the same ordering; a first-row/hero-size lead is the original size bug.
const seatNumbers = name => {
  const match = source.match(new RegExp('\\b' + name + ": \\{ x: \\d+, baseline: (\\d+), scale: ([0-9.]+), z: (\\d+)"));
  assert.ok(match, 'missing seat ' + name);
  return match.slice(1).map(Number);
};
const baseDepths = { head: seatNumbers('head'), far: seatNumbers('leftFar'), mid: seatNumbers('leftMid'), near: seatNumbers('leftNear') };
assert.deepEqual(baseDepths.head, [620, 0.72, 4]);
assert.ok(baseDepths.head[0] < baseDepths.far[0] && baseDepths.far[0] < baseDepths.mid[0] && baseDepths.mid[0] < baseDepths.near[0]);
assert.ok(baseDepths.head[1] < baseDepths.far[1] && baseDepths.far[1] < baseDepths.mid[1] && baseDepths.mid[1] < baseDepths.near[1]);
const denseLead = source.match(/seats\.head\.scale = ([0-9.]+);/);
const denseFar = source.match(/seats\.leftFar\.scale = ([0-9.]+);/);
assert.ok(denseLead && denseFar);
assert.ok(Number(denseLead[1]) < Number(denseFar[1]));
assert.equal(seatNumbers('head')[2], 4);

const base = 1790000000000;
const nodes = new Map();
const order = [];
const add = (key, node) => { order.push(key); nodes.set(key, node); };
const sendArgs = (agent, message) => JSON.stringify({ agent, message });
const settled = (callId, agent, message, isError, time, nested) => ({
  kind: 'tool-result', callId, name: 'send_message', isError, time, subCalls: nested || [],
  call: { name: 'send_message', argsRaw: sendArgs(agent, message) },
  content: [{ type: 'text', text: 'RAW TOOL OUTPUT MUST NOT APPEAR' }],
});

add('u1', { id: 'u1', kind: 'user', visibility: 'visible', data: { messageId: 'u1', seq: 1, time: base + 7000, content: [{ type: 'text', text: '请核对  这段\n引用' }], source: { kind: 'user' } } });
add('u-old', { id: 'u-old', kind: 'user', visibility: 'visible', data: { messageId: 'u-old', seq: 0, time: base + 1000, content: [{ type: 'text', text: '旧历史不该重播' }] } });
add('a-running', { id: 'a-running', kind: 'assistant-step', visibility: 'visible', data: { status: 'running', turn: 1, step: 1, time: base + 7100, blocks: [{ type: 'text', text: '还在流式输出' }] } });
add('t-ok', { id: 't-ok', kind: 'tool-call', visibility: 'visible', data: { root: settled('c1', 'researcher', '请核对第 3 条引用\n并给我结论', false, base + 8000) } });
add('t-fail', { id: 't-fail', kind: 'tool-call', visibility: 'visible', data: { root: settled('c2', 'reviewer', '这条不该发出', true, base + 8100) } });
add('t-nested', { id: 't-nested', kind: 'tool-call', visibility: 'visible', data: { root: { kind: 'tool-result', callId: 'outer', name: 'run_code', isError: false, time: base + 8200, call: { name: 'run_code', argsRaw: '{}' }, subCalls: [settled('c3', 'team/researcher', '嵌套调用也是真的', false, base + 8200)] } } });
add('a-done', { id: 'a-done', kind: 'assistant-step', visibility: 'visible', data: { status: 'settled', turn: 1, step: 1, time: base + 9000, blocks: [{ type: 'reasoning', text: 'HIDDEN REASONING' }, { type: 'text', text: '结论是：引用都能对上。' }] } });
add('a-int', { id: 'a-int', kind: 'assistant-step', visibility: 'visible', data: { status: 'interrupted', turn: 2, step: 1, time: base + 9100, blocks: [] } });
add('e-int', { id: 'e-int', kind: 'turn-error', visibility: 'visible', data: { seq: 20, turn: 2, code: 'INTERRUPTED', message: 'PRIVATE PROVIDER ERROR' } });
add('e-quota', { id: 'e-quota', kind: 'turn-error', visibility: 'visible', data: { seq: 21, turn: 3, code: 'ACCOUNT_QUOTA', message: 'PRIVATE PROVIDER ERROR' } });
add('e-plain', { id: 'e-plain', kind: 'turn-error', visibility: 'visible', data: { seq: 22, turn: 4, code: 'SERVER', message: 'PRIVATE PROVIDER ERROR' } });
add('e-limit', { id: 'e-limit', kind: 'turn-max-tokens', visibility: 'visible', data: { seq: 23, turn: 5 } });
add('hidden', { id: 'hidden', kind: 'user', visibility: 'hidden', data: { messageId: 'hidden', time: base + 9200, content: [{ type: 'text', text: 'HIDDEN NODE' }] } });

const chat = { order, nodes: { get: key => nodes.get(key) } };
const activity = runtime.normalizeChibiChat(chat);
assert.equal(activity.ready, true);
assert.deepEqual(activity.messages.map(m => [m.role, m.delivered, m.to, m.text]), [
  ['user', undefined, undefined, '请核对 这段 引用'],
  ['user', undefined, undefined, '旧历史不该重播'],
  ['agent', true, 'researcher', '请核对第 3 条引用 并给我结论'],
  ['agent', false, 'reviewer', ''],
  ['agent', true, 'team/researcher', '嵌套调用也是真的'],
  ['assistant', undefined, undefined, '结论是：引用都能对上。'],
]);
assert.deepEqual(activity.failures.map(f => [f.kind, f.code]), [['interrupted', 'INTERRUPTED'], ['quota', 'ACCOUNT_QUOTA'], ['error', 'SERVER'], ['limit', 'MAX_TOKENS']]);
const serialized = JSON.stringify(activity);
for (const forbidden of ['HIDDEN', 'PRIVATE', 'RAW TOOL', '还在流式', '这条不该发出']) assert.ok(!serialized.includes(forbidden), forbidden);
assert.deepEqual(runtime.normalizeChibiChat(undefined), { ready: false, messages: [], failures: [] });
assert.equal(runtime.normalizeChibiWaiting({ kind: 'approval' }), 'approval');
assert.equal(runtime.normalizeChibiWaiting('approval'), 'approval');
assert.equal(runtime.normalizeChibiWaiting('  '), null);
assert.equal(runtime.normalizeChibiWaiting({}), 'pending');
assert.equal(runtime.normalizeChibiWaiting(null), null);

const roster = [
  { id: 'lead', name: 'DeepSeek', agentName: 'lead', sessionId: 'root' },
  { id: 'agent-c1', name: 'researcher', agentName: 'researcher', sessionId: 'c1' },
  { id: 'agent-c2', name: 'reviewer', agentName: 'reviewer', sessionId: 'c2' },
];
assert.equal(runtime.resolveChibiRecipient('researcher', roster), 'agent-c1');
assert.equal(runtime.resolveChibiRecipient('team/researcher', roster), 'agent-c1');
assert.equal(runtime.resolveChibiRecipient('c2', roster), 'agent-c2');
assert.equal(runtime.resolveChibiRecipient('lead', roster), 'lead');
assert.equal(runtime.resolveChibiRecipient('nobody', roster), null);
assert.equal(runtime.resolveChibiRecipient('researcher', roster.concat([{ id: 'agent-c9', name: 'researcher', agentName: 'researcher' }])), null);

const old = { roster, tasks: [], chatReady: true, messages: [], failures: [], waiting: null, observedAt: base + 5000 };
const events = runtime.diffChibiLive(old, { roster, tasks: [], chatReady: true, messages: activity.messages, failures: activity.failures, waiting: 'approval', observedAt: base + 10000 });
assert.deepEqual(events.map(e => e.type), ['message-user', 'message-sent', 'message-failed', 'message-sent', 'message-assistant', 'failed', 'failed', 'failed', 'failed', 'waiting']);
assert.equal(events.some(e => e.type === 'message-user' && e.id === 'user:u-old'), false);
assert.equal(JSON.stringify(events).includes('旧历史不该重播'), false);
assert.deepEqual(events.filter(e => e.type === 'message-sent').map(e => [e.id, e.from, e.to]), [['call:c1', 'lead', 'agent-c1'], ['call:c3', 'lead', 'agent-c1']]);
assert.equal(events.find(e => e.type === 'message-failed').to, 'agent-c2');
assert.equal(events.find(e => e.type === 'failed').kind, 'interrupted');
assert.equal(events.at(-1).type, 'waiting');
assert.equal(events.at(-1).kind, 'approval');
assert.deepEqual(runtime.diffChibiLive({ ...old, messages: activity.messages, failures: activity.failures, waiting: 'approval', observedAt: base + 10000 }, { roster, tasks: [], chatReady: true, messages: activity.messages, failures: activity.failures, waiting: 'approval' }), []);
assert.deepEqual(runtime.diffChibiLive({ ...old, waiting: 'approval', observedAt: base + 10000 }, { roster, tasks: [], chatReady: true, messages: [], failures: [], waiting: null }), [{ type: 'resumed', kind: 'approval' }]);
assert.deepEqual(runtime.diffChibiLive({ roster, tasks: [], chatReady: false, messages: [], failures: [] }, { roster, tasks: [], chatReady: true, messages: activity.messages, failures: activity.failures }), []);

const prior = {
  roster: [
    { id: 'lead', name: 'DeepSeek', status: 'working' },
    { id: 'agent-c1', name: 'researcher', status: 'working' },
    { id: 'agent-c2', name: 'reviewer', status: 'working' },
  ],
  tasks: [{ id: 't1', revision: 1, status: 'in_progress', ownerId: 'agent-c1', subject: '核对引用' }],
};
const next = {
  roster: [
    { id: 'lead', name: 'DeepSeek', status: 'working' },
    { id: 'agent-c1', name: 'researcher', status: 'done' },
    { id: 'agent-c2', name: 'reviewer', status: 'working' },
  ],
  tasks: [
    { id: 't1', revision: 2, status: 'completed', ownerId: 'agent-c1', subject: '核对引用' },
    { id: 't2', revision: 1, status: 'in_progress', ownerId: 'agent-c2', subject: '复核终稿' },
  ],
};
assert.deepEqual(runtime.diffChibiLive(prior, next).map(e => e.type), ['done', 'task-completed', 'task-assigned']);
assert.equal(runtime.normalizeChibiTasks({ tasks: [{ id: 't', revision: 3, subject: 'x', ownerId: 'root', status: 'in_progress' }] }, 'root')[0].ownerId, 'lead');
const makeQueue = () => ({ items: [], nextId: 1, nextAt: 0, runningUntil: 0 });
const t0 = base + 20000;
const queue = makeQueue();
const batch = [
  { type: 'done', id: 'agent-c1', name: 'researcher' },
  { type: 'message-assistant', id: 'assistant:9:1', to: 'lead', text: '最终回答' },
  { type: 'task-assigned', taskId: 't9', from: 'lead', to: 'agent-c2', subject: '复核' },
];
const added = runtime.enqueueChibiCues(queue, batch, t0);
assert.equal(added.length, 3);
assert.deepEqual(added.map(item => item.cueId), ['cue-1', 'cue-2', 'cue-3']);
assert.equal(queue.items[0].notBefore, t0 + 420);
assert.equal(queue.items[1].notBefore, queue.items[0].notBefore + runtime.chibiCueSpacing(batch[0]));
assert.equal(queue.items[2].notBefore, queue.items[1].notBefore + runtime.chibiCueSpacing(batch[1]));
const dueBeforeRebuild = queue.items.map(item => item.notBefore);
runtime.enqueueChibiCues(queue, [], t0 + 150);
assert.deepEqual(queue.items.map(item => item.notBefore), dueBeforeRebuild, 'rebuild must keep absolute due times');
// A cue already on stage is removed from pending, but its playback still occupies the timeline for the next fresh cue.
const started = queue.items.shift();
queue.runningUntil = started.notBefore + runtime.chibiCueSpacing(started);
const queuedLater = runtime.enqueueChibiCues(queue, [{ type: 'message-user', id: 'user:u9', text: '新消息' }], t0 + 250)[0];
assert.ok(queuedLater.notBefore >= queue.items[0].notBefore + runtime.chibiCueSpacing(queue.items[0]), 'new cue waits for pending and already-started cues');
assert.ok(queuedLater.notBefore >= queue.runningUntil, 'new cue waits for the started cue playback window');

const coalesce = makeQueue();
runtime.enqueueChibiCues(coalesce, [{ type: 'task-completed', taskId: 't1', to: 'lead' }, { type: 'waiting', kind: 'approval' }], t0);
assert.deepEqual(coalesce.items.map(item => item.type), ['task-completed', 'waiting']);
const resumed = runtime.enqueueChibiCues(coalesce, [{ type: 'resumed', kind: 'approval' }], t0 + 60)[0];
assert.deepEqual(coalesce.items.map(item => item.type), ['task-completed', 'resumed']);
assert.equal(resumed.notBefore, t0 + 180);
runtime.enqueueChibiCues(coalesce, [{ type: 'waiting', kind: 'question' }], t0 + 120);
assert.deepEqual(coalesce.items.map(item => item.type), ['task-completed', 'waiting']);
assert.equal(coalesce.items[1].kind, 'question');

const bounded = makeQueue();
runtime.enqueueChibiCues(bounded, [{ type: 'done', id: 'agent-c1' }], t0);
const chatter = Array.from({ length: 23 }, (_, i) => ({ type: 'message-assistant', id: 'm' + i, to: 'lead', text: '回复 ' + i }));
runtime.enqueueChibiCues(bounded, chatter, t0 + 100);
assert.equal(bounded.items.length, 24);
assert.equal(bounded.items[0].type, 'done');
const extra = runtime.enqueueChibiCues(bounded, [{ type: 'message-sent', id: 'call:final', from: 'lead', to: 'agent-c1', text: '最后一条重要消息' }], t0 + 200)[0];
assert.equal(bounded.items.length, 24);
assert.equal(bounded.items.some(item => item.type === 'done'), false, 'low-value completion decoration sheds first');
assert.ok(bounded.items.includes(extra), 'new high-value message stays queued');
assert.equal(new Set(bounded.items.map(item => item.cueId)).size, 24);
assert.equal(runtime.chibiMessageHold('长'.repeat(200)), 6800);
// Work inspector: public live draft + tool lifecycle + projections, never private material.
const workNodes = new Map();
const workOrder = [];
const put = (key, value) => { workOrder.push(key); workNodes.set(key, value); };
put('instr', { id: 'instr', kind: 'user', visibility: 'visible', data: { messageId: 'instr', time: base + 10100, content: [{ type: 'text', text: '请按参考图重画 Kimi' }] } });
put('hidden-ctx', { id: 'hidden-ctx', kind: 'context', visibility: 'hidden', data: { time: base + 10150, content: [{ type: 'text', text: 'HIDDEN SYSTEM PROMPT' }], producer: { name: 'SECRET PRODUCER' } } });
put('draft', { id: 'draft', kind: 'assistant-step', visibility: 'visible', data: { status: 'running', turn: 7, step: 3, time: base + 10200, blocks: [{ kind: 'reasoning', text: 'SECRET CHAIN OF THOUGHT' }, { kind: 'text', text: '我正在核对银白卷发和 K 标志' }] } });
put('call-running', { id: 'call-running', kind: 'tool-call', visibility: 'visible', data: { root: { phase: 'start', callId: 'call1', name: 'read_image', argsRaw: JSON.stringify({ input_file_paths: ['F:\\secret-folder\\kimi-ref.webp'], prompt: 'PRIVATE PROMPT' }), time: base + 10300, turn: 7, step: 3, subCalls: [] } } });
put('call-done', { id: 'call-done', kind: 'tool-call', visibility: 'visible', data: { root: { kind: 'tool-result', callId: 'call2', name: 'write_file', call: { name: 'write_file', argsRaw: JSON.stringify({ file_path: 'F:\\secret-folder\\notes.md' }) }, isError: false, time: base + 10400, turn: 7, step: 3, content: [{ type: 'text', text: 'RAW TOOL RESULT BODY' }], subCalls: [] } } });
put('call-failed', { id: 'call-failed', kind: 'tool-call', visibility: 'visible', data: { root: { kind: 'tool-result', callId: 'call3', name: 'powershell', call: { name: 'powershell', argsRaw: JSON.stringify({ command: 'curl https://secret.invalid/?token=RAW_COMMAND_SECRET' }) }, isError: true, error: { message: 'RAW_PRIVATE_PROVIDER_ERROR' }, time: base + 10500, turn: 7, step: 3, content: [{ type: 'text', text: 'RAW TOOL ERROR' }], subCalls: [] } } });
put('final', { id: 'final', kind: 'assistant-step', visibility: 'visible', data: { status: 'settled', turn: 7, step: 4, time: base + 10600, blocks: [{ kind: 'text', text: '画好了，双臂动作已经补上。' }] } });
put('hidden-tool', { id: 'hidden-tool', kind: 'tool-call', visibility: 'hidden', data: { root: { phase: 'start', callId: 'hidden', name: 'secret_tool', argsRaw: '{"query":"HIDDEN ARGUMENT"}', time: base + 10650, turn: 7, step: 4 } } });
const readWork = key => key === undefined ? undefined : workNodes.get(key);
const workChat = { order: workOrder, nodes: { get: readWork } };
// Installed Chat projects assistant blocks as `{kind:'text'}`; final bubbles must accept that real shape.
const kindActivity = runtime.normalizeChibiChat(workChat);
assert.equal(kindActivity.messages.some(message => message.role === 'assistant' && message.text === '画好了，双臂动作已经补上。'), true);
assert.equal(kindActivity.messages.some(message => message.text.includes('我正在核对')), false, 'running drafts do not enter finalized stage bubbles');
const projections = {
  contextPressure: { pressureTokens: 30000, projectedTokens: 32000, contextWindow: 128000 },
  contextBreakdown: { systemTokens: 8000, toolsTokens: 4000, messageTokens: 20000 },
  tokenUsage: { uncachedInputTokens: 100, outputTokens: 200, cacheReadTokens: 50, cacheWriteTokens: 25 },
  sessionStats: { turns: 4, steps: 9, llmMs: 12345, toolMs: 6789 },
};
const work = runtime.normalizeChibiWork(workChat, projections, 'working');
assert.equal(work.ready, true);
assert.equal(work.phase, 'tool');
assert.deepEqual(work.activeTool, { name: 'read_image', detail: 'kimi-ref.webp' });
assert.equal(work.draft, '我正在核对银白卷发和 K 标志');
assert.equal(work.latestReply, '画好了，双臂动作已经补上。');
assert.equal(work.turn, 7);
assert.equal(work.step, 4);
assert.deepEqual(work.counts, { toolDone: 1, toolFailed: 1, toolRunning: 1, toolTotal: 3, turns: 4, steps: 9, toolsSettled: 2 });
assert.deepEqual(work.context, { usedTokens: 32000, contextWindow: 128000, percent: 25, systemTokens: 8000, toolsTokens: 4000, messageTokens: 20000 });
assert.equal(work.usage.totalTokens, 375);
assert.deepEqual([work.stats.llmMs, work.stats.toolMs], [12345, 6789]);
assert.deepEqual(work.activity.map(item => item.kind), ['request', 'draft', 'tool', 'tool', 'tool', 'reply']);
assert.deepEqual(work.activity.filter(item => item.kind === 'tool').map(item => [item.name, item.status, item.detail]), [
  ['read_image', 'running', 'kimi-ref.webp'],
  ['write_file', 'done', 'notes.md'],
  ['powershell', 'failed', ''],
]);
const workSerialized = JSON.stringify(work);
for (const forbidden of ['SECRET CHAIN', 'HIDDEN SYSTEM', 'HIDDEN ARGUMENT', 'SECRET PRODUCER', 'PRIVATE PROMPT', 'RAW TOOL RESULT', 'RAW_COMMAND_SECRET', 'RAW TOOL ERROR', 'RAW_PRIVATE_PROVIDER_ERROR', 'secret-folder', 'curl ']) {
  assert.ok(!workSerialized.includes(forbidden), forbidden);
}
assert.ok(!Object.keys(work).includes('reasoning'));
assert.equal(runtime.normalizeChibiWork({ ...workChat, nodes: { get: key => key === 'call-running' || key === 'call-done' || key === 'call-failed' ? undefined : readWork(key) } }, projections, 'working').phase, 'writing');
assert.equal(runtime.normalizeChibiWork({ order: [], nodes: { get: () => undefined } }, projections, 'working').phase, 'thinking');
assert.equal(runtime.normalizeChibiWork(workChat, projections, 'done').phase, 'done');
assert.equal(runtime.normalizeChibiWork(workChat, projections, 'waiting').phase, 'waiting');
assert.equal(runtime.normalizeChibiWork(undefined, {}, 'working').ready, false);
assert.equal(runtime.normalizeChibiWork(workChat, { contextPressure: { pressureTokens: 5 } }, 'working').context.percent, null);
assert.equal(runtime.normalizeChibiWork(workChat, { tokenUsage: { uncachedInputTokens: 'NaN' } }, 'working').usage.totalTokens, null);
assert.equal(runtime.chibiToolDetail('send_message', '{"agent":"researcher","message":"PRIVATE BODY"}'), '@researcher');
assert.equal(runtime.chibiToolDetail('web_search', '{"query":"reference art","token":"PRIVATE"}'), 'reference art');
assert.equal(runtime.chibiToolDetail('write_file', '{"path":"/tmp/a/b.png"}'), 'b.png');
assert.equal(runtime.chibiToolDetail('shell', '{"command":"echo RAW_COMMAND_SECRET"}'), '');
assert.equal(runtime.chibiToolDetail('shell', 'not json'), '');
assert.equal(runtime.chibiToolDetail('shell', { command: 'object not wire string' }), '');
assert.deepEqual([999, 34000, 128000, 1500000].map(runtime.chibiTokenCount), ['999', '34K', '128K', '1.5M']);
assert.equal(runtime.chibiTokenCount(-1), '');

// Persistent crew ledger: detailed rows are explicit, bounded, escaped by the renderer, and separate from the compact work summary.
const ledger = runtime.normalizeChibiLedger(workChat, projections, 'working');
assert.equal(ledger.ready, true);
assert.deepEqual(ledger.records.map(record => [record.kind, record.status]), [
  ['user', 'done'], ['assistant', 'running'], ['tool', 'running'], ['tool', 'done'], ['tool', 'failed'], ['assistant', 'done'],
]);
const draftRecord = ledger.records.find(record => record.id === 'ledger:assistant:draft');
assert.equal(draftRecord.time, base + 10200);
assert.equal(draftRecord.turn, 7);
assert.equal(draftRecord.step, 3);
assert.equal(draftRecord.text, '我正在核对银白卷发和 K 标志');
assert.equal(draftRecord.reasoning, 'SECRET CHAIN OF THOUGHT');
assert.equal(draftRecord.preview, '我正在核对银白卷发和 K 标志');
assert.equal(draftRecord.usage, null);
const readRecord = ledger.records.find(record => record.id === 'ledger:tool:call1');
assert.deepEqual([readRecord.toolName, readRecord.detail, readRecord.status], ['read_image', 'kimi-ref.webp', 'running']);
assert.ok(readRecord.payload.includes('"input_file_paths"'));
assert.ok(readRecord.payload.includes('F:\\\\secret-folder\\\\kimi-ref.webp'));
assert.equal(readRecord.output, '');
const writeRecord = ledger.records.find(record => record.id === 'ledger:tool:call2');
assert.equal(writeRecord.status, 'done');
assert.ok(writeRecord.payload.includes('notes.md'));
assert.equal(writeRecord.output, 'RAW TOOL RESULT BODY');
const failedRecord = ledger.records.find(record => record.id === 'ledger:tool:call3');
assert.equal(failedRecord.status, 'failed');
assert.ok(failedRecord.payload.includes('curl https://secret.invalid/?token=RAW_COMMAND_SECRET'));
assert.equal(failedRecord.output, 'RAW TOOL ERROR');
assert.equal(ledger.records.some(record => record.id === 'ledger:tool:hidden'), false);
const ledgerSerialized = JSON.stringify(ledger);
for (const hidden of ['HIDDEN SYSTEM PROMPT', 'SECRET PRODUCER', 'HIDDEN ARGUMENT']) assert.equal(ledgerSerialized.includes(hidden), false, hidden);
// Only the explicit ledger carries richer raw fields; the compact stage summary still omits them.
assert.equal(workSerialized.includes('SECRET CHAIN'), false);
assert.deepEqual(runtime.normalizeChibiLedger(undefined, projections, 'working'), { ready: false, records: [] });
// Assistant lifecycle timing/usage fields match the installed public shape.
const detailNodes = new Map([
  ['u', { id: 'u', visibility: 'visible', kind: 'user', data: { messageId: 'u', time: base + 1, content: [{ type: 'text', text: '开始' }] } }],
  ['a', { id: 'a', visibility: 'visible', kind: 'assistant-step', data: { status: 'settled', turn: 2, step: 1, time: base + 500, usage: { inputTokens: 100, outputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 5, reasoningTokens: 12 }, finalNode: { timing: { stepStartTime: base + 120, completedTime: base + 500 } }, blocks: [{ kind: 'reasoning', text: '先看公开快照。' }, { kind: 'text', text: '已经整理完。' }] } }],
  ['t', { id: 't', visibility: 'visible', kind: 'tool-call', data: { root: { kind: 'tool-result', callId: 'outer', name: 'run_code', isError: false, time: base + 900, callTime: base + 650, call: { name: 'run_code', argsRaw: '{"description":"批量检查"}' }, content: [{ type: 'text', text: 'done' }], subCalls: [{ kind: 'tool-result', callId: 'inner', name: 'read_file', argsRaw: '{"file_path":"/repo/a.js"}', callTime: base + 700, time: base + 800, isError: false, content: [{ type: 'text', text: 'file body' }], subCalls: [] }] } } }],
]);
const detailedLedger = runtime.normalizeChibiLedger({ order: ['u', 'a', 't'], nodes: { get: key => detailNodes.get(key) } }, projections, 'done');
const timed = detailedLedger.records.find(record => record.kind === 'assistant');
assert.equal(timed.status, 'done');
assert.equal(timed.durationMs, 380);
assert.deepEqual(timed.usage, { input: 100, output: 40, cacheRead: 20, cacheWrite: 5, reasoning: 12, total: 140 });
assert.equal(timed.reasoning, '先看公开快照。');
const outer = detailedLedger.records.find(record => record.kind === 'tool');
assert.equal(outer.durationMs, 250);
assert.equal(outer.detail, '批量检查');
assert.equal(outer.subCalls.length, 1);
assert.deepEqual([outer.subCalls[0].name, outer.subCalls[0].status, outer.subCalls[0].detail, outer.subCalls[0].output], ['read_file', 'done', 'a.js', 'file body']);
assert.equal(outer.subCalls[0].durationMs, 100);
// On-demand public-session bridge: retain our own reference, read Chat + projections, and clean up completely.
{
  let retained = null, released = 0, unsubscribed = 0, notified = 0, targetName = '';
  const chatListeners = new Set();
  const projectionListeners = new Map();
  const values = {
    contextPressure: { projectedTokens: 64000, contextWindow: 128000 },
    contextBreakdown: { systemTokens: 1000, toolsTokens: 500, messageTokens: 1500 },
    tokenUsage: { uncachedInputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40 },
    sessionStats: { turns: 1, steps: 2, llmMs: 100, toolMs: 50 },
  };
  const binding = { session: { projections: { faceOf(key) {
    return { getSnapshot: () => values[key], subscribe(listener) { projectionListeners.set(key, listener); return () => unsubscribed++; } };
  } } } };
  const chatStore = {
    getSnapshot: () => ({ order: [], nodes: { get: () => undefined } }),
    subscribe(listener) { chatListeners.add(listener); return () => { chatListeners.delete(listener); unsubscribed++; }; },
  };
  const fakeCtx = {
    sessions: { retain(id, options) { retained = { id, options }; return { binding, ready: Promise.resolve(binding), release() { released++; } }; } },
    uiConversation: { binding(owner) { assert.equal(owner, binding); return { target(name) { targetName = name; return chatStore; } }; } },
  };
  const inspection = runtime.createChibiInspection(fakeCtx, 'child-session', () => notified++);
  assert.equal(inspection.getSnapshot('working').state, 'loading');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(retained.id, 'child-session');
  assert.deepEqual(retained.options, { source: 'chibi-studio', facets: { conversation: true } });
  assert.equal(targetName, 'chat');
  assert.equal(chatListeners.size, 1);
  assert.equal(projectionListeners.size, 5);
  const live = inspection.getSnapshot('working');
  assert.equal(live.state, 'ready');
  assert.equal(live.work.context.percent, 50);
  assert.equal(live.work.usage.totalTokens, 100);
  values.contextPressure = { projectedTokens: 96000, contextWindow: 128000 };
  projectionListeners.get('contextPressure')();
  assert.ok(notified >= 2);
  assert.equal(inspection.getSnapshot('working').work.context.percent, 75);
  inspection.release();
  inspection.release();
  assert.equal(released, 1);
  assert.equal(chatListeners.size, 0);
  assert.equal(unsubscribed, 6);
  const badCtx = { sessions: { retain() { throw new Error('no longer available'); } }, uiConversation: { binding() { throw new Error('should not attach'); } } };
  const bad = runtime.createChibiInspection(badCtx, 'gone', () => {});
  assert.equal(bad.getSnapshot('working').state, 'error');
  bad.release();
}
console.log('PURE MESSAGE + WAITING + EXISTING TRANSITION TESTS OK:', activity.messages.length, 'messages,', activity.failures.length, 'failures,', events.length, 'events');
console.log('CUE QUEUE TESTS OK: absolute due times survive rebuilds, started playback is respected, wait/resume coalesce, backlog stays at', bounded.items.length, 'with decoration shed first');

// v11 — two public Chat targets, not a second subscription or a fabricated transcript.
{
  const roster = [{ id: 'lead', sessionId: 'P', name: 'GPT' }, { id: 'agent-C', sessionId: 'C', name: 'Claude', agentName: 'writer', parentSessionId: 'P' }];
  const note = (content, kind = 'user', senderSessionId) => ({ kind: 'user', data: { content, source: { kind, senderSessionId } } });
  const call = (name, args, output = 'ok', isError = false) => ({ kind: 'tool-call', data: { root: { kind: 'tool-result', call: { name, argsRaw: JSON.stringify(args) }, content: output, isError } } });
  const reply = text => ({ kind: 'assistant-step', data: { blocks: [{ kind: 'text', text }, { kind: 'reasoning', text: 'private' }] } });
  const feed = (owner, nodes) => {
    const map = new Map(nodes.map((node, i) => [String(i), { ...node, data: { time: 1000 + i, ...node.data } }]));
    return runtime.normalizeChibiLedger({ nodes: map, order: [...map.keys()] }).records.map(r => ({ ...r, _member: owner, _key: owner + r.id }));
  };
  const chat = (p, c = []) => runtime.normalizeChibiGroupChat([...feed('lead', p), ...feed('agent-C', c)], roster);
  const relay = note('Agent writer sent a message: halfway', 'agent-message', 'C');
  const send = call('send_message', { agent: 'lead', message: 'halfway' });
  const initial = note('Agent lead sent a message: inspect\nYour final answer is delivered automatically if ...', 'agent-message', 'P');
  for (const tool of ['subagent', 'subagent_fork', 'custom_dispatch']) {
    const task = call(tool, { description: 'check', prompt: 'inspect' }, 'started subagent writer');
    const rows = chat([task], [initial]);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].type, rows[0].body, rows[0].to], ['task', 'inspect', 'agent-C']);
  }
  const feedback = chat([relay], [send]);
  assert.equal(feedback.length, 1);
  assert.deepEqual([feedback[0].type, feedback[0].from, feedback[0].to, feedback[0].linked.length], ['send', 'agent-C', 'lead', 1]);
  assert.equal(chat([relay])[0].body, 'halfway');
  assert.equal(chat([relay], [send, send]).length, 3, 'ambiguous repeats are not discarded');
  assert.equal(chat([{ ...relay, data: { ...relay.data, time: 90000 } }], [send]).length, 1, 'a queued echo arriving after 30 s still merges with its one send');
  const settled = note(['Background subagent writer finished.', 'Its closing message:', 'halfway', 'Structured result: {}'].map(text => ({ kind: 'text', text })), 'subagent-settled', 'C');
  assert.equal(chat([settled])[0].body, 'halfway');
  assert.equal(chat([settled])[0].result, true);
  for (const stopReason of ['aborted', 'max-tokens', 'refusal', 'error']) {
    const stopped = { ...settled, data: { ...settled.data, source: { ...settled.data.source, stopReason } } };
    assert.equal(chat([stopped], [reply('halfway')])[0].status, stopReason === 'aborted' ? 'interrupted' : 'failed');
  }
  const nested = [...roster, { id: 'agent-D', sessionId: 'D', parentSessionId: 'C', name: 'nested' }];
  assert.equal(runtime.normalizeChibiGroupChat(feed('agent-D', [reply('done')]), nested)[0].to, 'agent-C');
  const merged = chat([settled, relay], [send, reply('halfway')]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].linked.length, 3);
  assert.equal(merged[0].result, true);
  assert.equal(chat([settled], [reply('halfway')])[0].type, 'reply');
  const omit = note('It sent you a message just before finishing, so its closing message is omitted.', 'subagent-settled', 'C');
  assert.equal(chat([omit]).length, 0);
  assert.equal(chat([omit], [send])[0].result, true);
  const raw = '<img src=x>🐳'.repeat(1800);
  const [long] = chat([call('subagent', { name: 'writer', prompt: raw })]);
  assert.ok(long.truncated && Array.from(long.body).length === 12001 && long.body.startsWith('<img src=x>🐳'));
  const [unknown] = chat([call('send_message', { agent: 'outside', message: 'hello' }, 'bad', true)]);
  assert.deepEqual([unknown.to, unknown.target, unknown.status], [null, 'outside', 'failed']);
  assert.equal(chat([note('Agent writer sent a message: real user')])[0].type, 'user');
  assert.deepEqual(chat([call('pwsh', { prompt: 'no' }), call('read_image', {}), call('subagent', { description: 'no' }), reply(''),
    note('system', 'notice'), { ...note('hidden'), visibility: 'hidden' }, note('It left no closing message.', 'subagent-settled', 'C')]), []);
  console.log('GROUP CHAT OK: task, relay, settlement, ambiguity, statuses, truncation, visibility');
}

// v14 — DSH's real public Chat projection never labels agent input as `user`.
// Non-human input-message rows are `context` or, when they wake a turn, `turn-trigger`.
{
  const roster = [
    { id: 'lead', sessionId: 'session-root', name: 'DeepSeek', agentName: 'lead' },
    { id: 'agent-C', sessionId: 'child-C', name: 'GPT', agentName: 'writer', parentSessionId: 'session-root' },
  ];
  const time = 1000;
  const projected = (owner, nodes) => {
    const map = new Map(nodes.map((node, i) => [String(i), { ...node, data: { time: time + i, ...node.data } }]));
    return runtime.normalizeChibiLedger({ nodes: map, order: [...map.keys()] }, {}).records.map(r => ({ ...r, _member: owner, _key: owner + r.id }));
  };
  const input = (kind, blocks, source) => ({ kind, data: { content: blocks.map(text => ({ type: 'text', text })), source } });
  const relay = (kind, text, extra = '') => input(kind, ['Agent lead sent a message: ', text + extra], { kind: 'agent-message', form: 'relay', senderSessionId: 'session-root' });
  const call = (name, args, output = 'ok') => ({ kind: 'tool-call', data: { root: { kind: 'tool-result', callId: name, call: { name, argsRaw: JSON.stringify(args) }, content: [{ type: 'text', text: output }], isError: false } } });
  const reply = text => ({ kind: 'assistant-step', data: { status: 'settled', blocks: [{ kind: 'text', text }, { kind: 'reasoning', text: 'private' }] } });
  const closing = (text, stopReason = 'completed') => input('context', ['Background subagent writer finished.', 'Its closing message:', text, 'Structured result: {}'], { kind: 'subagent-settled', form: 'notice', senderSessionId: 'child-C', stopReason });
  const omitted = input('turn-trigger', ['Background subagent writer finished.', 'It sent you a message just before finishing, so its closing message is omitted.'], { kind: 'subagent-settled', form: 'notice', senderSessionId: 'child-C', stopReason: 'completed' });

  // A waking relay is a turn-trigger; a relay admitted mid-turn is a context row.
  assert.equal(projected('agent-C', [relay('turn-trigger', 'inspect')])[0].chat.type, 'relay');
  assert.equal(projected('agent-C', [relay('context', 'inspect')])[0].chat.type, 'relay');
  assert.deepEqual(projected('agent-C', [input('context', ['<skill>private instructions</skill>'], { kind: 'agent-instructions' })]), []);
  const human = input('user', ['hello'], { kind: 'user' });
  assert.equal(projected('lead', [human])[0].chat.type, 'user');
  assert.equal(projected('lead', [human])[0].kind, 'user');

  // Task + the child's waking echo: one bubble, never a duplicate prompt.
  const task = call('subagent', { name: 'writer', prompt: 'inspect' }, 'started subagent writer');
  const wake = relay('turn-trigger', 'inspect', '\n\nYour final answer is delivered automatically if you stop.');
  const relayLedger = projected('agent-C', [wake]);
  assert.equal(relayLedger.length, 1);
  assert.equal(relayLedger[0].chat.sender, 'session-root');
  const rows = runtime.normalizeChibiGroupChat([...projected('lead', [task]), ...relayLedger], roster);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].type, rows[0].from, rows[0].to, rows[0].body, rows[0].linked.length], ['task', 'lead', 'agent-C', 'inspect', 1]);

  // A queued relay arrives later than 30 s; it stays a sender-attributed echo of the one outgoing task.
  const late = projected('agent-C', [relay('context', 'inspect')].map(node => ({ ...node, data: { ...node.data, time: time + 90000 } })));
  assert.equal(late[0].chat.sender, 'session-root');
  assert.equal(late[0].chat.body, 'inspect');
  const lateRows = runtime.normalizeChibiGroupChat([...projected('lead', [task]), ...late], roster);
  assert.equal(lateRows.length, 1, 'a slow queued echo must not duplicate its one task bubble');
  assert.equal(lateRows[0].linked.length, 1);
  // Identical sends are still both kept; only their relay echo is folded.
  const twoSends = runtime.normalizeChibiGroupChat([
    ...projected('agent-C', [call('send_message', { agent: 'lead', message: 'halfway' }), call('send_message', { agent: 'lead', message: 'halfway' })]),
    ...projected('lead', [input('context', ['Agent writer sent a message: ', 'halfway'], { kind: 'agent-message', form: 'relay', senderSessionId: 'child-C' })]),
  ], roster);
  assert.equal(twoSends.length, 3);
  assert.equal(twoSends.filter(row => row.type === 'send').length, 2);

  // Mid-turn feedback keeps the real sender id instead of becoming a human message.
  const note = projected('agent-C', [relay('context', 'halfway')]);
  assert.deepEqual([note[0].chat.type, note[0].chat.sender, note[0].chat.body], ['relay', 'session-root', 'halfway']);
  assert.equal(note[0].kind, 'user');

  // A normal closing notice is a system return; its text coalesces with the child's own final reply.
  const settled = runtime.normalizeChibiGroupChat([...projected('agent-C', [reply('halfway')]), ...projected('lead', [closing('halfway')])], roster);
  assert.equal(settled.length, 1);
  assert.deepEqual([settled[0].type, settled[0].from, settled[0].to, settled[0].body, settled[0].result, settled[0].linked.length], ['reply', 'agent-C', 'lead', 'halfway', true, 1]);
  // When the child already sent its last message, the omitted closing notice only marks that delivery as final.
  const sent = runtime.normalizeChibiGroupChat([...projected('agent-C', [call('send_message', { agent: 'lead', message: 'halfway' })]), ...projected('lead', [omitted])], roster);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].type, sent[0].from, sent[0].to, sent[0].result, sent[0].linked.length], ['send', 'agent-C', 'lead', true, 1]);
  for (const stopReason of ['aborted', 'max-tokens', 'refusal', 'error']) {
    const abnormal = runtime.normalizeChibiLedger({ nodes: new Map([['0', { ...closing('halfway', stopReason), data: { ...closing('halfway', stopReason).data, time } }]]), order: ['0'] }, {}).records;
    assert.equal(runtime.normalizeChibiGroupChat([...projected('agent-C', [reply('halfway')]), ...abnormal.map(r => ({ ...r, _member: 'lead', _key: 'lead' + r.id }))], roster)[0].status, stopReason === 'aborted' ? 'interrupted' : 'failed');
  }
  console.log('REAL CHAT SHAPES OK: context/turn-trigger relays keep senders, tasks and results');
}

// v12 — deterministic selection, not catalog mutation or session control.
{
  const plan = runtime.planChibiSeats, update = runtime.chibiUpdateSeatActivity;
  const crew = Array.from({length: 9}, (_, i) => ({ id: i ? 'a' + i : 'lead', name: 'Model ' + i, sessionId: 's' + i, status: 'idle' }));
  const ids = rows => rows.map(m => m.id);
  const first = crew.slice(0, 7);
  assert.deepEqual(plan([]).visible, []);
  assert.deepEqual(plan(first).visible, first);
  assert.deepEqual(plan(crew).visible, first);
  assert.deepEqual(ids(plan(crew).offstage), ['a7', 'a8']);
  const pins = new Set(['lead', 'gone', 'a8']);
  const pinned = plan(crew, {pins});
  assert.deepEqual(ids(pinned.visible), ['lead','a1','a2','a3','a4','a5','a8']);
  assert.deepEqual([...pinned.pins], ['a8']);
  pins.delete('a8');
  assert.deepEqual(plan(crew, {pins}).visible, first);
  assert.deepEqual([...plan(crew, {pins: new Set(ids(crew).reverse())}).pins], ids(first.slice(1)));
  crew[1].status = 'done';
  crew[8].status = 'working';
  const initial = update(crew, undefined, 100);
  assert.equal(initial.get('a1').lastActiveAt, undefined);
  assert.equal(initial.get('a8').lastActiveAt, 100);
  assert.deepEqual(ids(plan(crew, {activity: initial, now: 101}).visible), ['lead','a2','a3','a4','a5','a6','a8']);
  const continued = update(crew, initial, 4000);
  assert.equal(continued.get('a8').lastActiveAt, 100);
  crew[8].status = 'done';
  const finished = update(crew, continued, 5000);
  assert.equal(finished.get('a8').lastActiveAt, 5000);
  const later = update(crew, finished, 29999);
  assert.equal(later.get('a8').lastActiveAt, 5000);
  assert.equal(plan(crew, {activity: later, now: 29999}).visible.at(-1).id, 'a8');
  assert.equal(plan(crew, {activity: later, now: 30000}).visible.at(-1).id, 'a7');
  for (const m of crew.slice(1)) m.status = 'working';
  const incumbents = new Set(ids(crew.slice(3)));
  assert.deepEqual(ids(plan(crew, {incumbents}).visible), ['lead', ...incumbents]);
  crew[4].status = 'done';
  assert.deepEqual(ids(plan(crew, {incumbents}).visible), ['lead','a1','a3','a5','a6','a7','a8']);
  assert.deepEqual(ids(plan(crew, {incumbents, pins: new Set(['a4'])}).visible), ['lead', ...incumbents]);
  const rows = runtime.normalizeChibiGroupChat([
    { kind:'tool', toolName:'send_message', payload:'{"agent":"a8","message":"review"}', _member:'lead' },
    { kind:'user', chat:{ type:'relay', sender:'s8', body:'done' }, _member:'lead' },
  ], crew);
  assert.equal(rows[0].to, 'a8');
  assert.equal(rows[1].from, 'a8');
  console.log('SEATING OK: seven seats, catalog order, fixed seats, activity, grace, incumbents, offstage identities');
}

// v13: resting is a display choice, not a stopped or deleted session.
{
  const crew = Array.from({length: 10}, (_, i) => ({ id: i ? 'm' + i : 'lead', status: i === 1 ? 'done' : 'idle' }));
  const resting = new Set(['lead','m1','m9','missing']);
  const pins = new Set(['m1','m8']);
  const plan = runtime.planChibiSeats(crew, { resting, pins });
  assert.deepEqual([...plan.resting], ['m1','m9']);
  assert.deepEqual([...plan.pins], ['m8']);
  assert.deepEqual(plan.visible.map(m => m.id), ['lead','m2','m3','m4','m5','m6','m8']);
  assert.deepEqual(plan.offstage.map(m => m.id), ['m7']);
  const alone = runtime.planChibiSeats(crew, { resting: new Set(crew.map(m => m.id)) });
  assert.deepEqual(alone.visible, [crew[0]]);
  assert.deepEqual(alone.offstage, []);
  crew[9].status = 'working';
  const wake = runtime.planChibiSeats(crew, { resting: plan.resting, pins: plan.pins });
  assert.deepEqual([...wake.resting], ['m1']);
  assert.ok(wake.visible.includes(crew[9]) && !wake.pins.has('m9'));
  wake.resting.delete('m1');
  const recall = runtime.planChibiSeats(crew, { resting: wake.resting, pins: wake.pins });
  assert.ok(recall.offstage.includes(crew[1]) && !recall.pins.has('m1'));
  console.log('REST OK: lead protected, resting excludes pins and standby, automatic wake, manual recall');
}

// v15 — presentation state outlives a feature-tab unmount, and subagents opt in with [studio].
{
  const store = runtime.createChibiUiStateStore();
  const first = store.forSession('root-A');
  first.panelOpen = true; first.memberId = 'glm'; first.seatPins = new Set(['gpt']); first.seatResting = new Set(['claude']);
  first.seatActivity = new Map([['gpt', { status: 'done', lastActiveAt: 123 }]]);
  assert.equal(store.forSession('root-A'), first, 'remounting the same conversation keeps the exact uiState object');
  assert.deepEqual([...first.seatPins], ['gpt']);
  assert.deepEqual([...first.seatResting], ['claude']);
  const other = store.forSession('root-B');
  assert.notEqual(other, first, 'another conversation gets fresh pins/rest state');
  assert.deepEqual(other, { panelOpen: false, memberId: null });
  assert.equal(other.seatResting, undefined);
  const back = store.forSession('root-A');
  assert.notEqual(back, first, 'switching conversations resets the old conversation state on return');
  assert.deepEqual(back, { panelOpen: false, memberId: null });

  const rootId = 'root', kidId = 'kid-a', grandId = 'grand', helperId = 'helper', memId = 'mnemon-write', oldId = 'old', extId = 'ext', untaggedId = 'untagged-parent', hiddenId = 'hidden-grand', lateTagId = 'late-tag';
  const list = {
    byId: {
      [kidId]: { projectionValues: { modelSelection: { lastUsed: { provider: 'moyu', model: 'gpt-6.3-astra' } } } },
      [grandId]: { projectionValues: { modelSelection: { lastUsed: { provider: 'moyu', model: 'glm-5.3-flash' } } } },
      [lateTagId]: {},
    },
    projectionsBySession: {
      [rootId]: { values: { subagentCatalog: [
        { id: kidId, name: 'worker', label: '[studio] 实现工作室改动', mode: 'continuable' },
        { id: memId, name: 'mnemon-writer', label: 'Mnemon remember', mode: 'continuable' },
        { id: oldId, name: 'old-worker', label: '以前没打标的任务', mode: 'continuable' },
        { id: extId, name: 'external', label: '[studio] external', mode: 'external' },
        { id: untaggedId, name: 'memory-helper', label: '记忆整理', mode: 'continuable' },
        { id: lateTagId, name: 'late-tagger', label: '任务里才写着 [studio]', mode: 'continuable' },
      ] } },
      [kidId]: { values: { subagentCatalog: [
        { id: grandId, name: 'nested-reviewer', label: '  [STUDIO]   嵌套验收  ', mode: 'one-shot' },
        { id: helperId, name: 'local-helper', label: 'local helper', mode: 'continuable' },
      ] } },
      [untaggedId]: { values: { subagentCatalog: [{ id: hiddenId, name: 'nested-not-listed', label: '[studio] nested', mode: 'one-shot' }] } },
    },
  };
  const live = runtime.deriveChibiLiveRoster({ list, statuses: { get: () => undefined }, sessionId: rootId, modelSelection: { lastUsed: { provider: 'deepseek-official', model: 'deepseek-chat' } }, t: key => key });
  assert.equal(live.live, true);
  assert.deepEqual(live.roster.map(m => m.id), ['lead', 'agent-' + kidId, 'agent-' + grandId]);
  assert.deepEqual(live.roster.map(m => m.name), ['DeepSeek', 'worker', 'nested-reviewer']);
  assert.deepEqual(live.roster.map(m => m.role), ['role.liveLead', 'GPT · 实现工作室改动', 'GLM · 嵌套验收']);
  assert.deepEqual(live.roster.map(m => m.parentSessionId), [undefined, rootId, kidId]);
  assert.equal(live.roster[2].mode, 'one-shot');
  assert.equal(live.totalMembers, 3, 'untagged helpers, old agents, external entries and pruned subtrees do not count');
  console.log('UI STATE + STUDIO TAG OK: same-view remount keeps pins/rest, other session resets, only [studio] children join');
}

// v19 — crew chat renders a deliberately tiny Markdown subset, escaped and origin-restricted.
{
  const rich = runtime.chibiCrewRichText, safe = runtime.chibiSafeCrewUrl;
  assert.equal(rich(''), '');
  assert.equal(rich('1 < 2 & **重点** <b>x</b>'), '1 &lt; 2 &amp; <strong>重点</strong> &lt;b&gt;x&lt;/b&gt;');
  assert.equal(rich('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(rich('看 `a < b && **x**` 和 **真的粗体**'), '看 <code class="crew-code">a &lt; b &amp;&amp; **x**</code> 和 <strong>真的粗体</strong>');
  const link = rich('读 [说明 <script>](https://example.com/doc?q=1&x="y")');
  assert.ok(link.includes('<a class="crew-link" href="https://example.com/doc?q=1&amp;x=&quot;y&quot;" target="_blank" rel="noopener noreferrer">说明 &lt;script&gt;</a>'), link);
  assert.ok(!link.includes('<script>'));
  const evil = rich('[点我](javascript:alert(1)) [数据](data:image/png;base64,AAAA) [坏图](data:image/svg+xml;base64,PHN2Zz4=) ![svg](data:image/svg+xml,<svg/onload=alert(1)>) ![js](javascript:alert(1))');
  assert.ok(!evil.includes('<a') && !evil.includes('<img') && evil.includes('javascript:alert(1)') && evil.includes('data:image/svg+xml'), evil);
  assert.equal(safe('  <HTTPS://example.com/a> ', false), 'HTTPS://example.com/a');
  assert.equal(safe('data:image/svg+xml;base64,AAAA', true), '');
  assert.equal(safe('data:text/html;base64,AAAA', true), '');
  const remote = rich('![头像 <x>](https://img.example/a.png)');
  assert.equal(remote, '<button type="button" class="crew-img-load" data-remote-image="https://img.example/a.png" data-remote-alt="头像 &lt;x&gt;" title="Load external image"><span aria-hidden="true">▧</span><span>Load external image</span></button>', remote);
  assert.ok(!remote.includes('<img') && !remote.includes('src=') && !remote.includes('href='), 'remote image placeholder must stay inert until clicked');
  const otherApproval = rich('![x](https://img.example/a.png)', '加载', new Set(['https://img.example/other.png']));
  assert.ok(otherApproval.startsWith('<button type="button" class="crew-img-load"') && !otherApproval.includes('<img') && !otherApproval.includes('src='), 'other approvals must not load this URL');
  const loadedRemote = rich('![头像 <x>](https://img.example/a.png)', '加载', new Set(['https://img.example/a.png']));
  assert.ok(loadedRemote.includes('<a class="crew-img-link" href="https://img.example/a.png" target="_blank" rel="noopener noreferrer"><img class="crew-img" src="https://img.example/a.png" alt="头像 &lt;x&gt;" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a>'), loadedRemote);
  assert.ok(!rich('![x](javascript:alert(1))').includes('crew-img-load'), 'unsafe schemes never become a load button');
  assert.equal(rich('![x](https://img.example/a.png)', '加载').includes('src='), false, 'approval does not come from the label');
  const inline = rich('![dot](data:image/png;base64,iVBORw0KGgo=)');
  assert.ok(inline.includes('<span class="crew-img-link"><img class="crew-img" src="data:image/png;base64,iVBORw0KGgo="') && !inline.includes('<a ') && !inline.includes('href='), inline);
  assert.equal(safe('data:image/webp;base64, AAAA\n', true), 'data:image/webp;base64,AAAA');
  assert.equal(safe('data:image/jpeg;base64,AAAA', true), 'data:image/jpeg;base64,AAAA');
  assert.equal(safe('data:image/gif;base64,AAAA', true), 'data:image/gif;base64,AAAA');
  const bare = rich('看 https://example.com/a?b=1。 后文 **粗**');
  assert.ok(bare.includes('<a class="crew-link" href="https://example.com/a?b=1" target="_blank" rel="noopener noreferrer">https://example.com/a?b=1</a>。 后文 <strong>粗</strong>'), bare);
  const quoted = rich('[x](https://e.com/" onmouseover="alert(1))');
  assert.ok(!quoted.includes('" onmouseover="') && !quoted.includes('href="https://e.com/&quot; onmouseover') && quoted.includes('&quot; onmouseover=&quot;'), quoted);
  const quotedUrl = rich('[x](https://e.com/"onmouseover="alert(1))');
  assert.ok(quotedUrl.includes('href="https://e.com/&quot;onmouseover=&quot;alert(1') && quotedUrl.includes('>x</a>') && !quotedUrl.includes('onmouseover="alert'), quotedUrl);
  console.log('CREW RICH TEXT OK: escaped HTML/bold/code, http(s) links/images, raster data images only, punctuation trim');
}

// v16 — quiet non-working members retire after the TTL; working lead/agents never do.
{
  const update = runtime.chibiUpdateQuietSince, plan = runtime.planChibiArchive, TTL = runtime.CHIBI_ARCHIVE_MS;
  assert.equal(TTL, 5 * 60 * 1000);
  const crew = [
    { id: 'lead', status: 'working' },
    { id: 'a', status: 'done' },
    { id: 'b', status: 'working' },
    { id: 'c', status: 'idle' },
  ];
  const ids = rows => rows.map(m => m.id);
  const q0 = update(crew, undefined, 1000);
  assert.deepEqual([...q0.keys()], ['a', 'c'], 'only non-lead non-working members hold a quiet clock');
  assert.deepEqual(q0.get('a'), { status: 'done', since: 1000 });
  const p0 = plan(crew, { quiet: q0, now: 1000 });
  assert.deepEqual(ids(p0.active), ['lead', 'a', 'b', 'c']);
  assert.equal(p0.archived.size, 0);
  assert.equal(p0.dueAt, 1000 + TTL);
  // Same status across rebuilds keeps the clock; a status change restarts it.
  const q1 = update(crew, q0, 2000);
  assert.equal(q1.get('a').since, 1000);
  crew[3].status = 'done';
  const q2 = update(crew, q1, 3000);
  assert.equal(q2.get('a').since, 1000);
  assert.equal(q2.get('c').since, 3000);
  const pEarly = plan(crew, { quiet: q2, now: 1000 + TTL - 1 });
  assert.equal(pEarly.archived.size, 0);
  assert.equal(pEarly.dueAt, 1000 + TTL, 'the earliest due member drives the wake-up timer');
  // Old archived entries: lead never archived, working member auto-recalled,
  // vanished member dropped, and a due quiet member is archived now.
  const archivedBefore = new Map([['lead', { at: 5 }], ['b', { at: 5 }], ['gone', { at: 5 }]]);
  const pDue = plan(crew, { quiet: q2, now: 1000 + TTL, archived: archivedBefore });
  assert.deepEqual(ids(pDue.active), ['lead', 'b', 'c']);
  assert.deepEqual([...pDue.archived.keys()], ['a']);
  assert.deepEqual(pDue.restored.sort(), ['b', 'gone']);
  assert.equal(pDue.archived.get('a').at, 1000 + TTL);
  assert.equal(pDue.dueAt, 3000 + TTL);
  const pAll = plan(crew, { quiet: q2, now: 3000 + TTL, archived: pDue.archived });
  assert.deepEqual(ids(pAll.active), ['lead', 'b']);
  assert.deepEqual([...pAll.archived.keys()], ['a', 'c']);
  assert.equal(pAll.dueAt, null, 'working members and already archived ones schedule no timer');
  // Manual recall: delete from archived and restart that member's quiet clock.
  const recalled = new Map(pAll.archived);
  recalled.delete('a');
  const quiet = new Map(q2); quiet.set('a', { status: 'done', since: 4000 });
  const pRecall = plan(crew, { quiet, archived: recalled, now: 4001 });
  assert.deepEqual(ids(pRecall.active), ['lead', 'a', 'b']);
  assert.deepEqual([...pRecall.archived.keys()], ['c'], 'recalled member stays active during a fresh TTL');
  assert.equal(pRecall.dueAt, 4000 + TTL);
  // DSH wakes an archived member: next plan auto-recalls it and reports it in restored.
  crew[1].status = 'working';
  const q3 = update(crew, quiet, 5000);
  assert.equal(q3.has('a'), false, 'working members never carry a quiet clock');
  const pWake = plan(crew, { quiet: q3, archived: pAll.archived, now: 5000 });
  assert.ok(ids(pWake.active).includes('a'));
  assert.ok(!pWake.archived.has('a'));
  assert.deepEqual(pWake.restored, ['a']);
  assert.deepEqual([...pWake.archived.keys()], ['c'], 'another archived member stays put');
  // Empty and missing inputs are harmless.
  const empty = plan([], { now: 1 });
  assert.deepEqual(empty, { active: [], archived: new Map(), dueAt: null, restored: [] });
  assert.equal(update(undefined, undefined, 1).size, 0);
  console.log('ARCHIVE PLAN OK: 5-minute quiet TTL, status resets, lead/working protected, auto/mutual recall, earliest wake-up');
}
