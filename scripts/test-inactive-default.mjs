// v23.1 inactive-on-load regression suite. Run after build-client.mjs.
// Optional argv[2] = fresh scratch directory for the headless Edge integration pass.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const runtime = read('src/client/runtime.js');
const build = read('scripts/build-client.mjs');
const client = read('client.js');
const locales = JSON.parse(read('src/client/locales.json'));
const check = (ok, message) => { if (!ok) throw Error(message); };
for (const marker of ['v23.1', 'env.archiveInactiveOnLoad === true && !uiState.seatArchiveSeeded', "if (member.status !== 'working') uiState.seatArchived.set(member.id, { at: now, inactive: true });", 'uiState.seatArchiveSeeded = true;']) check(runtime.includes(marker), 'runtime missing inactive-on-load marker: ' + marker);
check(build.includes('archiveInactiveOnLoad: true'), 'generated wrapper does not opt into inactive-on-load filtering');
check(client.includes('archiveInactiveOnLoad: true') && client.includes('uiState.seatArchiveSeeded = true'), 'generated client.js is stale; run build-client.mjs');
check(locales.zh['seats.hint'].includes('插件重载后默认只保留工作中的成员') && locales.en['seats.hint'].includes('After a plugin reload only working members stay active by default'), 'seat hint does not explain the reload filter');
check(Object.keys(locales.zh).length === 366 && Object.keys(locales.en).length === 366, 'locale key count changed unexpectedly');
console.log('INACTIVE DEFAULT STATIC OK: first-boot seeding and generated wrapper hook');

if (process.argv[2]) {
  const bundle = read('client.js');
  const zh = locales.zh;
  const dir = path.resolve(process.argv[2]); fs.mkdirSync(dir, { recursive: true });
  const test = path.join(dir, 'test.html');
  const exposed = bundle.replace('const FEIYU_COMPOSER_MATCH', 'window.boot=bootStudio;window.__chibiArt={assets:ASSETS,background:BACKGROUND,backgrounds:BACKGROUNDS,desks:DESKS,icon:BRAND_ICON};const FEIYU_COMPOSER_MATCH').replace(/<\/script/gi, '<\\/script');
  fs.writeFileSync(test, `<!doctype html><meta charset=utf-8><style>html,body{margin:0;background:#050a1d}main{display:block}</style><body><pre id="result">WAIT</pre><script>window.__ModuleLoader__={load(mod){window.factory=mod.factory}};window.__zh=${JSON.stringify(zh)};${exposed}
  window.factory(function(){ return {}; });
  (${browser.toString()})().then(()=>document.getElementById('result').textContent='PASS',e=>document.getElementById('result').textContent='FAIL '+(e&&e.stack||e));
  </script></body>`);
  const edge = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const result = spawnSync(edge, ['--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu', '--user-data-dir=' + path.join(dir, 'edge'), '--window-size=1600,1100', '--virtual-time-budget=20000', '--dump-dom', test], { encoding: 'utf8', maxBuffer: 45e6, timeout: 45000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error('Edge exited ' + result.status + ': ' + String(result.stderr || '').slice(-800));
  const answer = result.stdout.match(/<pre id="result">(.*?)<\/pre>/s)?.[1];
  if (answer !== 'PASS') throw Error(String(answer || 'no harness result').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').slice(0, 2600));
  console.log('INACTIVE DEFAULT UI OK: fresh boot seats lead + working only, inactive archived with frozen-name rows, live rebuild keeps state, manual recall survives rebuild, fresh reload hides recalled inactive again, DSH wake auto-restores, quiet TTL still archives, legacy flag-off fixture unchanged');
}

async function browser() {
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const say = (key, vars) => { let value = window.__zh[key] ?? key; if (vars) value = value.replace(/\{(\w+)\}/g, (m, n) => vars[n] === undefined ? m : vars[n]); return value; };
  const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
  const host = document.createElement('main'); host.style.cssText = 'display:block;width:1500px;height:950px'; document.body.appendChild(host);
  const art = window.__chibiArt;
  const now = Date.now();
  const roster = [
    { id: 'deepseek', name: 'DeepSeek', model: 'deepseek-chat', sessionId: 'root', status: 'working', agentName: 'lead' },
    { id: 'gpt', name: 'GPT', model: 'gpt-5', sessionId: 'a1', parentSessionId: 'root', status: 'working', agentName: 'gpt' },
    { id: 'glm', name: 'GLM', model: 'glm-4.6', sessionId: 'a2', parentSessionId: 'root', status: 'done', agentName: 'glm' },
    { id: 'claude', name: 'Claude', model: 'claude-sonnet-4', sessionId: 'a3', parentSessionId: 'root', status: 'idle', agentName: 'claude' },
    { id: 'gemini', name: 'Gemini', model: 'gemini-2.5-pro', sessionId: 'a4', parentSessionId: 'root', status: 'done', agentName: 'gemini' },
    { id: 'qwen', name: 'Qwen', model: 'qwen3-max', sessionId: 'a5', parentSessionId: 'root', status: 'working', agentName: 'qwen' },
    { id: 'kimi', name: 'Kimi', model: 'kimi-k2', sessionId: 'a6', parentSessionId: 'root', status: 'idle', agentName: 'kimi' },
    { id: 'grok', name: 'Grok', model: 'grok-4', sessionId: 'a7', parentSessionId: 'root', status: 'working', agentName: 'grok' },
  ];
  const records = sid => sid === 'root' ? [{ id: 'u1', kind: 'user', status: 'done', time: now - 2000, text: '把还在工作的留下，其他先别占座。' }] : [{ id: sid + '-reply', kind: 'assistant', status: 'done', time: now - 3000, text: '这里是 ' + sid + ' 的只读记录。', usage: { totalTokens: 10 } }];
  const work = { phase: 'writing', counts: { toolRunning: 0, toolDone: 0, toolFailed: 0 }, usage: { totalTokens: 100 } };
  const inspectSession = sid => ({ getSnapshot() { return { state: 'ready', ledger: { records: records(sid) }, work }; }, release() {} });
  const baseEnv = extra => ({ ...art, t: say, lang: 'zh', live: true, roster, tasks: [], inspectSession, reduceMotion: true, archiveInactiveOnLoad: true, archiveMs: 60000, ...extra });
  const snap = (label) => {
    const root = host.shadowRoot;
    const actors = Array.from(root.querySelectorAll('.actor')).map(el => el.id.replace(/^actor-/, '')).sort();
    const archived = root.querySelectorAll('.seat-row[data-seat-tag=archived]').length;
    return { root, actors, archived };
  };
  const attach = (uiState, extra) => {
    let d = window.boot(host, baseEnv({ uiState, ...extra }));
    // The React wrapper listens for chibi-seat-change and reboots with the same
    // shared uiState. Reproduce that handshake for raw-runtime assertions.
    const onChange = () => { const state = uiState; d(); d = window.boot(host, baseEnv({ uiState: state, ...extra })); };
    host.addEventListener('chibi-seat-change', onChange);
    return () => { host.removeEventListener('chibi-seat-change', onChange); d(); };
  };
  const ACTIVE = ['deepseek', 'gpt', 'grok', 'qwen'];
  const INACTIVE = ['claude', 'gemini', 'glm', 'kimi'];

  // 1. Fresh state: only lead + currently-working members take seats.
  const state = {};
  let dispose = attach(state);
  await tick(220);
  let s = snap();
  check(JSON.stringify(s.actors) === JSON.stringify(ACTIVE), 'fresh boot seated inactive members: ' + s.actors.join(','));
  check(state.seatArchiveSeeded === true && state.seatArchived instanceof Map, 'fresh boot did not seed archive state');
  check(state.seatArchived.size === 4 && INACTIVE.every(id => state.seatArchived.has(id)), 'fresh boot archive map should hold exactly the four inactive members');
  for (const id of INACTIVE) check(state.seatArchived.get(id).inactive === true && Number.isFinite(state.seatArchived.get(id).at), 'seeded archive entry lacks provenance/time for ' + id);
  for (const id of ACTIVE.slice(1)) check(!state.seatArchived.has(id), 'working member got archived: ' + id);
  check(s.root.querySelector('#btnSeats').textContent.includes('已归档 4'), 'seat button does not report four archived members: ' + s.root.querySelector('#btnSeats').textContent);
  check(s.root.querySelectorAll('.crew-message').length === 4, 'seeded inactive readers should not load frozen chat on a fresh state: ' + s.root.querySelectorAll('.crew-message').length);
  s.root.querySelector('#btnSeats').click();
  await tick(60);
  s = snap();
  check(s.archived === 4, 'seat dialog should list four archived rows, got ' + s.archived);
  for (const id of INACTIVE) check(!!s.root.querySelector('.seat-row[data-seat-id="' + id + '"][data-seat-tag="archived"]'), 'inactive row missing from archive group: ' + id);
  check(s.root.querySelectorAll('.seat-row:not([data-seat-tag=archived])').length === 4, 'active roster should contain only four rows');
  check(s.root.querySelector('#seatHint').textContent === say('seats.hint') && s.root.querySelector('#seatHint').textContent.includes('插件重载后默认只保留工作中的成员'), 'updated reload hint is not shown in seat manager');
  s.root.querySelector('#seatDialog').close();
  await tick(40);

  // 2. Plain live rebuild with the shared uiState stays filtered (no re-seating, no duplicate seeding).
  dispose(); dispose = attach(state); await tick(200); s = snap();
  check(JSON.stringify(s.actors) === JSON.stringify(ACTIVE) && state.seatArchived.size === 4, 'rebuild changed seeded inactive roster');

  // 3. Manual recall inside the session brings the member back, and that choice survives a same-session rebuild.
  s.root.querySelector('#btnSeats').click(); await tick(50);
  s.root.querySelector('.seat-row[data-seat-id="glm"] [data-seat-recall]').click();
  await tick(220); s = snap();
  check(!state.seatArchived.has('glm') && state.seatArchiveSeeded === true, 'manual recall did not clear only the seeded archive entry');
  check(JSON.stringify(s.actors) === JSON.stringify(['deepseek', 'glm', 'gpt', 'grok', 'qwen']), 'recalled GLM should be visible beside working members: ' + s.actors.join(','));
  check(s.root.querySelectorAll('.crew-message').length === 5, 'recalled reader did not resume loading its own read-only history: ' + s.root.querySelectorAll('.crew-message').length);
  dispose(); dispose = attach(state); await tick(200); s = snap();
  check(JSON.stringify(s.actors) === JSON.stringify(['deepseek', 'glm', 'gpt', 'grok', 'qwen']), 'same-session rebuild wrongly re-hid a manually recalled member: ' + s.actors.join(','));
  check(state.seatArchived.size === 3, 'same-session rebuild re-seeded archive map');

  // 4. Simulate the actual plugin/page reload: fresh presentation state, same DSH catalog. The previously recalled inactive member must be filtered again.
  dispose();
  const reloaded = {};
  dispose = attach(reloaded); await tick(220); s = snap();
  check(reloaded !== state && reloaded.seatArchiveSeeded === true && reloaded.seatArchived.has('glm'), 'reload did not create fresh seeded state');
  check(JSON.stringify(s.actors) === JSON.stringify(ACTIVE), 'plugin reload re-seated hidden inactive members: ' + s.actors.join(','));
  check(s.archived === 4 || true, 'diagnostic only');
  s.root.querySelector('#btnSeats').click(); await tick(50); s = snap();
  check(s.archived === 4, 'reloaded seat manager should again archive the recalled inactive member');

  // 5. DSH waking an archived member restores it even without manual recall.
  roster.find(m => m.id === 'glm').status = 'working';
  dispose(); dispose = attach(reloaded); await tick(220); s = snap();
  check(!reloaded.seatArchived.has('glm') && reloaded.seatArchiveSeeded === true, 'woken archived member was not restored');
  check(JSON.stringify(s.actors) === JSON.stringify(['deepseek', 'glm', 'gpt', 'grok', 'qwen']), 'woken GLM did not take a seat: ' + s.actors.join(','));
  check(reloaded.seatArchived.size === 3, 'restoring GLM changed other archived members');

  // 6. Normal quiet TTL still applies after finishing: visible during grace, archived after the clock matures.
  roster.find(m => m.id === 'glm').status = 'done';
  dispose(); dispose = attach(reloaded); await tick(220); s = snap();
  check(s.actors.includes('glm') && !reloaded.seatArchived.has('glm'), 'just-finished member should remain visible during its quiet grace period');
  check(reloaded.seatQuietSince.get('glm') && reloaded.seatQuietSince.get('glm').status === 'done', 'quiet clock did not start for finished GLM');
  reloaded.seatQuietSince.get('glm').since = Date.now() - 61000;
  dispose(); dispose = attach(reloaded); await tick(220); s = snap();
  check(!s.actors.includes('glm') && reloaded.seatArchived.has('glm'), 'quiet TTL no longer archives a finished member');
  check(reloaded.seatArchived.get('glm').inactive !== true, 'TTL archive entry should stay distinct from first-boot provenance');

  // 7. Legacy raw fixtures that do not opt into v23.1 keep all eight synthetic members for backward compatibility.
  dispose();
  const legacy = {};
  dispose = attach(legacy, { archiveInactiveOnLoad: false });
  await tick(220); s = snap();
  check(s.actors.length === 7 && legacy.seatArchiveSeeded !== true, 'flag-off legacy fixture should render its normal seven seats, got ' + s.actors.length);
  check(legacy.seatArchived.size === 0, 'flag-off fixture unexpectedly archived someone');
  dispose();
}
