// Static checks that catch packaging and environment-coupling mistakes before npm pack / submission.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { DEFAULT_MODEL_PERSONAS } from '../personas.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const note = msg => console.log('  ' + msg);
const fail = msg => problems.push(msg);
const raw = p => fs.readFileSync(path.join(root, p));
const read = p => raw(p).toString('utf8');
const exists = p => fs.existsSync(path.join(root, p));
const size = p => fs.statSync(path.join(root, p)).size;

const pkg = JSON.parse(read('package.json'));
if (pkg.name !== 'dsh-chibi-studio') fail('unexpected package name');
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) fail('version is not SemVer');
if (pkg.private) fail('package.json must not be private for public distribution');
if (pkg.license !== 'MIT' || !exists('LICENSE')) fail('MIT license declaration/file missing');
if (pkg.dsh?.bundle?.patch !== './cordis.patch.yml') fail('bundle patch declaration missing');
if (pkg.dsh?.client?.platform !== 'web' || pkg.exports?.['./client'] !== './client.js') fail('web client export missing');
if (!pkg.engines?.dsh) fail('engines.dsh missing');

const required = ['index.js', 'personas.js', 'client.js', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'README.md', 'LICENSE'];
for (const file of required) if (!exists(file)) fail(`missing ${file}`);

for (const [key, target] of Object.entries(pkg.exports || {})) {
  if (key.includes('*')) continue;
  if (!exists(target)) fail(`export ${key} points at missing ${target}`);
}
if (pkg.exports?.['./locale/*.json'] !== './locale/*.json') fail('missing ./locale/*.json wildcard export');
for (const key of ['.', './client', './icon']) if (!pkg.exports?.[key]) fail(`missing export ${key}`);
const iconRef = pkg.exports?.['./icon'];
const iconPath = typeof iconRef === 'string' && /^\.\/[A-Za-z0-9._/-]+$/.test(iconRef) && !iconRef.split('/').includes('..')
  ? iconRef.slice(2) : null;
if (!iconPath) fail('./icon must export a package-relative file');
else if (!Array.isArray(pkg.files) || !pkg.files.includes(iconPath)) fail(`${iconPath} is missing from package.json files`);

const patch = read('cordis.patch.yml');
if (!patch.includes('id: chibi-studio') || !patch.includes(`name: ${pkg.name}`)) fail('cordis.patch.yml does not insert the package row');
if (!patch.includes('- insert:')) fail('cordis.patch.yml should be an insert-only bundle');

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
const crc32 = buf => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

// Decode the PNG the way an image loader does: check the signature and every
// chunk CRC, inflate the IDAT zlib stream, undo scanline filters and validate
// palette indices. This is a real pixel decode, not just a header check.
function decodePng(buf) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < signature.length || !buf.subarray(0, signature.length).equals(signature)) return { error: 'bad PNG signature' };
  let offset = signature.length;
  let header = null;
  let palette = null;
  let sawIend = false;
  const idat = [];
  while (offset < buf.length) {
    if (offset + 12 > buf.length) return { error: 'truncated chunk header' };
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) return { error: `truncated ${type} chunk` };
    if (!/^[A-Za-z]{4}$/.test(type)) return { error: 'invalid chunk type' };
    if (crc32(buf.subarray(offset + 4, dataEnd)) !== buf.readUInt32BE(dataEnd)) return { error: `CRC mismatch in ${type}` };
    const data = buf.subarray(dataStart, dataEnd);
    if (!header) {
      if (type !== 'IHDR' || length !== 13) return { error: 'PNG must start with a 13-byte IHDR chunk' };
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
      const legalDepths = { 0: [8, 16], 2: [8, 16], 3: [8], 4: [8, 16], 6: [8, 16] };
      if (!width || !height) return { error: 'IHDR has a zero dimension' };
      if (!legalDepths[colorType]?.includes(bitDepth)) return { error: `unsupported PNG colour type ${colorType} / bit depth ${bitDepth}` };
      if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) return { error: 'unsupported PNG compression, filter or interlace method' };
      header = { width, height, bitDepth, colorType, channels: channelsByType[colorType] };
    } else if (type === 'IHDR') return { error: 'duplicate IHDR chunk' };
    if (type === 'PLTE') {
      if (palette) return { error: 'duplicate PLTE chunk' };
      if (!length || length % 3 !== 0 || length > 768) return { error: 'invalid PLTE chunk length' };
      palette = data;
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') {
      if (length !== 0) return { error: 'IEND chunk is not empty' };
      sawIend = true;
      offset = dataEnd + 4;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!header) return { error: 'missing IHDR chunk' };
  if (!sawIend) return { error: 'missing IEND chunk' };
  if (offset !== buf.length) return { error: 'trailing bytes after IEND' };
  if (!idat.length) return { error: 'missing IDAT pixel data' };
  if (header.colorType === 3) {
    if (!palette) return { error: 'indexed-colour PNG is missing PLTE' };
    if (palette.length / 3 > (1 << header.bitDepth)) return { error: 'PLTE has too many entries for the bit depth' };
  }
  if (palette && header.colorType !== 2 && header.colorType !== 3 && header.colorType !== 6) return { error: 'unexpected PLTE chunk' };
  let pixels;
  try { pixels = inflateSync(Buffer.concat(idat)); } catch (error) { return { error: `IDAT zlib stream does not inflate (${error.message})` }; }
  const bitsPerPixel = header.channels * header.bitDepth;
  const filterUnit = Math.max(1, bitsPerPixel / 8);
  const rowBytes = Math.ceil(header.width * bitsPerPixel / 8);
  if (pixels.length !== header.height * (rowBytes + 1)) return { error: `inflated pixel size ${pixels.length} does not match ${header.width}x${header.height}` };
  const paletteEntries = palette ? palette.length / 3 : 0;
  let previous = Buffer.alloc(rowBytes);
  for (let y = 0; y < header.height; y++) {
    const start = y * (rowBytes + 1);
    const filterType = pixels[start];
    if (filterType > 4) return { error: `invalid filter type ${filterType} on row ${y}` };
    const row = Buffer.from(pixels.subarray(start + 1, start + 1 + rowBytes));
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= filterUnit ? row[x - filterUnit] : 0;
      const above = previous[x];
      const upperLeft = x >= filterUnit ? previous[x - filterUnit] : 0;
      let predictor = 0;
      if (filterType === 1) predictor = left;
      else if (filterType === 2) predictor = above;
      else if (filterType === 3) predictor = (left + above) >> 1;
      else if (filterType === 4) {
        const p = left + above - upperLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - above);
        const pc = Math.abs(p - upperLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? above : upperLeft;
      }
      row[x] = (row[x] + predictor) & 0xff;
    }
    if (header.colorType === 3) {
      for (let x = 0; x < rowBytes; x++) if (row[x] >= paletteEntries) return { error: `palette index ${row[x]} out of range on row ${y}` };
    }
    previous = row;
  }
  return { ...header, paletteEntries };
}

let iconSummary = 'missing';
if (iconPath && exists(iconPath)) {
  if (!fs.lstatSync(path.join(root, iconPath)).isFile()) fail(`${iconPath} must be a regular file inside the package`);
  const icon = raw(iconPath);
  const iconBytes = icon.length;
  if (iconBytes > 256 * 1024) fail(`${iconPath} exceeds 256 KiB (${iconBytes} bytes)`);
  if (path.extname(iconPath).toLowerCase() !== '.png') fail(`${iconPath} is not a .png matching the PNG decoder`);
  else {
    const png = decodePng(icon);
    if (png.error) fail(`${iconPath} is not a decodable PNG: ${png.error}`);
    else {
      if (png.width !== png.height) fail(`${iconPath} must be square, got ${png.width}x${png.height}`);
      if (png.width < 64) fail(`${iconPath} is too small for a plugin icon (${png.width}x${png.height}; need at least 64x64)`);
      const colour = png.colorType === 3 ? `${png.paletteEntries}-entry palette` : `colour type ${png.colorType}`;
      iconSummary = `${png.width}x${png.height} PNG, ${png.bitDepth}-bit ${colour}, ${iconBytes} bytes`;
      note(`icon ${iconPath}: ${iconSummary}`);
    }
  }
}

const expectedTitles = { zh: '肥鱼工作室', en: 'Feiyu Studio' };
for (const lang of ['en', 'zh']) {
  const rawLocale = read(`locale/${lang}.json`);
  const meta = JSON.parse(rawLocale).meta;
  if (!meta?.title || !meta?.description) fail(`locale/${lang}.json missing meta title/description`);
  if (meta.detail) fail(`locale/${lang}.json declares an unshipped detail document`);
  if (meta?.title !== expectedTitles[lang]) fail(`locale/${lang}.json plugin title is ${meta?.title}, expected ${expectedTitles[lang]}`);
  if (/星灯|Chibi Studio/.test(rawLocale)) fail(`locale/${lang}.json still uses the retired studio name`);
}

const client = read('client.js');
for (const marker of ['uiState.seatResting', 'data-seat-rest', 'seats.recall', 'seats.busy', '.seat-actions', '.crew-avatar img', 'data-avatar=', 'img.parentElement.dataset.avatar', 'draggable="false"']) {
  if (!client.includes(marker)) fail(`missing v13 resting or portrait wiring: ${marker}`);
}
for (const marker of ["node.kind === 'turn-trigger'", "node.kind === 'context'", 'actors[id] ? actors[id].state : cfg.status', 'for (const member of fullRoster) startMemberReader(member.id)', 'Offstage and resting members keep their readers']) {
  if (!client.includes(marker)) fail(`missing v14 real projected inputs or whole-team readers: ${marker}`);
}
for (const marker of ['createChibiUiStateStore', 'const STUDIO_UI_STATE = createChibiUiStateStore()', 'STUDIO_UI_STATE.forSession(props.sessionId)', 'const CHIBI_STUDIO_SUBAGENT_TAG = \'[studio]\'', 'function chibiStudioLabel(raw)', 'if (label === null) continue']) {
  if (!client.includes(marker)) fail(`missing v15 module-lifetime UI state or studio-tag filter: ${marker}`);
}
if (client.includes("uiStateRef.current = { panelOpen: false, memberId: null }")) fail('v15 UI state must come from the module-lifetime store, not a fresh per-mount object');
for (const marker of ['id="seatDialog"', 'id="btnSeats"', 'chibi-seat-change', 'seatRevision', 'planChibiSeats', 'chibiUpdateSeatActivity', 'normalizeChibiGroupChat(records, knownRoster)', 'data-seat-pin', 'seats.bring']) {
  if (!client.includes(marker)) fail(`missing v12 seating wiring: ${marker}`);
}
// v16 — plugin/view naming plus automatic archive (retire readers, keep frozen chat).
for (const marker of ['"view.label":"肥鱼工作室"', '"view.label":"Feiyu Studio"', 'const CHIBI_ARCHIVE_MS = 5 * 60 * 1000', 'function chibiUpdateQuietSince(', 'function planChibiArchive(', 'uiState.seatQuietSince', 'uiState.seatLedgerCache', 'scheduleArchiveExpiry()', 'data-seat-archive', 'data-seat-recall', "state: 'archived'", 'for (const member of archivedRoster)', 'if (archiveTimer)']) {
  if (!client.includes(marker)) fail(`missing v16 auto-archive wiring: ${marker}`);
}
if (client.includes('星灯工作室')) fail('client bundle still shows the retired 星灯工作室 view label');
// v16.2 — the in-studio header logo uses the real exported icon, not the old CSS orb.
for (const marker of ['const BRAND_ICON =', 'icon: BRAND_ICON', '--studio-logo', 'background-image:var(--studio-logo', '.studio-feiyu .logo::before,.studio-feiyu .logo::after{display:none;content:none}', "app.style.setProperty('--studio-logo', 'url(\"' + env.icon + '\")')"]) {
  if (!client.includes(marker)) fail(`missing v16.2 Big Fish header-logo wiring: ${marker}`);
}
if (iconPath && exists(iconPath)) {
  const iconData = 'const BRAND_ICON = ' + JSON.stringify(`data:image/png;base64,${raw(iconPath).toString('base64')}`);
  if (!client.includes(iconData)) fail('client BRAND_ICON is not the current exported icon.png; rebuild client.js');
}
// v23.4 — the right-aligned user chat avatar carries the official DSH/DeepSeek
// whale icon byte-for-byte (never redrawn or recolored), embedded in the bundle.
if (!exists('assets/ui/deepseek-whale.png')) fail('missing official DeepSeek whale avatar asset');
else {
  const whaleBytes = raw('assets/ui/deepseek-whale.png');
  const whalePng = decodePng(whaleBytes);
  if (whalePng.error || whalePng.width !== 1024 || whalePng.height !== 1024) fail('official DeepSeek whale avatar must be a decodable 1024x1024 PNG');
  const whaleData = 'const USER_WHALE = ' + JSON.stringify(`data:image/png;base64,${whaleBytes.toString('base64')}`);
  if (!client.includes(whaleData) || !client.includes('userWhale: USER_WHALE')) fail('client USER_WHALE is not the official whale asset or the wrapper does not pass it; rebuild client.js');
}
// v18 — the studio owns the full conversation viewport and drops decorative copy.
for (const marker of ["flex: '1 1 0'", 'overflowY: \'auto\'', '.studio-feiyu.is-stacked{flex:none;height:auto;min-height:100%;overflow:visible}', 'height:auto;align-self:stretch;border-radius:24px', "app.classList.toggle('is-stacked', stacked)", "stage.style.left = Math.max(0, (width - artWidth) / 2) + 'px'"]) {
  if (!client.includes(marker)) fail(`missing v18 full-height studio layout wiring: ${marker}`);
}
for (const retired of ['class="footnote"', 'class="ledger-foot"', 'class="ledger-kicker"', 'stat stat-mode', 'AVATAR CASTING', 'CREW ON DUTY', 'RECORD INSPECTOR', '"footnote.live"', '"ledger.privacy"', '"work.privacy"', '"members.desc"', '"settings.desc"']) {
  if (client.includes(retired)) fail(`retired decorative copy or markup still in client: ${retired}`);
}
// v20 — Host injects user personas for delegated subagents; Client edits the same names through configForms.
const hostSource = read('index.js');
for (const marker of ['export const Config = Schema.object', "export const PERSONA_SECTION = 'studio:model-persona'", 'export const PERSONA_ORDER = -900', 'export function isSubagentAgent(agent)', 'export function personaFieldForSelection(selection)', 'export function personaConfigValue(config, field)', 'export function personaSectionText(config, context)', 'ctx.systemPrompt.section({', 'interpolate: false']) {
  if (!hostSource.includes(marker)) fail(`missing v20 Host persona wiring: ${marker}`);
}
for (const marker of ['personaDialog', 'btnPersonas', 'btnSavePersonas', 'data-persona-field', 'personaForm: props.chibiPersonaForm', "configForms.get('chibi-studio')", 'chibiPersonaForm: personaForm', 'personas.button', 'personas.saveFailed', 'personaForm.mutate(ops)']) {
  if (!client.includes(marker)) fail(`missing v20 persona editor wiring: ${marker}`);
}
for (const field of ['personaDeepseek', 'personaGpt', 'personaGlm', 'personaClaude', 'personaGemini', 'personaQwen', 'personaKimi', 'personaGrok']) {
  if (!hostSource.includes(field) || !client.includes(field)) fail(`v20 persona field missing on one side: ${field}`);
}
if (!pkg.dependencies?.['@deepseek-ai/schemastery']) fail('v20 Host Config needs the schemastery dependency');
// v23.6 — owner-authored default personas travel with both halves of the plugin.
if (!Array.isArray(pkg.files) || !pkg.files.includes('personas.js')) fail('v23.6 packaged personas.js is missing from package.json files');
if (!hostSource.includes("import { DEFAULT_MODEL_PERSONAS } from './personas.js'") || !hostSource.includes('default(DEFAULT_MODEL_PERSONAS[field])')) fail('v23.6 Host Config does not use the packaged owner persona defaults');
if (!client.includes('const DEFAULT_PERSONAS = ' + JSON.stringify(DEFAULT_MODEL_PERSONAS))) fail('v23.6 client bundle does not embed the exact packaged defaults; rebuild client.js');
if (!client.includes('createChibiPersonaState(DEFAULT_PERSONAS)') || !client.includes('personaDefaults: DEFAULT_PERSONAS')) fail('v23.6 client editor does not receive the packaged defaults');
for (const [field, value] of Object.entries(DEFAULT_MODEL_PERSONAS)) {
  if (typeof value !== 'string' || !value.includes('-roleKey：') || !value.includes('-roleDesc：')) fail(`v23.6 default persona is missing or malformed: ${field}`);
}
if (!pkg.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-settings')) fail('v20 Client should order after dsh-client-ui-settings for configForms');
// v21 — unified redrawn packs: eight role frames, shared real-blink cadence, one display height.
for (const marker of ["const CHIBI_FRAME_ROLES = ['neutral', 'blink', 'smile', 'happy', 'work', 'work_blink', 'sleepy', 'celebrate']", 'function chibiMakeCast(lead)', 'if (!beat.blink) this.setActivity(beat.act);', 'function chibiBeatDelay(beat, random, floor)', 'chibiBeatDelay(beat, this.nextRandom(), 600)', 'chibiBeatDelay(step, this.nextRandom(), 500)', 'height: 360, images: env.assets.deepseek', 'height: 360, images: env.assets.grok']) {
  if (!client.includes(marker)) fail(`missing v21 unified sprite acting wiring: ${marker}`);
}
if (client.includes('height: 320, images: env.assets.deepseek') || client.includes('height: 346, images: env.assets.gpt')) fail('old per-model display height fudge factors remain');
// v21.3 — review hardening: persistent per-field persona drafts, validated cues, honest stats/motion, lazy remote images.
for (const marker of [
  'const CHIBI_PERSONA_FIELDS =', 'function createChibiPersonaState(defaults)', 'function chibiPersonaSync(state, values, force)',
  'function chibiPersonaChanges(state)', 'function chibiPersonaApplySaved(state, savedFields)', 'personaState: personaRef.current',
  'const personaRef = React.useRef(null);', 'chibiPersonaApplySaved(personaState, savedFields)', 'personaState.render?.();',
  "data-persona-adopt=", "personas.conflictHint", "personas.caveat", 'class="persona-caveat" id="personaCaveat"', ".persona-caveat{", "profiles.get(ev.id)?.status !== 'done'",
  'work: snap && snap.work ? snap.work : null', 'const prefersReducedMotion = () =>', 'if (prefersReducedMotion()) return;',
  'transition !== this.frameRun) return;', 'data-remote-image="', 'remoteButton.replaceWith(link)', 'data-remote-alt="',
]) {
  if (!client.includes(marker)) fail(`missing v21.3 review hardening: ${marker}`);
}
for (const retired of ['beat.blink ? Math.max(120,', 'transition !== this.frameRun || this.current !== frame', 'work: actor && snap && snap.work ? snap.work : null', 'chibiCrewRichText(body)']) {
  if (client.includes(retired)) fail(`retired v21.3 bug marker remains: ${retired}`);
}
for (const key of ['deepseek', 'gpt', 'glm', 'claude', 'gemini', 'qwen', 'kimi', 'grok']) {
  for (let i = 1; i <= 8; i++) {
    const asset = `assets/web/${key}-${String(i).padStart(2, '0')}.webp`;
    if (!exists(asset) || size(asset) < 1024) fail(`missing redrawn runtime frame ${asset}`);
  }
}
// v21.1 — chat circle crops retuned to the redraw's normalized 384x512 neutral frames.
const v211AvatarCrops = {
  deepseek: 'width:175%;top:-14%;left:53%', gpt: 'width:171%;top:-18%;left:51%',
  glm: 'width:175%;top:-14%;left:50%', claude: 'width:192%;top:-25%;left:51%',
  gemini: 'width:200%;top:-20.5%;left:50%', qwen: 'width:187.3%;top:-23.2%;left:41.2%',
  kimi: 'width:178.6%;top:-20.7%;left:49.1%', grok: 'width:225%;top:-38.5%;left:33.6%',
};
for (const [key, crop] of Object.entries(v211AvatarCrops)) {
  if (!client.includes(`.studio-feiyu .crew-avatar[data-avatar=${key}] img{${crop}}`)) fail(`missing v21.1 ${key} chat-avatar face crop (${crop})`);
}
if (client.includes('width:199%;top:-3%;left:54%') || client.includes('width:196%;top:-2%') || client.includes('width:193%;top:-8%;left:55%') || client.includes('width:190%;top:-8%')) fail('old-art chat avatar crop offsets remain');
for (const marker of ['archivedRoster', 'for (const member of fullRoster) startMemberReader(member.id)']) {
  if (!client.includes(marker)) fail(`missing v16 archived roster boundary: ${marker}`);
}
for (const marker of ['normalizeChibiGroupChat', 'data-ledger-mode="chat"', 'data-ledger-mode="raw"', 'data-chat-toggle', 'aria-expanded', 'crew.cut', 'crew.auto', "chibiCrewRichText(body, t('crew.loadImage'), ledgerState.loadedImages)", '.crew-body.is-clipped']) {
  if (!client.includes(marker)) fail(`missing v11 group chat wiring: ${marker}`);
}
// v19 — rich chat: tiny escaped Markdown subset, raster-only data images, keyboard access.
for (const marker of ['function chibiSafeCrewUrl(raw, image = false)', 'function chibiCrewRichText(raw, loadLabel, loadedRemote)', 'class="crew-img-load" data-remote-image=', 'const remoteButton =', 'remoteButton.replaceWith(link)', 'referrerpolicy="no-referrer"', 'class="crew-img-link"', 'class="crew-code"', 'role="button" tabindex="0" data-ledger-key=', "ev.target.closest('a')", "if (ev.key === 'Enter' || ev.key === ' ')", 'body.click()']) {
  if (!client.includes(marker)) fail(`missing v19 rich-chat wiring: ${marker}`);
}
for (const marker of [".crew-body .crew-link{", ".crew-body .crew-code{", ".crew-body .crew-img-link{", ".crew-body .crew-img{", ".crew-body:focus-visible{"]) {
  if (!client.includes(marker)) fail(`missing v19 rich-chat styling: ${marker}`);
}
if (!client.includes(`id: ${JSON.stringify(pkg.name)}`)) fail('client module id does not match package name');
if (!client.includes("name: 'conversation.view'")) fail('client does not register conversation.view');
if (!client.includes('enqueueChibiCues(cueQueueRef.current, events, observedAt)') || !client.includes('cueQueue: cueQueueRef.current')) fail('client is missing the shared live cue queue wiring');
if (!client.includes('class="settings-dialog member-dialog"') || !client.includes('function openMemberDialog') || !client.includes('uiState: uiStateRef.current')) fail('client is missing the on-demand member detail wiring');
if ((client.match(/data:image\/webp;base64,/g) || []).length !== 69) fail('client should embed exactly 64 avatar frames plus two studio backgrounds and three painted desks');
if (!client.includes('const BACKGROUNDS = {"light":"data:image/webp;base64,') || !client.includes('const BACKGROUND = BACKGROUNDS.dark;') || !client.includes('background: BACKGROUND, backgrounds: BACKGROUNDS') || !client.includes('stage-painted-bg')) fail('client is missing the inlined Feiyu Studio background wiring');
if (!client.includes('class="ledger-dock"') || !client.includes('normalizeChibiLedger') || !client.includes("target('chat')")) fail('client is missing the persistent read-only crew ledger');
if (!client.includes('workstationMarkup') || !client.includes('class="ws-screen"') || !client.includes('setStationTool') || !client.includes('v5 · 夜航工位')) fail('client is missing the per-actor instrument workstation stage');
if (!client.includes('const DESKS =') || !client.includes('desks: DESKS') || !client.includes('class="ws-wood"') || !client.includes('data-desk=') || !client.includes('v6 · 手绘实木办公桌')) fail('client is missing embedded painted wooden desks or their RGBA artwork wiring');
if (!client.includes('status-member') || !client.includes('clip-path:inset(0 0 22% 0)')) fail('client is missing rim name capsules or the desk apron sprite tuck');
if (!client.includes('v8 · 赛璐璐海风桌面') || !client.includes('v9 · 雾白办公室') || !client.includes("['mist', 'ash', 'frost', 'mist', 'ash', 'frost', 'mist']") || !client.includes('.studio-feiyu .workstation .ws-screen{display:none!important}')) fail('client is missing the v9 soft anime-office desk palette or has not retired the old in-front panel');
if (!client.includes('v10 · 角色小剧场') || !client.includes('const CHIBI_ACTING =') || !client.includes('class="sprite-stack"') || !client.includes('chibiWorkSpark') || !client.includes('a.celebrate(() =>') || !client.includes('status.snack')) fail('client is missing the v10 per-avatar acting director, crossfade stage or habit labels');
if (client.includes('tick = 1 - tick') || !client.includes('.sprite-stack .sprite{grid-area:1/1') || !client.includes('chibiWorkFocus')) fail('client still runs the old two-frame arm/body bob or lost the calm stack-animation override');
if (!client.includes("name: 'conversation.composer'") || !client.includes('priority: 50') || !client.includes("'data-conversation-composer-overlay': ''") || !client.includes('priority: 50') || !client.includes('promptMember: props.chibiPrompt')) fail('client is missing the studio-only composer takeover or overlay opt-in');
if (!client.includes('binding.session.prompt(') || !client.includes('ctx.sessions.retain(targetSessionId') || !client.includes('class="flytalk"') || !client.includes('launchPaperPlane') || !client.includes('talk.accepted')) fail('client is missing the floating paper-plane composer or the retained SessionBinding prompt bridge');
// v23.5: one user send = one idempotent Host submission and one plane. The
// bridge joins duplicate in-flight triggers; the legacy fixed-origin user cue
// must not launch a second plane.
for (const marker of ['beginSubmission({ mode: \'queue\', text, attachments: [] })', 'receipt.requestId', 'talkFlights', 'env.promptMember(cfg.sessionId, text, sending.items.map(item => item.id), talk.abort.signal, sending)', 'sending.attempt !== attempt']) {
  if (!client.includes(marker)) fail('client is missing v23.5 single-flight submission marker: ' + marker);
}
if (client.includes("paperPlane(null, 'lead'")) fail('client still launches the legacy fixed-origin paper plane for user messages');
if (client.includes('ctx.sessions.get(')) fail('client must use the public ISessions retain()/binding() face, not the private SessionManager.get()');
if (/https?:\/\//.test(client)) fail('client bundle contains a remote URL');
// JSON.stringify escapes CSS newlines as backslash-r / backslash-n, so a drive-letter
// check on the generated bundle must require an escaped backslash or a forward slash.
if (/(?:[A-Za-z]:\\\\|file:\/\/|localhost|127\.0\.0\.1)/.test(client)) fail('client bundle contains an absolute/local-machine reference');

const runtimeSources = ['index.js', 'client.js', 'package.json', 'cordis.patch.yml', iconPath, 'README.md', 'locale/en.json', 'locale/zh.json'].filter(Boolean);
for (const file of runtimeSources) {
  if (!exists(file)) continue;
  // Binary icon bytes are scanned as latin1 so ASCII path fragments stay intact.
  const text = file === iconPath ? raw(file).toString('latin1') : read(file);
  if (/[A-Za-z]:[\\/]{1,2}(?:Users|Documents|DSH)\b|\/Users\/[^/\s]+/i.test(text)) fail(`${file} leaks a local machine path`);
}

note(`package ${pkg.name}@${pkg.version}`);
note(`engines.dsh ${pkg.engines?.dsh}`);
note(`client ${(size('client.js') / 1024 / 1024).toFixed(2)} MiB, icon ${iconPath || 'unresolved'}: ${iconSummary}`);
note('requires DSH >= 0.3.0-rc.4; live Host registration is not inspected by this static check');
if (problems.length) {
  console.error('\nFAILED:');
  for (const p of problems) console.error(' - ' + p);
  process.exit(1);
}
console.log('OK: manifest, exports, locales, icon, patch, bundle envelope and bundling hygiene');
