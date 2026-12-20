// v23 cozy backdrop suite. Run after build-client.mjs.
// Optional argv[2] = fresh scratch directory for the headless Edge integration pass.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const runtime = read('src/client/runtime.js');
const styles = read('src/client/styles.css');
const client = read('client.js');
const build = read('scripts/build-client.mjs');
const locales = JSON.parse(read('src/client/locales.json'));
const check = (ok, message) => { if (!ok) throw Error(message); };

for (const marker of ['id="btnBackdrop"', 'id="btnBackdropText"', 'backdrop-icon-sun', 'backdrop-icon-moon', 'btnBackdrop.addEventListener(\'click\', onBackdropClick)', 'btnBackdrop.removeEventListener(\'click\', onBackdropClick)']) check(runtime.includes(marker), 'runtime missing v23 marker: ' + marker);
for (const marker of ['const STUDIO_BACKGROUNDS =', "const BACKDROP_STORAGE_KEY = 'dsh-chibi-studio.backdrop.v1'", 'function applyBackdrop(mode, persist)', "app.setAttribute('data-backdrop', next)", "backdropMode === 'light' ? 'dark' : 'light'", 'validBackdrop(env.backdrop) || storedBackdrop() || \'dark\'']) check(runtime.includes(marker), 'runtime missing v23 backdrop behavior: ' + marker);
for (const marker of ['.studio-feiyu .backdrop-action .backdrop-icon{display:block;flex:none}', '.studio-feiyu .backdrop-action[data-mode=dark] .backdrop-icon-sun{display:none}', '.studio-feiyu .backdrop-action[data-mode=light] .backdrop-icon-moon{display:none}', '.studio-feiyu[data-backdrop="light"] .stage-painted-bg{filter:saturate(.97) brightness(.985) contrast(.98)}', '.studio-feiyu[data-backdrop="light"] .stage::after{', '.studio-feiyu[data-backdrop="light"] .actor .sprite{']) check(styles.includes(marker), 'styles missing v23 marker: ' + marker);
check(build.includes("for (const key of ['light', 'dark'])") && build.includes('feiyu-atelier-${key}.webp') && build.includes('const BACKGROUND = BACKGROUNDS.dark;') && build.includes('backgrounds: BACKGROUNDS'), 'build script does not wire both backgrounds');
for (const key of ['light', 'dark']) {
  const file = path.join(root, 'assets/ui/feiyu-atelier-' + key + '.webp');
  check(fs.existsSync(file) && fs.statSync(file).size > 100000, 'missing painted ' + key + ' background');
  const bytes = fs.readFileSync(file);
  check(bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP', key + ' background is not WebP');
}
check(!fs.existsSync(path.join(root, 'assets/ui/feiyu-atelier-bg.webp')), 'old aquarium background should be retired');
const zhKeys = ['backdrop.light', 'backdrop.dark', 'backdrop.switchToLight', 'backdrop.switchToDark', 'backdrop.ariaLight', 'backdrop.ariaDark'];
for (const key of zhKeys) check(typeof locales.zh[key] === 'string' && typeof locales.en[key] === 'string', 'missing bilingual backdrop label ' + key);
check(Object.keys(locales.zh).length === 366 && Object.keys(locales.en).length === 366, 'expected 366 matched zh/en keys');
check(locales.zh['backdrop.light'] === '晨光' && locales.zh['backdrop.dark'] === '夜灯', 'zh backdrop names changed');
check(client.includes('const BACKGROUNDS = {"light":"data:image/webp;base64,') && client.includes('const BACKGROUND = BACKGROUNDS.dark;') && client.includes('background: BACKGROUND, backgrounds: BACKGROUNDS'), 'generated client.js is stale or duplicates a background');
check((client.match(/data:image\/webp;base64,/g) || []).length === 69, 'generated client should embed 64 frames + 3 desks + 2 backgrounds');
console.log('BACKDROP STATIC OK: both painted assets, bilingual switch labels, legacy dark alias and generated bundle');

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
  console.log('BACKDROP UI OK: dark default, sun/moon toggle, light tone filter + warm vignette, localStorage persistence across rebuilds, invalid-value fallback, forced preview override, legacy single-background fallback');
}

async function browser() {
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const say = (key, vars) => { let value = window.__zh[key] ?? key; if (vars) value = value.replace(/\{(\w+)\}/g, (m, n) => vars[n] === undefined ? m : vars[n]); return value; };
  const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
  const host = document.createElement('main'); host.style.cssText = 'display:block;width:1500px;height:950px'; document.body.appendChild(host);
  const art = window.__chibiArt;
  const now = Date.now();
  check(typeof art.backgrounds.light === 'string' && art.backgrounds.light.startsWith('data:image/webp;base64,') && art.backgrounds.dark.startsWith('data:image/webp;base64,') && art.backgrounds.light !== art.backgrounds.dark, 'two distinct inlined backgrounds missing');
  const records = {
    root: [{ id: 'u1', kind: 'user', status: 'done', time: now - 2000, text: '两套背景都看一下。' }, { id: 'a1', kind: 'assistant', status: 'done', time: now - 3000, text: '收到，晨光和夜灯都准备好了。', usage: { totalTokens: 200 } }],
    a1: [{ id: 'g1', kind: 'assistant', status: 'done', time: now - 4000, text: '浅灰办公桌配暖色房间很舒服。', usage: { totalTokens: 180 } }],
    a2: [{ id: 'm1', kind: 'assistant', status: 'done', time: now - 5000, text: '晚上那套灯开着更暖。', usage: { totalTokens: 160 } }],
  };
  const work = { root: { phase: 'writing', counts: { toolRunning: 0, toolDone: 1, toolFailed: 0 }, usage: { totalTokens: 1000 } }, a1: { phase: 'done', counts: { toolRunning: 0, toolDone: 0, toolFailed: 0 }, usage: { totalTokens: 500 } }, a2: { phase: 'done', counts: { toolRunning: 0, toolDone: 0, toolFailed: 0 }, usage: { totalTokens: 400 } } };
  const inspectSession = sid => ({ getSnapshot() { return { state: 'ready', ledger: { records: records[sid] || [] }, work: work[sid] }; }, release() {} });
  const roster = [
    { id: 'deepseek', name: 'DeepSeek', model: 'deepseek-chat', sessionId: 'root', status: 'working', agentName: 'lead' },
    { id: 'gpt', name: 'GPT', model: 'gpt-5', sessionId: 'a1', parentSessionId: 'root', status: 'done', agentName: 'gpt' },
    { id: 'glm', name: 'GLM', model: 'glm-4.6', sessionId: 'a2', parentSessionId: 'root', status: 'done', agentName: 'glm' },
  ];
  const envBase = { ...art, t: say, lang: 'zh', live: true, roster, tasks: [], inspectSession, reduceMotion: true };
  const KEY = 'dsh-chibi-studio.backdrop.v1';
  const makeEnv = extra => ({ ...envBase, uiState: {}, ...extra });
  const view = () => {
    const root = host.shadowRoot;
    return {
      root, app: root.querySelector('.app'), btn: root.querySelector('#btnBackdrop'), text: root.querySelector('#btnBackdropText'), full: root.querySelector('#btnFullscreen'),
      painted: root.querySelector('.stage-painted-bg'), stage: root.querySelector('#stage'),
      sun: root.querySelector('.backdrop-icon-sun'), moon: root.querySelector('.backdrop-icon-moon'),
    };
  };
  try { window.localStorage.removeItem(KEY); } catch (_) {}
  let dispose = window.boot(host, makeEnv());
  await tick(180);
  let v = view();
  check(!!v.btn && v.btn.hidden === false && v.btn.getClientRects().length === 1, 'backdrop switch missing from the top bar');
  check(v.btn.type === 'button' && v.btn === v.btn.closest('.studio-top-actions').querySelector('button'), 'backdrop switch is not the first top-bar action button');
  const br = v.btn.getBoundingClientRect(), fr = v.full.getBoundingClientRect(), ar = v.app.getBoundingClientRect();
  check(br.width >= 60 && br.height >= 36 && br.right <= fr.left && br.left > ar.left + ar.width / 2, 'backdrop switch geometry is wrong');
  check(br.right <= ar.right && br.top >= ar.top && br.top < ar.top + 70, 'backdrop switch is outside the upper-right action cluster');
  v.btn.focus(); check(v.root.activeElement === v.btn, 'backdrop switch is not keyboard focusable');

  // Default: dark evening, stored nowhere until the owner chooses.
  check(v.app.dataset.backdrop === 'dark', 'fresh profile should start on the dark evening backdrop');
  check(v.btn.dataset.mode === 'dark' && v.btn.getAttribute('aria-pressed') === 'false', 'dark-mode button state wrong');
  check(v.text.textContent === say('backdrop.dark') && v.btn.title === say('backdrop.switchToLight') && v.btn.getAttribute('aria-label') === say('backdrop.ariaDark'), 'dark-mode labels wrong');
  check(getComputedStyle(v.sun).display === 'none' && getComputedStyle(v.moon).display !== 'none', 'moon icon should be visible in dark mode');
  check(v.app.style.getPropertyValue('--studio-bg') === 'url("' + art.backgrounds.dark + '")', 'dark CSS background is not the evening painting');
  check(getComputedStyle(v.painted).backgroundImage.includes('data:image/webp;base64,'), 'painted layer is not showing an inlined background');
  const darkFilter = getComputedStyle(v.painted).filter, darkOverlay = getComputedStyle(v.stage, '::after').backgroundImage;
  let stored = null; try { stored = window.localStorage.getItem(KEY); } catch (_) {}
  check(stored === null, 'merely opening the studio should not write a backdrop preference');

  // First click: morning light.
  v.btn.click(); await tick(50);
  check(v.app.dataset.backdrop === 'light' && v.btn.dataset.mode === 'light' && v.btn.getAttribute('aria-pressed') === 'true', 'click did not switch to light mode');
  check(v.text.textContent === say('backdrop.light') && v.btn.title === say('backdrop.switchToDark') && v.btn.getAttribute('aria-label') === say('backdrop.ariaLight'), 'light-mode labels wrong');
  check(getComputedStyle(v.sun).display !== 'none' && getComputedStyle(v.moon).display === 'none', 'sun icon should be visible in light mode');
  check(v.app.style.getPropertyValue('--studio-bg') === 'url("' + art.backgrounds.light + '")', 'light CSS background is not the morning painting');
  check(getComputedStyle(v.painted).filter === 'saturate(0.97) brightness(0.985) contrast(0.98)', 'light painting tone filter was not applied: ' + getComputedStyle(v.painted).filter);
  check(getComputedStyle(v.painted).filter !== darkFilter && getComputedStyle(v.stage, '::after').backgroundImage !== darkOverlay, 'light mode did not get its own tone/vignette');
  check(getComputedStyle(v.stage, '::after').backgroundImage.includes('rgba(64, 42, 30, 0)') || getComputedStyle(v.stage, '::after').backgroundImage.includes('rgba(64,42,30,0)'), 'light mode overlay is not the warm vignette');
  try { stored = window.localStorage.getItem(KEY); } catch (_) {}
  check(stored === 'light', 'light choice was not saved: ' + stored);
  check(v.root.querySelectorAll('.actor').length === 3 && v.root.querySelectorAll('.crew-message').length >= 3, 'switching backdrop disturbed the stage or chat');
  check(v.btn.getClientRects().length === 1 && v.root.activeElement === v.btn, 'button lost visibility/focus after switching');

  // Same session rebuild (live refresh): remembered.
  dispose(); dispose = window.boot(host, makeEnv()); await tick(180); v = view();
  check(v.app.dataset.backdrop === 'light' && v.btn.dataset.mode === 'light' && v.btn.getAttribute('aria-pressed') === 'true', 'light preference was lost on rebuild');
  check(v.app.style.getPropertyValue('--studio-bg') === 'url("' + art.backgrounds.light + '")' && v.text.textContent === say('backdrop.light'), 'rebuilt studio did not restore morning painting/label');
  check(v.btn.getAttribute('aria-label') === say('backdrop.ariaLight') && v.btn.title === say('backdrop.switchToDark'), 'rebuilt button lost its accessible labels');

  // Back to night: saves and survives another rebuild.
  v.btn.click(); await tick(50);
  check(v.app.dataset.backdrop === 'dark' && v.btn.getAttribute('aria-pressed') === 'false' && v.text.textContent === say('backdrop.dark'), 'second click did not return to night');
  check(getComputedStyle(v.painted).filter === darkFilter, 'dark tone filter was not restored');
  try { stored = window.localStorage.getItem(KEY); } catch (_) {}
  check(stored === 'dark', 'dark choice was not saved');
  dispose(); dispose = window.boot(host, makeEnv()); await tick(180); v = view();
  check(v.app.dataset.backdrop === 'dark' && v.app.style.getPropertyValue('--studio-bg') === 'url("' + art.backgrounds.dark + '")', 'saved dark preference was lost on rebuild');

  // Unknown stored values fall back safely.
  try { window.localStorage.setItem(KEY, 'sepia'); } catch (_) {}
  dispose(); dispose = window.boot(host, makeEnv()); await tick(180); v = view();
  check(v.app.dataset.backdrop === 'dark' && v.btn.dataset.mode === 'dark', 'unknown stored backdrop should fall back to night');
  check(v.btn.getAttribute('aria-pressed') === 'false' && v.text.textContent === say('backdrop.dark'), 'fallback labels wrong');

  // Explicit preview override wins without overwriting what the owner saved.
  try { window.localStorage.setItem(KEY, 'dark'); } catch (_) {}
  dispose(); dispose = window.boot(host, makeEnv({ backdrop: 'light' })); await tick(180); v = view();
  check(v.app.dataset.backdrop === 'light' && v.app.style.getPropertyValue('--studio-bg') === 'url("' + art.backgrounds.light + '")', 'forced preview backdrop did not win');
  try { stored = window.localStorage.getItem(KEY); } catch (_) {}
  check(stored === 'dark', 'forced preview override overwrote the saved choice');

  // Legacy caller that only supplies one background: no broken button, dark still works.
  dispose(); const legacy = makeEnv(); delete legacy.backgrounds;
  dispose = window.boot(host, legacy); await tick(180); v = view();
  check(v.btn.hidden === true && v.btn.getClientRects().length === 0, 'single-background fallback should hide the switch');
  check(v.app.dataset.backdrop === 'dark' && v.app.style.getPropertyValue('--studio-bg') === 'url("' + art.background + '")', 'single-background fallback did not use the legacy painting');
  check(v.root.querySelectorAll('.crew-message').length >= 3, 'legacy fallback failed to render the studio');
  dispose();
}
