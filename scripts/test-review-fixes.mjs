// v21.3 regression suite for the GPT review fixes. Run after build-client.mjs.
// Optional argv[2] = fresh scratch directory for the headless Edge integration pass.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

async function browser() {
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const zh = window.__zh;
  const say = (key, vars) => {
    let value = zh[key] ?? key;
    if (vars) value = value.replace(/\{(\w+)\}/g, (match, name) => vars[name] === undefined ? match : vars[name]);
    return value;
  };
  const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
  const host = () => { const el = document.createElement('main'); el.style.cssText = 'display:block;width:1400px;height:900px'; document.body.appendChild(el); return el; };
  const art = window.__chibiArt;
  const makeEnv = extra => ({ ...art, t: say, lang: 'zh', live: false, tasks: [], uiState: {}, ...extra });

  // A0. v23.6 packaged owner personas: pristine installs show them without
  // dirtying the editor; saved overrides and explicit blank opt-outs win.
  {
    const fields = ['personaDeepseek', 'personaGpt', 'personaGlm', 'personaClaude', 'personaGemini', 'personaQwen', 'personaKimi', 'personaGrok'];
    const D = window.chibiTest.DEFAULT_PERSONAS;
    check(D && fields.every(field => typeof D[field] === 'string' && D[field].includes('-roleKey：') && D[field].includes('-roleDesc：')), 'packaged defaults missing from generated client');
    const hostD = host(), rootD = () => hostD.shadowRoot, inputD = field => rootD().querySelector(`textarea[data-persona-field="${field}"]`);
    const state = window.chibiTest.createChibiPersonaState(D);
    check(fields.every(field => state.drafts[field] === D[field] && state.base[field] === D[field]), 'seeded client state does not equal packaged defaults');
    const calls = [], snapshots = { value: {}, writable: true };
    const form = { getSnapshot() { return { value: { ...snapshots.value }, writable: true }; }, subscribe() { return () => {}; }, mutate(ops) { calls.push(JSON.parse(JSON.stringify(ops))); return Promise.resolve(true); } };
    let dispose = window.boot(hostD, makeEnv({ personaDefaults: D, personaForm: form, personaState: state }));
    rootD().querySelector('#btnPersonas').click();
    check(rootD().querySelectorAll('textarea[data-persona-field]').length === 8, 'default persona editor lacks fields');
    check(fields.every(field => inputD(field).value === D[field]), 'fresh editor did not show packaged owner defaults');
    check(rootD().querySelector('#btnSavePersonas').disabled === true && state.conflicts.size === 0, 'packaged defaults were wrongly treated as unsaved edits');
    dispose();
    snapshots.value = { personaDeepseek: '', personaGpt: '我的 GPT 专属人设', personaGemini: D.personaGemini + '\n额外要求' };
    const migrated = window.chibiTest.createChibiPersonaState(D);
    dispose = window.boot(hostD, makeEnv({ personaDefaults: D, personaForm: form, personaState: migrated }));
    rootD().querySelector('#btnPersonas').click();
    check(inputD('personaDeepseek').value === '' && inputD('personaDeepseek').value === migrated.base.personaDeepseek, 'saved blank opt-out did not override the default');
    check(inputD('personaGpt').value === '我的 GPT 专属人设' && inputD('personaGemini').value === D.personaGemini + '\n额外要求', 'saved custom text did not override packaged defaults');
    check(['personaGlm', 'personaClaude', 'personaQwen', 'personaKimi', 'personaGrok'].every(field => inputD(field).value === D[field]), 'omitted saved fields lost their packaged defaults');
    check(rootD().querySelector('#btnSavePersonas').disabled === true && migrated.conflicts.size === 0, 'existing saved values were mistaken for new dirty edits');
    inputD('personaGemini').focus();
    inputD('personaGemini').value = ''; inputD('personaGemini').dispatchEvent(new Event('input', { bubbles: true }));
    check(rootD().querySelector('#btnSavePersonas').disabled === false, 'clearing a saved custom persona did not enable save');
    rootD().querySelector('#btnSavePersonas').click();
    await tick(30);
    check(calls.length === 1 && calls[0].length === 1 && calls[0][0].op === 'set' && calls[0][0].path[0] === 'personaGemini' && calls[0][0].value === '', 'saving a persona opt-out submitted anything but the changed field');
    check(rootD().querySelector('#personaStatus').textContent === say('personas.saved'), 'explicitly clearing a persona did not report saved');
    dispose();
  }

  // A. Persona editor survives live rebuilds; saves only changed fields and preserves typing during an in-flight save.
  {
    const state = window.chibiTest.createChibiPersonaState();
    const fields = ['personaDeepseek', 'personaGpt', 'personaGlm', 'personaClaude', 'personaGemini', 'personaQwen', 'personaKimi', 'personaGrok'];
    const value = Object.fromEntries(fields.map(field => [field, '']));
    value.personaGpt = 'old gpt'; value.personaClaude = 'old claude';
    const subscribers = new Set(), calls = [], pending = [];
    const form = {
      getSnapshot() { return { value: { ...value }, writable: true }; },
      subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
      notify() { for (const fn of Array.from(subscribers)) fn(); },
      mutate(ops) { calls.push(JSON.parse(JSON.stringify(ops))); return new Promise((resolve, reject) => pending.push({ resolve, reject })); },
    };
    const hostA = host();
    const mount = () => window.boot(hostA, makeEnv({ personaForm: form, personaState: state }));
    const root = () => hostA.shadowRoot;
    const input = field => root().querySelector(`textarea[data-persona-field="${field}"]`);
    const edit = (field, text) => { const el = input(field); el.focus(); el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); };
    let dispose = mount();
    check(subscribers.size === 1, 'persona subscription not installed');
    check(root().querySelector('#btnPersonas').hidden === false, 'persona button hidden with form available');
    root().querySelector('#btnPersonas').click();
    check(root().querySelector('#personaDialog').open, 'persona dialog did not open');
    check(root().querySelectorAll('textarea[data-persona-field]').length === 8, 'need eight persona fields');
    check(input('personaGpt').value === 'old gpt' && input('personaClaude').value === 'old claude', 'initial snapshot not loaded');
    edit('personaGpt', 'my gpt draft');
    check(state.focusField === 'personaGpt', 'focused field not remembered');
    check(root().querySelector('#btnSavePersonas').disabled === false, 'save should enable after editing');
    // A live rebuild disposes runtime and reconstructs its Shadow DOM from scratch.
    dispose();
    dispose = mount();
    check(root().querySelector('#personaDialog').open, 'rebuild closed the persona editor');
    check(input('personaGpt').value === 'my gpt draft' && input('personaClaude').value === 'old claude', 'rebuild lost draft or unrelated field');
    check(root().activeElement === input('personaGpt'), 'rebuild lost focused persona field');
    check(root().querySelector('#btnSavePersonas').disabled === false, 'draft was not recognized after rebuild');
    // An external edit to another field flows in without marking it dirty or replacing GPT's draft.
    value.personaClaude = 'claude from settings'; form.notify();
    check(input('personaClaude').value === 'claude from settings', 'clean field did not follow external snapshot');
    check(input('personaGpt').value === 'my gpt draft', 'external change of another field overwrote draft');
    check(state.conflicts.size === 0, 'different-field update was treated as conflict');
    root().querySelector('#btnSavePersonas').click();
    await tick();
    check(calls.length === 1 && calls[0].length === 1, 'save must submit only changed fields');
    check(calls[0][0].op === 'set' && calls[0][0].path[0] === 'personaGpt' && calls[0][0].value === 'my gpt draft', 'wrong save operation');
    check(root().querySelector('#btnSavePersonas').disabled === true && root().querySelector('#personaStatus').textContent === say('personas.saving'), 'saving state not shown');
    // Keep typing while the request is pending, then rebuild again before the request resolves.
    edit('personaGpt', 'my gpt draft v2');
    dispose();
    dispose = mount();
    check(input('personaGpt').value === 'my gpt draft v2', 'new typing lost during in-flight save + rebuild');
    check(root().querySelector('#personaStatus').textContent === say('personas.saving'), 'in-flight save state lost across rebuild');
    value.personaGpt = 'my gpt draft'; form.notify(); // own save echo arrives
    check(input('personaGpt').value === 'my gpt draft v2' && state.conflicts.size === 0, 'own save echo replaced newer typing or caused conflict');
    pending.shift().resolve(true);
    await tick(30);
    check(state.saving === false && state.base.personaGpt === 'my gpt draft', 'successful save did not advance baseline');
    check(input('personaGpt').value === 'my gpt draft v2', 'newer typing lost after old save succeeded');
    check(root().querySelector('#personaStatus').textContent === say('personas.savedPartial'), 'must not claim all changes saved while newer text is dirty');
    check(root().querySelector('#btnSavePersonas').disabled === false, 'save disabled despite newer unsaved text');
    // A conflicting same-field outside update requires an explicit choice and blocks saving meanwhile.
    value.personaGpt = 'external gpt'; form.notify();
    check(state.conflicts.has('personaGpt') && input('personaGpt').value === 'my gpt draft v2', 'same-field external change not preserved as conflict');
    check(root().querySelector('[data-persona-conflict="personaGpt"]').hidden === false, 'conflict controls hidden');
    check(root().querySelector('#personaStatus').textContent === say('personas.conflictHint'), 'conflict hint missing');
    check(root().querySelector('#btnSavePersonas').disabled === true, 'save must block while conflict unresolved');
    const conflictBefore = calls.length;
    root().querySelector('[data-persona-adopt="personaGpt"]').click();
    check(input('personaGpt').value === 'external gpt' && state.conflicts.size === 0, 'adopting external value failed');
    check(root().querySelector('[data-persona-conflict="personaGpt"]').hidden === true, 'resolved conflict controls still visible');
    check(calls.length === conflictBefore && root().querySelector('#btnSavePersonas').disabled === true, 'resolved clean form should be idle');
    edit('personaGpt', 'mine after external');
    check(root().querySelector('#btnSavePersonas').disabled === false && root().querySelector('#personaStatus').textContent === say('personas.unsaved'), 'fresh edit after conflict not dirty');
    root().querySelector('#btnSavePersonas').click(); await tick();
    check(calls.length === 2 && calls[1].length === 1 && calls[1][0].value === 'mine after external', 'second save did not submit only the new value');
    // Sequential fallback failure must keep the unsaved draft and report failure.
    pending.shift().reject(Error('denied')); await tick(30);
    check(state.saving === false && state.drafts.personaGpt === 'mine after external', 'failed save lost draft or stuck busy');
    check(root().querySelector('#personaStatus').textContent === say('personas.saveFailed'), 'failed save not reported');
    check(root().querySelector('#btnSavePersonas').disabled === false, 'save not retryable after failure');
    dispose();
    check(subscribers.size === 0, 'persona subscription leaked after dispose');
  }

  // B. Reduced motion skips painted WAAPI overlays but still runs the completion/message callbacks.
  {
    const hostB = host();
    const roster = [{ id: 'lead', name: 'DeepSeek', sessionId: 'root', status: 'idle' }, { id: 'gpt', name: 'GPT', status: 'done' }, { id: 'glm', name: 'GLM', status: 'idle' }];
    const text = 'quiet motion bubble '.repeat(8);
    const dispose = window.boot(hostB, makeEnv({ roster, reduceMotion: true, liveEvents: [
      { type: 'done', id: 'gpt', name: 'GPT' },
      { type: 'message-user', id: 'm1', text },
      { type: 'task-assigned', from: 'lead', to: 'glm', subject: 'S' },
    ] }));
    const root = hostB.shadowRoot;
    await tick(1150);
    check(root.querySelector('#eventText').textContent === say('event.liveDone', { name: 'GPT' }), 'reduced-motion completion callback did not run');
    check(root.querySelector('#actor-gpt').dataset.state === 'done', 'completed actor did not settle in done state');
    check(root.querySelectorAll('.confetti,.paper-plane,.task-fly').length === 0, 'reduced motion still painted confetti/planes/task cards');
    await tick(1150);
    const leadBubble = root.querySelector('#actor-lead .bubble');
    check(leadBubble.classList.contains('show') && leadBubble.textContent === text, 'reduced-motion paper-plane callback lost its speech');
    check(root.querySelectorAll('.confetti,.paper-plane,.task-fly').length === 0, 'reduced motion painted a paper plane');
    await tick(4500);
    check(root.querySelector('#eventText').textContent === say('event.liveTask', { subject: 'S', to: 'GLM' }), 'reduced-motion task callback did not run: ' + root.querySelector('#eventText').textContent);
    check(root.querySelectorAll('.confetti,.paper-plane,.task-fly').length === 0, 'reduced motion painted a task card');
    dispose();
  }

  // C. When WAAPI is unavailable/throws, the underneath sprite layer still advances with the visible frame.
  {
    const hostC = host();
    const original = Element.prototype.animate;
    Element.prototype.animate = function () { throw Error('WAAPI unavailable'); };
    let dispose;
    try {
      dispose = window.boot(hostC, makeEnv({ reduceMotion: false }));
      let sawBlink = false, mismatches = 0;
      const inspect = () => {
        for (const actor of Array.from(hostC.shadowRoot.querySelectorAll('.actor'))) {
          const front = actor.querySelector('.sprite-front'), under = actor.querySelector('.sprite-under');
          if (front.dataset.frame === '1') sawBlink = true;
          if (front.dataset.frame !== undefined && under.dataset.frame !== front.dataset.frame) mismatches++;
        }
      };
      const timer = setInterval(inspect, 10);
      await tick(5200);
      clearInterval(timer); inspect();
      check(sawBlink, 'fallback test never observed a natural blink frame');
      check(mismatches === 0, 'sprite-under kept stale frame when WAAPI fallback ran');
    } finally {
      Element.prototype.animate = original;
      if (dispose) dispose();
    }
  }

  // E. A pending completion that crosses a rebuild is dropped if that member has since gone back to work.
  {
    const hostE = host();
    const base = Date.now();
    const queue = {
      items: [
        { type: 'done', id: 'gpt', name: 'GPT', notBefore: base + 260, cueId: 'cue-old', queuedAt: base },
        { type: 'done', id: 'glm', name: 'GLM', notBefore: base + 280, cueId: 'cue-fresh', queuedAt: base },
      ], nextId: 3, nextAt: base + 280, runningUntil: 0,
    };
    let dispose = window.boot(hostE, makeEnv({ reduceMotion: true, cueQueue: queue, roster: [
      { id: 'lead', name: 'DeepSeek', status: 'idle' }, { id: 'gpt', name: 'GPT', status: 'done' }, { id: 'glm', name: 'GLM', status: 'done' },
    ] }));
    // Rebuild as if GPT started working again before its old celebration began; GLM is still legitimately done.
    dispose();
    check(queue.items.length === 2, 'pending cues should survive the immediate dispose');
    dispose = window.boot(hostE, makeEnv({ reduceMotion: true, cueQueue: queue, roster: [
      { id: 'lead', name: 'DeepSeek', status: 'idle' }, { id: 'gpt', name: 'GPT', status: 'working' }, { id: 'glm', name: 'GLM', status: 'done' },
    ] }));
    const root = hostE.shadowRoot;
    await tick(1100);
    check(root.querySelector('#actor-gpt').dataset.state === 'working', 'stale done cue changed a working member');
    check(root.querySelector('#actor-glm').dataset.state === 'done' && root.querySelector('#eventText').textContent === say('event.liveDone', { name: 'GLM' }), 'fresh done cue for another member was lost');
    check(queue.items.length === 0, 'stale/fresh completion cues were not consumed');
    check(root.querySelectorAll('.confetti,.paper-plane,.task-fly').length === 0, 'cue test unexpectedly painted reduced-motion overlays');
    dispose();
  }

  // D. Team totals include off-stage readers; remote chat images stay inert until explicitly clicked.
  {
    const hostD = host();
    const roster = [{ id: 'lead', name: 'DeepSeek', sessionId: 'root', status: 'idle', agentName: 'lead' }];
    for (let i = 1; i <= 7; i++) roster.push({ id: 'agent-a' + i, name: 'Agent ' + i, sessionId: 'a' + i, agentName: 'a' + i, parentSessionId: 'root', status: 'idle', role: 'Helper' });
    const remoteUrl = 'https://img.invalid/pixel.png';
    const watchers = new Map();
    const now = Date.now();
    const inspectSession = (sid, onChange) => {
      watchers.set(sid, onChange);
      return {
        getSnapshot() {
          return {
            state: 'ready', ledger: { records: sid === 'a1' ? [{ id: 'remote-1', kind: 'assistant', status: 'done', time: now, text: 'picture ![pixel](' + remoteUrl + ')' }] : [] },
            work: { phase: 'thinking', counts: { toolRunning: 1, toolDone: 2, toolFailed: 0 }, usage: { totalTokens: 100 } },
          };
        },
        release() {},
      };
    };
    const dispose = window.boot(hostD, makeEnv({ live: true, roster, inspectSession, uiState: {} }));
    const root = hostD.shadowRoot;
    await tick(60);
    check(root.querySelectorAll('.actor').length === 7, 'expected seven visible actors');
    check(!root.querySelector('#actor-agent-a7'), 'last member should be offstage for this fixture');
    check(root.querySelector('#statRunningTools').textContent.includes('8'), 'team tool count omitted offstage reader: ' + root.querySelector('#statRunningTools').textContent);
    check(root.querySelector('#statTeamTokens').textContent.includes('800'), 'team token total omitted offstage reader: ' + root.querySelector('#statTeamTokens').textContent);
    const load = root.querySelector('.crew-img-load');
    check(!!load && load.dataset.remoteImage === remoteUrl, 'remote chat image did not render as an inert loader');
    check(!load.querySelector('img') && !root.querySelector(`img[src="${remoteUrl}"]`), 'remote image was auto-loaded before click');
    load.click();
    const link = root.querySelector('.crew-img-link');
    const loaded = link && link.querySelector('img');
    check(!!loaded && loaded.getAttribute('src') === remoteUrl && link.getAttribute('href') === remoteUrl, 'explicit click did not create the remote image');
    check(link.target === '_blank' && link.rel === 'noopener noreferrer' && loaded.getAttribute('referrerpolicy') === 'no-referrer', 'loaded remote image lost link/privacy attributes');
    check(!root.querySelector('.crew-img-load'), 'loader button remained after explicit approval');
    // Re-rendering after the click remembers the approved URL instead of replacing it with another placeholder.
    watchers.get('a1')?.();
    await tick(120);
    check(!!root.querySelector(`.crew-img-link img[src="${remoteUrl}"]`) && !root.querySelector('.crew-img-load'), 'approved remote image reverted to placeholder after ledger refresh');
    dispose();
  }
}

if (process.argv[2]) {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const bundle = fs.readFileSync(path.join(root, 'client.js'), 'utf8');
  const zh = JSON.parse(fs.readFileSync(path.join(root, 'src', 'client', 'locales.json'), 'utf8')).zh;
  const dir = path.resolve(process.argv[2]); fs.mkdirSync(dir, { recursive: true });
  const test = path.join(dir, 'test.html');
  // Expose only what the raw harness needs; production code itself runs unchanged.
  const exposed = bundle.replace('const FEIYU_COMPOSER_MATCH', 'window.boot=bootStudio;window.__chibiArt={assets:ASSETS,background:BACKGROUND,desks:DESKS,icon:BRAND_ICON};window.chibiTest={createChibiPersonaState,DEFAULT_PERSONAS};const FEIYU_COMPOSER_MATCH').replace(/<\/script/gi, '<\\/script');
  fs.writeFileSync(test, `<!doctype html><meta charset=utf-8><body><pre id="result">WAIT</pre><script>window.__ModuleLoader__={load(mod){window.factory=mod.factory}};window.__zh=${JSON.stringify(zh)};${exposed}
  window.factory(function(){ return {}; });
  (${browser.toString()})().then(()=>document.getElementById('result').textContent='PASS',e=>document.getElementById('result').textContent='FAIL '+(e&&e.stack||e));
  </script></body>`);
  const edge = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const result = spawnSync(edge, ['--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu', '--user-data-dir=' + path.join(dir, 'edge'), '--window-size=1440,1000', '--virtual-time-budget=20000', '--dump-dom', test], { encoding: 'utf8', maxBuffer: 45e6, timeout: 45000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error('Edge exited ' + result.status + ': ' + String(result.stderr || '').slice(-800));
  const answer = result.stdout.match(/<pre id="result">(.*?)<\/pre>/s)?.[1];
  if (answer !== 'PASS') throw Error(String(answer || 'no harness result').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').slice(0, 2200));
  console.log('REVIEW FIXES UI OK: packaged defaults, saved overrides and blank opt-out, persona draft/focus survives rebuilds, per-field save + conflict + partial-save status, stale done cues dropped, reduced-motion callbacks without paint, WAAPI fallback sync, offstage totals, click-to-load remote images');
}
