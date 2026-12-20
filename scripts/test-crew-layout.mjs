// v22 crew layout regression suite. Run after build-client.mjs.
// Optional argv[2] = fresh scratch directory for the headless Edge integration pass.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const runtime = read('src/client/runtime.js');
const styles = read('src/client/styles.css');
const client = read('client.js');
const locales = JSON.parse(read('src/client/locales.json'));

const check = (ok, message) => { if (!ok) throw Error(message); };
for (const marker of [
  'id="btnLedgerCollapse"', 'data-ledger-collapse', 'aria-controls="ledgerBody"', 'class="ledger-body" id="ledgerBody"',
  'collapsed: uiState.crewCollapsed === true', 'dockScrollTop: Number(uiState.crewScrollTop) || 0', 'function syncLedgerCollapsed()',
  'ledgerBody.hidden = collapsed', 'ledgerState.dockScrollTop = ledgerListWrap.scrollTop', 'uiState.crewScrollTop = ledgerState.dockScrollTop',
  'ledgerListWrap.scrollTop = ledgerState.dockScrollTop || 0', "isUser ? '#ffd18a'", "collapsed ? 'ledger.expand' : 'ledger.collapse'",
  'const userAvatar = isUser && !!USER_WHALE;', "const senderLabel = isUser ? '' :", "dataset.userAvatar === 'whale' ? USER_WHALE", 'const USER_WHALE = typeof env.userWhale',
]) check(runtime.includes(marker), 'runtime missing crew marker: ' + marker);
for (const marker of [
  '.studio-feiyu .ledger-body[hidden]{display:none}', '.studio-feiyu .ledger-dock.is-collapsed{', '.studio-feiyu.is-crew-collapsed .studio-main{grid-template-columns:minmax(0,1fr) auto',
  '@container (max-width:1180px){', '.studio-feiyu .crew-message[data-type=user]{grid-template-columns:minmax(0,1fr) 32px}',
  '.studio-feiyu .crew-message[data-type=user] .crew-body{width:fit-content;max-width:88%;margin-left:auto',
  '.studio-feiyu .crew-message[data-type=user] .crew-avatar[data-user-avatar=whale]{background:#fff', '.studio-feiyu .crew-avatar[data-user-avatar=whale] img{left:50%;top:50%;width:100%;height:100%',
]) check(styles.includes(marker), 'styles missing crew marker: ' + marker);
check(locales.zh['ledger.collapse'] === '收起群聊' && locales.zh['ledger.expand'] === '展开群聊', 'zh collapse labels changed');
check(locales.en['ledger.collapse'] === 'Collapse group chat' && locales.en['ledger.expand'] === 'Expand group chat', 'en collapse labels changed');
check(Object.keys(locales.zh).length === Object.keys(locales.en).length && Object.keys(locales.zh).length === 366, 'expected 366 matched zh/en keys');
check(client.includes('id="btnLedgerCollapse"') && client.includes('is-crew-collapsed') && client.includes('const USER_WHALE = "data:image/png;base64,') && client.includes('userWhale: USER_WHALE'), 'generated client.js is stale; run build-client.mjs');
console.log('CREW LAYOUT STATIC OK: markers, zh/en labels and generated bundle');

if (process.argv[2]) {
  const bundle = read('client.js');
  const zh = locales.zh;
  const dir = path.resolve(process.argv[2]); fs.mkdirSync(dir, { recursive: true });
  const test = path.join(dir, 'test.html');
  const exposed = bundle.replace('const FEIYU_COMPOSER_MATCH', 'window.boot=bootStudio;window.__chibiArt={assets:ASSETS,background:BACKGROUND,backgrounds:BACKGROUNDS,desks:DESKS,icon:BRAND_ICON,userWhale:USER_WHALE};window.__testMode=\'crew-layout\';window.chibiTest={};const FEIYU_COMPOSER_MATCH').replace(/<\/script/gi, '<\\/script');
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
  console.log('CREW LAYOUT UI OK: user rows right-aligned with right avatar, agent rows unchanged, top-right collapse button, stage grows, scroll/clipping/messages survive fold, live updates while folded, state survives rebuild');
}

async function browser() {
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const say = (key, vars) => {
    let value = window.__zh[key] ?? key;
    if (vars) value = value.replace(/\{(\w+)\}/g, (match, name) => vars[name] === undefined ? match : vars[name]);
    return value;
  };
  const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
  const host = document.createElement('main');
  host.style.cssText = 'display:block;width:1500px;height:950px';
  document.body.appendChild(host);
  const art = window.__chibiArt;
  const now = Date.now();
  const records = { root: [], a1: [], a2: [] };
  const longReply = '这条回复故意写得长一些，用来验证展开全文的按钮和渐变遮罩。群聊里每条消息都可以很长，收起侧栏以后再展开，测量结果必须重新算出来，否则长消息的折叠按钮会消失。为了确保超过四行，这里继续补充一些实际的中文内容，描述布局检查、键盘焦点、滚动位置以及实时更新，直到文字在较窄的右栏里稳定地超过八十一像素的高度上限。';
  records.root.push(
    { id: 'u-short', kind: 'user', status: 'done', time: now - 500, text: '短消息也靠右' },
    { id: 'u-long', kind: 'user', status: 'done', time: now - 3000, text: '这一条用户消息足够长，用来检查气泡在右侧时会自动换行，而且宽度不会超过消息列，头像仍然贴在整行最右边，和微信、QQ里自己发出的消息一样。换行以后文字要保持左对齐，气泡右边缘要和头像保持固定间距。' },
    { id: 'lead-old', kind: 'assistant', status: 'done', time: now - 5000, text: '收到，我来调整群聊布局。', usage: { totalTokens: 120 } },
  );
  records.a1.push({ id: 'gpt-long', kind: 'assistant', status: 'done', time: now - 1000, text: longReply, usage: { totalTokens: 820 } });
  records.a2.push({ id: 'glm-old', kind: 'assistant', status: 'done', time: now - 4000, text: '我看过窄屏，收起以后不要留下空白占位。', usage: { totalTokens: 240 } });
  for (let i = 0; i < 12; i++) records.a2.push({ id: 'glm-fill-' + i, kind: 'assistant', status: 'done', time: now - 10000 - i * 1000, text: '历史回复 ' + i + '：这是一条用于撑开列表的消息，验证收起再展开后滚动位置仍然保留。', usage: { totalTokens: 100 + i } });
  const work = {
    root: { phase: 'writing', counts: { toolRunning: 0, toolDone: 1, toolFailed: 0 }, usage: { totalTokens: 4000 } },
    a1: { phase: 'tool', counts: { toolRunning: 0, toolDone: 1, toolFailed: 0 }, usage: { totalTokens: 2000 } },
    a2: { phase: 'done', counts: { toolRunning: 0, toolDone: 0, toolFailed: 0 }, usage: { totalTokens: 1000 } },
  };
  const watchers = new Map();
  const inspectSession = (sid, onChange) => {
    watchers.set(sid, onChange);
    return { getSnapshot() { return { state: 'ready', ledger: { records: records[sid] || [] }, work: work[sid] }; }, release() {} };
  };
  const roster = [
    { id: 'deepseek', name: 'DeepSeek', model: 'deepseek-chat', sessionId: 'root', status: 'working', agentName: 'lead' },
    { id: 'gpt', name: 'GPT', model: 'gpt-5', sessionId: 'a1', parentSessionId: 'root', status: 'working', agentName: 'gpt' },
    { id: 'glm', name: 'GLM', model: 'glm-4.6', sessionId: 'a2', parentSessionId: 'root', status: 'done', agentName: 'glm' },
  ];
  const uiState = {};
  const env = { ...art, t: say, lang: 'zh', live: true, roster, tasks: [], uiState, inspectSession, reduceMotion: true };
  let dispose = window.boot(host, env);
  await tick(180);
  let root = host.shadowRoot;
  const q = selector => root.querySelector(selector);
  const rect = el => el.getBoundingClientRect();
  const near = (a, b, eps = 1.5) => Math.abs(a - b) <= eps;

  // 1. User rows sit on the right: message column first, avatar last at the row edge.
  const rows = Array.from(root.querySelectorAll('.crew-message'));
  check(rows.length === 17, 'expected 17 fixture messages, got ' + rows.length);
  const userRows = rows.filter(row => row.dataset.type === 'user');
  check(userRows.length === 2, 'expected two user messages, got ' + userRows.length);
  const shortRow = userRows.find(row => row.querySelector('.crew-body').textContent.includes('短消息也靠右'));
  const longUserRow = userRows.find(row => row !== shortRow);
  check(!!shortRow && !!longUserRow, 'user fixtures not rendered');
  for (const row of userRows) {
    const avatar = row.querySelector('.crew-avatar'), main = row.querySelector('.crew-main'), bubble = row.querySelector('.crew-body');
    const rr = rect(row), ar = rect(avatar), mr = rect(main), br = rect(bubble);
    check(ar.left >= mr.right + 6, 'user avatar is not to the right of the message column');
    check(rr.right - ar.right <= 4 && ar.left > rr.left + rr.width * 0.75, 'user avatar is not anchored to the right edge');
    check(near(br.right, mr.right), 'user bubble right edge is not flush with the message column');
    check(br.left > mr.left + 10, 'user bubble stretches the full width instead of hugging its text');
    check(mr.width > br.width, 'user bubble is wider than the message column');
    check(getComputedStyle(bubble).textAlign === 'left', 'user bubble text should stay left-aligned inside the right-aligned bubble');
    check(getComputedStyle(row).getPropertyValue('--member-accent').trim().toLowerCase() === '#ffd18a', 'user accent is not the warm chat tint');
    const by = row.querySelector('.crew-by'), timeEl = by && by.querySelector('time'), time = rect(timeEl);
    check(by && !by.querySelector('strong') && !by.textContent.includes(say('crew.user')), 'user row should not repeat the "User" sender label');
    check(!!timeEl && timeEl.textContent.trim().length > 0 && rect(by).right - time.right <= 1.5, 'user clock is not right-aligned after removing the sender label');
    check(by.children.length === 1 && by.firstElementChild === timeEl, 'user header should contain only its clock');
    const avatarImg = avatar.querySelector('img');
    check(avatar.dataset.userAvatar === 'whale' && !!avatarImg && avatarImg.getAttribute('src') === art.userWhale, 'user avatar is not the official DeepSeek whale icon');
    check(avatarImg.getAttribute('draggable') === 'false' && avatarImg.getAttribute('alt') === '', 'whale avatar lost its decorative image contract');
    check(avatarImg.complete && avatarImg.naturalWidth === 1024 && avatarImg.naturalHeight === 1024, 'official whale icon did not decode at its native 1024 square');
    check(avatar.textContent.trim() === '', 'user avatar should be the whale image only, no fallback glyph');
    const ir = rect(avatarImg);
    check(near(ir.width, ar.width, 2.5) && near(ir.height, ar.height, 2.5) && ir.left >= ar.left - 1 && ir.right <= ar.right + 1 && near(ir.left + ir.width / 2, ar.left + ar.width / 2, 1) && near(ir.top + ir.height / 2, ar.top + ar.height / 2, 1), 'whale icon is not contained neatly inside the 32px avatar circle: ' + JSON.stringify({ ir, ar }));
    check(getComputedStyle(avatarImg).objectFit === 'contain' && getComputedStyle(avatar).backgroundColor === 'rgb(255, 255, 255)', 'whale avatar lost its white background or contain fit');
  }
  check(rect(shortRow.querySelector('.crew-avatar')).left - rect(longUserRow.querySelector('.crew-avatar')).left < 1, 'user avatars are not aligned on one right rail');
  const agentRow = rows.find(row => row.dataset.type === 'reply');
  check(!!agentRow, 'agent reply missing');
  {
    const rr = rect(agentRow), ar = rect(agentRow.querySelector('.crew-avatar')), mr = rect(agentRow.querySelector('.crew-main')), br = rect(agentRow.querySelector('.crew-body'));
    check(rr.left - ar.left <= 4 && ar.right < mr.left, 'agent avatar/message order changed');
    check(near(br.left, mr.left) && br.width > mr.width * 0.97, 'agent bubble no longer fills its left-aligned column');
    check(!agentRow.classList.contains('is-user') && getComputedStyle(agentRow).getPropertyValue('--member-accent').trim().toLowerCase() !== '#ffd18a', 'agent row picked up user styling');
  }

  // 2. The collapse button lives in the upper-right of the dock header, above everything it folds.
  let btn = q('#btnLedgerCollapse');
  const dock = q('#ledgerDock'), body = q('#ledgerBody'), app = q('.app'), wrap = q('#stageWrap'), listWrap = q('#ledgerListWrap'), list = q('#ledgerList'), head = q('.ledger-head');
  check(!!btn && btn.type === 'button', 'collapse button missing');
  check(btn.getAttribute('aria-controls') === 'ledgerBody' && btn.getAttribute('aria-expanded') === 'true', 'collapse button aria contract wrong');
  check(btn.title === say('ledger.collapse') && btn.getAttribute('aria-label') === say('ledger.collapse'), 'collapse button label wrong');
  const hr = rect(head), br = rect(btn);
  check(br.width >= 28 && br.height >= 28 && btn.getClientRects().length === 1, 'collapse button is not comfortably clickable');
  check(br.left > hr.left + hr.width / 2 && br.top < hr.top + hr.height / 2, 'collapse button is not in the header upper-right area');
  check(hr.right - br.right <= 16 && br.right <= rect(dock).right + 0.5, 'collapse button is not tucked into the dock top-right corner');
  check(btn.querySelector('svg') && body.contains(q('.ledger-controls')) && body.contains(q('.ledger-stage')), 'collapsible body not wrapped correctly');
  const before = { wrapWidth: rect(wrap).width, dockWidth: rect(dock).width, dockHeight: rect(dock).height, count: rows.length, shortText: shortRow.querySelector('.crew-body').textContent };
  check(before.wrapWidth > 0 && before.dockWidth >= 390 && before.dockHeight > 300, 'fixture dock did not lay out: ' + JSON.stringify(before));
  const longBody = Array.from(root.querySelectorAll('.crew-message')).find(row => row.querySelector('.crew-body').textContent.startsWith('这条回复故意')).querySelector('.crew-body');
  check(longBody.classList.contains('is-clipped') && longBody.scrollHeight > 81, 'long agent reply fixture is not clipped before folding');

  // 3. Scroll position, focus and the collapse action itself.
  listWrap.scrollTop = 96;
  const scrollBefore = listWrap.scrollTop;
  check(scrollBefore > 0, 'fixture conversation is not scrollable, cannot verify scroll retention');
  btn.focus();
  check(root.activeElement === btn, 'collapse button is not keyboard focusable');
  btn.click();
  await tick(100);
  check(dock.classList.contains('is-collapsed') && app.classList.contains('is-crew-collapsed'), 'collapse did not apply');
  check(body.hidden === true && body.getClientRects().length === 0, 'dock body still visible after collapse');
  check(btn.getAttribute('aria-expanded') === 'false' && btn.title === say('ledger.expand') && btn.getAttribute('aria-label') === say('ledger.expand'), 'expanded state not reflected in aria/title');
  check(btn.getClientRects().length === 1 && head.getClientRects().length === 1, 'header or its toggle disappeared after collapse');
  const folded = { wrapWidth: rect(wrap).width, dockWidth: rect(dock).width, dockHeight: rect(dock).height, dockTop: rect(dock).top };
  check(folded.dockHeight <= 72, 'folded dock still occupies its old height: ' + folded.dockHeight);
  check(folded.wrapWidth >= before.wrapWidth + 100, 'stage did not grow after folding: ' + before.wrapWidth + ' -> ' + folded.wrapWidth);
  check(folded.dockWidth <= before.dockWidth - 100, 'folded dock is not compact: ' + before.dockWidth + ' -> ' + folded.dockWidth);
  check(folded.dockTop <= rect(q('.stage-column')).top + 2, 'folded pill no longer sits at the top of the right column');
  check(list.querySelectorAll('.crew-message').length === before.count, 'message nodes vanished from the folded panel');
  check(root.activeElement === btn, 'focus was dropped by collapsing');
  check(uiState.crewCollapsed === true && uiState.crewScrollTop === scrollBefore, 'collapse state/scroll not remembered in session UI state');

  // 4. Live updates keep arriving while folded (re-measuring hidden nodes) and expanding restores everything.
  records.a1.push({ id: 'gpt-late', kind: 'assistant', status: 'done', time: now + 1000, text: '折叠期间收到的实时消息，展开后应该还在。', usage: { totalTokens: 80 } });
  watchers.get('a1')?.();
  await tick(180);
  check(list.querySelectorAll('.crew-message').length === before.count + 1, 'live update was not rendered while folded: ' + list.querySelectorAll('.crew-message').length);
  check(body.hidden && btn.getClientRects().length === 1, 'folded state broke during a live update');
  btn.focus();
  btn.click();
  await tick(140);
  check(!dock.classList.contains('is-collapsed') && !app.classList.contains('is-crew-collapsed'), 'expand did not apply');
  check(body.hidden === false && body.getClientRects().length > 0, 'dock body still hidden after expand');
  check(btn.getAttribute('aria-expanded') === 'true' && btn.title === say('ledger.collapse') && btn.getAttribute('aria-label') === say('ledger.collapse'), 'collapse state not reflected in aria/title');
  check(rect(dock).height > 300, 'expanded dock did not recover its height: ' + rect(dock).height);
  check(near(rect(wrap).width, before.wrapWidth), 'stage width did not return to the expanded layout: ' + rect(wrap).width + ' vs ' + before.wrapWidth);
  const afterRows = Array.from(root.querySelectorAll('.crew-message'));
  check(afterRows.length === before.count + 1, 'messages lost across fold/expand');
  check(afterRows.some(row => row.dataset.type === 'user' && row.querySelector('.crew-body').textContent === before.shortText), 'original user message content lost');
  check(afterRows[0].querySelector('.crew-body').textContent.includes('折叠期间收到的实时消息'), 'message received while folded is missing');
  check(listWrap.scrollTop === scrollBefore, 'scroll position lost across fold/expand: ' + listWrap.scrollTop + ' vs ' + scrollBefore);
  const longBodyAfter = afterRows.find(row => row.querySelector('.crew-body').textContent.startsWith('这条回复故意')).querySelector('.crew-body');
  const longToggle = afterRows.find(row => row.querySelector('.crew-body').textContent.startsWith('这条回复故意')).querySelector('[data-chat-toggle]');
  check(longBodyAfter.classList.contains('is-clipped') && longToggle.hidden === false, 'long message clipping/toggle was not re-measured after expanding');
  const secondUser = afterRows.find(row => row.dataset.type === 'user' && row.querySelector('.crew-body').textContent.startsWith('这一条用户消息'));
  check(!!secondUser && rect(secondUser.querySelector('.crew-avatar')).left > rect(secondUser).left + rect(secondUser).width * 0.75, 'long user message lost right alignment after expand');

  // 5. A live rebuild (same session) keeps the folded choice and its saved scroll offset.
  btn.click();
  await tick(80);
  check(dock.classList.contains('is-collapsed') && uiState.crewCollapsed === true && uiState.crewScrollTop === scrollBefore, 'second fold did not save state');
  dispose();
  dispose = window.boot(host, env);
  await tick(180);
  root = host.shadowRoot;
  check(root.querySelector('#ledgerDock').classList.contains('is-collapsed'), 'folded state did not survive a live rebuild');
  check(root.querySelector('#ledgerBody').hidden === true, 'rebuilt dock body not hidden');
  btn = root.querySelector('#btnLedgerCollapse');
  check(btn.getAttribute('aria-expanded') === 'false' && btn.title === say('ledger.expand'), 'rebuilt button lost its expand label');
  btn.focus(); btn.click();
  await tick(140);
  check(!root.querySelector('#ledgerDock').classList.contains('is-collapsed') && root.querySelector('#ledgerBody').hidden === false, 'rebuilt dock did not expand');
  check(root.querySelectorAll('.crew-message').length === before.count + 1, 'rebuilt dock lost messages');
  check(root.querySelector('#ledgerListWrap').scrollTop === scrollBefore, 'saved scroll offset was not restored after rebuild + expand: ' + root.querySelector('#ledgerListWrap').scrollTop);
  dispose();

  // 6. Stacked (narrow) layout: the folded dock loses its tall fixed row height and becomes a right-aligned bar below the stage.
  const hostN = document.createElement('main');
  hostN.style.cssText = 'display:block;width:1000px;height:1000px';
  document.body.appendChild(hostN);
  const uiN = {};
  const disposeN = window.boot(hostN, { ...env, uiState: uiN });
  await tick(220);
  const rootN = hostN.shadowRoot;
  const appN = rootN.querySelector('.app'), dockN = rootN.querySelector('#ledgerDock'), btnN = rootN.querySelector('#btnLedgerCollapse'), stageN = rootN.querySelector('#stageWrap'), mainN = rootN.querySelector('.studio-main');
  check(appN.classList.contains('is-stacked') && !appN.classList.contains('is-crew-collapsed'), 'narrow fixture did not enter stacked expanded layout');
  check(rect(dockN).height >= 500 && getComputedStyle(mainN).gridTemplateColumns.split(' ').length === 1, 'narrow expanded layout is not a single tall column');
  btnN.click();
  await tick(140);
  const narrowMain = rect(mainN), narrowDock = rect(dockN), narrowStage = rect(stageN);
  check(dockN.classList.contains('is-collapsed') && appN.classList.contains('is-crew-collapsed'), 'narrow dock did not fold');
  check(narrowDock.height <= 72, 'narrow folded dock kept its tall fixed height: ' + narrowDock.height);
  check(getComputedStyle(mainN).gridTemplateColumns.split(' ').length === 1, 'folded stacked layout unexpectedly became multi-column');
  check(narrowDock.top >= narrowStage.bottom - 1, 'narrow folded bar is not below the stage');
  check(narrowDock.width < narrowMain.width * 0.5 && narrowMain.right - narrowDock.right <= 4, 'narrow folded bar is not a compact right-aligned pill: ' + JSON.stringify(narrowDock) + ' in ' + JSON.stringify(narrowMain));
  btnN.click();
  await tick(140);
  check(!dockN.classList.contains('is-collapsed') && rect(dockN).height >= 500, 'narrow dock did not restore its expanded height: ' + rect(dockN).height);
  disposeN();
}
