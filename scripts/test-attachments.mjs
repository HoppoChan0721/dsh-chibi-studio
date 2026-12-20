// Run after build-client.mjs. Pass a fresh scratch directory for an optional Edge DOM smoke test.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const bundle = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
function fixture(factory) {
  const plugin = factory(() => ({}));
  const calls = [], requests = [], uploads = {}, live = new Map(), listeners = new Set();
  const state = { released: 0, retained: 0, count: 0, ok: false, begun: 0, abandoned: 0 };
  const notify = () => listeners.forEach(fn => fn());
  const conversation = {
    fileUploads: { getSnapshot: () => uploads, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } },
    createDrafts(target, files, uploadImages) {
      if (uploadImages !== (target === 'root') || target === 'locked') throw new Error('invalid upload');
      return files.map(file => {
        const id = String(++state.count), image = file.type === 'image/png';
        if (!image || uploadImages) uploads[id] = { status: 'uploading', loaded: 5, total: 10 };
        const item = { id, kind: image ? 'image' : 'file', file, previewUrl: image ? URL.createObjectURL(file) : undefined };
        live.set(id, item); return item;
      });
    },
    retryFileUpload(target, id) { uploads[id] = { status: 'uploading', loaded: 0 }; notify(); },
    releaseDraftAttachment(id) {
      const item = live.get(id);
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      live.delete(id); delete uploads[id]; notify();
    },
    async serializeDraftAttachments(ids) {
      if (state.fail) throw Error('encode');
      return { attachments: ids.map(id => ({ type: live.get(id)?.kind || 'image', id })) };
    },
  };
  const binding = { session: {
    beginSubmission(input) {
      if (input.mode !== 'queue' || typeof input.text !== 'string' || !Array.isArray(input.attachments)) throw Error('invalid submission');
      const requestId = 'request-' + (++state.begun);
      return { requestId, abandon() { state.abandoned++; } };
    },
    prompt(content, mode, _signal, requestId) {
      calls.push({ content, mode }); requests.push(requestId);
      return state.pending || { ok: state.ok, error: { message: '<bad>' } };
    },
  } };
  let view;
  plugin.apply({
    get(key) { if (key === 'conversation') return conversation; if (key === 'configForms') return undefined; throw Error(key); },
    effect() {}, locale: { bind() { return key => key; } },
    slots: { inject(name, fn) { fn(); }, register(options) { view = options; } },
    uiConversation: { binding: () => ({ target() {} }) }, uiSession: {},
    sessions: {
      subagentAddress: id => id === 'root' ? undefined : { mode: id === 'locked' ? 'external' : 'continuable' },
      binding: () => state.hot ? binding : undefined,
      retain() { state.retained++; return { ready: Promise.resolve(binding), release() { state.released++; } }; },
    },
  });
  return { ...view.inject('root'), calls, requests, uploads, live, listeners, notify, state };
}
let factory;
vm.runInNewContext(bundle, { window: { __ModuleLoader__: { load(mod) { factory = mod.factory; } } } });
const f = fixture(factory);
assert.equal((await f.chibiPrompt('locked', 'no')).ok, false);
assert.equal(f.state.retained, 0);
f.state.fail = true;
await assert.rejects(f.chibiPrompt('child', '', ['1']), /encode/);
assert.equal(f.state.released, 1);
f.uploads[1] = { status: 'ready', receiptId: 'one' };
f.uploads[2] = { status: 'ready', receiptId: 'two' };
await f.chibiPrompt('root', 'hi', ['2', '1']);
assert.deepEqual(JSON.parse(JSON.stringify(f.calls)), [{ content: [{ type: 'file', receiptId: 'two' }, { type: 'file', receiptId: 'one' }, { type: 'text', text: 'hi' }], mode: 'queue' }]);
f.state.hot = true;
f.state.fail = false;
f.uploads[3] = { status: 'uploading' };
await assert.rejects(f.chibiPrompt('root', '', ['3']), /talk.uploadError/);
await assert.rejects(f.chibiPrompt('root', '', ['missing']), /talk.uploadError/);
assert.equal(f.calls.length, 1);
await f.chibiPrompt('child', '', ['4']);
assert.equal(f.calls[1].content[0].type, 'image');
assert.equal(f.calls[1].content.length, 1);
assert.equal(f.state.released, 2);
assert.equal(f.state.retained, 2);
assert.equal(f.state.begun, 2, 'only real prompt attempts register a submission');
assert.deepEqual(f.requests, ['request-1', 'request-2'], 'each accepted path passes its official submission requestId to Session.prompt');
// v23.5: duplicate triggers for the same in-flight draft join one flight and
// one requestId. After it settles, a deliberate new send gets a new identity.
let release;
f.state.pending = new Promise(resolve => { release = resolve; });
const token = {};
const p1 = f.chibiPrompt('root', 'only once', [], undefined, token);
const p2 = f.chibiPrompt('root', 'only once', [], undefined, token);
assert.strictEqual(p1, p2, 'same in-flight draft returns the exact same flight');
await new Promise(resolve => setImmediate(resolve));
assert.equal(f.state.begun, 3, 'duplicate trigger did not begin another submission');
assert.equal(f.calls.length, 3, 'duplicate trigger did not call Session.prompt again');
assert.equal(f.requests[2], 'request-3');
release({ ok: true, value: { accepted: true } });
assert.equal((await p1).ok, true); assert.equal((await p2).ok, true);
await new Promise(resolve => setImmediate(resolve));
f.state.ok = true; f.state.pending = null;
assert.equal((await f.chibiPrompt('root', 'next deliberate send', [], undefined, token)).ok, true);
assert.equal(f.state.begun, 4, 'a settled draft can be submitted again');
assert.equal(f.requests[3], 'request-4');
let rejectPending;
f.state.pending = new Promise((_, reject) => { rejectPending = reject; });
const transportFailure = f.chibiPrompt('root', 'will fail in transport', [], undefined, {});
await new Promise(resolve => setImmediate(resolve));
assert.equal(f.state.abandoned, 0);
rejectPending(new Error('transport down'));
await assert.rejects(transportFailure, /transport down/);
assert.equal(f.state.abandoned, 1, 'a thrown transport failure retires its local submission echo');
f.state.pending = null;
console.log('Attachment bridge OK: target guard, encoding failure, ordering, image only, temporary and borrowed bindings, one official submission per flight');

async function browser(factory) {
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const f = fixture(factory), host = document.querySelector('main');
  const talkState = { drafts: new Map(), abort: new AbortController() };
  const mount = (extra = {}) => window.boot(host, { ...window.art, t: k => k, live: true, talkState,
    roster: ['root', 'child', 'locked'].map(id => ({ id, sessionId: id, name: id })),
    conversation: f.chibiConversation, talkMode: f.chibiTalkMode, promptMember: f.chibiPrompt, ...extra });
  let dispose = mount();
  const el = suffix => host.shadowRoot.getElementById('flyTalk' + suffix);
  const send = () => el('').requestSubmit();
  const tick = () => new Promise(resolve => setTimeout(resolve, 10));
  const select = id => { el('Target').value = id; el('Target').dispatchEvent(new Event('change')); };
  const image = new File(['a'], 'a.png', { type: 'image/png' });
  const file = new File(['b'], '<b>test.txt');
  function transfer(type, files) {
    const data = new DataTransfer(); files.forEach(file => data.items.add(file));
    const event = type === 'paste' ? new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }) : new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true });
    check(!el('Input').dispatchEvent(event), 'not intercepted');
  }
  select('locked'); transfer('paste', [image]); select('child'); transfer('drop', [file]);
  check(!f.state.count, 'blocked target');
  transfer('paste', [image]); select('root');
  check(!el('Files').children.length, 'recipient isolation');
  transfer('drop', [file, image]);
  check(el('Send').disabled && el('Files').textContent.includes('50%') && !el('Files').querySelector('b'), 'progress / escaping');
  send(); check(!f.calls.length, 'pending send');
  f.uploads[2] = { status: 'error', message: 'refused', reason: 'invalid' }; f.notify();
  const retry = el('Files').querySelector('[data-action=retry]');
  check(retry.hidden && el('Send').disabled, 'refusal');
  delete f.uploads[2].reason; f.notify(); retry.click();
  check(f.uploads[2].status === 'uploading', 'retry');
  f.uploads[2] = { status: 'ready', receiptId: 'doc' }; f.notify();
  const imageChip = el('Files').children[1];
  check(el('Send').disabled && imageChip.textContent.includes('50%'), 'ordinary image progress');
  send(); check(!f.calls.length, 'pending image sent');
  f.uploads[3] = { status: 'error', message: 'offline' }; f.notify();
  check(el('Send').disabled && imageChip.classList.contains('failed'), 'image error gate');
  imageChip.querySelector('[data-action=retry]').click();
  check(f.uploads[3].status === 'uploading', 'image retry');
  f.uploads[3] = { status: 'ready', receiptId: 'photo' }; f.notify();
  el('Input').value = 'test'; el('Input').dispatchEvent(new Event('input'));
  send(); await tick();
  check(f.live.size === 3 && el('Input').value === 'test' && !el('Send').disabled, 'failure lost draft');
  let resolve; f.state.pending = new Promise(done => { resolve = done; });
  send(); dispose(); dispose = mount(); check(el('Send').disabled, 'busy lost');
  resolve({ ok: true }); await tick();
  check(f.calls[1]?.content.map(p => p.type + ':' + (p.receiptId || p.text)).join() === 'file:doc,file:photo,text:test' && f.live.size === 1 && !el('Input').value, 'receipt order / acceptance (calls=' + f.calls.length + ', begun=' + f.state.begun + ')');
  select('child'); check(el('Files').querySelector('img'), 'preview lost');
  el('Files').querySelector('[data-action=remove]').click();
  check(!f.live.size, 'remove');
  const picker = el('Picker');
  picker.click = () => {
    const data = new DataTransfer(); data.items.add(image); picker.files = data.files;
    picker.dispatchEvent(new Event('change'));
  };
  el('Add').click(); el('Add').click();
  check(!picker.value && f.live.size === 2, 'repeat picker');
  send(); await tick();
  check(!f.live.size && f.calls[2].content.map(p => p.type).join() === 'image,image', 'attachments only');
  dispose(); check(!f.listeners.size, 'listener leak');

  // v23.5: one accepted send = one prompt and exactly one flight, anchored to
  // the composer and landing on the chosen actor. The legacy message-user cue
  // may update the event strip/bubble but must never launch a second plane.
  const flightState = { drafts: new Map(), abort: new AbortController() };
  f.state.pending = null; f.state.ok = true;
  dispose = mount({ talkState: flightState, reduceMotion: false, roster: [{ id: 'lead', sessionId: 'main', name: 'Lead' }, { id: 'child', sessionId: 'other', name: 'Child' }], liveEvents: [{ type: 'message-user', text: 'native input' }] });
  await new Promise(resolve => setTimeout(resolve, 500));
  check(!host.shadowRoot.querySelector('.paper-plane'), 'legacy user cue launched a plane from its fixed point');
  const before = f.calls.length;
  select('child');
  el('Input').value = 'fly to child'; el('Input').dispatchEvent(new Event('input'));
  send(); send(); await tick();
  check(f.calls.length === before + 1, 'one submitted draft minted more than one prompt');
  const plane = host.shadowRoot.getElementById('flyTalkPlane');
  check(plane && !plane.hidden, 'accepted send did not launch the composer plane');
  check(host.shadowRoot.querySelectorAll('.paper-plane').length === 0, 'a second legacy plane appeared alongside the composer plane');
  let animations = plane.getAnimations();
  check(animations.length === 1, 'expected exactly one active composer flight');
  const flight = animations[0];
  flight.pause();
  const duration = Number(flight.effect.getTiming().duration);
  const center = node => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const sendCenter = center(el('Send')), actorCenter = center(host.shadowRoot.getElementById('actor-child'));
  const actorRect = host.shadowRoot.getElementById('actor-child').getBoundingClientRect();
  const targetY = actorRect.top + actorRect.height * .44;
  flight.currentTime = 0; await tick();
  const start = center(plane);
  check(Math.abs(start.x - sendCenter.x) < 2.5 && Math.abs(start.y - sendCenter.y) < 2.5, 'flight did not start at the composer send position');
  flight.currentTime = duration; await tick();
  const end = center(plane);
  check(Math.abs(end.x - actorCenter.x) < 2.5 && Math.abs(end.y - targetY) < 3, 'flight did not land on the chosen actor');
  // A second deliberate send replaces the old flight: never two composer
  // planes at once. Enter itself is also single-shot and keeps the draft busy.
  el('Input').value = 'second flight'; el('Input').dispatchEvent(new Event('input'));
  el('Input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await tick();
  check(f.calls.length === before + 2, 'Enter sent an extra prompt');
  animations = plane.getAnimations();
  check(animations.length === 1 && !plane.hidden, 'old composer flight was not replaced by the new one');
  check(!el('Send').disabled && el('Input').value === '', 'accepted flight did not settle cleanly');
  dispose();
  check(!host.shadowRoot.querySelector('.app'), 'dispose left the stage behind');
}
if (process.argv[2]) {
  const dir = path.resolve(process.argv[2]); fs.mkdirSync(dir);
  const test = path.join(dir, 'test.html');
  fs.writeFileSync(test, `<!doctype html><meta charset=utf-8><main style="width:680px"></main><pre>WAIT</pre><script>
    window.__ModuleLoader__={load(mod){window.factory=mod.factory}};
    ${bundle.replace('const FEIYU_COMPOSER_MATCH', 'window.boot=bootStudio;window.art={assets:ASSETS,background:BACKGROUND,desks:DESKS,icon:BRAND_ICON};const FEIYU_COMPOSER_MATCH').replace(/<\/script/gi, '<\\/script')}
    ${fixture.toString()}
    (${browser.toString()})(window.factory).then(()=>document.querySelector('pre').textContent='PASS',e=>document.querySelector('pre').textContent='FAIL '+e.stack);
  </script>`);
  const result = spawnSync(process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu', '--user-data-dir=' + path.join(dir, 'edge'), '--virtual-time-budget=2000', '--dump-dom', test], { encoding: 'utf8', maxBuffer: 40e6, timeout: 30000 });
  assert.equal(result.status, 0, String(result.error || result.stderr?.slice(-500)));
  assert.equal(result.stdout.match(/<pre>(.*?)<\/pre>/s)?.[1], 'PASS');
  console.log('Edge Shadow DOM OK: paste/drop, recipients, progress, retry/refusal, order, failed and pending sends, remount, removal and cleanup');
}
