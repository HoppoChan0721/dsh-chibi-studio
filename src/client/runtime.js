/* Chibi Studio browser runtime. Concatenated into the generated client module by scripts/build-client.mjs. */

/* v21 unified acting atlas. Every redrawn pack uses the same eight frame roles
   (zero-based): 0 neutral open eyes, 1 neutral blink, 2 warm smile, 3 happy
   open-mouth laugh, 4 focused work, 5 work blink, 6 sleepy/yawn, 7 celebrate.
   All eight characters share the same idle rhythm, work breathing, real blink
   beats and finale; only their leading idle temperament label differs (which
   prop the CSS decor adds). Blink beats are short and do not relabel status. */
const CHIBI_FRAME_ROLES = ['neutral', 'blink', 'smile', 'happy', 'work', 'work_blink', 'sleepy', 'celebrate'];
function chibiMakeCast(lead) {
  return {
    idle: [
      { act: lead, frame: 0, hold: 3200 }, { frame: 1, hold: 175, blink: true },
      { act: 'calm', frame: 0, hold: 2200 }, { act: lead, frame: 2, hold: 2500 },
      { act: 'calm', frame: 0, hold: 2200 }, { frame: 1, hold: 175, blink: true },
      { act: lead, frame: 0, hold: 2200 }, { act: 'calm', frame: 3, hold: 1700 },
      { act: 'calm', frame: 0, hold: 2100 }, { act: 'doze', frame: 6, hold: 2300 },
      { act: 'calm', frame: 0, hold: 1900 },
    ],
    work: [{ frame: 4, hold: 1500 }, { frame: 5, hold: 170, blink: true }, { frame: 4, hold: 1100 }, { frame: 5, hold: 170, blink: true }, { frame: 4, hold: 1300 }],
    finish: [{ frame: 2, hold: 220 }, { frame: 3, hold: 260 }, { frame: 7, hold: 380 }, { frame: 3, hold: 240 }, { frame: 7, hold: 540 }],
  };
}
const CHIBI_IDLE_LEADS = { deepseek: 'daze', gpt: 'daze', glm: 'doze', claude: 'hum', gemini: 'doze', qwen: 'tea', kimi: 'daze', grok: 'snack' };
const CHIBI_ACTING = Object.fromEntries(Object.entries(CHIBI_IDLE_LEADS).map(([key, lead]) => [key, chibiMakeCast(lead)]));
const CHIBI_REST_FRAMES = Object.fromEntries(Object.keys(CHIBI_IDLE_LEADS).map(key => [key, [0, 1, 2, 3, 6]]));
const CHIBI_FINISH_FRAMES = Object.fromEntries(Object.keys(CHIBI_IDLE_LEADS).map(key => [key, [2, 3, 7]]));
/** Deterministic 32-bit seed for actor timings. */
function chibiMotionSeed(text) {
  let hash = 2166136261;
  for (const ch of String(text == null ? '' : text)) { hash ^= ch.codePointAt(0); hash = Math.imul(hash, 16777619); }
  return hash >>> 0;
}
/** Actual scheduled hold for an idle/work beat. Short blink beats never inherit the work-loop floor. */
function chibiBeatDelay(beat, random, floor) {
  const r = Math.max(0, Math.min(1, Number(random) || 0));
  const hold = Math.max(0, Number(beat && beat.hold) || 0);
  if (beat && beat.blink) return Math.max(120, Math.round(hold * (0.9 + r * 0.2)));
  return Math.max(floor || 0, Math.round(hold * (1 + (r * 2 - 1) * 0.06)));
}

// Seat membership is a view projection only. An initially completed entry
// has no known completion time: don't give historical work a fresh grace period.
function chibiUpdateSeatActivity(members, activity = new Map(), now = Date.now()) {
  const next = new Map();
  for (const { id, status } of members) {
    const old = activity.get(id);
    if (old && old.status === status) { next.set(id, old); continue; }
    const active = status === 'working' || (old && (old.status === 'working' || status === 'done'));
    next.set(id, { status, lastActiveAt: active ? now : old?.lastActiveAt });
  }
  return next;
}

/**
 * One presentation-only state object for the currently viewed conversation.
 * It lives outside React so switching to another studio tab and back reuses the
 * same pins/rest list. Switching to a different conversation starts fresh; a
 * full page reload intentionally resets it because nothing is written to disk.
 */
function createChibiUiStateStore() {
  let owner = null, state = null;
  return {
    forSession(sessionId) {
      if (!state || owner !== sessionId) {
        owner = sessionId || null;
        state = { panelOpen: false, memberId: null };
      }
      return state;
    },
  };
}

function planChibiSeats(members, { pins = new Set(), resting = new Set(), activity = new Map(), now = Date.now(), graceMs = 25000, incumbents = new Set() } = {}) {
  // A fresh working snapshot recalls an agent, never restoring a former pin.
  const asleep = new Set(members.slice(1).filter(m => resting.has(m.id) && m.status !== 'working').map(m => m.id));
  const children = members.slice(1).filter(m => !asleep.has(m.id));
  const fixed = new Set(children.filter(m => pins.has(m.id) && !resting.has(m.id)).slice(0, 6).map(m => m.id));
  const ranked = children.map((member, index) => {
    const { id, status } = member;
    const last = activity.get(id)?.lastActiveAt;
    const recent = Number.isFinite(last) && now - last < graceMs;
    const priority = fixed.has(id) ? 0 : status === 'working' ? (incumbents.has(id) ? 1 : 2)
      : recent ? 3 : status === 'done' ? 5 : 4;
    return { id, index, priority, time: priority === 3 ? last : 0 };
  });
  ranked.sort((a, b) => a.priority - b.priority || b.time - a.time || a.index - b.index);
  const chosen = new Set(ranked.slice(0, 6).map(r => r.id));
  return { visible: members.filter((m, i) => i === 0 || chosen.has(m.id)),
    offstage: children.filter(m => !chosen.has(m.id)), pins: fixed, resting: asleep };
}

/**
 * Archive is a presentation/read-bridge retirement, never session control.
 * A non-lead, non-working tagged member starts a quiet clock when its current
 * status is first observed; after `archiveMs` of the same quiet status it
 * leaves the active roster. Archived members stay archived until manually
 * recalled or seen working again (DSH waking a retired agent auto-recalls it).
 * `dueAt` is the next expiry the view should wake itself for.
 */
const CHIBI_ARCHIVE_MS = 5 * 60 * 1000;
function chibiUpdateQuietSince(members, quiet = new Map(), now = Date.now()) {
  const next = new Map();
  if (!Array.isArray(members)) return next;
  for (let i = 1; i < members.length; i++) {
    const { id, status } = members[i];
    if (status === 'working') continue;
    const old = quiet instanceof Map ? quiet.get(id) : undefined;
    if (old && old.status === status && Number.isFinite(old.since)) next.set(id, old);
    else next.set(id, { status, since: now });
  }
  return next;
}
function planChibiArchive(members, { archived = new Map(), quiet = new Map(), now = Date.now(), archiveMs = CHIBI_ARCHIVE_MS } = {}) {
  const list = Array.isArray(members) ? members : [];
  const present = new Set(list.slice(1).map(m => m.id));
  const next = new Map(), restored = [];
  if (archived instanceof Map) {
    for (const [id, entry] of archived) {
      if (id === 'lead') continue;
      if (!present.has(id)) { restored.push(id); continue; }
      const member = list.find(m => m.id === id);
      if (member && member.status === 'working') { restored.push(id); continue; }
      next.set(id, entry);
    }
  }
  let dueAt = null;
  for (const member of list.slice(1)) {
    if (next.has(member.id) || member.status === 'working') continue;
    const entry = quiet instanceof Map ? quiet.get(member.id) : undefined;
    if (!entry || entry.status !== member.status || !Number.isFinite(entry.since)) continue;
    const due = entry.since + archiveMs;
    if (now >= due) next.set(member.id, { at: now });
    else if (dueAt === null || due < dueAt) dueAt = due;
  }
  return { active: list.filter(m => !next.has(m.id)), archived: next, dueAt, restored };
}

/* v21.3 persona drafts live above bootStudio so live rebuilds cannot erase edits.
   base = last persisted snapshot, drafts = editor text, conflicts = fields changed
   elsewhere while locally dirty. Only changed, non-conflicting fields are saved. */
const CHIBI_PERSONA_FIELDS = ['personaDeepseek', 'personaGpt', 'personaGlm', 'personaClaude', 'personaGemini', 'personaQwen', 'personaKimi', 'personaGrok'];
function createChibiPersonaState(defaults) {
  const state = {
    drafts: Object.create(null), base: Object.create(null), conflicts: new Set(), saving: false,
    submitted: null, saveBase: null, open: false, focusField: null, selectionStart: 0, selectionEnd: 0,
    statusKey: '', statusTone: '', render: null,
  };
  // v23.6: packaged defaults are the clean initial baseline. A live ConfigForm
  // snapshot (including saved custom text or an explicit blank opt-out) then
  // replaces them as an external clean value without producing a dirty field.
  if (defaults && typeof defaults === 'object') {
    for (const field of CHIBI_PERSONA_FIELDS) {
      if (typeof defaults[field] !== 'string') continue;
      const text = defaults[field].slice(0, 4000);
      state.drafts[field] = text; state.base[field] = text;
    }
  }
  return state;
}
function chibiPersonaSync(state, values, force) {
  if (!state || !values || typeof values !== 'object') return state;
  for (const field of CHIBI_PERSONA_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(values, field)) continue;
    const incoming = typeof values[field] === 'string' ? values[field] : '';
    const hasBase = Object.prototype.hasOwnProperty.call(state.base, field);
    const prev = state.base[field], draft = state.drafts[field], hasDraft = typeof draft === 'string';
    if (force || !hasDraft) {
      state.drafts[field] = incoming;
      state.conflicts.delete(field);
    } else if (state.conflicts.has(field)) {
      // Another external value does not silently resolve an existing conflict.
      // If the outside world now equals the user's draft, both sides agree.
      if (incoming === draft) state.conflicts.delete(field);
    } else {
      const ownEcho = !!(state.submitted && Object.prototype.hasOwnProperty.call(state.submitted, field) && incoming === state.submitted[field]);
      if (!ownEcho) {
        const dirty = hasBase && draft !== prev;
        if (!dirty) state.drafts[field] = incoming;
        else if (incoming !== prev && incoming !== draft) state.conflicts.add(field);
      }
    }
    state.base[field] = incoming;
  }
  return state;
}
function chibiPersonaChanges(state) {
  if (!state) return [];
  return CHIBI_PERSONA_FIELDS.filter(field => typeof state.drafts[field] === 'string' && state.drafts[field] !== (typeof state.base[field] === 'string' ? state.base[field] : ''));
}
function chibiPersonaResolve(state, field, mode) {
  if (!state || !state.conflicts.has(field)) return state;
  if (mode === 'external') state.drafts[field] = typeof state.base[field] === 'string' ? state.base[field] : '';
  state.conflicts.delete(field);
  return state;
}
function chibiPersonaApplySaved(state, savedFields) {
  if (!state) return state;
  const saved = new Set(Array.isArray(savedFields) ? savedFields : []);
  const submitted = state.submitted || {}, before = state.saveBase || {};
  for (const field of Object.keys(submitted)) {
    if (!saved.has(field)) continue;
    const sent = submitted[field], current = state.base[field], prior = before[field];
    // Optimistically advance only when no newer outside value arrived while the
    // request was in flight. A stale snapshot can then never clear a later edit.
    if (current === prior || current === sent) state.base[field] = sent;
    if (state.drafts[field] === sent && state.base[field] === sent) state.conflicts.delete(field);
  }
  state.saving = false; state.submitted = null; state.saveBase = null;
  return state;
}

function bootStudio(host, env) {
  'use strict';
  // Gentle one-shot greeting cadence: each frame gets enough time to read as
  // a pose; live "done" uses the shorter per-avatar finish below instead.
  const GREET_MS = [180, 190, 200, 190, 200, 200, 220, 380];
  const t = (key, vars) => env.t(key, vars);
  // One motion preference for actors and painted overlays. Tests may pin it
  // through env.reduceMotion; production follows the OS/browser query.
  const prefersReducedMotion = () => typeof env.reduceMotion === 'boolean' ? env.reduceMotion : (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const frameCount = Object.values(env.assets || {}).reduce((total, frames) => total + (Array.isArray(frames) ? frames.length : 0), 0);
  const esc = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
  const svgMoon = '<svg viewBox="0 0 1440 78" preserveAspectRatio="none" aria-hidden="true"></svg>';
  const MAX_SEATS = 7;
  const DEFAULT_ROSTER = [
    { id: 'deepseek', name: 'DeepSeek', roleKey: 'role.deepseek' },
    { id: 'gpt', name: 'GPT', roleKey: 'role.gpt' },
    { id: 'glm', name: 'GLM', roleKey: 'role.glm' },
  ];
  // The host adapter can later provide the live roster here. Until then the
  // scripted demo uses three members; extra seats stay open for more agents.
  const rosterSource = Array.isArray(env.roster) && env.roster.length ? env.roster : DEFAULT_ROSTER;
  // Every tagged member known to the catalog (archived ones included). This is
  // only used for identity/profile lookup and archive bookkeeping; the active
  // `fullRoster` below drives seats, actors and DSH read bridges.
  const knownRoster = rosterSource.map((member, index) => ({
    id: String(member.id || ('agent-' + index)).replace(/[^a-zA-Z0-9_-]/g, '-'),
    name: String(member.name || member.id || ('Agent ' + (index + 1))),
    agentName: member.agentName, parentSessionId: member.parentSessionId,
    roleKey: typeof member.roleKey === 'string' ? member.roleKey : null,
    role: typeof member.role === 'string' ? member.role : null,
    model: typeof member.model === 'string' ? member.model : null,
    status: member.status === 'working' || member.status === 'done' ? member.status : 'idle',
    sessionId: typeof member.sessionId === 'string' && member.sessionId ? member.sessionId : null,
  }));
  const uiState = env.uiState && typeof env.uiState === 'object' ? env.uiState : {};
  const now = Date.now();
  const isLive = env.live === true;
  const archiveMs = Number.isFinite(env.archiveMs) && env.archiveMs >= 0 ? env.archiveMs : CHIBI_ARCHIVE_MS;
  // v23.1: the DSH session's subagent catalog keeps every finished [studio]
  // helper. A plugin/page reload builds fresh presentation state, so without
  // this first-boot filter every role the owner had rested or archived would
  // immediately sit back down. Treat only currently-working tagged members
  // (plus the lead) as active on the first boot of each UI state. Later boots
  // reuse the same state, so a manual recall stays visible for its normal
  // quiet grace period; a previously inactive member that DSH wakes to work is
  // restored by planChibiArchive as before. The flag is explicit so legacy raw
  // fixtures/tests keep exercising their synthetic idle rosters unchanged.
  if (isLive && env.archiveInactiveOnLoad === true && !uiState.seatArchiveSeeded) {
    if (!(uiState.seatArchived instanceof Map)) uiState.seatArchived = new Map();
    for (const member of knownRoster.slice(1)) {
      if (member.status !== 'working') uiState.seatArchived.set(member.id, { at: now, inactive: true });
    }
    uiState.seatArchiveSeeded = true;
  }
  uiState.seatActivity = chibiUpdateSeatActivity(knownRoster, uiState.seatActivity, now);
  uiState.seatQuietSince = chibiUpdateQuietSince(knownRoster, uiState.seatQuietSince, now);
  const archivePlan = isLive
    ? planChibiArchive(knownRoster, { archived: uiState.seatArchived, quiet: uiState.seatQuietSince, now, archiveMs })
    : { active: knownRoster, archived: new Map(), dueAt: null, restored: [] };
  const archived = archivePlan.archived;
  const fullRoster = archivePlan.active;
  const archivedRoster = knownRoster.filter(m => archived.has(m.id));
  uiState.seatArchived = archived;
  if (!(uiState.seatLedgerCache instanceof Map)) uiState.seatLedgerCache = new Map();
  for (const id of archivePlan.restored) uiState.seatLedgerCache.delete(id);
  for (const id of Array.from(uiState.seatLedgerCache.keys())) {
    if (!knownRoster.some(m => m.id === id)) uiState.seatLedgerCache.delete(id);
  }
  const { visible: roster, offstage, pins, resting } = planChibiSeats(fullRoster, {
    now, pins: uiState.seatPins, resting: uiState.seatResting, activity: uiState.seatActivity, incumbents: uiState.seatWorkers,
  });
  uiState.seatPins = pins;
  uiState.seatResting = resting;
  const seatButtonLabel = t(offstage.length ? 'seats.waiting' : 'seats.title', { n: offstage.length })
    + (resting.size ? ' · ' + t('seats.sleepCount', { n: resting.size }) : '')
    + (archived.size ? ' · ' + t('seats.archivedCount', { n: archived.size }) : '');
  uiState.seatWorkers = new Set(roster.filter(m => m.status === 'working').map(m => m.id));
  let waitingKind = normalizeChibiWaiting(env.waiting);
  const totalMembers = fullRoster.length;
  const workingMembers = roster.filter(member => member.status === 'working').length;
  const visibleWorking = Math.max(0, workingMembers - (waitingKind && roster[0] && roster[0].status === 'working' ? 1 : 0));
  const readyText = isLive
    ? (waitingKind ? t(waitingEventKey(waitingKind)) : t('event.liveReady', { n: roster.length, running: visibleWorking }))
    : t('event.ready');
  function waitingStatusKey(kind) {
    if (kind === 'approval') return 'status.waitingApproval';
    if (kind === 'question' || kind === 'plan-review') return 'status.waitingAnswer';
    return 'status.waiting';
  }
  function waitingEventKey(kind) {
    if (kind === 'approval') return 'event.liveWaitingApproval';
    if (kind === 'question' || kind === 'plan-review') return 'event.liveWaitingAnswer';
    return 'event.liveWaiting';
  }
  function waitingBubbleKey(kind) {
    if (kind === 'approval') return 'bubble.waitingApproval';
    if (kind === 'question' || kind === 'plan-review') return 'bubble.waitingAnswer';
    return 'bubble.waiting';
  }
  const markup = `
<div class="app studio-feiyu${isLive ? ' is-live' : ''}" lang="${esc(env.lang || 'en')}">
  <div class="studio-aura" aria-hidden="true"></div>
  <header class="topbar studio-top">
    <div class="brand">
      <div class="logo" aria-hidden="true"></div>
      <div>
        <h1>${esc(t('brand.title'))}</h1>
      </div>
    </div>
    <div class="stats studio-stats" aria-label="${esc(t('stats.aria'))}">
      <span class="stat"><span class="dot"></span>${esc(t('stats.online', { n: totalMembers, total: MAX_SEATS }))}</span>
      <span class="stat stat-records" id="statRecords"></span>
      <span class="stat stat-tools" id="statRunningTools"></span>
      <span class="stat stat-tokens" id="statTeamTokens"></span>
    </div>
    <div class="studio-top-actions">
      <button class="top-action backdrop-action" id="btnBackdrop" type="button" aria-pressed="false" title="${esc(t('backdrop.switchToLight'))}"><svg class="backdrop-icon backdrop-icon-sun" viewBox="0 0 18 18" width="15" height="15" aria-hidden="true"><circle cx="9" cy="9" r="3.1" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M9 1.5v2.1M9 14.4v2.1M1.5 9h2.1M14.4 9h2.1M3.7 3.7l1.5 1.5M12.8 12.8l1.5 1.5M14.3 3.7l-1.5 1.5M5.2 12.8l-1.5 1.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><svg class="backdrop-icon backdrop-icon-moon" viewBox="0 0 18 18" width="15" height="15" aria-hidden="true"><path d="M15 11.1A6.45 6.45 0 0 1 6.9 3a6.45 6.45 0 1 0 8.1 8.1Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg><span id="btnBackdropText">${esc(t('backdrop.dark'))}</span></button>
      <button class="top-action" id="btnFullscreen" type="button" aria-pressed="false" title="${esc(t('button.fullscreen'))}"><svg viewBox="0 0 18 18" width="15" height="15" aria-hidden="true"><path d="M3.2 7V3.2H7M11 3.2h3.8V7M14.8 11v3.8H11M7 14.8H3.2V11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span id="btnFullscreenText">${esc(t('button.fullscreen'))}</span></button>
    </div>
  </header>

  <div class="studio-main">
    <section class="stage-column" aria-label="${esc(t('stage.sectionAria'))}">
      <div class="stage-bar">
        <div class="stage-legend"><span><i data-tone="working"></i>${esc(t('status.working'))}</span><span><i data-tone="done"></i>${esc(t('status.done'))}</span><span><i data-tone="idle"></i>${esc(t('status.idle'))}</span><span><i data-tone="waiting"></i>${esc(t('status.waiting'))}</span></div>
        <button type="button" id="btnSeats" aria-haspopup="dialog" aria-controls="seatDialog">${esc(seatButtonLabel)}</button>
      </div>
      <div class="stage-wrap" id="stageWrap">
        <div class="stage" id="stage" role="group" aria-label="${esc(t('stage.aria'))}">
          <div class="stage-painted-bg" aria-hidden="true"></div>
      <div class="wall-glow glow-a"></div>
      <div class="wall-glow glow-b"></div>
      <div class="wall-glow glow-c"></div>

      <div class="cozy-window" aria-hidden="true">
        <div class="window-sky"><div class="stars" id="stars"></div><i class="window-moon"></i><div class="skyline"></div></div>
        <i class="window-curtain left"></i><i class="window-curtain right"></i>
        <div class="window-sill"></div>
      </div>

      <div class="bookshelf" aria-hidden="true">
        <div class="shelf-row r1"></div><div class="shelf-row r2"></div><div class="shelf-row r3"></div>
        <div class="radio"><i class="radio-dial"></i><i class="radio-speaker"></i></div>
      </div>

      <div class="lantern l1" aria-hidden="true"><i></i></div>
      <div class="lantern l2" aria-hidden="true"><i></i></div>
      <div class="fairy" id="fairy"><svg viewBox="0 0 1440 78" preserveAspectRatio="none" aria-hidden="true"></svg></div>
      <div class="wall-sign"><small>COZY AGENT ATELIER</small><strong>${esc(t('wall.title'))}</strong></div>

      <div class="floor"></div>
      <div class="cozy-rug" aria-hidden="true"></div>
      <div class="motes" id="motes" aria-hidden="true"></div>

      <div class="plant left" aria-hidden="true"><i class="leaf l1"></i><i class="leaf l2"></i><i class="leaf l3"></i><i class="leaf l4"></i><i class="leaf l5"></i><i class="leaf l6"></i><div class="pot"></div></div>
      <div class="plant right" aria-hidden="true"><i class="leaf l1"></i><i class="leaf l2"></i><i class="leaf l3"></i><i class="leaf l4"></i><i class="leaf l5"></i><i class="leaf l6"></i><div class="pot"></div></div>
      <i class="cozy-note n1" aria-hidden="true">♪</i><i class="cozy-note n2" aria-hidden="true">♪</i><i class="cozy-note n3" aria-hidden="true">♫</i>

      <svg class="long-table" viewBox="0 0 1440 810" aria-hidden="true">
        <defs>
          <linearGradient id="csTableWood" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#9b6856"/><stop offset=".42" stop-color="#8a5850"/><stop offset="1" stop-color="#673d49"/>
          </linearGradient>
          <linearGradient id="csTableEdge" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stop-color="#dca17d"/><stop offset=".5" stop-color="#ffe0b4"/><stop offset="1" stop-color="#d59478"/>
          </linearGradient>
          <radialGradient id="csTableLight" cx=".5" cy=".2" r=".85">
            <stop offset="0" stop-color="#ffe2b5" stop-opacity=".4"/><stop offset=".55" stop-color="#ffd19d" stop-opacity=".1"/><stop offset="1" stop-color="#ffcf99" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <path d="M 560 548 Q 720 522 880 548 L 1080 786 Q 1092 802 1068 802 L 372 802 Q 348 802 360 786 Z" fill="url(#csTableWood)" stroke="rgba(255,224,184,.34)" stroke-width="2.2"/>
        <path d="M 560 548 Q 720 522 880 548 L 1080 786 Q 1092 802 1068 802 L 372 802 Q 348 802 360 786 Z" fill="url(#csTableLight)"/>
        <path d="M 678 548 Q 720 541 762 548 L 864 792 Q 868 798 858 798 L 582 798 Q 572 798 576 792 Z" fill="rgba(255,224,180,.075)" stroke="rgba(255,228,190,.13)" stroke-width="1.2"/>
        <path d="M 590 565 Q 720 545 850 565" fill="none" stroke="rgba(255,232,200,.34)" stroke-width="2" stroke-linecap="round"/>
        <path d="M 520 625 Q 720 601 920 625" fill="none" stroke="rgba(80,35,49,.16)" stroke-width="1.4"/>
        <path d="M 466 703 Q 720 674 974 703" fill="none" stroke="rgba(80,35,49,.14)" stroke-width="1.6"/>
        <path d="M 412 778 Q 720 746 1028 778" fill="none" stroke="rgba(255,220,176,.1)" stroke-width="1.4"/>
        <path d="M 560 548 L 360 786 Q 348 802 372 802 L 1068 802 Q 1092 802 1080 786 L 880 548" fill="none" stroke="url(#csTableEdge)" stroke-width="5" stroke-linecap="round" opacity=".8"/>
        <path d="M 376 791 H 1064" fill="none" stroke="rgba(60,24,42,.35)" stroke-width="3" opacity=".7"/>
        <g aria-hidden="true">
          <ellipse cx="720" cy="724" rx="72" ry="18" fill="rgba(52,23,38,.24)"/>
          <path d="M 778 692 Q 798 688 806 673 Q 812 691 791 709 Z" fill="#e8c5a3" stroke="#7c4c50" stroke-width="2" stroke-linejoin="round"/>
          <path d="M 669 688 Q 640 685 645 708 Q 648 724 676 721" fill="none" stroke="#c38e72" stroke-width="7" stroke-linecap="round"/>
          <path d="M 674 686 Q 720 666 766 686 Q 779 712 754 730 Q 720 743 686 730 Q 661 712 674 686 Z" fill="#f2d3b1" stroke="#7c4c50" stroke-width="2.2"/>
          <path d="M 690 688 Q 720 676 750 688" fill="none" stroke="rgba(255,246,225,.65)" stroke-width="2" stroke-linecap="round"/>
          <path d="M 683 703 Q 720 714 757 703" fill="none" stroke="#d58b72" stroke-width="3" stroke-linecap="round" opacity=".8"/>
          <ellipse cx="720" cy="683" rx="17" ry="6" fill="#e9c09c" stroke="#7c4c50" stroke-width="2"/>
          <circle cx="720" cy="675" r="5" fill="#b97568" stroke="#7c4c50" stroke-width="1.7"/>
          <path d="M 627 752 Q 628 740 640 740 L 651 740 Q 663 740 663 752 L 660 767 Q 659 772 653 772 L 638 772 Q 631 772 630 767 Z" fill="#d9a882" stroke="#7c4c50" stroke-width="1.8"/>
          <path d="M 628 748 Q 614 744 616 756 Q 617 763 629 762" fill="none" stroke="#b97767" stroke-width="3.4" stroke-linecap="round"/>
          <path d="M 778 752 Q 778 740 790 740 L 801 740 Q 813 740 813 752 L 810 767 Q 809 772 802 772 L 788 772 Q 781 772 780 767 Z" fill="#d9a882" stroke="#7c4c50" stroke-width="1.8"/>
          <path d="M 812 748 Q 825 744 823 756 Q 822 763 811 762" fill="none" stroke="#b97767" stroke-width="3.4" stroke-linecap="round"/>
          <path d="M 638 733 Q 634 724 640 718 M 646 733 Q 651 722 646 713 M 796 733 Q 792 724 798 718 M 803 733 Q 808 724 802 715" fill="none" stroke="rgba(255,235,208,.42)" stroke-width="1.7" stroke-linecap="round"/>
        </g>
      </svg>
      <div class="cast-layer" id="castLayer"></div>
      <div class="fx" id="fx"></div>
    </div>
      </div>

      <footer class="toolbar">
        <div class="event" id="eventBox"><span class="pulse"></span><span id="eventText">${esc(readyText)}</span></div>
        <div class="actions">
          <button class="btn primary" id="btnRun" type="button"><span class="tri"></span>${esc(t('button.run'))}</button>
          <button class="btn" id="btnMembers" type="button" aria-haspopup="dialog" aria-controls="memberDialog"><svg class="btn-icon" viewBox="0 0 18 18" width="15" height="15" aria-hidden="true"><circle cx="9" cy="6" r="2.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4.2 15c.35-2.55 2.2-4.05 4.8-4.05s4.45 1.5 4.8 4.05" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>${esc(t('button.members'))}</button>
          <button class="btn" id="btnSettings" type="button"><svg class="btn-icon" viewBox="0 0 18 18" width="15" height="15" aria-hidden="true"><path d="M3 4.5h6M12.5 4.5H15M3 9h1.5M8 9h7M3 13.5h8M14 13.5h1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="10.75" cy="4.5" r="1.75" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="6.25" cy="9" r="1.75" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="12.25" cy="13.5" r="1.75" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>${esc(t('button.settings'))}</button>
          <button class="btn" id="btnPersonas" type="button">${esc(t('personas.button'))}</button>
          <button class="btn" id="btnGreet" type="button">${esc(t('button.greetAll'))}</button>
          <button class="btn" id="btnReset" type="button">${esc(t('button.reset'))}</button>
        </div>
      </footer>
    </section>

    <aside class="ledger-dock" id="ledgerDock" aria-label="${esc(t('ledger.aria'))}">
      <header class="ledger-head">
        <div class="ledger-title">
          <div class="ledger-crest" aria-hidden="true"><svg viewBox="0 0 28 24" width="25" height="22"><path d="M3 13c3-5 7-6 11-4l5-5 1 5 5 1-3 5c-2 4-6 6-11 6-4 0-7-3-8-8Z" fill="currentColor"/><circle cx="9" cy="13" r="1.3" fill="#101a3d"/><path d="M22 16c2 1 3 3 4 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></div>
          <div><h2>${esc(t('ledger.title'))}</h2></div>
        </div>
        <div class="ledger-head-tools">
          <span class="ledger-live"><i></i>${esc(t(isLive ? 'ledger.live' : 'ledger.demo'))}</span>
          <button type="button" class="ledger-collapse" id="btnLedgerCollapse" data-ledger-collapse aria-controls="ledgerBody" aria-expanded="true" title="${esc(t('ledger.collapse'))}" aria-label="${esc(t('ledger.collapse'))}"><svg viewBox="0 0 18 18" width="15" height="15" aria-hidden="true"><path d="M4.7 3.8 9.4 9l-4.7 5.2M8.6 3.8 13.3 9l-4.7 5.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        </div>
      </header>
      <div class="ledger-body" id="ledgerBody">
      <div class="ledger-overview" id="ledgerOverview"></div>
      <div class="crew-modes">
        <button type="button" data-ledger-mode="chat" aria-pressed="true">${esc(t('crew.chat'))}</button>
        <button type="button" data-ledger-mode="raw" aria-pressed="false">${esc(t('crew.raw'))}</button>
      </div>
      <div class="ledger-controls">
        <label class="ledger-search"><svg viewBox="0 0 18 18" width="14" height="14" aria-hidden="true"><circle cx="7.7" cy="7.7" r="4.7" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m11.4 11.4 3.7 3.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><input id="ledgerSearch" type="search" autocomplete="off" spellcheck="false" placeholder="${esc(t('ledger.searchPlaceholder'))}" aria-label="${esc(t('ledger.searchAria'))}"></label>
        <select id="ledgerMember" aria-label="${esc(t('ledger.memberAria'))}"></select>
      </div>
      <div class="ledger-filter-row">
        <div class="ledger-filters" role="tablist" aria-label="${esc(t('ledger.filterAria'))}">
          <button type="button" role="tab" aria-selected="true" data-ledger-filter="all">${esc(t('ledger.filter.all'))}</button>
          <button type="button" role="tab" aria-selected="false" data-ledger-filter="talk">${esc(t('ledger.filter.talk'))}</button>
          <button type="button" role="tab" aria-selected="false" data-ledger-filter="tools">${esc(t('ledger.filter.tools'))}</button>
          <button type="button" role="tab" aria-selected="false" data-ledger-filter="error">${esc(t('ledger.filter.error'))}</button>
        </div>
        <span class="ledger-count" id="ledgerVisibleCount"></span>
      </div>
      <div class="ledger-stage">
        <div class="ledger-list-wrap" id="ledgerListWrap"><div class="ledger-list" id="ledgerList" role="list"></div></div>
        <section class="ledger-inspector" id="ledgerInspector" aria-label="${esc(t('ledger.detailAria'))}" hidden></section>
      </div>
      </div>
    </aside>
  </div>

  <form class="flytalk" id="flyTalk" autocomplete="off" novalidate aria-label="${esc(t('talk.inputAria'))}">
    <label class="flytalk-to" id="flyTalkTo" title="${esc(t('talk.targetAria'))}">
      <i aria-hidden="true"></i>
      <select id="flyTalkTarget" aria-label="${esc(t('talk.targetAria'))}"></select>
      <span class="flytalk-chev" aria-hidden="true"></span>
    </label>
    <div class="flytalk-files" id="flyTalkFiles"></div>
    <input id="flyTalkPicker" type="file" multiple hidden>
    <button type="button" class="flytalk-add" id="flyTalkAdd" aria-label="${esc(t('talk.attach'))}" title="${esc(t('talk.attach'))}">＋</button>
    <textarea id="flyTalkInput" rows="1" maxlength="4000" spellcheck="false" placeholder="${esc(t('talk.placeholder'))}" aria-label="${esc(t('talk.inputAria'))}"></textarea>
    <button class="flytalk-send" id="flyTalkSend" type="submit" aria-label="${esc(t('talk.send', { name: '' }))}">
      <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path d="M2.6 11.1 21.3 3.1l-4.6 17.8-5.1-6.9-8.99-2.9Z" fill="currentColor"/><path d="m11.6 14 6.1-7.4" fill="none" stroke="rgba(4,20,44,.5)" stroke-width="1.3" stroke-linecap="round"/></svg>
    </button>
    <p class="flytalk-status" id="flyTalkStatus" role="status" aria-live="polite"></p>
  </form>
  <div class="flytalk-plane" id="flyTalkPlane" hidden aria-hidden="true"><i></i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.6 11.1 21.3 3.1l-4.6 17.8-5.1-6.9-8.99-2.9Z" fill="currentColor"/><path d="m11.6 14 6.1-7.4" fill="none" stroke="rgba(4,20,44,.55)" stroke-width="1.3" stroke-linecap="round"/></svg></div>

  <dialog class="settings-dialog" id="avatarDialog" aria-labelledby="avatarDialogTitle">
    <div class="dialog-shell">
      <header class="dialog-head">
        <div>
          <h2 id="avatarDialogTitle">${esc(t('settings.title'))}</h2>
        </div>
        <form method="dialog"><button class="dialog-close" type="submit" aria-label="${esc(t('settings.close'))}">×</button></form>
      </header>
      <div class="dialog-body">
        <section class="dialog-section">
          <h3>${esc(t('settings.galleryTitle'))}</h3>
          <div class="avatar-gallery" id="avatarGallery"></div>
        </section>
        <section class="dialog-section">
          <div class="section-head"><h3>${esc(t('settings.rulesTitle'))}</h3><span class="dialog-hint">${esc(t('settings.rulesHint'))}</span></div>
          <div class="rule-list" id="ruleList"></div>
          <form class="rule-add" id="ruleAddForm">
            <input id="newRulePattern" type="text" maxlength="48" autocomplete="off" spellcheck="false" placeholder="${esc(t('settings.patternPlaceholder'))}" aria-label="${esc(t('settings.patternPlaceholder'))}">
            <span class="rule-arrow" aria-hidden="true">→</span>
            <select id="newRuleAvatar" aria-label="${esc(t('settings.avatarAria'))}"></select>
            <button class="btn btn-small" type="submit">${esc(t('settings.addRule'))}</button>
          </form>
        </section>
        <section class="fallback-row">
          <label for="fallbackAvatar">${esc(t('settings.fallback'))}</label>
          <select id="fallbackAvatar"></select>
          <span class="dialog-hint">${esc(t('settings.fallbackHint'))}</span>
        </section>
      </div>
      <footer class="dialog-foot">
        <button class="btn btn-quiet" id="btnDefaults" type="button">${esc(t('settings.restore'))}</button>
        <span class="settings-status" id="settingsStatus" role="status"></span>
        <form method="dialog"><button class="btn primary" type="submit">${esc(t('settings.done'))}</button></form>
      </footer>
    </div>
  </dialog>

  <dialog class="settings-dialog persona-dialog" id="personaDialog" aria-labelledby="personaTitle" aria-describedby="personaHint personaCaveat">
    <div class="dialog-shell">
      <header class="dialog-head">
        <div>
          <h2 id="personaTitle">${esc(t('personas.title'))}</h2>
          <p class="dialog-desc" id="personaHint">${esc(t('personas.hint'))}</p>
          <p class="persona-caveat" id="personaCaveat">${esc(t('personas.caveat'))}</p>
        </div>
        <form method="dialog"><button class="dialog-close" type="submit" aria-label="${esc(t('settings.close'))}">×</button></form>
      </header>
      <div class="dialog-body persona-body"><div class="persona-grid" id="personaList"></div></div>
      <footer class="dialog-foot">
        <span class="settings-status" id="personaStatus" role="status" aria-live="polite"></span>
        <button class="btn primary" id="btnSavePersonas" type="button">${esc(t('personas.save'))}</button>
        <form method="dialog"><button class="btn" type="submit">${esc(t('members.done'))}</button></form>
      </footer>
    </div>
  </dialog>

  <dialog class="settings-dialog seat-dialog" id="seatDialog" aria-labelledby="seatTitle" aria-describedby="seatHint">
    <div class="dialog-shell">
      <header class="dialog-head">
        <div>
          <h2 id="seatTitle">${esc(t('seats.title'))}</h2><p class="dialog-desc" id="seatHint">${esc(t('seats.hint'))}</p></div>
        <form method="dialog"><button class="dialog-close" type="submit" aria-label="${esc(t('members.done'))}">×</button></form>
      </header>
      <div class="seat-list" id="seatList"></div>
      <footer class="dialog-foot"><span>${esc(t('seats.count', { n: pins.size }))} · ${esc(t('seats.sleepCount', { n: resting.size }))}${archived.size ? ' · ' + esc(t('seats.archivedCount', { n: archived.size })) : ''}${pins.size === 6 ? ' · ' + esc(t('seats.full')) : ''}</span>
        <form method="dialog"><button class="btn primary" type="submit">${esc(t('members.done'))}</button></form>
      </footer>
    </div>
  </dialog>

  <dialog class="settings-dialog member-dialog" id="memberDialog" aria-labelledby="memberDialogTitle">
    <div class="dialog-shell">
      <header class="dialog-head">
        <div>
          <h2 id="memberDialogTitle">${esc(t('members.title'))}</h2>
        </div>
        <form method="dialog"><button class="dialog-close" type="submit" aria-label="${esc(t('members.done'))}">×</button></form>
      </header>
      <div class="member-dialog-body">
        <nav class="member-roster" id="memberRoster" aria-label="${esc(t('members.listAria'))}"></nav>
        <section class="member-detail" id="memberDetail" aria-live="polite"></section>
      </div>
      <footer class="dialog-foot member-dialog-foot">
        <form method="dialog"><button class="btn primary" type="submit">${esc(t('members.done'))}</button></form>
      </footer>
    </div>
  </dialog>
</div>`;
  shadow.innerHTML = '<style>' + STYLES + '</style>' + markup;

  const doc = host.ownerDocument;
  const $ = id => shadow.getElementById(id);
  const app = shadow.querySelector('.app');
  const talkForm = $('flyTalk'), talkTo = $('flyTalkTo'), talkTarget = $('flyTalkTarget'), talkInput = $('flyTalkInput'), talkSend = $('flyTalkSend'), talkStatus = $('flyTalkStatus'), talkPlane = $('flyTalkPlane');
  // Both lighting states arrive inlined. Older callers that only pass the
  // single legacy background still work as a dark-only studio.
  const STUDIO_BACKGROUNDS = env.backgrounds && typeof env.backgrounds === 'object' ? env.backgrounds : (env.background ? { dark: env.background } : {});
  // v23.4: official DeepSeek whale icon used as the user's own chat avatar.
  const USER_WHALE = typeof env.userWhale === 'string' ? env.userWhale : '';
  // The header mark is the same Big Fish portrait exported as the plugin icon.
  if (env.icon) app.style.setProperty('--studio-logo', 'url("' + env.icon + '")');
  const stage = $('stage'), fx = $('fx'), wrap = $('stageWrap');
  const btnRun = $('btnRun'), btnGreet = $('btnGreet'), btnReset = $('btnReset'), btnSettings = $('btnSettings'), btnMembers = $('btnMembers');
  const eventText = $('eventText'), eventBox = $('eventBox');
  const avatarDialog = $('avatarDialog'), avatarGallery = $('avatarGallery'), ruleList = $('ruleList');
  const ruleAddForm = $('ruleAddForm'), newRulePattern = $('newRulePattern'), newRuleAvatar = $('newRuleAvatar');
  const fallbackAvatar = $('fallbackAvatar'), btnDefaults = $('btnDefaults'), settingsStatus = $('settingsStatus');
  const personaDialog = $('personaDialog'), personaList = $('personaList'), personaStatus = $('personaStatus'), btnPersonas = $('btnPersonas'), btnSavePersonas = $('btnSavePersonas');
  const personaForm = env.personaForm || null;
  const memberDialog = $('memberDialog'), memberRosterEl = $('memberRoster'), memberDetailEl = $('memberDetail');
  const btnFullscreen = $('btnFullscreen'), btnFullscreenText = $('btnFullscreenText');
  const btnBackdrop = $('btnBackdrop'), btnBackdropText = $('btnBackdropText');
  const statRecords = $('statRecords'), statRunningTools = $('statRunningTools'), statTeamTokens = $('statTeamTokens');
  const ledgerDock = $('ledgerDock'), ledgerBody = $('ledgerBody'), btnLedgerCollapse = $('btnLedgerCollapse');
  const ledgerListWrap = $('ledgerListWrap'), ledgerList = $('ledgerList'), ledgerInspector = $('ledgerInspector');
  const ledgerOverview = $('ledgerOverview'), ledgerSearch = $('ledgerSearch'), ledgerMember = $('ledgerMember'), ledgerVisibleCount = $('ledgerVisibleCount');

  let selectedMember = null;
  let inspectMemberId = null;
  let memberRefreshTimer = null;
  let ledgerRefreshTimer = null;
  let archiveTimer = null;
  const memberReaders = new Map();
  const ledgerState = { mode: uiState.crewMode || 'chat', collapsed: uiState.crewCollapsed === true, dockScrollTop: Number(uiState.crewScrollTop) || 0, expanded: uiState.crewExpanded ||= new Set(), loadedImages: uiState.crewLoadedRemoteImages ||= new Set(), selectedId: null, tab: 'overview', filter: 'all', query: '', member: 'all' };
  let teamFeedCache = { records: [], byMember: {}, totals: { runningTools: 0, totalTokens: null, membersReady: 0, membersLoading: 0, membersError: 0 } };

  function fitStage() {
    const width = wrap.clientWidth;
    if (!width) return;
    const appStyle = window.getComputedStyle(app);
    const contentWidth = app.clientWidth - (parseFloat(appStyle.paddingLeft) || 0) - (parseFloat(appStyle.paddingRight) || 0);
    const fullscreen = app.classList.contains('is-fullscreen');
    // The host now owns the full conversation viewport. Two-column desktop
    // layouts fill that height; narrow single-column layouts grow and scroll
    // inside the host instead of clipping the lower rail.
    const stacked = !fullscreen && contentWidth <= 1180;
    app.classList.toggle('is-stacked', stacked);
    let scale = width / 1440;
    const column = wrap.parentElement;
    if (!stacked && column && column.clientHeight > 0) {
      let used = 0;
      for (const child of Array.from(column.children)) {
        if (child === wrap || child === talkForm || !child.getClientRects().length) continue;
        used += child.getBoundingClientRect().height;
      }
      // stage-bar bottom margin (8), toolbar top padding (10) and a small buffer.
      const available = column.clientHeight - used - 20;
      if (available > 120) scale = Math.min(scale, available / 810);
    }
    const artWidth = 1440 * scale;
    stage.style.left = Math.max(0, (width - artWidth) / 2) + 'px';
    stage.style.transform = 'scale(' + scale + ')';
    wrap.style.height = (810 * scale) + 'px';
    app.classList.toggle('is-narrow', app.clientWidth < 760);
    layoutTalk();
  }
  // The floating composer lives in the open pool of floor between the two
  // foreground desks. It is anchored to the rendered stage, not to document
  // flow, so it never adds a row or shrinks the artwork.
  function layoutTalk() {
    if (!talkForm || talkForm.hidden) return;
    const sr = wrap.getBoundingClientRect(), ar = app.getBoundingClientRect();
    if (!sr.width || !ar.width) return;
    const width = Math.min(560, Math.max(260, Math.floor(sr.width * .48)), Math.max(240, Math.floor(sr.width - 24)));
    talkForm.style.width = width + 'px';
    const inset = Math.max(10, Math.round(sr.height * .018));
    talkForm.style.left = Math.round(sr.left - ar.left + (sr.width - width) / 2) + 'px';
    talkForm.style.top = Math.round(sr.bottom - ar.top - talkForm.offsetHeight - inset) + 'px';
  }
  // The dock folds to its header pill; the remembered choice belongs to this
  // session's in-memory UI state, so live rebuilds and tab switches keep it.
  function syncLedgerCollapsed() {
    const collapsed = !!ledgerState.collapsed;
    uiState.crewCollapsed = collapsed;
    app.classList.toggle('is-crew-collapsed', collapsed);
    ledgerDock.classList.toggle('is-collapsed', collapsed);
    ledgerBody.hidden = collapsed;
    const label = t(collapsed ? 'ledger.expand' : 'ledger.collapse');
    btnLedgerCollapse.setAttribute('aria-expanded', String(!collapsed));
    btnLedgerCollapse.title = label;
    btnLedgerCollapse.setAttribute('aria-label', label);
    fitStage();
    // While folded the list/hidden bodies measure as zero-height. Re-check text
    // clipping and put the list back where it was as soon as it is visible again.
    if (!collapsed) {
      measureCrew();
      ledgerListWrap.scrollTop = ledgerState.dockScrollTop || 0;
    }
  }
  function syncFullscreenUi() {
    const active = !!document.fullscreenElement || app.classList.contains('is-theater');
    app.classList.toggle('is-fullscreen', active);
    btnFullscreen.setAttribute('aria-pressed', active ? 'true' : 'false');
    const label = t(active ? 'button.exitFullscreen' : 'button.fullscreen');
    btnFullscreen.title = label; btnFullscreenText.textContent = label;
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fitStage); else fitStage();
  }
  async function onFullscreenClick() {
    const wasActive = !!document.fullscreenElement || app.classList.contains('is-theater') || app.classList.contains('is-fullscreen');
    app.classList.remove('is-theater');
    if (wasActive) {
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        try { const done = document.exitFullscreen(); if (done && typeof done.then === 'function') await done; } catch (_) { /* native exit may already have completed */ }
      }
    } else {
      try {
        if (typeof app.requestFullscreen === 'function') { const done = app.requestFullscreen(); if (done && typeof done.then === 'function') await done; }
        else app.classList.add('is-theater');
      } catch (_) { if (!document.fullscreenElement) app.classList.add('is-theater'); }
    }
    syncFullscreenUi();
  }
  const onFullscreenChange = () => syncFullscreenUi();
  document.addEventListener('fullscreenchange', onFullscreenChange);
  window.addEventListener('resize', fitStage);
  let resizeObserver = null;
  if ('ResizeObserver' in window) {
    resizeObserver = new ResizeObserver(fitStage);
    resizeObserver.observe(wrap);
    resizeObserver.observe(app);
  }
  syncLedgerCollapsed();

  // Ambient stars and fairy lights. Pure decoration, no external assets.
  const stars = $('stars');
  for (let i = 0; i < 30; i++) {
    const s = doc.createElement('i'); s.className = 'star';
    const size = (Math.random() * 1.8 + 0.9).toFixed(1);
    s.style.cssText = 'left:' + (Math.random() * 100).toFixed(2) + '%;top:' + (Math.random() * 82).toFixed(2) + '%;width:' + size + 'px;height:' + size + 'px;--t:' + (Math.random() * 2.8 + 1.8).toFixed(2) + 's;--d:' + (-Math.random() * 3).toFixed(2) + 's';
    stars.appendChild(s);
  }
  const fairy = $('fairy'), svg = fairy.querySelector('svg');
  const colors = ['#ffd98a', '#ffb38a', '#ffe7b0', '#ffc4d6'];
  let wire = 'M -10 22 ';
  for (let x = 0; x <= 1440; x += 40) wire += 'L ' + x + ' ' + (22 + Math.sin(x / 1440 * Math.PI * 5) * 11) + ' ';
  svg.innerHTML = '<path d="' + wire + '" fill="none" stroke="rgba(255,214,160,.3)" stroke-width="1.3"/>';
  for (let x = 20; x < 1440; x += 40) {
    const y = 22 + Math.sin(x / 1440 * Math.PI * 5) * 11 + 7;
    const b = doc.createElement('i'); b.className = 'bulb';
    b.style.cssText = 'left:' + x + 'px;top:' + y + 'px;--c:' + colors[(x / 40) % colors.length];
    fairy.appendChild(b);
  }
  // Slow warm dust motes drifting above the floor.
  const motes = $('motes');
  for (let i = 0; i < 18; i++) {
    const m = doc.createElement('i'); m.className = 'mote';
    m.style.cssText = 'left:' + (6 + Math.random() * 88).toFixed(2) + '%;top:' + (38 + Math.random() * 46).toFixed(2) + '%;--dx:' + (Math.random() * 44 - 22).toFixed(1) + 'px;--rise:-' + (45 + Math.random() * 75).toFixed(1) + 'px;--dur:' + (8 + Math.random() * 9).toFixed(1) + 's;--delay:-' + (Math.random() * 12).toFixed(1) + 's;--size:' + (2 + Math.random() * 3).toFixed(1) + 'px';
    motes.appendChild(m);
  }

  // Available avatar packs. A station's model name is resolved to one of these
  // packs through the user's model-to-avatar rules; the sprites are never tied
  // to a particular station or provider at build time.
  const AVATARS = {
    // v21 redraw: every pack shares the same 384x512 canvas, normalised 448px
    // visible height and baseline, so all eight use the same 360px stage height.
    // Seat depth alone controls perspective size; no per-model fudge factors.
    // v23.2: owner-corrected persona themes, shared with icon.png.
    // GPT = white + pale pink, GLM = ink black, Kimi = grey-white, Grok = gold.
    // UI accents are readable tints for names/lights on the dark studio; GLM in
    // particular is lifted to a smoky violet-grey because pure black text would
    // disappear. The icon keeps GLM's true obsidian tone with a faint rim.
    deepseek: { labelKey: 'avatar.deepseek', accent: '#2eb9f2', height: 360, images: env.assets.deepseek },
    gpt: { labelKey: 'avatar.gpt', accent: '#f7b5ce', height: 360, images: env.assets.gpt },
    glm: { labelKey: 'avatar.glm', accent: '#9a8fb3', height: 360, images: env.assets.glm },
    claude: { labelKey: 'avatar.claude', accent: '#f0875d', height: 360, images: env.assets.claude },
    gemini: { labelKey: 'avatar.gemini', accent: '#e469d1', height: 360, images: env.assets.gemini },
    qwen: { labelKey: 'avatar.qwen', accent: '#4c8df6', height: 360, images: env.assets.qwen },
    kimi: { labelKey: 'avatar.kimi', accent: '#d5dce6', height: 360, images: env.assets.kimi },
    grok: { labelKey: 'avatar.grok', accent: '#f4c542', height: 360, images: env.assets.grok },
  };
  const AVATAR_IDS = Object.keys(AVATARS);
  const STORAGE_KEY = env.storageKey || 'dsh-chibi-studio.avatar-map.v1';
  const DEFAULT_RULES = [
    { pattern: 'deepseek', avatar: 'deepseek' },
    { pattern: 'gpt', avatar: 'gpt' },
    { pattern: 'glm', avatar: 'glm' },
    { pattern: 'claude', avatar: 'claude' },
    { pattern: 'gemini', avatar: 'gemini' },
    { pattern: 'qwen', avatar: 'qwen' },
    { pattern: 'kimi', avatar: 'kimi' },
    { pattern: 'grok', avatar: 'grok' },
  ];
  const defaultPrefs = () => ({ schema: 2, rules: DEFAULT_RULES.map(rule => ({ pattern: rule.pattern, avatar: rule.avatar })), fallback: 'deepseek' });
  function normalizePrefs(raw) {
    const base = defaultPrefs();
    if (!raw || typeof raw !== 'object') return base;
    const rules = [];
    if (Array.isArray(raw.rules)) {
      for (const item of raw.rules.slice(0, 32)) {
        if (!item || typeof item.pattern !== 'string') continue;
        const pattern = item.pattern.trim().slice(0, 48);
        const avatar = typeof item.avatar === 'string' && AVATARS[item.avatar] ? item.avatar : null;
        if (pattern && avatar) rules.push({ pattern: pattern, avatar: avatar });
      }
    }
    const sourceRules = Array.isArray(raw.rules) ? rules : base.rules;
    // Users upgrading from the three-pack version keep every custom rule. The
    // five newly added packs get sensible default matching once, then stay editable.
    if (Array.isArray(raw.rules) && raw.schema !== 2) {
      for (const rule of DEFAULT_RULES.slice(3)) {
        if (!sourceRules.some(item => item.avatar === rule.avatar) && sourceRules.length < 32) sourceRules.push({ pattern: rule.pattern, avatar: rule.avatar });
      }
    }
    const fallback = typeof raw.fallback === 'string' && AVATARS[raw.fallback] ? raw.fallback : base.fallback;
    return { schema: 2, rules: sourceRules.slice(0, 32), fallback: fallback };
  }
  function loadPrefs() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultPrefs();
      const parsed = JSON.parse(raw);
      const normalized = normalizePrefs(parsed);
      if (parsed && typeof parsed === 'object' && parsed.schema !== 2) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
      return normalized;
    } catch (_) { return defaultPrefs(); }
  }
  let prefs = loadPrefs();
  function savePrefs() { try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch (_) { /* private mode / storage disabled: keep in-memory mapping */ } }

  // v23: the cozy studio backdrop has a sunlit morning and a lamplit evening.
  // The choice is remembered by the browser and shared by every conversation;
  // env.backdrop lets isolated previews pin one state without touching storage.
  const BACKDROP_STORAGE_KEY = 'dsh-chibi-studio.backdrop.v1';
  let backdropMode = 'dark';
  function validBackdrop(mode) { return mode === 'light' || mode === 'dark' ? (STUDIO_BACKGROUNDS[mode] ? mode : null) : null; }
  function storedBackdrop() { try { return validBackdrop(window.localStorage.getItem(BACKDROP_STORAGE_KEY)); } catch (_) { return null; } }
  function applyBackdrop(mode, persist) {
    const next = validBackdrop(mode) || validBackdrop('dark') || validBackdrop('light');
    if (!next) { btnBackdrop.hidden = true; return; }
    backdropMode = next;
    const image = STUDIO_BACKGROUNDS[next];
    app.style.setProperty('--studio-bg', 'url("' + image + '")');
    app.setAttribute('data-backdrop', next);
    btnBackdrop.hidden = !(STUDIO_BACKGROUNDS.light && STUDIO_BACKGROUNDS.dark);
    btnBackdrop.dataset.mode = next;
    btnBackdrop.setAttribute('aria-pressed', String(next === 'light'));
    btnBackdrop.title = t(next === 'light' ? 'backdrop.switchToDark' : 'backdrop.switchToLight');
    btnBackdrop.setAttribute('aria-label', t(next === 'light' ? 'backdrop.ariaLight' : 'backdrop.ariaDark'));
    btnBackdropText.textContent = t(next === 'light' ? 'backdrop.light' : 'backdrop.dark');
    if (persist) { try { window.localStorage.setItem(BACKDROP_STORAGE_KEY, next); } catch (_) { /* in-memory only */ } }
  }
  const onBackdropClick = () => applyBackdrop(backdropMode === 'light' ? 'dark' : 'light', true);
  applyBackdrop(validBackdrop(env.backdrop) || storedBackdrop() || 'dark', false);
  function resolveAvatar(modelName) {
    const lower = String(modelName).toLowerCase();
    const rule = prefs.rules.find(item => {
      const pattern = String(item.pattern || '').trim().toLowerCase();
      return pattern && lower.includes(pattern);
    });
    return rule ? rule.avatar : prefs.fallback;
  }

  // Up to seven members share the atelier. With one to three members we keep
  // the spacious cozy triangle and show the remaining back desks as open
  // cushions. With more members the room re-seats itself: a single wide row
  // for four or five, then a compact staggered two-row ensemble for six to
  // seven. Perspective scale, desk size and depth all come from the seat plan.
  const seatDef = (x, baseline, scale, z, actorWidth, deskWidth, deskHeight, deskBelow, deskCover) => ({
    x: x, baseline: baseline, scale: scale, z: z, actorWidth: actorWidth,
    deskWidth: deskWidth, deskHeight: deskHeight, deskBelow: deskBelow, deskCover: deskCover,
  });
  function buildSeatPlan(members) {
    // The crew faces the viewer in a receding arc of workstations. The lead
    // sits at the deepest point of the room, so depth must make them the
    // smallest actor: baseline decreases into the room and scale must fall
    // monotonically with it. All three clues (baseline, scale, z) agree.
    // Name-card coordinates remain for the older optional plate styles.
    const seats = {
      head: { x: 720, baseline: 620, scale: 0.72, z: 4, actorWidth: 340, plateX: 720, plateTop: 548, plateW: 228, plateH: 74 },
      leftNear: { x: 215, baseline: 770, scale: 0.92, z: 8, actorWidth: 330, plateX: 425, plateTop: 742, plateW: 220, plateH: 68 },
      rightNear: { x: 1225, baseline: 770, scale: 0.92, z: 8, actorWidth: 330, plateX: 1015, plateTop: 742, plateW: 220, plateH: 68 },
      leftMid: { x: 350, baseline: 700, scale: 0.82, z: 7, actorWidth: 315, plateX: 470, plateTop: 674, plateW: 210, plateH: 68 },
      rightMid: { x: 1090, baseline: 700, scale: 0.82, z: 7, actorWidth: 315, plateX: 970, plateTop: 674, plateW: 210, plateH: 68 },
      leftFar: { x: 480, baseline: 635, scale: 0.74, z: 6, actorWidth: 300, plateX: 505, plateTop: 612, plateW: 196, plateH: 66 },
      rightFar: { x: 960, baseline: 635, scale: 0.74, z: 6, actorWidth: 300, plateX: 935, plateTop: 612, plateW: 196, plateH: 66 },
    };
    if (members.length >= 5) {
      // Dense meetings shrink every depth band by about the same ratio. The
      // deepest lead stays below the far-wing band (0.65 < 0.67); never give
      // the lead a hero-size multiplier just because they are the first row.
      seats.head.scale = 0.65;
      seats.leftNear.x = 180; seats.leftNear.scale = 0.84;
      seats.rightNear.x = 1260; seats.rightNear.scale = 0.84;
      seats.leftMid.x = 335; seats.leftMid.scale = 0.75;
      seats.rightMid.x = 1105; seats.rightMid.scale = 0.75;
      seats.leftFar.scale = 0.67; seats.rightFar.scale = 0.67;
    }
    const order = ['head', 'leftNear', 'rightNear', 'leftMid', 'rightMid', 'leftFar', 'rightFar'];
    const keys = new Array(members.length).fill(null);
    const used = new Set();
    if (members.length) { keys[0] = 'head'; used.add('head'); }
    for (let i = 1; i < members.length; i++) {
      const id = members[i].id;
      const wanted = id === 'gpt' ? 'leftNear' : id === 'glm' ? 'rightNear' : null;
      if (wanted && !used.has(wanted)) { keys[i] = wanted; used.add(wanted); }
    }
    for (let i = 1; i < members.length; i++) {
      if (keys[i]) continue;
      const key = order.find(candidate => !used.has(candidate));
      if (!key) break;
      keys[i] = key; used.add(key);
    }
    return { seats: seats, actorSeatKeys: keys, openSeatKeys: order.filter(key => !used.has(key)) };
  }
  // Profiles cover archived members too so their frozen chat keeps names,
  // colors and chibi portraits; only active members get actors and readers.
  const profiles = new Map(knownRoster.map(m => {
    const roleText = m.roleKey ? t(m.roleKey) : (m.role || t('role.guest'));
    const avatarId = resolveAvatar([m.model, m.name, roleText].filter(Boolean).join(' '));
    const avatar = AVATARS[avatarId];
    return [m.id, { ...m, roleText, accent: avatar.accent, avatar, avatarId }];
  }));
  const seatPlan = buildSeatPlan(roster);
  const SEAT_DEFS = seatPlan.seats;
  const usedSeats = new Set(seatPlan.actorSeatKeys.filter(Boolean));
  const configs = {};
  for (let i = 0; i < roster.length; i++) {
    const member = roster[i]; const seatKey = seatPlan.actorSeatKeys[i];
    if (!seatKey) continue;
    const seat = SEAT_DEFS[seatKey];
    const { roleText, avatar: actorAvatar } = profiles.get(member.id);
    configs[member.id] = {
      id: member.id, name: member.name, roleText: roleText,
      model: member.model, status: member.status, sessionId: member.sessionId || null,
      seatKey: seatKey, seat: seat, x: seat.x, baseline: seat.baseline, scale: seat.scale, z: seat.z,
      height: Math.round(actorAvatar.height * seat.scale), accent: actorAvatar.accent,
    };
  }
  const emptySeats = seatPlan.openSeatKeys;

  // Each visible actor gets a soft anime office workstation. Since v8 the
  // desk art carries the office props and its solid front hides the lower
  // torso by itself; the old CSS instrument screen is kept only as dormant
  // fallback markup and is visually retired. Since v9 the computers face the
  // worker, so the audience sees their matte rear lids / rear monitor shell.
  // The compact widget builders below are therefore no longer shown on stage.
  function workstationWidget(variant) {
    if (variant === 'sonar') {
      return '<div class="ws-widget ws-sonar"><i class="ws-radar"><b class="ws-sweep"></b><b class="ws-blip b1"></b><b class="ws-blip b2"></b><b class="ws-blip b3"></b><b class="ws-blip b4"></b></i><span class="ws-readout"><i></i><i></i><i></i><i></i></span></div>';
    }
    if (variant === 'code') {
      const rows = [[18, 26, 12], [10, 22, 14, 20], [14, 25, 16], [8, 30, 10], [16, 18, 24]];
      return '<div class="ws-widget ws-code">' + rows.map(row => '<span>' + row.map((w, i) => '<i' + (i === 1 ? ' class="hot"' : i === 2 ? ' class="cool"' : '') + ' style="width:' + w + '%"></i>').join('') + '</span>').join('') + '</div>';
    }
    if (variant === 'doc') {
      return '<div class="ws-widget ws-doc">' + [66, 70, 54, 72, 44].map((w, i) => '<span' + (i === 4 ? ' class="ws-pending"' : '') + '><i class="ws-check"></i><b style="width:' + w + '%"></b><em></em></span>').join('') + '</div>';
    }
    const points = '0,24 10,22 18,25 26,20 34,23 42,18 50,24 58,21 66,27 74,19 82,22 90,14 98,24 106,20 114,26 122,21 130,17 138,23 146,19 154,24 162,16 170,22 178,20 186,25 194,18 202,23 210,20 220,22';
    return '<div class="ws-widget ws-wave"><svg viewBox="0 0 220 46" preserveAspectRatio="none" aria-hidden="true"><path class="ws-gridlines" d="M0 11H220M0 23H220M0 35H220M55 0V46M110 0V46M165 0V46"/><polyline class="ws-trace-glow" points="' + points + '"/><polyline class="ws-trace" points="' + points + '"/></svg><i class="ws-wave-ping"></i></div>';
  }
  function workstationMarkup(cfg, index) {
    const variants = ['sonar', 'code', 'wave', 'doc', 'code', 'wave', 'doc'];
    const variant = variants[index] || 'code';
    const deskKeys = ['mist', 'ash', 'frost', 'mist', 'ash', 'frost', 'mist'];
    const deskKey = deskKeys[index] || 'mist';
    const deskSrc = env.desks && env.desks[deskKey];
    const idleLabel = 'OPS · ' + String(index + 1).padStart(2, '0');
    return '<div class="workstation" data-desk="' + deskKey + '" aria-hidden="true">'
      + (deskSrc ? '<img class="ws-wood" src="' + esc(deskSrc) + '" alt="" draggable="false">' : '')
      + '<div class="ws-screen"><div class="ws-screen-head"><span class="ws-mark"></span><span class="ws-tool" data-idle="' + esc(idleLabel) + '">' + esc(idleLabel) + '</span><span class="ws-activity"><i></i><i></i><i></i><i></i></span></div>'
      + workstationWidget(variant) + '<i class="ws-scan"></i></div>'
      + '</div>';
  }
  // Small hand-authored stage props, one per idle habit. They are decoration
  // only (aria-hidden): the real status still comes from the live roster.
  function idleFxMarkup() {
    const cookie = '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="23" r="17" fill="#f2d59a" stroke="#6a4738" stroke-width="2.6"/><circle cx="24" cy="23" r="13.2" fill="#f7dea9"/><circle cx="18" cy="19" r="2.1" fill="#805440"/><circle cx="29" cy="17" r="1.8" fill="#805440"/><circle cx="27" cy="27" r="2.2" fill="#805440"/><circle cx="19" cy="29" r="1.6" fill="#8f6147"/><path d="M35 11l4 3.6-4.8 1.6z" fill="#fff3d5" opacity=".62"/></svg>';
    const tea = '<svg viewBox="0 0 56 48" aria-hidden="true"><ellipse cx="26" cy="41.5" rx="19" ry="4" fill="rgba(5,18,40,.46)"/><path d="M40 23c9-3 10 9 1 11" fill="none" stroke="#275e7c" stroke-width="2.9" stroke-linecap="round"/><path d="M11 19h29v11c0 6-4 10-10 10h-9c-6 0-10-4-10-10z" fill="#c8eef2" stroke="#245a76" stroke-width="2.6"/><path d="M12.5 30.5c6 2.1 20 2.1 26 0" fill="none" stroke="#f7feff" stroke-width="1.5" opacity=".7"/><path d="M16 24.5h18" stroke="#67b7ca" stroke-width="2.2" stroke-linecap="round" opacity=".82"/><ellipse cx="25.5" cy="19.3" rx="14.5" ry="4" fill="#e4ad67" stroke="#245a76" stroke-width="2"/><ellipse cx="23" cy="18.3" rx="7" ry="1.4" fill="#ffe0aa" opacity=".72"/></svg>';
    const cloud = '<svg viewBox="0 0 64 44" aria-hidden="true"><defs><linearGradient id="dazeCloudGrad" x1="0" y1="0" x2=".3" y2="1"><stop offset="0%" stop-color="#ffffff"/><stop offset="65%" stop-color="#eef5ff"/><stop offset="100%" stop-color="#cfe2fb"/></linearGradient><linearGradient id="dazeStarGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#fff8d6"/><stop offset="100%" stop-color="#f2ba58"/></linearGradient></defs><path d="M18 35c-6.6 0-11.5-4.3-11.5-10 0-4.6 3.2-8.4 7.7-9.5C15.5 9.5 21 5.5 27.6 5.5c5.8 0 10.8 3.2 13 8 1-.3 2.1-.5 3.2-.5 5.4 0 9.7 4 9.7 9.1 0 .6-.1 1.2-.2 1.8 2.9 1.3 4.7 4 4.7 7.1 0 4.5-3.8 8-8.8 8H18z" fill="url(#dazeCloudGrad)" stroke="#415c8a" stroke-width="2.2" stroke-linejoin="round"/><path d="M16 18.5c1.8-4.5 6.2-7.5 11.4-7.5 3.2 0 6.1 1.1 8.3 3" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" opacity=".88"/><path d="M43.5 17.5l1.6 4.4 4.4 1.6-4.4 1.6-1.6 4.4-1.6-4.4-4.4-1.6 4.4-1.6z" fill="url(#dazeStarGrad)" stroke="#d79b38" stroke-width=".7" stroke-linejoin="round"/></svg>';
    return '<div class="idle-fx" aria-hidden="true">'
      + '<span class="fx-daze"><i class="fx-cloud">' + cloud + '</i><i class="fx-think fx-think-a"></i><i class="fx-think fx-think-b"></i></span>'
      + '<span class="fx-doze"><i>z</i><i>z</i><i>z</i></span>'
      + '<span class="fx-notes"><i>♪</i><i>♫</i><i>♪</i></span>'
      + '<span class="fx-snack"><span class="fx-cookie">' + cookie + '</span><i class="fx-crumb c1"></i><i class="fx-crumb c2"></i><i class="fx-crumb c3"></i></span>'
      + '<span class="fx-tea">' + tea + '<i class="fx-steam s1"></i><i class="fx-steam s2"></i></span>'
      + '<span class="fx-work"><i></i><i></i><i></i></span>'
      + '<span class="fx-wait"><i></i><i></i><i></i></span>'
      + '<span class="fx-error"><i></i><i></i><i></i></span>'
      + '</div>';
  }
  function buildCastDom() {
    const actorMarkup = Object.keys(configs).map((id, index) => {
      const cfg = configs[id];
      const openLabel = t('members.openAria', { name: cfg.name });
      return '<div class="actor' + (cfg.scale < 0.9 ? ' compact' : '') + (cfg.seatKey === 'head' ? ' lead' : cfg.x < 720 ? ' side-left' : ' side-right') + '" id="actor-' + id + '" data-pinned="' + (pins.has(id) || cfg.seatKey === 'head') + '" data-state="idle" data-activity="calm" role="button" tabindex="0" aria-haspopup="dialog" aria-controls="memberDialog" aria-expanded="false" aria-label="' + esc(openLabel) + '" title="' + esc(openLabel) + '" style="--x:' + cfg.x + 'px;--bottom:' + (810 - cfg.baseline) + 'px;--h:' + cfg.height + 'px;--z:' + cfg.z + ';--accent:' + cfg.accent + ';--actor-w:' + cfg.seat.actorWidth + 'px">'
        + '<div class="work-aura"></div><div class="shadow"></div><div class="bubble" role="status"></div>'
        + '<span class="sprite-stack"><img class="sprite sprite-front" alt="" draggable="false"><img class="sprite sprite-under" alt="" aria-hidden="true" draggable="false"></span>'
        + idleFxMarkup() + workstationMarkup(cfg, index)
        + '<span class="status-chip" data-state="idle" aria-hidden="true"><i class="status-dot"></i><span class="status-member">' + esc(cfg.name) + '</span><span class="status-sep"></span><span class="status-text">' + esc(t('status.idle')) + '</span></span>'
        + '</div>';
    }).join('');
    const openLabel = t('seat.open');
    const openMarkup = emptySeats.map(key => {
      const seat = SEAT_DEFS[key];
      return '<div class="open-seat" style="--x:' + seat.x + 'px;--bottom:' + (810 - seat.baseline) + 'px;--z:' + seat.z + ';--s:' + seat.scale + '" title="' + esc(openLabel) + '"><i class="open-cushion"></i><span class="open-label">' + esc(openLabel) + '</span></div>';
    }).join('');
    $('castLayer').innerHTML = actorMarkup + openMarkup;
  }
  buildCastDom();

  class Actor {
    constructor(id, cfg) {
      this.id = id; this.cfg = cfg; this.el = $('actor-' + id);
      this.img = this.el.querySelector('.sprite-front'); this.imgUnder = this.el.querySelector('.sprite-under');
      this.bubbleEl = this.el.querySelector('.bubble');
      this.statusChip = this.el.querySelector('.status-chip'); this.statusText = this.el.querySelector('.status-text');
      this.timer = null; this.bubbleTimer = null; this.current = -1; this.state = 'idle'; this.avatar = null; this.meta = null; this.statusLabel = '';
      this.cast = CHIBI_ACTING.deepseek; this.activity = 'calm'; this.run = 0; this.beatIndex = 0; this.workIndex = 0; this.frameRun = 0;
      this.labelOverride = ''; this.seed = chibiMotionSeed(id); this.rng = this.seed;
      this.reduceMotion = prefersReducedMotion();
      this.setAvatar(resolveAvatar([cfg.model, cfg.name, cfg.roleText].filter(Boolean).join(' ')), true);
      if (cfg.status === 'working') this.setWorking(t('status.working'));
      else if (cfg.status === 'done') this.startIdle(t('status.done'), 'done');
      else this.startIdle();
    }
    setAvatar(avatarId, initial) {
      const meta = AVATARS[avatarId];
      if (!meta) return;
      this.avatar = avatarId; this.meta = meta;
      this.cast = CHIBI_ACTING[avatarId] || CHIBI_ACTING.deepseek;
      this.seed = chibiMotionSeed(this.id + '|' + (this.cfg.model || '') + '|' + avatarId);
      this.rng = this.seed;
      // The same avatar is reused at different depths; seat scale controls size.
      this.cfg.height = Math.round(meta.height * this.cfg.scale);
      this.cfg.accent = meta.accent;
      this.el.style.setProperty('--h', this.cfg.height + 'px');
      this.el.style.setProperty('--accent', meta.accent);
      this.el.style.setProperty('--breath-delay', '-' + (this.seed % 5200) + 'ms');
      this.el.dataset.avatar = avatarId;
      this.img.alt = t('alt.withStation', { station: this.cfg.name, avatar: t(meta.labelKey) });
      // Reset both crossfade layers together so remapping never reveals the old pack.
      this.current = -1;
      this.setFrame(this.cast.idle[0].frame, false);
    }
    setStationTool(name) {
      const label = this.el.querySelector('.ws-tool'); if (!label) return;
      const tool = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 34);
      label.textContent = tool || label.dataset.idle || 'OPS';
      label.classList.toggle('is-active', !!tool);
    }
    setFrame(i, smooth) {
      const frame = Math.max(0, Math.min(7, Number(i) || 0));
      if (this.current === frame) return;
      const transition = ++this.frameRun;
      const syncUnder = () => {
        // Once the 170ms fade lands, collapse both layers onto the new frame.
        // Leaving the old pose underneath would ghost raised arms through the
        // new pose's transparent outline (and through later CSS breathing).
        // A synchronous fallback (no WAAPI/animate throws) runs before
        // this.current is assigned at the end of setFrame, so guard only on the
        // transition token; it still identifies the latest requested frame.
        if (transition !== this.frameRun) return;
        this.imgUnder.src = this.img.src;
        this.imgUnder.dataset.frame = String(frame);
      };
      if (this.current < 0 || !smooth || this.reduceMotion) {
        this.img.src = this.meta.images[frame]; this.imgUnder.src = this.meta.images[frame];
        this.imgUnder.dataset.frame = String(frame);
      } else {
        // A two-layer crossfade hides the line-art pop between separately drawn
        // poses. Opacity is animated with WAAPI so CSS breathing/working
        // transforms on the same image keep running behind it.
        this.imgUnder.dataset.frame = String(this.current);
        this.imgUnder.src = this.meta.images[this.current];
        this.img.src = this.meta.images[frame];
        if (typeof this.img.animate === 'function') {
          try {
            const fade = this.img.animate([{ opacity: 0.18 }, { opacity: 1 }], { duration: 170, easing: 'ease-out' });
            if (fade && fade.finished && typeof fade.finished.then === 'function') fade.finished.then(syncUnder, syncUnder);
            else setTimeout(syncUnder, 190);
          } catch (_) { syncUnder(); }
        } else syncUnder();
      }
      this.current = frame; this.img.dataset.frame = String(frame);
    }
    clearTimer() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
    nextRun() { this.clearTimer(); this.run++; return this.run; }
    schedule(run, fn, ms) {
      if (run !== this.run) return;
      this.timer = setTimeout(() => { this.timer = null; if (run !== this.run) return; fn(); }, Math.max(0, ms));
    }
    nextRandom() { this.rng = (Math.imul(this.rng, 1664525) + 1013904223) >>> 0; return this.rng / 4294967296; }
    withJitter(ms, amount, floor) {
      const value = Math.round(ms * (1 + (this.nextRandom() * 2 - 1) * amount));
      return Math.max(floor || 0, value);
    }
    setStatusText(label) {
      this.statusLabel = label;
      if (this.statusChip) this.statusText.textContent = this.statusLabel;
    }
    setStatus(state, label) {
      this.state = state; this.el.dataset.state = state;
      for (const name of ['working', 'greeting', 'waiting', 'error']) this.el.classList.toggle(name, state === name);
      const fallback = state === 'working' ? t('status.working') : state === 'greeting' ? t('status.greeting') : t('status.idle');
      this.setStatusText(label || fallback);
      if (this.statusChip) this.statusChip.dataset.state = state;
    }
    setActivity(act) {
      this.activity = act || 'calm'; this.el.dataset.activity = this.activity;
      if (this.statusChip) this.statusChip.dataset.activity = this.activity;
      // Simple idle is the only state whose label follows its current pastime.
      // Done/waiting/error labels are explicit and must not be overwritten.
      if (this.state === 'idle' && !this.labelOverride) {
        const known = { daze: 1, snack: 1, doze: 1, hum: 1, tea: 1 };
        this.setStatusText(t(known[this.activity] ? 'status.' + this.activity : 'status.idle'));
      }
    }
    playIdleBeat(run, first) {
      if (run !== this.run || (this.state !== 'idle' && this.state !== 'done')) return;
      const beats = this.cast.idle;
      const nextIndex = this.beatIndex % beats.length; const beat = beats[nextIndex]; this.beatIndex = nextIndex + 1;
      if (!beat.blink) this.setActivity(beat.act);
      this.setFrame(beat.frame, !first);
      // Long temperament beats settle; short blink beats keep their own ~175ms cadence.
      let ms = chibiBeatDelay(beat, this.nextRandom(), 600);
      if (first) ms += Math.floor(this.nextRandom() * 560);
      this.schedule(run, () => this.playIdleBeat(run, false), ms);
    }
    startIdle(label, restingState) {
      const state = restingState || 'idle';
      const run = this.nextRun();
      this.labelOverride = label || ''; this.beatIndex = 0;
      this.setStatus(state, label || t('status.idle'));
      if (state === 'idle' || state === 'done') {
        this.setActivity(this.cast.idle[0].act);
        if (this.reduceMotion) { this.setFrame(this.cast.idle[0].frame, false); return; }
        this.playIdleBeat(run, true);
      } else {
        // Waiting / error stay on a calm, expression-safe pose. The amber
        // ellipsis or pink startle mark carries the state without limb churn.
        this.setActivity(state === 'waiting' ? 'wait' : 'error');
        const calm = this.cast.idle.find(beat => beat.act === 'calm');
        this.setFrame(calm ? calm.frame : 0, false);
      }
    }
    playWorkStep(run, first) {
      if (run !== this.run || this.state !== 'working') return;
      const seq = this.cast.work;
      const index = this.workIndex % seq.length; const step = seq[index]; this.workIndex = index + 1;
      this.setFrame(step.frame, !first);
      let ms = chibiBeatDelay(step, this.nextRandom(), 500);
      if (first) ms += Math.floor(this.nextRandom() * 180);
      this.schedule(run, () => this.playWorkStep(run, false), ms);
    }
    setWorking(label) {
      const run = this.nextRun();
      this.labelOverride = label || ''; this.workIndex = 0;
      this.setStatus('working', label || t('status.working')); this.setActivity('work');
      this.setFrame(this.cast.work[0].frame, false);
      if (this.reduceMotion) return;
      this.playWorkStep(run, true);
    }
    greet(done) {
      const run = this.nextRun();
      this.labelOverride = t('status.done');
      this.setStatus('greeting', t('status.done')); this.setActivity('cheer');
      if (this.reduceMotion) { this.setFrame(this.cast.idle[0].frame, false); this.startIdle(t('status.done'), 'done'); if (done) done(); return; }
      let i = 0;
      const step = () => {
        if (run !== this.run || this.state !== 'greeting') return;
        this.setFrame(i, i > 0); const wait = GREET_MS[i]; i++;
        if (i < GREET_MS.length) this.schedule(run, step, wait);
        else this.schedule(run, () => {
          if (run !== this.run || this.state !== 'greeting') return;
          this.startIdle(t('status.done'), 'done'); if (done) done();
        }, wait);
      };
      step();
    }
    // Live completion: a short curated one-shot finale. Celebratory arm/leg
    // gesture frames ARE allowed here, exactly because it plays once and then
    // settles; they never enter the automatic idle/work loops below.
    celebrate(done) {
      const run = this.nextRun();
      this.labelOverride = t('status.done');
      this.setStatus('greeting', t('status.done')); this.setActivity('cheer');
      const seq = this.cast.finish;
      if (this.reduceMotion) { this.setFrame(seq[seq.length - 1].frame, false); this.startIdle(t('status.done'), 'done'); if (done) done(); return; }
      let i = 0;
      const step = () => {
        if (run !== this.run || this.state !== 'greeting') return;
        const beat = seq[i]; const first = i === 0; i++;
        this.setFrame(beat.frame, !first);
        if (i < seq.length) this.schedule(run, step, beat.hold);
        else this.schedule(run, () => {
          if (run !== this.run || this.state !== 'greeting') return;
          this.startIdle(t('status.done'), 'done'); if (done) done();
        }, beat.hold);
      };
      step();
    }
    say(text, hold) {
      if (this.bubbleTimer) clearTimeout(this.bubbleTimer);
      this.bubbleEl.textContent = text; this.bubbleEl.classList.add('show'); this.el.classList.add('talking');
      this.bubbleTimer = setTimeout(() => { this.bubbleEl.classList.remove('show'); this.el.classList.remove('talking'); this.bubbleTimer = null; }, hold || 2300);
    }
    hideBubble() { if (this.bubbleTimer) clearTimeout(this.bubbleTimer); this.bubbleTimer = null; this.bubbleEl.classList.remove('show'); this.el.classList.remove('talking'); }
    stop() { this.nextRun(); this.hideBubble(); this.state = 'stopped'; this.el.classList.remove('working', 'greeting', 'waiting', 'error', 'talking'); }
  }

  const actors = {};
  for (const id of Object.keys(configs)) actors[id] = new Actor(id, configs[id]);
  if (waitingKind && actors.lead) actors.lead.startIdle(t(waitingStatusKey(waitingKind)), 'waiting');

  // ---- Member work details: hidden on stage, opened from a character or the roster button ----
  const memberTasks = Array.isArray(env.tasks) ? env.tasks : [];
  const memberActorListeners = [];
  function memberStatusLabel(actor) {
    return actor.statusLabel || t(actor.state === 'working' ? 'status.working' : actor.state === 'waiting' ? 'status.waiting' : actor.state === 'error' ? 'status.error' : actor.state === 'done' ? 'status.done' : 'status.idle');
  }
  function memberTaskStatusLabel(status) {
    if (status === 'in_progress') return t('taskStatus.inProgress');
    if (status === 'pending') return t('taskStatus.pending');
    if (status === 'completed') return t('taskStatus.completed');
    return t('taskStatus.unknown');
  }
  function memberTaskRank(status) { return status === 'in_progress' ? 0 : status === 'pending' ? 1 : status === 'completed' ? 2 : 3; }
  function renderMemberRoster(selected) {
    memberRosterEl.innerHTML = Object.keys(actors).map(id => {
      const cfg = configs[id], actor = actors[id], state = actor.state;
      const current = id === selected ? ' aria-current="true"' : '';
      return '<button class="member-row" type="button" data-member-id="' + esc(id) + '" data-state="' + esc(state) + '"' + current + ' style="--accent:' + esc(cfg.accent) + '">'
        + '<span class="member-row-avatar" aria-hidden="true"><img src="' + actor.meta.images[0] + '" alt="" draggable="false"></span>'
        + '<span class="member-row-text"><strong>' + esc(cfg.name) + '</strong><small>' + esc(cfg.roleText) + '</small></span>'
        + '<span class="member-row-state"><i class="member-state-dot"></i>' + esc(memberStatusLabel(actor)) + '</span>'
        + '</button>';
    }).join('');
  }
  function memberClock(ms) {
    const date = new Date(Number(ms) || 0);
    if (!Number.isFinite(date.getTime()) || !(Number(ms) > 0)) return '';
    const pad = value => String(value).padStart(2, '0');
    return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }
  function startMemberReader(id) {
    if (memberReaders.has(id)) return memberReaders.get(id);
    const cfg = configs[id] || profiles.get(id);
    if (!isLive || typeof env.inspectSession !== 'function' || !cfg || !cfg.sessionId) return null;
    const record = { id: id, api: null, failed: false, disposed: false };
    memberReaders.set(id, record);
    try {
      record.api = env.inspectSession(cfg.sessionId, () => {
        if (record.disposed) return;
        scheduleLedgerRefresh();
        if (memberDialog.open && selectedMember === id) {
          if (memberRefreshTimer) clearTimeout(memberRefreshTimer);
          // Streaming steps can publish every animation frame; keep both panels calm.
          memberRefreshTimer = setTimeout(() => {
            memberRefreshTimer = null;
            if (!record.disposed && memberDialog.open && selectedMember === id) renderMemberDetail(id);
          }, 90);
        }
      });
    } catch (_) { record.failed = true; }
    return record;
  }
  function closeAllMemberReaders() {
    if (memberRefreshTimer) { clearTimeout(memberRefreshTimer); memberRefreshTimer = null; }
    if (ledgerRefreshTimer) { clearTimeout(ledgerRefreshTimer); ledgerRefreshTimer = null; }
    for (const record of memberReaders.values()) {
      record.disposed = true;
      try { if (record.api && typeof record.api.release === 'function') record.api.release(); } catch (_) {}
    }
    memberReaders.clear();
  }
  function closeMemberInspector() {
    if (memberRefreshTimer) { clearTimeout(memberRefreshTimer); memberRefreshTimer = null; }
    inspectMemberId = null;
  }
  function ensureMemberInspector(id) {
    if (inspectMemberId === id) return;
    inspectMemberId = id;
    startMemberReader(id);
  }
  function readMemberInspection(id, state) {
    if (!isLive) return { state: 'demo', work: null };
    const record = memberReaders.get(id);
    if (!record || !record.api) return { state: 'unavailable', work: null };
    if (record.failed) return { state: 'error', work: null };
    try { return record.api.getSnapshot(state) || { state: 'loading', work: null }; }
    catch (_) { return { state: 'error', work: null }; }
  }
  // ---- 编队交互记录：a persistent, read-only team ledger modelled on the built-in trajectory view ----
  function ledgerDuration(ms) {
    const value = chibiNonNegative(ms);
    if (value === null) return '';
    if (value < 1000) return Math.round(value) + 'ms';
    if (value < 60000) return (value / 1000).toFixed(1).replace(/\.0$/, '') + 's';
    const whole = Math.round(value / 1000);
    return Math.floor(whole / 60) + 'm ' + String(whole % 60).padStart(2, '0') + 's';
  }
  function ledgerClock(ms, precise) {
    const value = Number(ms) || 0;
    if (!(value > 0)) return '';
    const d = new Date(value), pad = (n, len) => String(n).padStart(len || 2, '0');
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + (precise ? '.' + pad(d.getMilliseconds(), 3) : '');
  }
  function ledgerDate(ms) {
    const value = Number(ms) || 0;
    if (!(value > 0)) return '';
    const d = new Date(value), pad = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + ledgerClock(value, true);
  }
  function ledgerTokenTotal(usage) {
    if (!usage || typeof usage !== 'object') return null;
    if (usage.total !== null && usage.total !== undefined) return chibiNonNegative(usage.total);
    const a = chibiNonNegative(usage.input), b = chibiNonNegative(usage.output);
    return a !== null || b !== null ? (a || 0) + (b || 0) : null;
  }
  function ledgerKindLabel(kind) {
    return t('ledger.kind.' + (['user', 'steering', 'assistant', 'tool', 'error', 'retry'].includes(kind) ? kind : 'retry'));
  }
  function ledgerStatusLabel(status) {
    return t('ledger.status.' + (['running', 'waiting', 'done', 'failed', 'interrupted'].includes(status) ? status : 'done'));
  }
  function aggregateTeamFeed() {
    const records = [], byMember = {}, totals = { runningTools: 0, totalTokens: null, membersReady: 0, membersLoading: 0, membersError: 0 };
    let order = 0;
    // The chat is the whole team's record, not just the seven people currently
    // seated on stage. Offstage and resting members keep their readers while
    // their messages stay in the shared feed (their workstation actors may not exist).
    // Each ready member's sanitized records are also remembered in uiState so the
    // moment a member is archived we can release its reader without losing chat.
    const ledgerCache = isLive ? uiState.seatLedgerCache : null;
    for (const member of fullRoster) {
      const id = member.id, cfg = profiles.get(id) || configs[id], record = memberReaders.get(id);
      let snap = null;
      if (isLive && record && record.api && !record.failed) {
        try { snap = record.api.getSnapshot(actors[id] ? actors[id].state : cfg.status); } catch (_) { snap = { state: 'error', work: null, ledger: null }; }
      }
      const state = snap ? snap.state : 'unavailable';
      if (state === 'ready') totals.membersReady++;
      else if (state === 'loading') totals.membersLoading++;
      else if (state === 'error') totals.membersError++;
      // Team totals follow every member with a live reader, including offstage
      // and resting members; actors only control whether a workstation is drawn.
      const info = { state: state, work: snap && snap.work ? snap.work : null, count: 0 };
      if (info.work) {
        totals.runningTools += Number(info.work.counts.toolRunning) || 0;
        if (info.work.usage.totalTokens !== null && info.work.usage.totalTokens !== undefined) {
          totals.totalTokens = (totals.totalTokens || 0) + Number(info.work.usage.totalTokens || 0);
        }
      }
      const rawRecords = snap && snap.ledger && Array.isArray(snap.ledger.records) ? snap.ledger.records : [];
      const items = [];
      for (const rec of rawRecords) {
        const item = Object.assign({}, rec, { _member: id, _memberName: cfg.name, _accent: cfg.accent, _model: cfg.model || '', _order: order++ });
        item._key = id + '|' + rec.id;
        items.push(item);
        records.push(item);
        info.count++;
      }
      if (ledgerCache && snap && state === 'ready') {
        // The view never shows more than 160 rows, so a frozen copy needs only
        // this member's newest 160 records; archived history stays bounded.
        const kept = items.length > 160 ? items.slice().sort((a, b) => (b.time || 0) - (a.time || 0) || b._order - a._order).slice(0, 160) : items;
        ledgerCache.set(id, kept);
      }
      byMember[id] = info;
    }
    // Archived members have no reader and no actor. Their last captured records
    // stay readable as a frozen copy; they are never refreshed or written back.
    for (const member of archivedRoster) {
      const id = member.id, cfg = profiles.get(id) || configs[id];
      const cached = ledgerCache && Array.isArray(ledgerCache.get(id)) ? ledgerCache.get(id) : [];
      const items = [];
      for (const rec of cached) {
        const item = Object.assign({}, rec, { _member: id, _memberName: cfg.name, _accent: cfg.accent, _model: cfg.model || '', _order: order++ });
        item._key = id + '|' + rec.id;
        items.push(item);
        records.push(item);
      }
      byMember[id] = { state: 'archived', work: null, count: items.length };
    }
    records.sort((a, b) => (b.time || 0) - (a.time || 0) || b._order - a._order);
    return { records: records, byMember: byMember, totals: totals };
  }
  function ledgerFilteredRecords() {
    const q = ledgerState.query.trim().toLowerCase();
    return teamFeedCache.records.filter(rec => {
      if (ledgerState.member !== 'all' && rec._member !== ledgerState.member) return false;
      if (ledgerState.filter === 'talk' && !['user', 'steering', 'assistant'].includes(rec.kind)) return false;
      if (ledgerState.filter === 'tools' && rec.kind !== 'tool') return false;
      if (ledgerState.filter === 'error' && !['error', 'retry'].includes(rec.kind)) return false;
      if (!q) return true;
      const hay = [rec._memberName, rec._model, rec.kind, rec.toolName, rec.detail, rec.preview, rec.text, rec.reasoning, rec.code, rec.payload, rec.output].filter(Boolean).join('\n').toLowerCase();
      return hay.includes(q);
    });
  }
  function initLedgerControls() {
    ledgerMember.innerHTML = '<option value="all">' + esc(t('ledger.memberAll')) + '</option>' + knownRoster.map(member => '<option value="' + esc(member.id) + '">' + esc(t('ledger.memberOption', { name: profiles.get(member.id).name })) + '</option>').join('');
  }
  function renderLedgerInspector(selected) {
    if (!selected) { ledgerInspector.hidden = true; ledgerInspector.innerHTML = ''; ledgerListWrap.hidden = false; return; }
    const kindKey = ['user', 'steering', 'assistant', 'tool', 'error', 'retry'].includes(selected.kind) ? selected.kind : 'retry';
    const tabs = [{ id: 'overview', label: t('ledger.tabs.overview') }];
    if (selected.kind === 'assistant' && selected.reasoning) tabs.push({ id: 'thinking', label: t('ledger.tabs.thinking') });
    if (selected.kind === 'tool' && selected.payload) tabs.push({ id: 'payload', label: t('ledger.tabs.payload') });
    if (selected.kind === 'tool') tabs.push({ id: 'result', label: t('ledger.tabs.result') });
    if (!tabs.some(tab => tab.id === ledgerState.tab)) ledgerState.tab = 'overview';
    const fields = [];
    const add = (label, value, mono) => { if (value !== '' && value !== null && value !== undefined) fields.push('<div><dt>' + esc(label) + '</dt><dd' + (mono ? ' class="ledger-mono"' : '') + '>' + esc(value) + '</dd></div>'); };
    add(t('ledger.field.member'), selected._memberName + (configs[selected._member] ? ' · ' + configs[selected._member].roleText : ''));
    add(t('ledger.field.model'), selected._model || t('ledger.noModel'), true);
    add(t('ledger.field.kind'), ledgerKindLabel(selected.kind));
    add(t('ledger.field.state'), ledgerStatusLabel(selected.status));
    add(t('ledger.field.time'), ledgerDate(selected.time) || t('ledger.noStats'), true);
    if (selected.turn !== null && selected.turn !== undefined) add(t('ledger.field.turn'), t('ledger.roundValue', { turn: selected.turn, step: selected.step === null || selected.step === undefined ? '–' : selected.step }));
    if (selected.durationMs !== null && selected.durationMs !== undefined) add(t('ledger.field.duration'), ledgerDuration(selected.durationMs));
    if (selected.kind === 'tool') {
      add(t('ledger.field.tool'), selected.toolName || t('work.toolUnknown'), true);
      if (selected.detail) add(t('ledger.field.target'), selected.detail);
      if (selected.subCalls && selected.subCalls.length) add(t('ledger.field.subcalls'), t('ledger.subcallCount', { n: selected.subCalls.length }));
    }
    if (selected.code) add(t('ledger.field.code'), selected.code, true);
    if (selected.usage) {
      if (selected.usage.input !== null) add(t('ledger.field.input'), String(selected.usage.input));
      if (selected.usage.output !== null) add(t('ledger.field.output'), String(selected.usage.output));
      if (selected.usage.cacheRead !== null) add(t('ledger.field.cacheRead'), String(selected.usage.cacheRead));
      if (selected.usage.cacheWrite !== null) add(t('ledger.field.cacheWrite'), String(selected.usage.cacheWrite));
      if (selected.usage.reasoning !== null) add(t('ledger.field.reasoningTokens'), String(selected.usage.reasoning));
      const total = ledgerTokenTotal(selected.usage);
      if (total !== null) add(t('ledger.field.totalTokens'), String(total));
    }
    const visibleBody = selected.kind === 'assistant' || selected.kind === 'user' || selected.kind === 'steering' || selected.kind === 'error' || selected.kind === 'retry' ? selected.text : '';
    let panel = '';
    if (ledgerState.tab === 'overview') {
      panel = '<dl class="ledger-fields">' + fields.join('') + '</dl>'
        + (visibleBody ? '<div class="ledger-prose"><h4>' + esc(t('ledger.section.body')) + '</h4><div>' + esc(visibleBody) + '</div></div>' : '')
        + (selected.kind === 'tool' ? '<p class="ledger-hint">' + esc(t('ledger.toolOverviewHint')) + '</p>' : '');
    } else if (ledgerState.tab === 'thinking') {
      panel = '<div class="ledger-prose" data-tone="thinking"><h4>' + esc(t('ledger.section.thinking')) + '</h4><div>' + esc(selected.reasoning || t('ledger.noThinking')) + '</div></div>';
    } else if (ledgerState.tab === 'payload') {
      panel = '<div class="ledger-code-head"><span>' + esc(t('ledger.section.payload')) + '</span><small>' + esc(t('ledger.boundedHint')) + '</small></div><pre class="ledger-pre">' + esc(selected.payload || t('ledger.noPayload')) + '</pre>';
    } else if (ledgerState.tab === 'result') {
      const errorLine = selected.errorCode ? '<p class="ledger-error-code"><span>' + esc(t('ledger.field.code')) + '</span><code>' + esc(selected.errorCode) + '</code></p>' : '';
      const outputNote = selected.status === 'running' ? t('ledger.noResultYet') : (!selected.output ? t('ledger.noOutput') : '');
      const subs = selected.subCalls && selected.subCalls.length ? '<div class="ledger-subcalls"><h4>' + esc(t('ledger.section.subcalls')) + '</h4>' + renderLedgerSubCalls(selected.subCalls) + '</div>' : '';
      panel = errorLine + (selected.output ? '<pre class="ledger-pre">' + esc(selected.output) + '</pre>' : '<p class="ledger-empty">' + esc(outputNote) + '</p>') + subs;
    }
    ledgerInspector.hidden = false;
    ledgerListWrap.hidden = true;
    ledgerInspector.style.setProperty('--member-accent', selected._accent || '#62d6ff');
    ledgerInspector.innerHTML = '<div class="ledger-inspector-top"><button type="button" class="ledger-back" data-ledger-back>‹ ' + esc(t('ledger.back')) + '</button></div>'
      + '<div class="ledger-inspector-title"><span class="ledger-kind" data-kind="' + esc(kindKey) + '">' + esc(ledgerKindLabel(selected.kind)) + '</span><div><strong>' + esc(selected.kind === 'tool' ? (selected.toolName || t('work.toolUnknown')) : selected._memberName) + '</strong><p>' + esc((selected.kind === 'tool' ? (selected.detail || selected._memberName) : selected.preview) || selected._memberName) + '</p></div></div>'
      + '<div class="ledger-detail-tabs" role="tablist" aria-label="' + esc(t('ledger.tabsAria')) + '">' + tabs.map(tab => '<button type="button" role="tab" aria-selected="' + (tab.id === ledgerState.tab ? 'true' : 'false') + '" data-ledger-tab="' + esc(tab.id) + '">' + esc(tab.label) + '</button>').join('') + '</div>'
      + '<div class="ledger-detail-body" role="tabpanel">' + panel + '</div>';
  }
  function renderLedgerSubCalls(subs) {
    return subs.map(call => '<details class="ledger-subcall"><summary><span class="ledger-subcall-dot" data-status="' + esc(call.status) + '"></span><strong>' + esc(call.name || t('work.toolUnknown')) + '</strong>' + (call.detail ? '<span>' + esc(call.detail) + '</span>' : '') + '<em>' + esc(ledgerStatusLabel(call.status)) + '</em></summary>'
      + (call.payload ? '<div class="ledger-code-head"><span>' + esc(t('ledger.tabs.payload')) + '</span></div><pre class="ledger-pre">' + esc(call.payload) + '</pre>' : '')
      + (call.errorCode ? '<p class="ledger-error-code"><span>' + esc(t('ledger.field.code')) + '</span><code>' + esc(call.errorCode) + '</code></p>' : '')
      + (call.output ? '<div class="ledger-code-head"><span>' + esc(t('ledger.tabs.result')) + '</span></div><pre class="ledger-pre">' + esc(call.output) + '</pre>' : '')
      + (call.children && call.children.length ? renderLedgerSubCalls(call.children) : '') + '</details>').join('');
  }
  function crewMessage(row) {
    const { rec, type, from, to, body, truncated, result, linked } = row;
    const key = encodeURIComponent(rec._key);
    const member = from && profiles.get(from);
    const isUser = type === 'user';
    const sender = isUser ? t('crew.user') : member?.name || row.alias || t('crew.unknown');
    const target = (to && profiles.get(to)?.name) || row.target || t(type === 'reply' ? 'crew.user' : 'crew.unknown');
    const accent = isUser ? '#ffd18a' : member?.accent || '#a6c4fc';
    const expanded = ledgerState.expanded.has(key);
    const delivered = (type === 'send' || type === 'relay') && row.status === 'done';
    const label = result ? t('crew.result') : type === 'task' ? t('crew.task') : '';
    const toggle = truncated ? 'crew.more' : 'crew.expand';
    // v23.4: the user is already on the right, so no "User" sender label is
    // repeated above the bubble — only the clock remains. The avatar is the
    // official DeepSeek whale icon (with the old initial only as a raw-fixture
    // fallback when env.userWhale is not supplied).
    const userAvatar = isUser && !!USER_WHALE;
    const avatarImage = userAvatar || !!member?.avatar.images?.[0];
    const senderLabel = isUser ? '' : `<strong>${esc(sender)}</strong>`;
    return `<div class="crew-message" role="listitem" data-type="${type}" data-result="${result}" style="--member-accent:${esc(accent)}">
      <span class="crew-avatar" aria-hidden="true" data-avatar="${esc(member?.avatarId || '')}" data-user-avatar="${userAvatar ? 'whale' : ''}">${avatarImage ? '<img alt="" draggable="false">' : esc(Array.from(sender)[0])}</span>
      <div class="crew-main">
        <div class="crew-by">${senderLabel}<time>${esc(ledgerClock(rec.time))}</time></div>
        <div class="crew-route" ${type === 'user' ? 'hidden' : ''}>${label ? `<b>${esc(label)}</b>` : ''}${type === 'user' ? '' : '@' + esc(target)}${type === 'settlement' ? ` · ${esc(t('crew.auto'))}` : ''}</div>
        <div class="crew-body" role="button" tabindex="0" data-ledger-key="${esc(key)}" data-open="${expanded}" title="${esc(t('ledger.detailAria'))}">${chibiCrewRichText(body, t('crew.loadImage'), ledgerState.loadedImages)}</div>
        <div class="crew-actions">
          <button type="button" data-chat-toggle="${esc(key)}" aria-expanded="${expanded}">${esc(t(expanded ? 'crew.less' : toggle))}</button>
          ${truncated ? `<b>${esc(t('crew.cut'))}</b>` : ''}
          <span data-status="${esc(row.status)}">${esc(delivered ? t('crew.sent') : ledgerStatusLabel(row.status))}</span>
          ${linked.map(r => `<button type="button" data-ledger-key="${esc(encodeURIComponent(r._key))}">${esc(t(['settlement', 'omitted'].includes(r.chat?.type) ? 'crew.auto' : 'crew.link'))} ›</button>`).join('')}
        </div>
      </div></div>`;
  }
  function measureCrew() {
    for (const button of ledgerList.querySelectorAll('[data-chat-toggle]')) {
      const body = button.closest('.crew-main').querySelector('.crew-body');
      const clipped = button.getAttribute('aria-expanded') !== 'true' && body.scrollHeight > body.clientHeight + 1;
      button.hidden = !clipped && button.getAttribute('aria-expanded') !== 'true';
      body.classList.toggle('is-clipped', clipped);
    }
  }
  const crewObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(measureCrew) : null;
  crewObserver?.observe(ledgerListWrap);
  let lastChat = null, crewNeedsMeasure = false;
  function renderLedger() {
    teamFeedCache = aggregateTeamFeed();
    // Only an actually running sanitized tool is written to a station header.
    // Ambient widget motifs below are decorative and never claim task progress.
    for (const id of Object.keys(actors)) {
      const info = teamFeedCache.byMember[id];
      const work = info && info.work;
      actors[id].setStationTool(work && work.phase === 'tool' && work.activeTool ? work.activeTool.name : '');
    }
    const records = teamFeedCache.records, totals = teamFeedCache.totals;
    statRecords.textContent = t('stats.records', { n: records.length });
    statRunningTools.textContent = t('stats.tools', { n: totals.runningTools });
    statTeamTokens.textContent = totals.totalTokens === null ? t('stats.tokensEmpty') : t('stats.tokens', { n: chibiTokenCount(totals.totalTokens) });
    const working = Object.keys(actors).filter(id => actors[id].state === 'working' || actors[id].state === 'greeting').length;
    const doneTasks = memberTasks.filter(task => task && task.status === 'completed').length;
    const toolDone = Object.values(teamFeedCache.byMember).reduce((sum, item) => sum + (item.work ? item.work.counts.toolDone : 0), 0);
    const toolFailed = Object.values(teamFeedCache.byMember).reduce((sum, item) => sum + (item.work ? item.work.counts.toolFailed : 0), 0);
    ledgerOverview.innerHTML = '<div class="ledger-metric" data-tone="working"><span>' + esc(t('ledger.metricWorking')) + '</span><strong>' + esc(working) + '</strong><small>' + esc(t('ledger.metricMembers', { n: roster.length })) + '</small></div>'
      + '<div class="ledger-metric" data-tone="tool"><span>' + esc(t('ledger.metricTools')) + '</span><strong>' + esc(totals.runningTools) + '</strong><small>' + esc(t('ledger.metricToolDetail', { done: toolDone, failed: toolFailed })) + '</small></div>'
      + '<div class="ledger-metric" data-tone="task"><span>' + esc(t('ledger.metricTasks')) + '</span><strong>' + esc(doneTasks + '/' + memberTasks.length) + '</strong><small>' + esc(t('ledger.metricRecords', { n: records.length })) + '</small></div>';
    const chat = ledgerState.mode === 'chat';
    ledgerDock.classList.toggle('is-chat', chat);
    for (const button of ledgerDock.querySelectorAll('[data-ledger-mode]')) button.setAttribute('aria-pressed', String(button.dataset.ledgerMode === ledgerState.mode));
    const filtered = chat ? normalizeChibiGroupChat(records, knownRoster) : ledgerFilteredRecords();
    const shown = filtered.slice(0, 160);
    ledgerVisibleCount.textContent = t('ledger.visibleCount', { shown: shown.length, total: filtered.length });
    for (const btn of Array.from(ledgerDock.querySelectorAll('[data-ledger-filter]'))) btn.setAttribute('aria-selected', btn.dataset.ledgerFilter === ledgerState.filter ? 'true' : 'false');
    if (ledgerState.selectedId && !records.some(rec => rec._key === ledgerState.selectedId)) { ledgerState.selectedId = null; ledgerState.tab = 'overview'; }
    const selected = ledgerState.selectedId ? records.find(rec => rec._key === ledgerState.selectedId) : null;
    const top = ledgerListWrap.scrollTop;
    let emptyText = '';
    if (!records.length) emptyText = totals.membersLoading > 0 ? t('ledger.loading') : totals.membersError > 0 && !totals.membersReady ? t('ledger.unavailable') : t('ledger.empty');
    else if (!filtered.length) emptyText = t('ledger.emptySearch');
    if (chat) {
      if (!shown.length && records.length) emptyText = t('crew.empty');
      const html = shown.length ? shown.map(crewMessage).join('') : '<div class="ledger-empty">' + esc(emptyText) + '</div>';
      renderLedgerInspector(selected);
      const returning = !selected && crewNeedsMeasure;
      crewNeedsMeasure = !!selected;
      if (html !== lastChat || returning) {
        const focused = shadow.activeElement?.dataset;
        lastChat = html;
        ledgerList.innerHTML = html;
        // Keep large inline frame URLs out of the per-refresh markup comparison.
        for (const img of ledgerList.querySelectorAll('.crew-avatar img')) {
          // v23.4: keep large inline data URLs out of the markup comparison;
          // the right-aligned user avatar uses the official whale icon instead
          // of a model character crop.
          img.src = img.parentElement.dataset.userAvatar === 'whale' ? USER_WHALE : AVATARS[img.parentElement.dataset.avatar].images[0];
        }
        if (!selected) measureCrew();
        if (focused?.chatToggle || focused?.ledgerKey) {
          const item = Array.from(ledgerList.querySelectorAll('button')).find(b => focused.chatToggle ? b.dataset.chatToggle === focused.chatToggle : b.dataset.ledgerKey === focused.ledgerKey);
          item?.focus({ preventScroll: true });
        }
      }
      return;
    }
    lastChat = null;
    ledgerList.innerHTML = shown.length ? shown.map(rec => {
      const kindKey = ['user', 'steering', 'assistant', 'tool', 'error', 'retry'].includes(rec.kind) ? rec.kind : 'retry';
      const key = encodeURIComponent(rec._key);
      const isSelected = selected && selected._key === rec._key;
      const statusText = ledgerStatusLabel(rec.status);
      const tokens = ledgerTokenTotal(rec.usage);
      const classes = ['ledger-row', rec.status === 'running' ? 'is-running' : '', isSelected ? 'is-selected' : ''].filter(Boolean).join(' ');
      return '<button type="button" class="' + classes + '" data-ledger-key="' + esc(key) + '" data-kind="' + esc(kindKey) + '" data-status="' + esc(rec.status) + '" aria-current="' + (isSelected ? 'true' : 'false') + '" style="--member-accent:' + esc(rec._accent) + '">'
        + '<span class="ledger-row-rail"><i></i></span>'
        + '<span class="ledger-row-main"><span class="ledger-row-top"><span class="ledger-kind" data-kind="' + esc(kindKey) + '">' + esc(ledgerKindLabel(rec.kind)) + '</span><strong>' + esc(rec.kind === 'tool' ? (rec.toolName || t('work.toolUnknown')) : rec._memberName) + '</strong><time>' + esc(ledgerClock(rec.time)) + '</time></span>'
        + '<span class="ledger-row-preview">' + esc(rec.kind === 'tool' ? (rec.detail || t('work.toolNoDetail')) : (rec.preview || t('ledger.noText'))) + '</span>'
        + '<span class="ledger-row-meta"><span class="ledger-member"><i></i>' + esc(rec._memberName) + '</span>' + (rec.turn !== null && rec.turn !== undefined ? '<span>' + esc(t('ledger.roundShort', { turn: rec.turn })) + '</span>' : '') + (rec.toolName || rec.kind === 'tool' ? '<span>' + esc(statusText) + '</span>' : '') + (rec.durationMs !== null && rec.durationMs !== undefined ? '<span>' + esc(ledgerDuration(rec.durationMs)) + '</span>' : '') + (tokens !== null ? '<span>' + esc(chibiTokenCount(tokens) + ' tok') + '</span>' : '') + '</span></span></button>';
    }).join('') : '<div class="ledger-empty">' + esc(emptyText) + '</div>';
    ledgerListWrap.scrollTop = selected ? top : Math.min(top, ledgerListWrap.scrollHeight);
    renderLedgerInspector(selected);
  }
  function scheduleLedgerRefresh() {
    if (ledgerRefreshTimer) return;
    ledgerRefreshTimer = setTimeout(() => { ledgerRefreshTimer = null; renderLedger(); }, 110);
  }
  const onLedgerFilter = ev => {
    if (ev.target.closest('[data-ledger-collapse]')) {
      // Capture the visible reading position on the way down only. A rebuilt
      // runtime that boots already folded must not overwrite the saved offset
      // with the still-empty hidden list's zero.
      if (!ledgerState.collapsed) {
        ledgerState.dockScrollTop = ledgerListWrap.scrollTop;
        uiState.crewScrollTop = ledgerState.dockScrollTop;
      }
      ledgerState.collapsed = !ledgerState.collapsed;
      syncLedgerCollapsed();
      return;
    }
    const mode = ev.target.closest('[data-ledger-mode]');
    if (mode) {
      uiState.crewMode = ledgerState.mode = mode.dataset.ledgerMode;
      ledgerState.selectedId = null; ledgerState.tab = 'overview';
      renderLedger(); ledgerListWrap.scrollTop = 0; return;
    }
    const button = ev.target && ev.target.closest ? ev.target.closest('[data-ledger-filter]') : null;
    if (!button) return;
    ledgerState.filter = button.dataset.ledgerFilter;
    ledgerState.selectedId = null; ledgerState.tab = 'overview';
    renderLedger();
  };
  const onLedgerListClick = ev => {
    const toggle = ev.target.closest('[data-chat-toggle]');
    if (toggle) {
      const key = toggle.dataset.chatToggle;
      const set = ledgerState.expanded;
      const bubble = toggle.closest('.crew-message');
      const offset = bubble.getBoundingClientRect().top - ledgerListWrap.getBoundingClientRect().top;
      if (set.has(key)) set.delete(key); else set.add(key);
      renderLedger();
      if (offset < 0) ledgerListWrap.scrollTop += offset;
      return;
    }
    // Remote chat images are inert placeholders until this explicit click.
    // Only then create the <img>/<a>, after re-validating the URL.
    const remoteButton = ev.target && ev.target.closest ? ev.target.closest('[data-remote-image]') : null;
    if (remoteButton) {
      ev.preventDefault(); ev.stopPropagation();
      const url = chibiSafeCrewUrl(remoteButton.dataset.remoteImage, true);
      if (!/^https?:\/\//i.test(url)) return;
      ledgerState.loadedImages.add(url);
      const img = doc.createElement('img'); img.className = 'crew-img'; img.alt = remoteButton.dataset.remoteAlt || '';
      img.loading = 'lazy'; img.decoding = 'async'; img.setAttribute('referrerpolicy', 'no-referrer'); img.src = url;
      const link = doc.createElement('a'); link.className = 'crew-img-link'; link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.appendChild(img); remoteButton.replaceWith(link);
      return;
    }
    if (ev.target && ev.target.closest && ev.target.closest('a')) return;
    const row = ev.target && ev.target.closest ? ev.target.closest('[data-ledger-key]') : null;
    if (!row) return;
    try { ledgerState.selectedId = decodeURIComponent(row.dataset.ledgerKey); } catch (_) { return; }
    ledgerState.tab = 'overview';
    renderLedger();
  };
  const onLedgerInspectorClick = ev => {
    if (ev.target && ev.target.closest && ev.target.closest('[data-ledger-back]')) {
      ledgerState.selectedId = null; ledgerState.tab = 'overview'; renderLedger();
      const first = ledgerList.querySelector(ledgerState.mode === 'chat' ? '.crew-body' : '.ledger-row'); if (first) first.focus();
      return;
    }
    const tab = ev.target && ev.target.closest ? ev.target.closest('[data-ledger-tab]') : null;
    if (tab) { ledgerState.tab = tab.dataset.ledgerTab; const selected = teamFeedCache.records.find(rec => rec._key === ledgerState.selectedId); renderLedgerInspector(selected); }
  };
  const onLedgerKeydown = ev => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      // Message bodies are divs now that they can contain anchors; keep the
      // former button keyboard contract. Links inside keep their own keys.
      const body = ev.target && ev.target.closest ? ev.target.closest('.crew-body[data-ledger-key]') : null;
      if (body && ev.target === body) { ev.preventDefault(); body.click(); return; }
    }
    if (ev.key === 'Escape' && ledgerState.selectedId) { ev.preventDefault(); ledgerState.selectedId = null; ledgerState.tab = 'overview'; renderLedger(); const first = ledgerList.querySelector(ledgerState.mode === 'chat' ? '.crew-body' : '.ledger-row'); if (first) first.focus(); }
  };
  function renderMemberWork(work) {
    const phase = ['thinking', 'tool', 'writing', 'waiting', 'done', 'error', 'resting'].includes(work.phase) ? work.phase : 'resting';
    const activeTool = work.activeTool || { name: '', detail: '' };
    const toolName = activeTool.name || t('work.toolUnknown');
    const title = t('work.phase.' + phase, { tool: toolName });
    let detail = '';
    if (phase === 'tool') detail = activeTool.detail || t('work.toolRunningDetail');
    else if (phase === 'writing') detail = work.draft || t('work.writingDetail');
    else if (phase === 'done') detail = work.latestReply || t('work.doneDetail');
    else if (phase === 'resting') detail = work.latestReply || t('work.restingDetail');
    else detail = t('work.' + phase + 'Detail');
    const facts = [];
    if (work.turn !== null && work.step !== null) facts.push(t('work.roundStep', { turn: work.turn, step: work.step }));
    if (work.counts.toolTotal > 0) facts.push(t('work.toolProgress', { done: work.counts.toolDone, failed: work.counts.toolFailed, running: work.counts.toolRunning }));
    const livePhase = phase === 'thinking' || phase === 'tool' || phase === 'writing';
    let contextMarkup = '';
    if (work.context.percent !== null && work.context.usedTokens !== null && work.context.contextWindow !== null) {
      const figures = t('work.contextFigures', {
        used: chibiTokenCount(work.context.usedTokens), total: chibiTokenCount(work.context.contextWindow), percent: work.context.percent,
      });
      const breakdown = work.context.systemTokens !== null
        ? '<p class="member-context-breakdown">' + esc(t('work.contextBreakdown', {
          system: chibiTokenCount(work.context.systemTokens), tools: chibiTokenCount(work.context.toolsTokens), messages: chibiTokenCount(work.context.messageTokens),
        })) + '</p>'
        : '';
      contextMarkup = '<div class="member-context-figures"><span>' + esc(t('work.contextUsed', { percent: work.context.percent })) + '</span><span>' + esc(figures) + '</span></div>'
        + '<div class="member-context-bar" role="progressbar" aria-label="' + esc(t('work.contextAria')) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + esc(work.context.percent) + '"><i style="width:' + esc(work.context.percent) + '%"></i></div>'
        + breakdown;
    } else {
      contextMarkup = '<p class="member-empty">' + esc(t('work.contextUnavailable')) + '</p>';
    }
    const usageLine = work.usage.totalTokens !== null
      ? '<p class="member-usage-line">' + esc(t('work.sessionUsage', { total: chibiTokenCount(work.usage.totalTokens) })) + '</p>'
      : '';
    const shownActivity = work.activity.slice(-10).reverse();
    let feedMarkup;
    if (!shownActivity.length) feedMarkup = '<p class="member-empty">' + esc(t('work.feedEmpty')) + '</p>';
    else {
      feedMarkup = '<ol class="member-feed-list">' + shownActivity.map(item => {
        const clock = memberClock(item.time);
        let label = '', text = '', stateText = '';
        if (item.kind === 'request') { label = t('work.kind.request'); text = item.text; }
        else if (item.kind === 'draft') { label = t('work.kind.draft'); text = item.text; stateText = t('work.status.writing'); }
        else if (item.kind === 'reply') { label = t('work.kind.reply'); text = item.text; stateText = item.status === 'interrupted' ? t('work.status.interrupted') : ''; }
        else if (item.kind === 'tool') {
          label = item.name || t('work.toolUnknown');
          text = item.detail || t('work.toolNoDetail');
          stateText = t('work.status.' + (item.status === 'done' || item.status === 'failed' || item.status === 'running' ? item.status : 'running'));
        } else if (item.kind === 'failure') {
          label = t('work.kind.failure');
          text = t('work.failure.' + (['interrupted', 'quota', 'limit'].includes(item.reason) ? item.reason : 'error'));
        }
        const badge = stateText ? '<span class="member-feed-status">' + esc(stateText) + '</span>' : '';
        const time = clock ? '<time>' + esc(clock) + '</time>' : '';
        return '<li class="member-feed-item" data-kind="' + esc(item.kind) + '" data-status="' + esc(item.status || '') + '"><span class="member-feed-mark" aria-hidden="true"></span><div class="member-feed-body">'
          + '<div class="member-feed-meta"><strong>' + esc(label) + '</strong>' + badge + time + '</div><p>' + esc(text) + '</p></div></li>';
      }).join('') + '</ol>';
    }
    return '<section class="member-now" data-phase="' + esc(phase) + '" data-active="' + (livePhase ? 'true' : 'false') + '">'
      + '<div class="member-now-head"><p class="member-kicker">' + esc(t('work.nowKicker')) + '</p><span class="member-live-dot"><i></i>' + esc(livePhase ? t('work.live') : t('work.snapshot')) + '</span></div>'
      + '<strong class="member-now-title">' + esc(title) + '</strong><p class="member-now-detail">' + esc(detail) + '</p>'
      + (facts.length ? '<div class="member-now-facts">' + facts.map(fact => '<span>' + esc(fact) + '</span>').join('') + '</div>' : '') + '</section>'
      + '<section class="member-context"><div class="member-section-head"><h4>' + esc(t('work.contextTitle')) + '</h4><span>' + esc(t('work.contextHint')) + '</span></div>' + contextMarkup + usageLine + '</section>'
      + '<section class="member-worklog"><div class="member-section-head"><h4>' + esc(t('work.feedTitle')) + '</h4><span>' + esc(t('work.feedCount', { n: shownActivity.length })) + '</span></div>' + feedMarkup + '</section>';
  }
  function renderMemberDetail(id) {
    const actor = actors[id], cfg = configs[id];
    if (!actor || !cfg) return;
    const state = actor.state;
    const label = memberStatusLabel(actor);
    const allTasks = memberTasks.filter(task => task && task.ownerId === id)
      .slice().sort((a, b) => memberTaskRank(a.status) - memberTaskRank(b.status) || Number(b.revision || 0) - Number(a.revision || 0));
    const shownTasks = allTasks.slice(0, 6);
    const tasksDone = allTasks.filter(task => task.status === 'completed').length;
    const taskPercent = allTasks.length ? Math.round(tasksDone / allTasks.length * 100) : 0;
    const taskMarkup = shownTasks.length
      ? '<div class="member-task-bar" role="progressbar" aria-label="' + esc(t('members.taskProgressAria')) + '" aria-valuemin="0" aria-valuemax="' + esc(allTasks.length) + '" aria-valuenow="' + esc(tasksDone) + '"><i style="width:' + esc(taskPercent) + '%"></i></div>'
        + '<ul class="member-task-list">' + shownTasks.map(task => '<li class="member-task" data-status="' + esc(task.status) + '"><i></i><div><strong>' + esc(chibiSnippet(task.subject || t('task.title'), 88)) + '</strong><small>' + esc(memberTaskStatusLabel(task.status)) + ' · ' + esc(t('members.taskRevision', { n: Number(task.revision) || 0 })) + '</small></div></li>').join('') + '</ul>'
      : '<p class="member-empty">' + esc(t('members.noTasks')) + '</p>';
    const more = allTasks.length > shownTasks.length ? '<p class="member-more">' + esc(t('members.moreTasks', { n: allTasks.length - shownTasks.length })) + '</p>' : '';
    const taskSummary = allTasks.length ? t('members.taskProgress', { done: tasksDone, total: allTasks.length }) : t('members.taskCount', { n: 0 });
    const waitingNotice = id === 'lead' && waitingKind ? '<div class="member-notice"><span class="member-notice-dot"></span><span>' + esc(t(waitingEventKey(waitingKind))) + '</span></div>' : '';
    const inspection = readMemberInspection(id, state);
    let liveMarkup = '';
    if (inspection.state === 'demo') {
      liveMarkup = '<section class="member-live-state"><strong>' + esc(t('work.demoTitle')) + '</strong><p>' + esc(t('work.demoDetail')) + '</p></section>';
    } else if (inspection.state === 'loading' || (inspection.state === 'ready' && (!inspection.work || !inspection.work.ready))) {
      liveMarkup = '<section class="member-live-state" data-state="loading" aria-busy="true"><strong>' + esc(t('work.loadingTitle')) + '</strong><p>' + esc(t('work.loadingDetail')) + '</p></section>';
    } else if (inspection.state === 'error' || inspection.state === 'unavailable') {
      liveMarkup = '<section class="member-live-state" data-state="error"><strong>' + esc(t('work.unavailableTitle')) + '</strong><p>' + esc(t('work.unavailableDetail')) + '</p></section>';
    } else {
      liveMarkup = renderMemberWork(inspection.work);
    }
    memberDetailEl.style.setProperty('--accent', cfg.accent);
    memberDetailEl.dataset.memberId = id;
    memberDetailEl.dataset.inspection = inspection.state;
    memberDetailEl.innerHTML = '<div class="member-hero">'
      + '<div class="member-portrait"><img src="' + actor.meta.images[0] + '" alt="' + esc(t('members.portraitAlt', { name: cfg.name })) + '" draggable="false"></div>'
      + '<div class="member-heading"><p class="member-kicker">' + esc(t(cfg.seatKey === 'head' ? 'members.leadKicker' : 'members.helperKicker')) + '</p><h3>' + esc(cfg.name) + '</h3><p class="member-role">' + esc(cfg.roleText) + '</p>'
      + '<div class="member-badges"><span class="member-state" data-state="' + esc(state) + '"><i></i>' + esc(label) + '</span></div></div></div>'
      + waitingNotice + liveMarkup
      + '<section class="member-tasks"><div class="member-section-head"><h4>' + esc(t('members.tasks')) + '</h4><span>' + esc(taskSummary) + '</span></div>' + taskMarkup + more + '</section>'
      + '<dl class="member-facts">'
      + '<div><dt>' + esc(t('members.model')) + '</dt><dd class="member-mono">' + esc(cfg.model || t('members.modelUnknown')) + '</dd></div>'
      + '<div><dt>' + esc(t('members.state')) + '</dt><dd>' + esc(label) + '</dd></div>'
      + '<div><dt>' + esc(t('members.role')) + '</dt><dd>' + esc(cfg.roleText) + '</dd></div>'
      + '<div><dt>' + esc(t('members.avatar')) + '</dt><dd>' + esc(t(actor.meta.labelKey)) + '</dd></div>'
      + '</dl>';
  }
  function syncMemberInspection() {
    const open = !!memberDialog.open || memberDialog.hasAttribute('open');
    for (const id of Object.keys(actors)) {
      const inspecting = open && id === selectedMember;
      actors[id].el.classList.toggle('inspecting', inspecting);
      actors[id].el.setAttribute('aria-expanded', inspecting ? 'true' : 'false');
    }
  }
  function renderMemberDialog(id) {
    if (!actors[id]) return false;
    selectedMember = id;
    uiState.memberId = id;
    ensureMemberInspector(id);
    renderMemberRoster(id);
    renderMemberDetail(id);
    return true;
  }
  function openMemberDialog(id) {
    const requested = id && actors[id] ? id : null;
    const remembered = uiState.memberId && actors[uiState.memberId] ? uiState.memberId : null;
    const target = requested || remembered || selectedMember || Object.keys(actors)[0];
    if (!target || !renderMemberDialog(target)) return;
    uiState.panelOpen = true;
    if (!memberDialog.open) {
      try { if (typeof memberDialog.showModal === 'function') memberDialog.showModal(); else memberDialog.setAttribute('open', ''); } catch (_) { memberDialog.setAttribute('open', ''); }
    }
    syncMemberInspection();
  }
  const seatDialog = $('seatDialog'), seatList = $('seatList'), btnSeats = $('btnSeats');
  function openSeats() {
    const activeRows = fullRoster.map(({ id, name, status }, index) => {
      const { roleText, accent } = profiles.get(id);
      const pinned = pins.has(id), visible = !!configs[id];
      const asleep = resting.has(id);
      const tag = !index ? 'lead' : asleep ? 'rest' : pinned ? 'fixed' : visible ? 'auto' : 'bench';
      const action = pinned ? 'unpin' : visible ? 'pin' : 'bring';
      const disabled = !pinned && pins.size >= 6;
      return `<div class="seat-row" data-seat-id="${esc(id)}" data-seat-tag="${tag}" style="--seat-color:${esc(accent)}">
        <div><strong>${esc(name)}</strong><small>${esc(roleText)}</small></div>
        <div><span>${esc(t('seats.' + tag))}</span><small data-status="${status}">${esc(t('status.' + status))}</small></div>
        ${index ? `<div class="seat-actions">
          ${asleep ? '' : `<button type="button" data-seat-pin="${esc(id)}" aria-pressed="${pinned}" ${disabled ? `disabled title="${esc(t('seats.full'))}"` : ''}>${esc(t('seats.' + action))}</button>`}
          <button type="button" data-seat-rest="${esc(id)}" aria-pressed="${asleep}" ${status === 'working' ? `disabled title="${esc(t('seats.busy'))}"` : ''}>${esc(t(asleep ? 'seats.recall' : 'seats.sleep'))}</button>
          ${isLive ? `<button type="button" data-seat-archive="${esc(id)}" ${status === 'working' ? `disabled title="${esc(t('seats.busyArchive'))}"` : ''}>${esc(t('seats.archive'))}</button>` : ''}
        </div>` : ''}
      </div>`;
    }).join('');
    const archivedRows = archivedRoster.length
      ? `<div class="seat-divider" role="separator">${esc(t('seats.archiveGroup', { n: archivedRoster.length }))}</div>` + archivedRoster.map(({ id, name, status }) => {
        const { roleText, accent } = profiles.get(id);
        return `<div class="seat-row" data-seat-id="${esc(id)}" data-seat-tag="archived" style="--seat-color:${esc(accent)}">
          <div><strong>${esc(name)}</strong><small>${esc(roleText)}</small></div>
          <div><span>${esc(t('seats.archived'))}</span><small data-status="archived">${esc(t('seats.archivedNote'))}</small></div>
          <div class="seat-actions"><button type="button" data-seat-recall="${esc(id)}">${esc(t('seats.revive'))}</button></div>
        </div>`;
      }).join('')
      : '';
    seatList.innerHTML = activeRows + archivedRows;
    uiState.seatsOpen = true;
    if (!seatDialog.open) seatDialog.showModal();
    const buttons = Array.from(seatList.querySelectorAll('[data-seat-pin],[data-seat-rest],[data-seat-archive],[data-seat-recall]'))
      .filter(b => !b.disabled && (b.dataset.seatPin || b.dataset.seatRest || b.dataset.seatArchive || b.dataset.seatRecall) === uiState.seatFocus);
    const focus = buttons.find(b => b.dataset[uiState.seatAction] === uiState.seatFocus)
      || buttons.find(b => b.closest('.seat-row')?.dataset.seatId === uiState.seatFocus) || buttons[0];
    focus?.focus({ preventScroll: true });
    seatList.scrollTop = uiState.seatScroll || 0;
  }
  function changeSeat(ev) {
    if (ev.target === seatDialog) { seatDialog.close(); return; }
    const button = ev.target.closest('[data-seat-pin],[data-seat-rest],[data-seat-archive],[data-seat-recall]');
    if (!button || button.disabled) return;
    const id = button.dataset.seatRest || button.dataset.seatPin || button.dataset.seatArchive || button.dataset.seatRecall;
    if (!id || !profiles.has(id) || id === knownRoster[0].id) return;
    let action = '';
    if (button.dataset.seatArchive) {
      if (profiles.get(id).status === 'working' || archived.has(id)) return;
      pins.delete(id); resting.delete(id);
      archived.set(id, { at: Date.now() });
      action = 'seatArchive';
    } else if (button.dataset.seatRecall) {
      if (!archived.has(id)) return;
      archived.delete(id);
      uiState.seatQuietSince.set(id, { status: profiles.get(id).status, since: Date.now() });
      uiState.seatLedgerCache.delete(id);
      action = 'seatRecall';
    } else if (button.dataset.seatRest) {
      if (profiles.get(id).status === 'working') return;
      pins.delete(id);
      if (resting.has(id)) resting.delete(id); else resting.add(id);
      action = 'seatRest';
    } else if (resting.has(id) || archived.has(id)) return;
    else if (pins.has(id)) pins.delete(id);
    else if (pins.size < 6) pins.add(id);
    else return;
    if (!action) action = 'seatPin';
    uiState.seatAction = action;
    uiState.seatFocus = id;
    uiState.seatScroll = seatList.scrollTop;
    host.dispatchEvent(new CustomEvent('chibi-seat-change'));
  }
  function closeSeats() {
    uiState.seatsOpen = false;
    uiState.seatFocus = null; uiState.seatScroll = 0;
    btnSeats.focus({ preventScroll: true });
  }
  // Quiet members are archived by the plan on the next boot. Wake the view at
  // the earliest expiry; the rebuild event is the same one pin/rest use.
  function scheduleArchiveExpiry() {
    if (archiveTimer) { clearTimeout(archiveTimer); archiveTimer = null; }
    if (!isLive || !Number.isFinite(archivePlan.dueAt)) return;
    const delay = Math.max(25, archivePlan.dueAt - Date.now() + 40);
    archiveTimer = setTimeout(() => {
      archiveTimer = null;
      host.dispatchEvent(new CustomEvent('chibi-seat-change'));
    }, delay);
  }
  btnSeats.addEventListener('click', openSeats);
  seatDialog.addEventListener('click', changeSeat);
  seatDialog.addEventListener('close', closeSeats);
  const onMembersClick = () => openMemberDialog(uiState.memberId || selectedMember);
  const onMemberRosterClick = ev => {
    const button = ev.target && ev.target.closest ? ev.target.closest('.member-row') : null;
    if (button && renderMemberDialog(button.dataset.memberId)) syncMemberInspection();
  };
  const onMemberRosterKeydown = ev => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    const rows = Array.from(memberRosterEl.querySelectorAll('.member-row'));
    const index = rows.indexOf(ev.target);
    if (index < 0) return;
    ev.preventDefault();
    const nextIndex = (index + (ev.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    const nextId = rows[nextIndex].dataset.memberId;
    if (renderMemberDialog(nextId)) {
      syncMemberInspection();
      // Rendering replaces the roster buttons, so restore focus on the new row.
      const focused = memberRosterEl.querySelectorAll('.member-row')[nextIndex];
      if (focused) focused.focus();
    }
  };
  const onMemberDialogClose = () => { uiState.panelOpen = false; closeMemberInspector(); syncMemberInspection(); };
  const onMemberDialogClick = ev => { if (ev.target === memberDialog) memberDialog.close(); };
  for (const id of Object.keys(actors)) {
    const el = actors[id].el;
    const onClick = () => openMemberDialog(id);
    const onKeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openMemberDialog(id); } };
    el.addEventListener('click', onClick);
    el.addEventListener('keydown', onKeydown);
    memberActorListeners.push({ el, onClick, onKeydown });
  }
  btnMembers.addEventListener('click', onMembersClick);
  memberRosterEl.addEventListener('click', onMemberRosterClick);
  memberRosterEl.addEventListener('keydown', onMemberRosterKeydown);
  memberDialog.addEventListener('close', onMemberDialogClose);
  memberDialog.addEventListener('click', onMemberDialogClick);
  btnFullscreen.addEventListener('click', onFullscreenClick);
  btnBackdrop.addEventListener('click', onBackdropClick);
  ledgerDock.addEventListener('click', onLedgerFilter);
  ledgerList.addEventListener('click', onLedgerListClick);
  ledgerInspector.addEventListener('click', onLedgerInspectorClick);
  ledgerDock.addEventListener('keydown', onLedgerKeydown);
  const onLedgerSearch = () => { ledgerState.query = ledgerSearch.value.slice(0, 120); renderLedger(); };
  const onLedgerMemberChange = () => { ledgerState.member = ledgerMember.value; ledgerState.selectedId = null; ledgerState.tab = 'overview'; renderLedger(); };
  ledgerSearch.addEventListener('input', onLedgerSearch);
  ledgerMember.addEventListener('change', onLedgerMemberChange);

  let token = 0, busy = false;
  const timeline = new Set();
  function later(fn, ms) {
    const my = token;
    const id = setTimeout(() => { timeline.delete(id); if (my !== token) return; fn(); }, ms);
    timeline.add(id); return id;
  }
  function clearTimeline() { for (const id of timeline) clearTimeout(id); timeline.clear(); token++; }
  function setEvent(text, isBusy) { eventText.textContent = text; eventBox.classList.toggle('busy', !!isBusy); }
  function setBusy(value) { busy = value; btnRun.disabled = value; btnGreet.disabled = value; }

  function restoreResting(id, label, state) {
    if (isLive && id === 'lead' && waitingKind) {
      actors[id].startIdle(t(waitingStatusKey(waitingKind)), 'waiting');
      return;
    }
    actors[id].startIdle(label, state);
  }
  function resetAll(message) {
    clearTimeline(); setBusy(false); fx.innerHTML = '';
    for (const id of Object.keys(actors)) { actors[id].hideBubble(); restoreResting(id); }
    setEvent(message || t('event.reset'));
  }
  function messageHold(text) { return chibiMessageHold(text); }

  function paperPlane(fromId, toId, done, fromPoint, duration) {
    const a = configs[fromId], b = configs[toId];
    if (!b) return;
    if (prefersReducedMotion()) { later(() => { if (done) done(); }, 0); return; }
    const sx = fromPoint ? fromPoint.x : a.x + 48, sy = fromPoint ? fromPoint.y : a.baseline - a.height * 0.55;
    const ex = b.x - 24, ey = b.baseline - b.height * 0.53;
    const el = doc.createElement('div'); el.className = 'paper-plane';
    el.innerHTML = '<svg viewBox="0 0 34 26" width="34" height="26" aria-hidden="true"><path d="M2 11.2 L32 1.5 L20.2 24.2 L14.4 15.2 Z" fill="#f4faff"/><path d="M14.4 15.2 L32 1.5 L12.4 11.4 Z" fill="#a5d8ff"/><path d="M2 11.2 L12.4 11.4 L14.4 15.2 Z" fill="#d9efff"/></svg>';
    fx.appendChild(el);
    const frames = []; const N = 34; const lift = 112;
    for (let i = 0; i <= N; i++) {
      const p = i / N, x = sx + (ex - sx) * p, y = sy + (ey - sy) * p - Math.sin(Math.PI * p) * lift;
      const p2 = Math.min(1, p + 0.01), x2 = sx + (ex - sx) * p2, y2 = sy + (ey - sy) * p2 - Math.sin(Math.PI * p2) * lift;
      const rot = Math.atan2(y2 - y, x2 - x) * 180 / Math.PI * 0.55;
      frames.push({ transform: 'translate(' + (x - 17) + 'px,' + (y - 13) + 'px) rotate(' + rot + 'deg) scale(' + (1 - Math.sin(Math.PI * p) * 0.08) + ')', offset: p });
    }
    const ms = duration || 1050;
    if (typeof el.animate !== 'function') { el.remove(); later(() => { if (done) done(); }, 0); return; }
    const anim = el.animate(frames, { duration: ms, easing: 'linear' });
    anim.onfinish = () => el.remove();
    // Story state follows JS timers; WAAPI progress can lag in background tabs.
    later(() => { if (done) done(); }, ms);
  }

  function taskCard(fromId, toId, done, titleText, labelText) {
    const a = configs[fromId], b = configs[toId];
    if (!a || !b) return;
    if (prefersReducedMotion()) { later(() => { if (done) done(); }, 0); return; }
    const sx = a.x + (fromId === 'lead' ? 42 : 58), sy = a.baseline - a.height * (fromId === 'lead' ? 0.36 : 0.52);
    const ex = b.x - 8, ey = b.baseline - b.height * 0.5;
    const el = doc.createElement('div'); el.className = 'task-fly';
    const shownTitle = String(titleText || t('task.title')).slice(0, 22);
    el.innerHTML = '<span class="pin"></span><div><small>' + esc(labelText || t('task.label')) + '</small><b>' + esc(shownTitle) + '</b></div>';
    fx.appendChild(el);
    const frames = []; const N = 38; const lift = 128;
    for (let i = 0; i <= N; i++) {
      const p = i / N, x = sx + (ex - sx) * p, y = sy + (ey - sy) * p - Math.sin(Math.PI * p) * lift;
      const rot = (1 - p) * 10 - 6 * Math.sin(Math.PI * p), scale = 0.8 + 0.2 * Math.min(1, p * 5);
      frames.push({ transform: 'translate(' + (x - 72) + 'px,' + (y - 27) + 'px) rotate(' + rot + 'deg) scale(' + scale + ')', offset: p, opacity: p > 0.92 ? (1 - p) / 0.08 : 1 });
    }
    if (typeof el.animate !== 'function') { el.remove(); later(() => { if (done) done(); }, 0); return; }
    const anim = el.animate(frames, { duration: 1100, easing: 'cubic-bezier(.3,.05,.25,1)' });
    anim.onfinish = () => el.remove();
    later(() => { if (done) done(); }, 1100);
  }

  function confetti(x, y, count) {
    if (prefersReducedMotion()) return;
    const palette = ['#38bdf8', '#fbbf24', '#c084fc', '#f472b6', '#34d399', '#ffffff'];
    const total = count || 26;
    for (let i = 0; i < total; i++) {
      const el = doc.createElement('i'); el.className = 'confetti';
      const w = 5 + Math.random() * 5, h = 7 + Math.random() * 7;
      el.style.cssText = 'left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;background:' + palette[i % palette.length];
      if (i % 3 === 0) el.style.borderRadius = '50%';
      fx.appendChild(el);
      const ang = (-150 + Math.random() * 120) * Math.PI / 180, v = 110 + Math.random() * 170;
      const dx = Math.cos(ang) * v * (0.5 + Math.random()), dy = -Math.abs(Math.sin(ang)) * v - 60 + Math.random() * 160;
      const dur = 780 + Math.random() * 760;
      el.animate([
        { transform: 'translate(-50%,-50%) rotate(0deg) scale(.4)', opacity: 1 },
        { transform: 'translate(calc(-50% + ' + (dx * 0.55) + 'px),calc(-50% + ' + (dy * 0.45) + 'px)) rotate(' + (180 + Math.random() * 180) + 'deg) scale(1)', opacity: 1, offset: 0.48 },
        { transform: 'translate(calc(-50% + ' + dx + 'px),calc(-50% + ' + (dy + 220) + 'px)) rotate(' + (360 + Math.random() * 360) + 'deg) scale(.78)', opacity: 0 }
      ], { duration: dur, delay: Math.random() * 110, easing: 'cubic-bezier(.16,.6,.4,1)', fill: 'forwards' }).onfinish = () => el.remove();
    }
  }

  function celebrateAt(id, count) {
    const c = configs[id];
    if (c) confetti(c.x, c.baseline - c.height * 0.84, count);
  }

  // Real state transitions computed by diffChibiLive(): completion, task cards,
  // delivered send_message notes, visible chat replies, terminal failures and
  // pending approvals all come from public snapshots. Generic cue bubbles are
  // product copy, never presented as the model's own words.
  function processLiveEvents() {
    // Production passes a shared queue owned by the React view: cues not yet
    // started survive a stage rebuild and keep their absolute due times. The
    // direct array stays supported for scripted harnesses and old invocations.
    const sharedQueue = env.cueQueue && Array.isArray(env.cueQueue.items) ? env.cueQueue : null;
    const events = sharedQueue
      ? sharedQueue.items.slice().sort((a, b) => (Number(a.notBefore) || 0) - (Number(b.notBefore) || 0))
      : (Array.isArray(env.liveEvents) ? env.liveEvents.slice() : []);
    if (!events.length) return;
    const startedAt = Date.now();
    let delay = 420;
    function consume(ev, dropped) {
      if (!sharedQueue) return true;
      const index = sharedQueue.items.indexOf(ev);
      if (index < 0) return false;
      if (!dropped) {
        const end = (Number(ev.notBefore) || startedAt) + chibiCueSpacing(ev);
        sharedQueue.runningUntil = Math.max(Number(sharedQueue.runningUntil) || 0, end);
      }
      sharedQueue.items.splice(index, 1);
      return true;
    }
    function due(ev, fallback) {
      return sharedQueue ? Math.max(0, (Number(ev.notBefore) || startedAt) - startedAt) : fallback;
    }
    const hasAssistant = events.some(ev => ev.type === 'message-assistant');
    const blocked = id => isLive && id === 'lead' && !!waitingKind;
    for (const ev of events) {
      if (ev.type === 'waiting') {
        waitingKind = ev.kind;
        later(() => {
          if (!consume(ev) || !actors.lead) return;
          actors.lead.startIdle(t(waitingStatusKey(waitingKind)), 'waiting');
          actors.lead.say(t(waitingBubbleKey(waitingKind)), 3600);
          setEvent(t(waitingEventKey(waitingKind)), true);
        }, due(ev, 160));
      } else if (ev.type === 'resumed') {
        waitingKind = null;
        later(() => {
          if (!consume(ev) || !actors.lead || blocked('lead')) return;
          if (configs.lead.status === 'working') actors.lead.setWorking();
          else if (configs.lead.status === 'done') actors.lead.startIdle(t('status.done'), 'done');
          else actors.lead.startIdle();
          setEvent(t('event.liveResumed'));
        }, due(ev, 160));
      }
    }
    // Cues can outlive a rebuild. Drop ones with no current actor (offstage,
    // resting, left the catalog) or whose completion was superseded by later
    // work. Dropping is not "playing": it must not reserve runningUntil.
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      const noTarget = ((ev.type === 'done' || ev.type === 'joined') && !actors[ev.id])
        || (ev.type === 'task-assigned' && (!actors[ev.to] || !actors[ev.from]))
        || ((ev.type === 'task-completed' || ev.type === 'message-assistant') && !actors[ev.to || 'lead'])
        || (ev.type === 'message-user' && !actors.lead);
      const staleDone = ev.type === 'done' && (profiles.get(ev.id)?.status !== 'done' || !actors[ev.id]);
      if (noTarget || staleDone) {
        if (sharedQueue) consume(ev, true);
        events.splice(i, 1);
      }
    }
    if (!events.length) return;
    for (const ev of events) {
      if (ev.type === 'done') {
        later(() => {
          const a = actors[ev.id];
          if (!a || blocked(ev.id) || profiles.get(ev.id)?.status !== 'done') { consume(ev, true); return; }
          if (!consume(ev)) return;
          setEvent(t('event.liveDone', { name: a.cfg.name }));
          a.celebrate(() => {
            if (blocked(ev.id)) return;
            a.startIdle(t('status.done'), 'done');
            celebrateAt(ev.id, 28);
            if (!(ev.id === 'lead' && hasAssistant)) a.say(t('bubble.liveDone'), 2200);
          });
        }, due(ev, delay));
        delay += 1600;
      } else if (ev.type === 'joined' && actors[ev.id]) {
        later(() => {
          if (!consume(ev)) return;
          const a = actors[ev.id];
          if (!a) return;
          setEvent(t('event.liveJoined', { name: a.cfg.name }));
          a.say(t('bubble.liveJoined'), 2000);
          celebrateAt(ev.id, 12);
        }, due(ev, delay));
        delay += 980;
      } else if (ev.type === 'task-assigned' && actors[ev.to] && actors[ev.from]) {
        later(() => {
          if (!consume(ev)) return;
          if (!actors[ev.to] || !actors[ev.from]) return;
          setEvent(t('event.liveTask', { subject: String(ev.subject || '').slice(0, 36), to: actors[ev.to].cfg.name }));
          taskCard(ev.from, ev.to, null, ev.subject, t('task.liveLabel'));
        }, due(ev, delay));
        delay += 1220;
      } else if (ev.type === 'task-completed' && actors[ev.to]) {
        later(() => {
          if (!consume(ev)) return;
          if (!actors[ev.to]) return;
          setEvent(t('event.liveTaskDone', { name: actors[ev.to].cfg.name, subject: String(ev.subject || '').slice(0, 36) }));
          celebrateAt(ev.to, 16);
        }, due(ev, delay));
        delay += 620;
      } else if (ev.type === 'message-user' && actors.lead) {
        const hold = messageHold(ev.text);
        later(() => {
          if (!consume(ev) || !actors.lead) return;
          setEvent(t('event.liveUserMessage', { text: chibiSnippet(ev.text, 48) }), true);
          // v23.5: a message sent from the studio composer already owns its
          // single flight (from the send button to the chosen actor). Never
          // launch the legacy fixed origin-to-lead plane for that same input.
          if (actors.lead) actors.lead.say(ev.text, hold);
        }, due(ev, delay));
        delay += Math.min(1100 + hold, 4200);
      } else if (ev.type === 'message-assistant' && actors[ev.to || 'lead']) {
        const hold = messageHold(ev.text);
        later(() => {
          if (!consume(ev)) return;
          const a = actors[ev.to || 'lead'];
          if (!a) return;
          setEvent(t('event.liveAssistant', { name: a.cfg.name }));
          a.say(ev.text, hold);
        }, due(ev, delay));
        delay += Math.min(900 + hold, 3800);
      } else if (ev.type === 'message-sent') {
        const hold = messageHold(ev.text);
        later(() => {
          if (!consume(ev)) return;
          const from = actors[ev.from || 'lead'];
          const to = ev.to ? actors[ev.to] : null;
          if (from && to && to.id !== from.id) {
            setEvent(t('event.liveMessageSent', { from: from.cfg.name, to: to.cfg.name, text: chibiSnippet(ev.text, 40) }), true);
            paperPlane(from.id, to.id, () => { if (actors[to.id]) actors[to.id].say(ev.text, hold); }, null, 920);
          } else {
            setEvent(t('event.liveMessageSentOther', { from: from ? from.cfg.name : (ev.from || 'lead'), agent: String(ev.agent || '?').slice(0, 48), text: chibiSnippet(ev.text, 40) }), true);
          }
        }, due(ev, delay));
        delay += Math.min(1150 + hold, 4400);
      } else if (ev.type === 'message-failed') {
        later(() => {
          if (!consume(ev)) return;
          const sender = actors[ev.from || 'lead'];
          const toName = ev.to && actors[ev.to] ? actors[ev.to].cfg.name : String(ev.agent || '?').slice(0, 40);
          setEvent(t('event.liveMessageFailed', { to: toName }), true);
          if (sender) sender.say(t('bubble.liveMessageFailed'), 2600);
        }, due(ev, delay));
        delay += 1300;
      } else if (ev.type === 'failed') {
        const a = actors[ev.id === 'lead' || !actors[ev.id] ? 'lead' : ev.id];
        if (!a) continue;
        const kind = ev.kind || 'error';
        const statusKey = kind === 'interrupted' ? 'status.interrupted' : kind === 'limit' ? 'status.limit' : kind === 'quota' ? 'status.quota' : 'status.error';
        const eventKey = kind === 'interrupted' ? 'event.liveInterrupted' : kind === 'limit' ? 'event.liveLimit' : kind === 'quota' ? 'event.liveQuota' : 'event.liveError';
        const bubbleKey = kind === 'interrupted' ? 'bubble.liveInterrupted' : kind === 'limit' ? 'bubble.liveLimit' : kind === 'quota' ? 'bubble.liveQuota' : 'bubble.liveError';
        later(() => {
          if (!consume(ev)) return;
          setEvent(t(eventKey, { name: a.cfg.name }), true);
          if (!blocked(a.id)) a.startIdle(t(statusKey), 'error');
          a.say(t(bubbleKey), 3000);
          later(() => { if (a.state === 'error' && !blocked(a.id)) a.startIdle(); }, 3800);
        }, due(ev, delay));
        delay += 1700;
      }
    }
  }

  function runCollaboration() {
    if (env.live === true || busy) return;
    resetAll(''); const my = token; setBusy(true); setEvent(t('event.planning'), true);
    actors.deepseek.setWorking(t('status.planning')); actors.deepseek.say(t('bubble.plan'), 1900);
    later(() => { actors.deepseek.startIdle(); actors.deepseek.say(t('bubble.assignGpt'), 1950); setEvent(t('event.gptAssigned'), true); }, 1150);
    later(() => { taskCard('deepseek', 'gpt', () => { if (my !== token) return; actors.gpt.say(t('bubble.gptAck'), 1850); actors.gpt.setWorking(t('status.writing')); setEvent(t('event.gptWorking'), true); }); }, 2250);
    later(() => { actors.gpt.celebrate(() => { if (my !== token) return; celebrateAt('gpt', 30); actors.gpt.say(t('bubble.gptDone'), 2200); setEvent(t('event.gptDone'), true); }); }, 5700);
    later(() => { actors.deepseek.setWorking(t('status.dispatching')); actors.deepseek.say(t('bubble.assignGlm'), 2000); setEvent(t('event.reviewAssigned'), true); }, 7350);
    later(() => { actors.deepseek.startIdle(); paperPlane('deepseek', 'glm', () => { if (my !== token) return; actors.glm.say(t('bubble.glmAck'), 1850); actors.glm.setWorking(t('status.reviewing')); setEvent(t('event.glmWorking'), true); }); }, 8650);
    later(() => { actors.glm.celebrate(() => { if (my !== token) return; celebrateAt('glm', 30); actors.glm.say(t('bubble.glmDone'), 2200); setEvent(t('event.reviewDone'), true); }); }, 11850);
    later(() => { actors.deepseek.say(t('bubble.leadDone'), 2400); actors.deepseek.celebrate(() => { if (my !== token) return; celebrateAt('deepseek', 38); setEvent(t('event.allDone')); busy = false; setBusy(false); }); }, 13500);
  }

  function greetAll() {
    if (env.live === true || busy) return;
    clearTimeline(); const my = token; setBusy(true); setEvent(t('event.greeting'), true);
    let finished = 0; const ids = Object.keys(actors); const total = ids.length;
    for (const id of ids) {
      const a = actors[id]; a.hideBubble();
      a.greet(() => {
        if (my !== token) return;
        celebrateAt(id, 20);
        a.say(['deepseek', 'gpt', 'glm'].indexOf(id) >= 0 ? t('bubble.hello.' + id) : t('bubble.hello.guest', { name: configs[id].name }), 1800);
        finished++;
        if (finished === total) { setEvent(t('event.greeted')); busy = false; setBusy(false); }
      });
    }
  }

  // ---- Avatar casting: model-name rules -> bundled sprite pack ----------------
  function avatarLabel(id) { return t(AVATARS[id].labelKey); }
  function setSettingsStatus(text) { settingsStatus.textContent = text || ''; }
  function optionMarkup(selected) {
    return AVATAR_IDS.map(id => '<option value="' + id + '"' + (id === selected ? ' selected' : '') + '>' + esc(avatarLabel(id)) + '</option>').join('');
  }
  function renderAvatarOptions(select, selected) { select.innerHTML = optionMarkup(selected); }
  function renderGallery() {
    avatarGallery.innerHTML = '';
    for (const id of AVATAR_IDS) {
      const meta = AVATARS[id];
      const card = doc.createElement('div'); card.className = 'avatar-card'; card.style.setProperty('--accent', meta.accent);
      const img = doc.createElement('img'); img.src = meta.images[0]; img.alt = ''; img.draggable = false;
      const text = doc.createElement('div'); text.className = 'avatar-card-text';
      const name = doc.createElement('strong'); name.textContent = avatarLabel(id);
      const sub = doc.createElement('span'); sub.textContent = t('settings.frameTag');
      text.append(name, sub); card.append(img, text); avatarGallery.appendChild(card);
    }
  }
  let applyTimer = null;
  function applyAvatarMapping(message) {
    clearTimeline(); setBusy(false); fx.innerHTML = '';
    for (const id of Object.keys(actors)) {
      const actor = actors[id];
      actor.hideBubble();
      actor.setAvatar(resolveAvatar(configs[id].name), false);
      restoreResting(id);
    }
    if (message) setEvent(message);
    if (memberDialog.open && selectedMember) renderMemberDialog(selectedMember);
    // Re-seating cleared timers but not shared pending cues. Resume them with
    // their original absolute due times and the newly chosen avatars.
    if (isLive) processLiveEvents();
  }
  function scheduleApply() {
    savePrefs();
    if (applyTimer) clearTimeout(applyTimer);
    applyTimer = setTimeout(() => {
      applyTimer = null;
      applyAvatarMapping(t('event.avatarUpdated'));
      setSettingsStatus(t('settings.saved'));
    }, 180);
  }
  function renderRules() {
    if (!prefs.rules.length) {
      ruleList.innerHTML = '<p class="rule-empty">' + esc(t('settings.noRules')) + '</p>';
    } else {
      ruleList.innerHTML = prefs.rules.map((rule, index) => {
        const indexText = String(index + 1).padStart(2, '0');
        return '<div class="rule-row" data-index="' + index + '">'
          + '<span class="rule-index">' + indexText + '</span>'
          + '<input class="rule-input" type="text" maxlength="48" autocomplete="off" spellcheck="false" data-index="' + index + '" value="' + esc(rule.pattern) + '" placeholder="' + esc(t('settings.patternPlaceholder')) + '" aria-label="' + esc(t('settings.patternAria', { n: index + 1 })) + '">'
          + '<span class="rule-arrow" aria-hidden="true">→</span>'
          + '<select class="rule-select" data-index="' + index + '" aria-label="' + esc(t('settings.avatarAria', { n: index + 1 })) + '">' + optionMarkup(rule.avatar) + '</select>'
          + '<button class="rule-del" type="button" data-index="' + index + '" aria-label="' + esc(t('settings.removeRule', { n: index + 1 })) + '" title="' + esc(t('settings.removeRule', { n: index + 1 })) + '">×</button>'
          + '</div>';
      }).join('');
    }
    for (const input of Array.from(ruleList.querySelectorAll('.rule-input'))) {
      input.addEventListener('input', () => {
        const index = Number(input.dataset.index);
        if (!prefs.rules[index]) return;
        prefs.rules[index].pattern = input.value.slice(0, 48);
        scheduleApply();
      });
    }
    for (const select of Array.from(ruleList.querySelectorAll('.rule-select'))) {
      select.addEventListener('change', () => {
        const index = Number(select.dataset.index);
        if (!prefs.rules[index] || !AVATARS[select.value]) return;
        prefs.rules[index].avatar = select.value;
        savePrefs();
        applyAvatarMapping(t('event.avatarUpdated'));
        setSettingsStatus(t('settings.saved'));
      });
    }
    for (const button of Array.from(ruleList.querySelectorAll('.rule-del'))) {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.index);
        if (!prefs.rules[index]) return;
        prefs.rules.splice(index, 1);
        savePrefs();
        renderRules();
        applyAvatarMapping(t('event.avatarUpdated'));
        setSettingsStatus(t('settings.saved'));
      });
    }
  }
  function renderSettings() {
    renderGallery();
    renderRules();
    renderAvatarOptions(fallbackAvatar, prefs.fallback);
    const currentNew = AVATARS[newRuleAvatar.value] ? newRuleAvatar.value : 'deepseek';
    renderAvatarOptions(newRuleAvatar, currentNew);
  }
  const onSettings = () => {
    renderSettings(); setSettingsStatus('');
    if (typeof avatarDialog.showModal === 'function') { if (!avatarDialog.open) avatarDialog.showModal(); }
    else avatarDialog.setAttribute('open', '');
  };
  const onDefaults = () => {
    prefs = defaultPrefs(); savePrefs(); renderSettings();
    applyAvatarMapping(t('event.avatarReset'));
    setSettingsStatus(t('settings.saved'));
  };
  const onFallback = () => {
    const next = fallbackAvatar.value;
    if (!AVATARS[next]) return;
    prefs.fallback = next; savePrefs();
    applyAvatarMapping(t('event.avatarUpdated'));
    setSettingsStatus(t('settings.saved'));
  };
  const onAddRule = ev => {
    ev.preventDefault();
    const pattern = newRulePattern.value.trim().slice(0, 48);
    if (!pattern) { setSettingsStatus(t('settings.needPattern')); newRulePattern.focus(); return; }
    if (!AVATARS[newRuleAvatar.value]) return;
    if (prefs.rules.length >= 32) { setSettingsStatus(t('settings.limitReached')); return; }
    prefs.rules.push({ pattern: pattern, avatar: newRuleAvatar.value });
    savePrefs(); newRulePattern.value = ''; renderRules();
    applyAvatarMapping(t('event.avatarUpdated'));
    setSettingsStatus(t('settings.saved'));
    newRulePattern.focus();
  };
  const onDialogClick = ev => {
    if (ev.target !== avatarDialog) return;
    if (typeof avatarDialog.close === 'function') avatarDialog.close();
    else avatarDialog.removeAttribute('open');
  };

  // ---- Model personas: edited here, persisted by the Host's volatile Config.
  // The prompt itself is appended by index.js only for delegated subagents.
  const PERSONA_FIELDS = [
    { field: 'personaDeepseek', avatar: 'deepseek', name: 'DeepSeek' },
    { field: 'personaGpt', avatar: 'gpt', name: 'GPT' },
    { field: 'personaGlm', avatar: 'glm', name: 'GLM' },
    { field: 'personaClaude', avatar: 'claude', name: 'Claude' },
    { field: 'personaGemini', avatar: 'gemini', name: 'Gemini' },
    { field: 'personaQwen', avatar: 'qwen', name: 'Qwen' },
    { field: 'personaKimi', avatar: 'kimi', name: 'Kimi' },
    { field: 'personaGrok', avatar: 'grok', name: 'Grok' },
  ];
  const personaState = env.personaState && typeof env.personaState === 'object' ? env.personaState : createChibiPersonaState(env.personaDefaults);
  let personaUnsubscribe = null;
  function personaSnapshot() {
    try { return personaForm && typeof personaForm.getSnapshot === 'function' ? personaForm.getSnapshot() : null; }
    catch (_) { return null; }
  }
  function setPersonaStatus(text, tone) { personaStatus.textContent = text || ''; personaStatus.dataset.tone = tone || ''; }
  function rememberPersonaCaret(input) {
    personaState.focusField = input.dataset.personaField;
    if (Number.isInteger(input.selectionStart)) personaState.selectionStart = input.selectionStart;
    if (Number.isInteger(input.selectionEnd)) personaState.selectionEnd = input.selectionEnd;
  }
  function buildPersonaInputs() {
    if (personaList.childElementCount) return;
    personaList.innerHTML = PERSONA_FIELDS.map(({ field, avatar, name }) =>
      `<div class="persona-field" data-persona-shell="${field}" style="--persona-accent:${esc(AVATARS[avatar].accent)}"><label class="persona-label" for="persona-${field}"><i></i>${esc(name)}</label><textarea id="persona-${field}" data-persona-field="${field}" rows="3" maxlength="4000" spellcheck="false" placeholder="${esc(t('personas.placeholder', { name }))}" aria-label="${esc(t('personas.fieldAria', { name }))}"></textarea><div class="persona-conflict" data-persona-conflict="${field}" role="group" aria-label="${esc(t('personas.conflictField'))}" hidden><span>${esc(t('personas.conflictField'))}</span><div><button type="button" data-persona-adopt="${field}">${esc(t('personas.useExternal'))}</button><button type="button" data-persona-keep="${field}">${esc(t('personas.keepMine'))}</button></div></div></div>`
    ).join('');
    for (const input of Array.from(personaList.querySelectorAll('textarea[data-persona-field]'))) {
      const field = input.dataset.personaField;
      input.addEventListener('focus', () => rememberPersonaCaret(input));
      input.addEventListener('select', () => rememberPersonaCaret(input));
      input.addEventListener('keyup', () => rememberPersonaCaret(input));
      input.addEventListener('input', () => {
        personaState.drafts[field] = input.value.slice(0, 4000);
        rememberPersonaCaret(input);
        if (input.value === (typeof personaState.base[field] === 'string' ? personaState.base[field] : '')) personaState.conflicts.delete(field);
        if (!personaState.saving) { personaState.statusKey = ''; personaState.statusTone = ''; }
        renderPersonaEditor();
      });
    }
    personaList.addEventListener('click', ev => {
      const adopt = ev.target.closest('[data-persona-adopt]'), keep = ev.target.closest('[data-persona-keep]');
      if (!adopt && !keep) return;
      const field = (adopt || keep).dataset.personaAdopt || (adopt || keep).dataset.personaKeep;
      chibiPersonaResolve(personaState, field, adopt ? 'external' : 'draft');
      personaState.statusKey = ''; personaState.statusTone = '';
      renderPersonaEditor();
      const input = personaList.querySelector('textarea[data-persona-field="' + field + '"]');
      if (input) { input.focus({ preventScroll: true }); try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {} }
    });
  }
  const personaViewRender = () => renderPersonaEditor();
  function renderPersonaEditor() {
    buildPersonaInputs();
    for (const input of Array.from(personaList.querySelectorAll('textarea[data-persona-field]'))) {
      const field = input.dataset.personaField;
      const next = typeof personaState.drafts[field] === 'string' ? personaState.drafts[field] : '';
      if (input.value !== next) input.value = next;
    }
    for (const field of CHIBI_PERSONA_FIELDS) {
      const shell = personaList.querySelector('[data-persona-shell="' + field + '"]');
      const conflict = personaList.querySelector('[data-persona-conflict="' + field + '"]');
      const flagged = personaState.conflicts.has(field);
      if (shell) shell.classList.toggle('has-conflict', flagged);
      if (conflict) conflict.hidden = !flagged;
    }
    const snap = personaSnapshot();
    const writable = snap ? snap.writable !== false : personaState.writable !== false;
    const dirty = chibiPersonaChanges(personaState);
    btnSavePersonas.disabled = !personaForm || !writable || personaState.saving || personaState.conflicts.size > 0 || dirty.length === 0;
    if (!personaForm) setPersonaStatus(t('personas.unavailable'), 'error');
    else if (!personaState.loaded) setPersonaStatus(t('personas.loading'), 'idle');
    else if (!writable) setPersonaStatus(t('personas.readonly'), 'error');
    else if (personaState.saving) setPersonaStatus(t('personas.saving'), 'idle');
    else if (personaState.conflicts.size > 0) setPersonaStatus(t('personas.conflictHint'), 'error');
    else if (personaState.statusKey) setPersonaStatus(t(personaState.statusKey), personaState.statusTone);
    else if (dirty.length > 0) setPersonaStatus(t('personas.unsaved'), 'idle');
    else setPersonaStatus('', '');
  }
  function fillPersonaInputs(force) {
    buildPersonaInputs();
    personaState.render = personaViewRender;
    if (!personaForm) { renderPersonaEditor(); return false; }
    const snap = personaSnapshot();
    const values = snap && snap.value && typeof snap.value === 'object' ? snap.value : null;
    if (!values) { personaState.loaded = false; renderPersonaEditor(); return false; }
    chibiPersonaSync(personaState, values, !!force);
    personaState.loaded = true; personaState.writable = snap.writable !== false;
    renderPersonaEditor();
    return true;
  }
  function restorePersonaFocus() {
    const field = personaState.focusField;
    const target = field ? personaList.querySelector('textarea[data-persona-field="' + field + '"]') : personaList.querySelector('textarea[data-persona-field]');
    if (!target) return;
    target.focus({ preventScroll: true });
    if (field) { try { target.setSelectionRange(personaState.selectionStart, personaState.selectionEnd); } catch (_) {} }
  }
  const onPersonas = () => {
    personaState.open = true;
    fillPersonaInputs(false);
    if (typeof personaDialog.showModal === 'function') { if (!personaDialog.open) personaDialog.showModal(); }
    else personaDialog.setAttribute('open', '');
    restorePersonaFocus();
  };
  const onPersonaDialogClose = () => { personaState.open = false; };
  const onPersonaDialogClick = ev => {
    if (ev.target !== personaDialog) return;
    if (typeof personaDialog.close === 'function') personaDialog.close();
    else personaDialog.removeAttribute('open');
  };
  const onSavePersonas = async () => {
    if (!personaForm || personaState.saving) return;
    const fields = chibiPersonaChanges(personaState).filter(field => !personaState.conflicts.has(field));
    if (!fields.length || personaState.conflicts.size > 0) { renderPersonaEditor(); return; }
    const submitted = {}, previousBase = {};
    const ops = fields.map(field => {
      submitted[field] = personaState.drafts[field];
      previousBase[field] = typeof personaState.base[field] === 'string' ? personaState.base[field] : '';
      return { op: 'set', path: [field], value: submitted[field] };
    });
    personaState.saving = true; personaState.submitted = submitted; personaState.saveBase = previousBase;
    personaState.statusKey = 'personas.saving'; personaState.statusTone = 'idle';
    personaState.render?.();
    const savedFields = []; let failed = false;
    try {
      if (typeof personaForm.mutate === 'function') {
        const ok = await personaForm.mutate(ops);
        if (ok) savedFields.push(...fields); else failed = true;
      } else if (typeof personaForm.set === 'function') {
        for (const op of ops) {
          const ok = await personaForm.set(op.path[0], op.value);
          if (ok) savedFields.push(op.path[0]); else { failed = true; break; }
        }
      } else failed = true;
    } catch (_) { failed = true; }
    // Even if this view was rebuilt while saving, finalize the shared draft state.
    // A later boot reads it and re-renders; only the submitted snapshot is cleared.
    chibiPersonaApplySaved(personaState, savedFields);
    const remaining = chibiPersonaChanges(personaState);
    if (!failed && savedFields.length === fields.length) {
      const stillDirty = remaining.length > 0 || personaState.conflicts.size > 0;
      personaState.statusKey = stillDirty ? 'personas.savedPartial' : 'personas.saved';
      personaState.statusTone = stillDirty ? 'idle' : 'ok';
    } else if (savedFields.length > 0) { personaState.statusKey = 'personas.savePartialFailed'; personaState.statusTone = 'error'; }
    else { personaState.statusKey = 'personas.saveFailed'; personaState.statusTone = 'error'; }
    personaState.render?.();
  };
  btnPersonas.hidden = !personaForm;
  if (personaForm) {
    fillPersonaInputs(false);
    if (typeof personaForm.subscribe === 'function') {
      try { personaUnsubscribe = personaForm.subscribe(() => {
        const snap = personaSnapshot();
        if (snap && snap.value && typeof snap.value === 'object') { chibiPersonaSync(personaState, snap.value, false); personaState.loaded = true; personaState.writable = snap.writable !== false; }
        if (personaDialog.open || personaState.open) personaState.render?.();
      }); } catch (_) { personaUnsubscribe = null; }
    }
    // Live rebuilds restore the open editor, its drafts and the caret's field.
    if (personaState.open) {
      if (typeof personaDialog.showModal === 'function') { if (!personaDialog.open) personaDialog.showModal(); }
      else personaDialog.setAttribute('open', '');
      restorePersonaFocus();
    }
  }

  const onRun = () => runCollaboration();
  const onGreet = () => greetAll();
  const onReset = () => resetAll();
  btnRun.addEventListener('click', onRun); btnGreet.addEventListener('click', onGreet); btnReset.addEventListener('click', onReset);
  btnSettings.addEventListener('click', onSettings); btnDefaults.addEventListener('click', onDefaults);
  fallbackAvatar.addEventListener('change', onFallback); ruleAddForm.addEventListener('submit', onAddRule);
  avatarDialog.addEventListener('click', onDialogClick);
  btnPersonas.addEventListener('click', onPersonas); btnSavePersonas.addEventListener('click', onSavePersonas);
  personaDialog.addEventListener('click', onPersonaDialogClick);
  personaDialog.addEventListener('close', onPersonaDialogClose);
  // ---- Paper-plane direct messages: only the Host callback can deliver ----
  // The visible box is local UI; the plugin wrapper's chibiPrompt uses the
  // public retained SessionBinding.prompt(...) for both the root and
  // continuable local children. No roster member is added or written directly.
  let talkBusy = false, talkStatusTimer = null, talkFlight = null, talkDisposed = false;
  const talkMembers = Object.keys(actors).map(id => {
    const cfg = configs[id];
    const model = String(cfg.model || '').split('/').pop().slice(0, 24);
    const showModel = !!model && model.toLowerCase() !== String(cfg.name || '').trim().toLowerCase();
    return { id: id, name: cfg.name, sessionId: cfg.sessionId, accent: cfg.accent || '#62d6ff', label: cfg.name + (showModel ? ' · ' + model : '') };
  }).filter(member => !!member.sessionId);
  talkForm.hidden = typeof env.promptMember !== 'function' || !talkMembers.length;
  talkForm.classList.toggle('is-host-blocked', !!waitingKind);
  function setTalkStatus(text, tone, timeout) {
    if (talkStatusTimer) { clearTimeout(talkStatusTimer); talkStatusTimer = null; }
    talkStatus.textContent = text || '';
    talkStatus.dataset.tone = tone || '';
    talkStatus.classList.toggle('show', !!text);
    if (text && timeout > 0) talkStatusTimer = setTimeout(() => {
      talkStatusTimer = null;
      if (!talkDisposed) { talkStatus.textContent = ''; talkStatus.classList.remove('show'); }
    }, timeout);
  }
  function resizeTalkInput() {
    if (!talkInput || talkForm.hidden) return;
    talkInput.style.height = 'auto';
    const next = Math.min(96, Math.max(26, talkInput.scrollHeight || 26));
    talkInput.style.height = next + 'px';
    layoutTalk();
  }
  function syncTalkTarget() {
    const cfg = configs[talkTarget.value];
    if (!cfg) return;
    talkForm.style.setProperty('--talk-to', cfg.accent || '#62d6ff');
    const label = t('talk.send', { name: cfg.name });
    talkSend.setAttribute('aria-label', label); talkSend.title = label;
    talkTo.title = t('talk.targetAria') + ' · ' + cfg.name;
  }
  function launchPaperPlane(id, cfg) {
    const actor = actors[id];
    if (!actor || !talkForm || talkDisposed) return;
    try {
      if (talkFlight) { try { talkFlight.cancel(); } catch (_) {} talkFlight = null; }
      if (prefersReducedMotion() || typeof talkPlane.animate !== 'function') return;
      const ar = app.getBoundingClientRect(), sr = talkSend.getBoundingClientRect(), tr = actor.el.getBoundingClientRect();
      if (!tr.width) return;
      const sx = sr.left + sr.width / 2 - ar.left, sy = sr.top + sr.height / 2 - ar.top;
      const tx = tr.left + tr.width / 2 - ar.left, ty = tr.top + tr.height * .44 - ar.top;
      const dx = tx - sx, dy = ty - sy, dist = Math.hypot(dx, dy), angle = Math.atan2(dy, dx) * 180 / Math.PI;
      const cx = sx + dx * .47, cy = Math.min(sy, ty) - Math.max(34, Math.abs(dy) * .32 + 24);
      talkPlane.style.setProperty('--plane-accent', cfg.accent || '#8de7ff');
      talkPlane.style.transform = 'none';
      talkPlane.hidden = false;
      const frames = [];
      for (let i = 0; i <= 12; i++) {
        const p = i / 12, q = 1 - p;
        const x = q * q * sx + 2 * q * p * cx + p * p * tx;
        const y = q * q * sy + 2 * q * p * cy + p * p * ty;
        const scale = .44 + Math.min(1, p * 5) * .56;
        frames.push({ offset: p, opacity: p === 0 ? .15 : p >= .96 ? 0 : 1, transform: 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) translate(-50%,-50%) rotate(' + (angle + 14 * (1 - p)).toFixed(1) + 'deg) scale(' + scale.toFixed(2) + ')' });
      }
      const flight = talkPlane.animate(frames, { duration: Math.max(580, Math.min(980, 560 + dist * .42)), easing: 'linear', fill: 'forwards' });
      talkFlight = flight;
      flight.onfinish = () => {
        if (talkFlight !== flight) return;
        talkPlane.hidden = true; talkFlight = null;
        try { flight.cancel(); } catch (_) {}
      };
      talkSend.classList.remove('just-sent'); void talkSend.offsetWidth; talkSend.classList.add('just-sent');
    } catch (_) { talkPlane.hidden = true; }
  }
  const talk = env.talkState, service = env.conversation;
  const picker = $('flyTalkPicker'), add = $('flyTalkAdd'), strip = $('flyTalkFiles');
  const listeners = new AbortController();
  let draft, unsubscribe, pickerTarget;
  const blocked = () => talkDisposed || talkBusy || talkForm.classList.contains('is-host-blocked');
  function attachmentBlock() {
    const uploads = service.fileUploads.getSnapshot();
    if (draft.items.some(item => uploads[item.id]?.status === 'error')) return t('talk.uploadError');
    const ordinary = env.talkMode(talk.target) === 'ordinary';
    if (draft.items.some(item => (ordinary || item.kind === 'file' || uploads[item.id]) && uploads[item.id]?.status !== 'ready')) return t('talk.upload');
    return '';
  }
  function renderFiles() {
    if (talkDisposed || !draft) return;
    const uploads = service.fileUploads.getSnapshot();
    const reason = attachmentBlock();
    talkSend.disabled = talkBusy || !!reason;
    talkSend.title = reason || talkSend.getAttribute('aria-label');
    add.disabled = picker.disabled = talkBusy;
    // Reuse nodes during progress updates to keep focus and scroll position.
    for (const chip of Array.from(strip.children)) if (!draft.items.some(item => item.id === chip.dataset.id)) chip.remove();
    for (const [i, item] of draft.items.entries()) {
      const file = item.file, upload = uploads[item.id], failed = upload?.status === 'error';
      const name = file.name || file.type || t('talk.attach');
      let chip = strip.children[i];
      if (!chip) {
        chip = doc.createElement('div'); chip.dataset.id = item.id;
        if (item.kind === 'image') {
          const img = doc.createElement('img'); img.alt = ''; img.src = item.previewUrl; chip.appendChild(img);
        } else chip.textContent = '▤';
        const label = doc.createElement('span'); label.textContent = name;
        label.appendChild(doc.createElement('small')); chip.appendChild(label);
        for (const action of ['retry', 'remove']) {
          const button = doc.createElement('button'); button.type = 'button'; button.dataset.action = action;
          button.title = t('talk.' + action); button.setAttribute('aria-label', button.title + ' ' + name);
          button.textContent = action === 'retry' ? '↻' : '×'; chip.appendChild(button);
        }
        strip.appendChild(chip);
      }
      let detail = file.size < 1024 ? file.size + ' B' : Math.ceil(file.size / 1024) + ' KB';
      if (failed) detail = t('talk.uploadError') + ': ' + chibiSnippet(upload.message || upload.reason || '', 100);
      else if (upload?.status === 'uploading') {
        const total = upload.total || file.size;
        detail = t('talk.upload') + (total ? ' ' + Math.min(100, Math.round(upload.loaded * 100 / total)) + '%' : '');
      }
      chip.classList.toggle('failed', failed); chip.title = name + ' · ' + detail;
      chip.querySelector('small').textContent = detail;
      chip.querySelector('[data-action="retry"]').hidden = !failed || upload.reason !== undefined;
      for (const button of chip.querySelectorAll('button')) button.disabled = talkBusy;
    }
  }
  function addFiles(files) {
    if (!files.length || blocked()) return;
    const mode = env.talkMode(talk.target);
    if (mode === 'blocked') return setTalkStatus(t('talk.oneShot'), 'error', 5500);
    // Match ConversationController. Unsupported MIME types become file drafts,
    // which the Session client explicitly refuses for continuations.
    if (mode === 'child' && files.some(file => !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type))) {
      return setTalkStatus(t('talk.imagesOnly'), 'error', 6500);
    }
    setTalkStatus('', '', 0);
    try {
      for (const file of files) draft.items.push(...service.createDrafts(talk.target, [file], mode === 'ordinary'));
    } catch (error) { setTalkStatus(chibiSnippet(String(error), 120), 'error', 6500); }
    renderFiles(); strip.scrollLeft = strip.scrollWidth;
  }
  function bindFiles() {
    const listen = (el, type, fn) => el.addEventListener(type, fn, { signal: listeners.signal });
    listen(add, 'click', () => {
      if (blocked()) return;
      if (env.talkMode(talk.target) === 'blocked') return setTalkStatus(t('talk.oneShot'), 'error', 5500);
      pickerTarget = talk.target; picker.click();
    });
    listen(picker, 'change', () => {
      const files = Array.from(picker.files); picker.value = '';
      if (pickerTarget === talk.target) addFiles(files);
    });
    listen(strip, 'click', ev => {
      const button = ev.target.closest('button');
      if (!button || blocked()) return;
      const id = button.parentElement.dataset.id;
      if (button.dataset.action === 'remove') {
        draft.items = draft.items.filter(item => item.id !== id); service.releaseDraftAttachment(id);
      } else {
        const upload = service.fileUploads.getSnapshot()[id];
        if (upload?.status !== 'error' || upload.reason !== undefined || env.talkMode(talk.target) !== 'ordinary') return;
        service.retryFileUpload(talk.target, id);
      }
      renderFiles();
    });
    function transfer(ev) {
      talkForm.classList.remove('is-dropping');
      const data = ev.clipboardData || ev.dataTransfer;
      if (!data) return;
      const files = data.files?.length ? Array.from(data.files) : Array.from(data.items || []).filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
      if (!files.length) return;
      ev.preventDefault(); ev.stopPropagation(); addFiles(files);
    }
    listen(talkForm, 'paste', transfer); listen(talkForm, 'drop', transfer);
    listen(talkForm, 'dragover', ev => {
      if (!Array.from(ev.dataTransfer.types).includes('Files')) return;
      ev.preventDefault(); ev.stopPropagation(); ev.dataTransfer.dropEffect = blocked() ? 'none' : 'copy';
      talkForm.classList.toggle('is-dropping', !blocked());
    });
    listen(talkForm, 'dragleave', ev => { if (!talkForm.contains(ev.relatedTarget)) talkForm.classList.remove('is-dropping'); });
    unsubscribe = service.fileUploads.subscribe(renderFiles);
  }
  async function onTalkSubmit(ev) {
    if (ev) ev.preventDefault();
    if (blocked() || typeof env.promptMember !== 'function') return;
    const id = talkTarget.value, cfg = configs[id], text = talkInput.value.trim();
    if (!cfg || !cfg.sessionId) { setTalkStatus(t('talk.noTarget'), 'error', 5500); return; }
    const reason = attachmentBlock();
    if (reason) return setTalkStatus(reason, 'error', 2500);
    if (!text && !draft.items.length) { talkForm.classList.remove('is-empty-pulse'); void talkForm.offsetWidth; talkForm.classList.add('is-empty-pulse'); talkInput.focus(); return; }
    const sending = draft;
    const attempt = {};
    sending.attempt = attempt;
    sending.busy = true; sending.text = talkInput.value;
    syncBusy();
    let result;
    // `sending` is the stable flight identity across live stage rebuilds. The
    // bridge coalesces duplicate calls for it and DSH dedupes by one requestId.
    try { result = await env.promptMember(cfg.sessionId, text, sending.items.map(item => item.id), talk.abort.signal, sending); }
    catch (err) { result = { ok: false, error: { message: err && err.message ? err.message : String(err || '') } }; }
    if (talk.abort.signal.aborted || sending.attempt !== attempt) return;
    sending.attempt = null;
    sending.busy = false;
    if (result?.ok) {
      sending.text = '';
      for (const item of sending.items.splice(0)) service.releaseDraftAttachment(item.id);
    }
    sending.finish?.(result);
  }
  function syncBusy() {
    talkBusy = draft.busy;
    talkForm.classList.toggle('is-sending', talkBusy); talkForm.setAttribute('aria-busy', String(talkBusy));
    talkInput.readOnly = talkTarget.disabled = talkBusy;
    if (talkBusy) setTalkStatus(t('talk.sending', { name: configs[talkTarget.value].name }), 'sending', 0);
    renderFiles();
  }
  function finishTalk(result) {
    const id = talkTarget.value, cfg = configs[id];
    syncBusy();
    if (result && result.ok === true) {
      talkInput.value = ''; resizeTalkInput();
      launchPaperPlane(id, cfg);
      setTalkStatus(t('talk.accepted', { name: cfg.name }), 'ok', 5000);
    } else {
      const code = result && result.error && result.error.code ? String(result.error.code) : '';
      const raw = result && result.error && result.error.message ? String(result.error.message) : '';
      const reason = code === 'FEIYU_NOT_CONTINUABLE' ? t('talk.oneShot') : (raw ? chibiSnippet(raw, 120) : t('talk.failedUnknown'));
      setTalkStatus(t('talk.failed', { reason: reason }), 'error', 7000);
    }
    if (!blocked()) talkInput.focus({ preventScroll: true });
  }
  const onTalkInput = () => {
    draft.text = talkInput.value;
    resizeTalkInput();
    if (talkStatus.dataset.tone === 'error') setTalkStatus('', '', 0);
  };
  const onTalkKeydown = ev => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      if (typeof talkForm.requestSubmit === 'function') talkForm.requestSubmit(); else onTalkSubmit();
    }
  };
  const onTalkTargetChange = () => {
    if (draft) draft.finish = null;
    talk.target = configs[talkTarget.value].sessionId;
    if (!talk.drafts.has(talk.target)) talk.drafts.set(talk.target, { text: '', items: [], busy: false });
    draft = talk.drafts.get(talk.target);
    draft.finish = finishTalk; talkInput.value = draft.text;
    syncTalkTarget(); setTalkStatus('', '', 0); syncBusy(); resizeTalkInput();
    if (env.talkMode(talk.target) === 'blocked') setTalkStatus(t('talk.oneShot'), 'error', 5500);
  };
  if (!talkForm.hidden) {
    for (const member of talkMembers) {
      const option = doc.createElement('option'); option.value = member.id; option.textContent = member.label; talkTarget.appendChild(option);
    }
    talkTarget.value = (talkMembers.find(member => member.sessionId === talk.target) || talkMembers[0]).id;
    onTalkTargetChange(); bindFiles();
    talkForm.addEventListener('submit', onTalkSubmit);
    talkInput.addEventListener('input', onTalkInput);
    talkInput.addEventListener('keydown', onTalkKeydown);
    talkTarget.addEventListener('change', onTalkTargetChange);
    // Mirror the native desktop composer's focus-on-enter behaviour without
    // stealing focus from an approval surface that owns the composer seat.
    if (env.live && !waitingKind) { try { talkInput.focus({ preventScroll: true }); } catch (_) { try { talkInput.focus(); } catch (_) {} } }
  }

  scheduleArchiveExpiry();
  initLedgerControls();
  for (const member of fullRoster) startMemberReader(member.id);
  renderLedger();
  syncFullscreenUi();
  // A live rebuild keeps the details panel open on the same member instead of closing it.
  if (uiState.seatsOpen) openSeats();
  else if (uiState.panelOpen) openMemberDialog(uiState.memberId || selectedMember);
  processLiveEvents();

  return function dispose() {
    token++;
    talkDisposed = true;
    listeners.abort(); unsubscribe?.();
    if (draft) draft.finish = null;
    if (archiveTimer) { clearTimeout(archiveTimer); archiveTimer = null; }
    if (talkStatusTimer) { clearTimeout(talkStatusTimer); talkStatusTimer = null; }
    if (talkFlight) { try { talkFlight.cancel(); } catch (_) {} talkFlight = null; }
    if (!talkForm.hidden) {
      talkForm.removeEventListener('submit', onTalkSubmit);
      talkInput.removeEventListener('input', onTalkInput);
      talkInput.removeEventListener('keydown', onTalkKeydown);
      talkTarget.removeEventListener('change', onTalkTargetChange);
    }
    closeAllMemberReaders();
    clearTimeline();
    if (applyTimer) { clearTimeout(applyTimer); applyTimer = null; }
    window.removeEventListener('resize', fitStage);
    if (resizeObserver) resizeObserver.disconnect();
    btnRun.removeEventListener('click', onRun); btnGreet.removeEventListener('click', onGreet); btnReset.removeEventListener('click', onReset);
    btnSettings.removeEventListener('click', onSettings); btnDefaults.removeEventListener('click', onDefaults);
    fallbackAvatar.removeEventListener('change', onFallback); ruleAddForm.removeEventListener('submit', onAddRule);
    avatarDialog.removeEventListener('click', onDialogClick);
    btnPersonas.removeEventListener('click', onPersonas); btnSavePersonas.removeEventListener('click', onSavePersonas);
    personaDialog.removeEventListener('click', onPersonaDialogClick);
    // Remove the close listener first: a rebuild must not mark the editor closed.
    personaDialog.removeEventListener('close', onPersonaDialogClose);
    if (personaUnsubscribe) { try { personaUnsubscribe(); } catch (_) {} personaUnsubscribe = null; }
    if (personaState.render === personaViewRender) personaState.render = null;
    try { if (personaDialog.open && typeof personaDialog.close === 'function') personaDialog.close(); } catch (_) {}
    btnMembers.removeEventListener('click', onMembersClick);
    memberRosterEl.removeEventListener('click', onMemberRosterClick);
    memberRosterEl.removeEventListener('keydown', onMemberRosterKeydown);
    btnSeats.removeEventListener('click', openSeats);
    seatDialog.removeEventListener('click', changeSeat);
    seatDialog.removeEventListener('close', closeSeats);
    if (seatDialog.open) {
      uiState.seatScroll = seatList.scrollTop;
      seatDialog.close();
    }
    memberDialog.removeEventListener('close', onMemberDialogClose);
    memberDialog.removeEventListener('click', onMemberDialogClick);
    btnFullscreen.removeEventListener('click', onFullscreenClick);
    btnBackdrop.removeEventListener('click', onBackdropClick);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    crewObserver?.disconnect();
    ledgerDock.removeEventListener('click', onLedgerFilter);
    ledgerList.removeEventListener('click', onLedgerListClick);
    ledgerInspector.removeEventListener('click', onLedgerInspectorClick);
    ledgerDock.removeEventListener('keydown', onLedgerKeydown);
    ledgerSearch.removeEventListener('input', onLedgerSearch);
    ledgerMember.removeEventListener('change', onLedgerMemberChange);
    if (document.fullscreenElement === app && typeof document.exitFullscreen === 'function') { try { const done = document.exitFullscreen(); if (done && done.catch) done.catch(() => {}); } catch (_) {} }
    else if (app.classList.contains('is-theater')) app.classList.remove('is-theater', 'is-fullscreen');
    for (const item of memberActorListeners) { item.el.removeEventListener('click', item.onClick); item.el.removeEventListener('keydown', item.onKeydown); }
    try { if (avatarDialog.open && typeof avatarDialog.close === 'function') avatarDialog.close(); } catch (_) {}
    // Remove the close listener first so a rebuild does not mark the panel closed.
    try { if (memberDialog.open && typeof memberDialog.close === 'function') memberDialog.close(); else memberDialog.removeAttribute('open'); } catch (_) {}
    for (const id of Object.keys(actors)) actors[id].stop();
    for (const el of Array.from(fx.querySelectorAll('*'))) { try { el.getAnimations().forEach(a => a.cancel()); } catch (_) {} }
    shadow.innerHTML = '';
  };
}

/** Collapse displayed text to one bounded, plain-text snippet. */
function chibiSnippet(value, max) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const chars = Array.from(text);
  const limit = max || 84;
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : text;
}

/** Extract only human-visible text blocks. Reasoning and tool blocks never reach a bubble. */
function chibiBlocksText(blocks) {
  if (typeof blocks === 'string') return blocks;
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const block of blocks) {
    // User content blocks use `type`; projected assistant blocks use `kind`.
    if (block && (block.type === 'text' || block.kind === 'text') && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join(' ');
}

function parseChibiSendMessage(raw) {
  if (typeof raw !== 'string' || raw.length > 262144) return null;
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value.agent !== 'string' || typeof value.message !== 'string') return null;
    const agent = value.agent.trim().slice(0, 80);
    if (!agent) return null;
    return { agent: agent, message: value.message };
  } catch (_) {
    return null;
  }
}

function chibiFailureKind(code) {
  const upper = String(code || '').toUpperCase();
  if (upper === 'INTERRUPTED' || upper === 'ACCOUNT_SIGNED_OUT') return 'interrupted';
  if (upper.includes('QUOTA')) return 'quota';
  return 'error';
}

/** Finite, non-negative projection number, or null when absent/invalid. */
function chibiNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Render a token count compactly without inventing precision. */
function chibiTokenCount(value) {
  const n = chibiNonNegative(value);
  if (n === null) return '';
  if (n >= 1000000) return (n / 1000000).toFixed(n >= 10000000 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (n >= 1000) return (n / 1000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'K';
  return String(Math.round(n));
}

/**
 * Choose a short, useful target from known public tool arguments. This is a
 * deliberately small allowlist: arbitrary argument values, shell commands and
 * tool result bodies never enter the work panel.
 */
function chibiToolDetail(name, argsRaw) {
  if (typeof argsRaw !== 'string' || !argsRaw || argsRaw.length > 131072) return '';
  let args;
  try { args = JSON.parse(argsRaw); } catch (_) { return ''; }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
  const text = key => {
    const value = args[key];
    return typeof value === 'string' && value.trim() ? chibiSnippet(value, 64) : '';
  };
  const base = key => {
    const value = args[key];
    if (typeof value !== 'string' || !value.trim()) return '';
    const leaf = value.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
    return leaf ? chibiSnippet(leaf, 64) : '';
  };
  if (name === 'send_message') {
    const agent = text('agent');
    return agent ? '@' + agent : '';
  }
  for (const key of ['description', 'subject', 'title', 'output_name', 'query', 'pattern']) {
    const value = text(key);
    if (value) return value;
  }
  for (const key of ['file_path', 'path', 'target_file', 'filename']) {
    const value = base(key);
    if (value) return value;
  }
  for (const key of ['input_file_paths', 'input_file_path', 'paths', 'files']) {
    const value = args[key];
    if (typeof value === 'string') {
      const leaf = base(key);
      if (leaf) return leaf;
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item !== 'string' || !item.trim()) continue;
        const leaf = item.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
        if (leaf) return chibiSnippet(leaf, 64);
      }
    }
  }
  if (name === 'send_message') return '';
  const agent = text('agent');
  return agent ? '@' + agent : '';
}

/** Clean a wire tool name for a compact monospace label. */
function chibiToolLabel(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9_.:/-]/g, '').slice(0, 48);
}

/**
 * Pure, read-only work adapter over one member's public Chat snapshot and
 * Session projections. It adds live progress to the stage: visible user and
 * assistant text (including a running draft), tool names with allowlisted
 * target labels and lifecycle, context occupancy and provider token totals.
 * Reasoning, hidden nodes, system prompts, raw tool arguments/outputs and raw
 * provider errors are intentionally excluded.
 */
function normalizeChibiWork(chat, projections, actorState) {
  const restingPhase = actorState === 'waiting' ? 'waiting' : actorState === 'error' ? 'error' : actorState === 'done' ? 'done' : 'resting';
  const work = {
    ready: false, phase: restingPhase,
    turn: null, step: null, draft: '', latestReply: '',
    activeTool: null,
    counts: { toolDone: 0, toolFailed: 0, toolRunning: 0, toolTotal: 0, turns: null, steps: null },
    context: { usedTokens: null, contextWindow: null, percent: null, systemTokens: null, toolsTokens: null, messageTokens: null },
    usage: { totalTokens: null },
    stats: { turns: null, steps: null, llmMs: null, toolMs: null },
    activity: [],
  };
  const source = projections && typeof projections === 'object' ? projections : {};
  const pressure = source.contextPressure && typeof source.contextPressure === 'object' ? source.contextPressure : null;
  if (pressure) {
    const used = chibiNonNegative(pressure.projectedTokens) ?? chibiNonNegative(pressure.pressureTokens);
    const window = chibiNonNegative(pressure.contextWindow);
    work.context.usedTokens = used;
    work.context.contextWindow = window && window > 0 ? window : null;
    if (used !== null && work.context.contextWindow) work.context.percent = Math.min(100, Math.max(0, Math.round(used / work.context.contextWindow * 100)));
  }
  const breakdown = source.contextBreakdown && typeof source.contextBreakdown === 'object' ? source.contextBreakdown : null;
  if (breakdown) {
    const values = ['systemTokens', 'toolsTokens', 'messageTokens'].map(key => chibiNonNegative(breakdown[key]));
    if (values.every(value => value !== null)) {
      work.context.systemTokens = values[0]; work.context.toolsTokens = values[1]; work.context.messageTokens = values[2];
    }
  }
  const usage = source.tokenUsage && typeof source.tokenUsage === 'object' ? source.tokenUsage : null;
  if (usage) {
    const values = ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'].map(key => chibiNonNegative(usage[key]));
    if (values.every(value => value !== null)) work.usage.totalTokens = values.reduce((sum, value) => sum + value, 0);
  }
  const sessionStats = source.sessionStats && typeof source.sessionStats === 'object' ? source.sessionStats : null;
  if (sessionStats) {
    for (const key of ['turns', 'steps', 'llmMs', 'toolMs']) {
      const value = chibiNonNegative(sessionStats[key]);
      if (value !== null) work.stats[key] = value;
    }
  }
  work.counts.turns = work.stats.turns;
  work.counts.steps = work.stats.steps;
  if (!chat || !chat.nodes || typeof chat.nodes.get !== 'function' || !Array.isArray(chat.order)) return work;
  work.ready = true;
  const activity = [];
  const seenTurns = new Set();
  let assistantSteps = 0;
  let firstActive = null;
  const order = chat.order;
  const from = Math.max(0, order.length - 200);
  for (let index = from; index < order.length; index++) {
    const node = chat.nodes.get(order[index]);
    if (!node || node.visibility === 'hidden') continue;
    const data = node.data || {};
    const time = Number(data.time) || 0;
    if (node.kind === 'user' || node.kind === 'steering') {
      const full = chibiBlocksText(data.content);
      const text = chibiSnippet(full, 240);
      if (text) activity.push({ id: 'u:' + String(data.messageId || node.id || order[index]), kind: 'request', text: text, time: time });
    } else if (node.kind === 'assistant-step') {
      const turn = chibiNonNegative(data.turn), step = chibiNonNegative(data.step);
      if (turn !== null) { work.turn = turn; seenTurns.add(turn); }
      if (step !== null) work.step = step;
      const full = chibiBlocksText(data.blocks);
      const text = chibiSnippet(full, 240);
      if (text) {
        const running = data.status === 'running';
        activity.push({ id: 'a:' + String(node.id || order[index]), kind: running ? 'draft' : 'reply', status: String(data.status || 'settled'), text: text, time: time });
        if (running) work.draft = text;
        work.latestReply = text;
      }
      if (data.status === 'running' || data.status === 'settled' || data.status === 'interrupted') assistantSteps++;
      if (data.status === 'interrupted') activity.push({ id: 'a-int:' + String(node.id || order[index]), kind: 'failure', reason: 'interrupted', time: time });
    } else if (node.kind === 'tool-call') {
      const root = data.root;
      if (!root || typeof root !== 'object') continue;
      const settled = root.kind === 'tool-result';
      const failed = settled && root.isError === true;
      const status = settled ? (failed ? 'failed' : 'done') : 'running';
      const name = chibiToolLabel((root.call && root.call.name) || root.name);
      const argsRaw = root.call && typeof root.call.argsRaw === 'string' ? root.call.argsRaw : typeof root.argsRaw === 'string' ? root.argsRaw : '';
      const detail = chibiToolDetail(name, argsRaw);
      const toolTime = Number(root.time) || time;
      const id = 't:' + String(root.callId || order[index]);
      work.counts.toolTotal++;
      if (status === 'done') work.counts.toolDone++;
      else if (status === 'failed') work.counts.toolFailed++;
      else {
        work.counts.toolRunning++;
        const current = { name: name, detail: detail };
        if (!firstActive) firstActive = current;
      }
      activity.push({ id: id, kind: 'tool', status: status, name: name, detail: detail, time: toolTime });
      const turn = chibiNonNegative(root.turn), step = chibiNonNegative(root.step);
      if (turn !== null) { work.turn = turn; seenTurns.add(turn); }
      if (step !== null) work.step = step;
    } else if (node.kind === 'turn-error') {
      const kind = chibiFailureKind(data.code);
      activity.push({ id: 'e:' + String(data.seq || node.id || order[index]), kind: 'failure', reason: kind, time: time });
    } else if (node.kind === 'turn-max-tokens') {
      activity.push({ id: 'e:' + String(data.seq || node.id || order[index]), kind: 'failure', reason: 'limit', time: time });
    }
  }
  // toolDone counts successful returns; failed calls stay separately visible.
  work.counts.toolsSettled = work.counts.toolDone + work.counts.toolFailed;
  if (work.counts.turns === null) work.counts.turns = seenTurns.size;
  if (work.counts.steps === null) work.counts.steps = assistantSteps;
  work.activity = activity.slice(-18);
  if (actorState === 'working') {
    if (work.counts.toolRunning > 0) {
      work.phase = 'tool';
      work.activeTool = work.activeTool || firstActive || { name: '', detail: '' };
      for (let i = work.activity.length - 1; i >= 0; i--) {
        if (work.activity[i].kind === 'tool' && work.activity[i].status === 'running') { work.activeTool = { name: work.activity[i].name, detail: work.activity[i].detail }; break; }
      }
    } else if (work.draft) work.phase = 'writing';
    else work.phase = 'thinking';
  }
  return work;
}

// Group chat is a projection, never an additional subscription. Read arguments
// before pretty-printing: a bounded JSON preview may no longer be valid JSON.
/**
 * Render the small Markdown subset that is useful in crew chat without ever
 * trusting message text: inline code, bold, http(s) links and raster images.
 * Links may only be http(s). Images may be http(s) or base64 PNG/JPEG/GIF/WebP
 * data URLs; SVG/data links are not accepted as anchors. Every label, attribute
 * and plain-text span is HTML-escaped. Remote images render as an inert button
 * with no src/href until the user explicitly loads that URL; inline raster data
 * images remain local and display directly. Remote images send no referrer.
 */
function chibiSafeCrewUrl(raw, image = false) {
  const value = String(raw || '').trim().replace(/^<|>$/g, '');
  if (/^https?:\/\//i.test(value)) return value;
  if (image && /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(value)) return value.replace(/\s+/g, '');
  return '';
}
function chibiCrewRichText(raw, loadLabel, loadedRemote) {
  const loadRemoteLabel = loadLabel || 'Load external image';
  const remoteAllowed = url => !!(loadedRemote && typeof loadedRemote.has === 'function' && loadedRemote.has(url));
  const escHtml = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const tokens = [];
  const stash = html => {
    const id = '\u0000T' + tokens.length + '\u0000';
    tokens.push(html);
    return id;
  };
  let text = String(raw || '');
  text = text.replace(/`([^`\n]+)`/g, (_, code) => stash('<code class="crew-code">' + escHtml(code) + '</code>'));
  text = text.replace(/!\[([^\]]*)\]\((<[^>]+>|[^)\s]+)\)/g, (whole, alt, rawUrl) => {
    const url = chibiSafeCrewUrl(rawUrl, true);
    if (!url) return whole;
    const href = escHtml(url);
    const remote = /^https?:\/\//i.test(url);
    if (remote && !remoteAllowed(url)) {
      const label = escHtml(loadRemoteLabel);
      return stash('<button type="button" class="crew-img-load" data-remote-image="' + href + '" data-remote-alt="' + escHtml(alt) + '" title="' + label + '"><span aria-hidden="true">▧</span><span>' + label + '</span></button>');
    }
    const image = '<img class="crew-img" src="' + href + '" alt="' + escHtml(alt) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">';
    return stash(remote
      ? '<a class="crew-img-link" href="' + href + '" target="_blank" rel="noopener noreferrer">' + image + '</a>'
      : '<span class="crew-img-link">' + image + '</span>');
  });
  text = text.replace(/\[([^\]]+)\]\((<[^>]+>|[^)\s]+)\)/g, (whole, label, rawUrl) => {
    const url = chibiSafeCrewUrl(rawUrl, false);
    return url ? stash('<a class="crew-link" href="' + escHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escHtml(label) + '</a>') : whole;
  });
  text = text.replace(/(^|[\s(])(https?:\/\/[^\s<>"')]+)/g, (_, lead, candidate) => {
    const tail = /[.,;:!?。，；：！？]+$/.exec(candidate);
    const suffix = tail ? tail[0] : '';
    const url = suffix ? candidate.slice(0, -suffix.length) : candidate;
    if (!url) return lead + candidate;
    return lead + stash('<a class="crew-link" href="' + escHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escHtml(url) + '</a>') + suffix;
  });
  text = escHtml(text);
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  return text.replace(/\u0000T(\d+)\u0000/g, (_, index) => tokens[Number(index)] || '');
}

function chibiBody(type, raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const full = raw.replace(/\r\n?/g, '\n').trim();
  const body = chibiBoundText(full, 12000);
  return { type, body, truncated: body !== full };
}
function chibiIncoming(source, raw) {
  const kind = source && source.kind;
  if (!kind || kind === 'user' || kind === 'human') return chibiBody('user', raw);
  const sender = source.senderSessionId;
  if (kind === 'agent-message') {
    const prefix = /^Agent ([^\r\n]+?) sent a message:\s*/i.exec(raw.trim());
    const message = chibiBody('relay', raw.trim().slice(prefix ? prefix[0].length : 0).replace(/\s+Your final answer is delivered automatically[\s\S]*$/, ''));
    return message && { ...message, sender, alias: prefix && prefix[1] };
  }
  if (kind === 'subagent-settled') {
    if (raw.includes('It sent you a message just before finishing, so its closing message is omitted.')) {
      return { type: 'omitted', sender, stopReason: source.stopReason };
    }
    const match = /(?:^|\s)Its closing message:\s*([\s\S]+)$/i.exec(raw);
    const message = match && chibiBody('settlement', match[1].split(/\n+Structured result:/)[0]);
    return message && { ...message, sender, stopReason: source.stopReason };
  }
  return null;
}
function chibiOutgoing(name, argsRaw, output) {
  const started = /^started subagent\s+([^\s]+)\s*$/im.exec(output || '');
  if (!started && !['send_message', 'subagent', 'subagent_fork'].includes(name)) return null;
  let args;
  try { args = JSON.parse(argsRaw); } catch (_) { return null; }
  if (!args || typeof args !== 'object') return null;
  if (name === 'send_message') {
    const message = chibiBody('send', args.message);
    return message && typeof args.agent === 'string' && args.agent.trim() ? { ...message, target: args.agent.trim() } : null;
  }
  const task = chibiBody('task', args.prompt);
  const target = (typeof args.name === 'string' && args.name.trim()) || (started && started[1]);
  return task && { ...task, target };
}

function normalizeChibiGroupChat(records, roster) {
  const bySession = new Map(roster.filter(m => m.sessionId).map(m => [m.sessionId, m.id]));
  const byId = new Map(roster.map(m => [m.id, m]));
  const rows = [], omitted = [];
  for (const rec of records) {
    const msg = rec.chat === undefined ? (rec.kind === 'tool' ? chibiOutgoing(rec.toolName, rec.payload, rec.output)
      : ['user', 'steering', 'assistant'].includes(rec.kind) ? chibiBody(rec.kind === 'assistant' ? 'reply' : 'user', rec.text) : null) : rec.chat;
    if (!msg) continue;
    if (msg.type === 'omitted') { omitted.push(rec); continue; }
    const owner = rec._member;
    const parent = bySession.get(byId.get(owner)?.parentSessionId) || 'lead';
    let from = owner, to = owner;
    if (msg.type === 'user') from = null;
    else if (msg.type === 'reply') to = owner === 'lead' ? null : parent;
    else if (msg.type === 'relay' || msg.type === 'settlement') {
      from = msg.sender ? bySession.get(msg.sender) : resolveChibiRecipient(msg.alias, roster);
    } else to = msg.target === 'parent' ? bySession.get(byId.get(owner)?.parentSessionId) : resolveChibiRecipient(msg.target, roster);
    const abnormal = msg.type === 'settlement' && msg.stopReason && msg.stopReason !== 'completed';
    const status = abnormal ? (['aborted', 'interrupted'].includes(msg.stopReason) ? 'interrupted' : 'failed') : rec.status;
    rows.push({ ...msg, from, to, rec, status, linked: [], result: msg.type === 'settlement' });
  }
  // Match only mutually unique peers; never coalesce two intentional sends.
  const groups = new Map();
  for (const row of rows) {
    if (!row.from || !row.to || row.truncated || !row.rec.time) continue;
    const key = JSON.stringify([row.from, row.to, row.body.replace(/[ \t]+\n/g, '\n').replace(/\n+/g, '\n')]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const removed = new Set();
  // A relay is the child session's echo of an outbound task/send, not a second
  // intentional send. Queued input can wake a busy child minutes later than the
  // parent tool call (observed >70 s), so echoes need a longer matching window.
  const relayEchoMs = 10 * 60 * 1000;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const near = (a, b, windowMs = 30000) => Math.abs((a.rec.completed || a.rec.time) - (b.rec.completed || b.rec.time)) <= windowMs;
    function pair(primary, secondary, windowMs) {
      const left = group.filter(r => r.type === primary && !removed.has(r) && (primary !== 'reply' || r.status === 'done'));
      const right = group.filter(r => r.type === secondary && !removed.has(r) && (secondary !== 'reply' || r.result));
      for (const a of left) {
        const peers = right.filter(b => near(a, b, windowMs));
        if (peers.length !== 1 || left.filter(c => near(c, peers[0], windowMs)).length !== 1) continue;
        const b = peers[0];
        a.linked.push(b.rec, ...b.linked);
        a.result ||= b.result;
        if (b.result && b.status !== 'done' && a.status === 'done') a.status = b.status;
        removed.add(b);
      }
    }
    pair('task', 'relay', relayEchoMs);
    pair('send', 'relay', relayEchoMs);
    pair('reply', 'settlement');
    pair('send', 'settlement');
    pair('relay', 'settlement');
    pair('send', 'reply');
  }
  const visible = rows.filter(row => !removed.has(row));
  for (const notice of omitted) {
    const sender = bySession.get(notice.chat.sender);
    if (!sender || !notice.time) continue;
    const peers = visible.filter(row => row.type === 'send' && row.from === sender && row.to === notice._member
      && row.status === 'done' && row.rec.time && notice.time >= row.rec.time && notice.time - row.rec.time <= 30000);
    if (peers.length === 1 && !peers[0].result) {
      peers[0].result = true;
      const reason = notice.chat.stopReason;
      if (reason && reason !== 'completed') peers[0].status = reason === 'aborted' ? 'interrupted' : 'failed';
      peers[0].linked.push(notice);
    }
  }
  return visible;
}

/** Preserve paragraphs for the detailed record inspector while bounding DOM text. */
function chibiBoundText(value, max) {
  const text = String(value == null ? '' : value).replace(/\r\n?/g, '\n').trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') + '…' : text;
}

/** Join only text/reasoning blocks from a public Chat snapshot; never tool outputs. */
function chibiLongBlocks(blocks, wanted) {
  if (typeof blocks === 'string') return wanted === 'text' ? blocks : '';
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const block of blocks) {
    if (!block || block.visibility === 'hidden' || (block.kind !== wanted && block.type !== wanted) || typeof block.text !== 'string') continue;
    const text = block.text.trim();
    if (text) parts.push(text);
  }
  return parts.join('\n\n');
}

/** Format wire arguments for the expandable raw-payload view; bounded for the DOM. */
function chibiPrettyWire(raw, max) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try { return chibiBoundText(JSON.stringify(JSON.parse(trimmed), null, 2), max); }
  catch (_) { return chibiBoundText(raw, max); }
}

/** Read the provider's public usage shape from a projected assistant step. */
function chibiRecordUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pick = names => {
    for (const name of names) {
      const value = chibiNonNegative(raw[name]);
      if (value !== null) return value;
    }
    return null;
  };
  const input = pick(['inputTokens', 'uncachedInputTokens', 'promptTokens', 'input_tokens']);
  const output = pick(['outputTokens', 'completionTokens', 'output_tokens']);
  const cacheRead = pick(['cacheReadTokens', 'cache_read_input_tokens']);
  const cacheWrite = pick(['cacheWriteTokens', 'cache_creation_input_tokens']);
  const reasoning = pick(['reasoningTokens', 'reasoning_tokens']);
  const total = pick(['totalTokens', 'total_tokens']);
  if (input === null && output === null && total === null) return null;
  return { input: input, output: output, cacheRead: cacheRead, cacheWrite: cacheWrite, reasoning: reasoning, total: total !== null ? total : (input !== null || output !== null ? (input || 0) + (output || 0) : null) };
}

function chibiToolRecordParts(root) {
  const name = chibiToolLabel((root.call && root.call.name) || root.name);
  const rawArgs = root.call && typeof root.call.argsRaw === 'string' ? root.call.argsRaw : typeof root.argsRaw === 'string' ? root.argsRaw : '';
  return {
    name: name,
    detail: chibiToolDetail(name, rawArgs),
    chat: chibiOutgoing(name, rawArgs, chibiLongBlocks(root.content, 'text')),
    payload: chibiPrettyWire(rawArgs, 16000),
    output: chibiBoundText(chibiLongBlocks(root.content, 'text'), 16000),
    errorCode: root.error && typeof root.error.code === 'string' ? root.error.code.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 48) : '',
  };
}

function chibiReadSubCalls(list, depth, counter) {
  if (!Array.isArray(list) || depth > 2 || counter.n >= 24) return [];
  const out = [];
  for (const call of list) {
    if (!call || typeof call !== 'object' || counter.n >= 24) continue;
    const root = call.kind === 'tool-result' ? call : null;
    const name = chibiToolLabel((root && root.call && root.call.name) || call.name);
    const rawArgs = root ? (root.call && typeof root.call.argsRaw === 'string' ? root.call.argsRaw : typeof root.argsRaw === 'string' ? root.argsRaw : '') : typeof call.argsRaw === 'string' ? call.argsRaw : '';
    const code = root && root.error && typeof root.error.code === 'string' ? root.error.code.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 48) : '';
    const failed = !!root && root.isError === true;
    const child = {
      id: 'sub:' + String(call.callId || counter.n),
      name: name, status: root ? (failed ? 'failed' : 'done') : 'running', detail: chibiToolDetail(name, rawArgs),
      payload: chibiPrettyWire(rawArgs, 6000),
      output: root ? chibiBoundText(chibiLongBlocks(root.content, 'text'), 8000) : '',
      errorCode: code,
      durationMs: root && chibiNonNegative(root.callTime) !== null && chibiNonNegative(root.time) !== null ? Math.max(0, root.time - root.callTime) : null,
      children: [],
    };
    counter.n++;
    out.push(child);
    child.children = chibiReadSubCalls(root ? root.subCalls : call.subCalls, depth + 1, counter);
  }
  return out;
}

/**
 * Detailed, read-only team ledger derived only from each member's public Chat
 * target. The compact stage summary above never serializes this richer shape.
 * Each row carries bounded visible prose, recorded reasoning (collapsed in the
 * inspector), allowlisted tool labels, and optional raw payload/result text for
 * the explicit detail view. Nothing here is executed or written back.
 */
function normalizeChibiLedger(chat, projections, actorState) {
  const result = { ready: false, records: [] };
  if (!chat || !chat.nodes || typeof chat.nodes.get !== 'function' || !Array.isArray(chat.order)) return result;
  result.ready = true;
  const order = chat.order;
  const from = Math.max(0, order.length - 320);
  let ordinal = 0;
  for (let index = from; index < order.length; index++) {
    const node = chat.nodes.get(order[index]);
    if (!node || node.visibility === 'hidden') continue;
    const data = node.data || {};
    const time = Number(data.time) || 0;
    const id = String(node.id || order[index]);
    if (node.kind === 'user' || node.kind === 'steering' || node.kind === 'context' || node.kind === 'turn-trigger') {
      const raw = chibiLongBlocks(data.content, 'text');
      const text = chibiBoundText(raw, 8000);
      if (!text) continue;
      // DSH projects every non-human input as its own `context` / `turn-trigger`
      // row, never as `user`. Agent messages, delivery echoes and subagent
      // settlements only exist on those rows; skipping them silently drops most
      // of the conversation while each model's own final text still survives.
      const chat = chibiIncoming(data.source, raw);
      if (!chat) continue;
      const steering = node.kind === 'steering';
      result.records.push({ id: 'ledger:' + (steering ? 'steer:' : node.kind === 'user' ? 'user:' : node.kind + ':') + id, kind: steering ? 'steering' : 'user', chat: chat, status: 'done', time: time, turn: null, step: null, text: text, preview: chibiSnippet(text, 180), ordinal: ordinal++ });
    } else if (node.kind === 'assistant-step') {
      const raw = chibiLongBlocks(data.blocks, 'text');
      const text = chibiBoundText(raw, 12000);
      const reasoning = chibiBoundText(chibiLongBlocks(data.blocks, 'reasoning'), 12000);
      const status = data.status === 'running' ? 'running' : data.status === 'interrupted' ? 'interrupted' : 'done';
      if (!text && !reasoning && status !== 'interrupted') continue;
      let durationMs = null;
      let usage = chibiRecordUsage(data.usage);
      const final = data.finalNode && typeof data.finalNode === 'object' ? data.finalNode : null;
      if (final) {
        if (!usage) usage = chibiRecordUsage(final.usage);
        const timing = final.timing;
        if (timing && chibiNonNegative(timing.stepStartTime) !== null && chibiNonNegative(timing.completedTime) !== null) durationMs = Math.max(0, timing.completedTime - timing.stepStartTime);
      }
      result.records.push({ id: 'ledger:assistant:' + id, kind: 'assistant', chat: chibiBody('reply', raw), completed: final && final.timing && Number(final.timing.completedTime), status: status, time: time, turn: chibiNonNegative(data.turn), step: chibiNonNegative(data.step), text: text, reasoning: reasoning, preview: chibiSnippet(text || reasoning, 190), durationMs: durationMs, usage: usage, ordinal: ordinal++ });
    } else if (node.kind === 'tool-call') {
      const root = data.root;
      if (!root || typeof root !== 'object') continue;
      const settled = root.kind === 'tool-result';
      const parts = chibiToolRecordParts(root);
      const interrupted = parts.errorCode.toLowerCase().includes('interrupt');
      const status = settled ? (root.isError === true ? (interrupted ? 'interrupted' : 'failed') : 'done') : 'running';
      const start = root.callTime !== undefined && root.callTime !== null ? chibiNonNegative(root.callTime) : chibiNonNegative(root.time);
      const durationMs = settled && start !== null && chibiNonNegative(root.time) !== null ? Math.max(0, root.time - start) : null;
      const counter = { n: 0 };
      const children = settled ? chibiReadSubCalls(root.subCalls, 1, counter) : [];
      result.records.push({ id: 'ledger:tool:' + String(root.callId || id), kind: 'tool', status: status, time: start !== null ? start : time, turn: chibiNonNegative(root.turn), step: chibiNonNegative(root.step), toolName: parts.name, chat: parts.chat, detail: parts.detail, payload: parts.payload, output: parts.output, errorCode: parts.errorCode, durationMs: durationMs, subCalls: children, preview: (parts.name || 'tool') + (parts.detail ? ' · ' + parts.detail : ''), ordinal: ordinal++ });
    } else if (node.kind === 'turn-error') {
      const code = String(data.code || 'ERROR').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 48) || 'ERROR';
      result.records.push({ id: 'ledger:error:' + id, kind: 'error', status: chibiFailureKind(code) === 'interrupted' ? 'interrupted' : 'failed', time: time, turn: chibiNonNegative(data.turn), step: chibiNonNegative(data.step), code: code, preview: chibiSnippet(String(data.message || code), 180), text: chibiBoundText(data.message || '', 2000), ordinal: ordinal++ });
    } else if (node.kind === 'turn-max-tokens') {
      result.records.push({ id: 'ledger:error:' + id, kind: 'error', status: 'failed', time: time, turn: chibiNonNegative(data.turn), step: chibiNonNegative(data.step), code: 'MAX_TOKENS', preview: 'MAX_TOKENS', text: '', ordinal: ordinal++ });
    } else if (node.kind === 'model-retry') {
      const state = data.retryState === 'started' ? 'running' : data.retryState === 'cancelled' ? 'failed' : 'waiting';
      const code = String(data.code || '').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 48);
      result.records.push({ id: 'ledger:retry:' + id, kind: 'retry', status: state, time: time, turn: chibiNonNegative(data.turn), step: chibiNonNegative(data.step), code: code, preview: chibiSnippet([data.retry ? '#' + data.retry : '', code].filter(Boolean).join(' · ') || 'retry', 160), text: chibiBoundText(data.message || '', 1600), ordinal: ordinal++ });
    }
  }
  result.records.sort((a, b) => (a.time || 0) - (b.time || 0) || a.ordinal - b.ordinal);
  return result;
}

/**
 * On-demand read-only bridge for one member's live work. Opening a detail row
 * retains that session's public conversation facet, subscribes to its Chat
 * target and reads the public projections. Releasing the row drops our own
 * reference; it never sends, stops, edits or answers anything.
 */
function createChibiInspection(ctx, sessionId, listener) {
  const keys = ['contextPressure', 'contextBreakdown', 'tokenUsage', 'sessionStats', 'subagentTiming'];
  let disposed = false, reference = null, attached = null, failed = false;
  const stops = [];
  const notify = () => { if (!disposed && typeof listener === 'function') listener(); };
  function attach(binding) {
    if (disposed || !binding) return;
    try {
      const chat = ctx.uiConversation.binding(binding).target('chat');
      const faces = {};
      for (const key of keys) {
        try { faces[key] = binding.session.projections.faceOf(key); } catch (_) { /* projection unavailable */ }
      }
      attached = { chat: chat, faces: faces };
      if (chat && typeof chat.subscribe === 'function') stops.push(chat.subscribe(notify));
      for (const key of Object.keys(faces)) {
        if (typeof faces[key].subscribe === 'function') stops.push(faces[key].subscribe(notify));
      }
      notify();
    } catch (_) {
      failed = true; attached = null; notify();
    }
  }
  try {
    if (!ctx || !ctx.sessions || !ctx.uiConversation) throw new Error('live inspection unavailable');
    reference = ctx.sessions.retain(sessionId, { source: 'chibi-studio', facets: { conversation: true } });
    Promise.resolve(reference.ready).then(() => { if (!disposed) attach(reference.binding); }).catch(() => { if (!disposed) { failed = true; notify(); } });
  } catch (_) { failed = true; }
  return {
    getSnapshot(actorState) {
      if (failed) return { state: 'error', work: null };
      if (!attached) return { state: 'loading', work: null };
      const projected = {};
      for (const key of Object.keys(attached.faces)) {
        try { projected[key] = attached.faces[key].getSnapshot(); } catch (_) { /* absent key */ }
      }
      let raw;
      try { raw = attached.chat.getSnapshot(); } catch (_) { raw = undefined; }
      return { state: 'ready', work: normalizeChibiWork(raw, projected, actorState), ledger: normalizeChibiLedger(raw, projected, actorState) };
    },
    release() {
      if (disposed) return;
      disposed = true;
      for (const stop of stops.splice(0)) { try { if (typeof stop === 'function') stop(); } catch (_) {} }
      attached = null;
      if (reference) { try { reference.release(); } catch (_) {} reference = null; }
    },
  };
}

/**
 * Pure adapter over the public Chat target snapshot. It keeps finalized visible
 * user/assistant text and successful or failed send_message tool results only.
 * No reasoning, hidden context, tool outputs or provider error strings are copied.
 */
function normalizeChibiChat(chat) {
  if (!chat || !chat.nodes || typeof chat.nodes.get !== 'function' || !Array.isArray(chat.order)) {
    return { ready: false, messages: [], failures: [] };
  }
  const messages = [];
  const failures = [];
  const terminalTurns = new Set();
  const order = chat.order;
  const from = Math.max(0, order.length - 160);
  for (let index = from; index < order.length; index++) {
    const node = chat.nodes.get(order[index]);
    if (!node || node.visibility === 'hidden') continue;
    const data = node.data || {};
    const time = Number(data.time) || 0;
    if (node.kind === 'user' || node.kind === 'steering') {
      const text = chibiSnippet(chibiBlocksText(data.content), 96);
      if (text) messages.push({ id: 'user:' + String(data.messageId || node.id || order[index]), role: 'user', text: text, time: time });
    } else if (node.kind === 'assistant-step') {
      const turn = Number(data.turn) || 0;
      const step = Number(data.step) || 0;
      if (data.status === 'settled') {
        const text = chibiSnippet(chibiBlocksText(data.blocks), 96);
        if (text) messages.push({ id: 'assistant:' + turn + ':' + step + ':' + String(node.id || order[index]), role: 'assistant', text: text, time: time });
      } else if (data.status === 'interrupted') {
        failures.push({ id: 'interrupted:' + turn + ':' + step, kind: 'interrupted', code: 'INTERRUPTED', turn: turn, source: 'assistant' });
      }
    } else if (node.kind === 'tool-call') {
      const visit = call => {
        if (!call || typeof call !== 'object') return;
        if (call.kind === 'tool-result') {
          const head = call.call || {};
          const name = String(call.name || head.name || '');
          if (name === 'send_message') {
            const args = parseChibiSendMessage(call.argsRaw || head.argsRaw);
            if (args) {
              const delivered = call.isError !== true;
              messages.push({
                id: 'call:' + String(call.callId || order[index]),
                role: 'agent', from: 'lead', to: args.agent,
                text: delivered ? chibiSnippet(args.message, 96) : '',
                delivered: delivered, time: Number(call.time) || time,
              });
            }
          }
        }
        if (Array.isArray(call.subCalls)) for (const child of call.subCalls) visit(child);
      };
      visit(data.root);
    } else if (node.kind === 'turn-error') {
      const turn = Number(data.turn) || 0;
      terminalTurns.add(turn);
      const code = String(data.code || 'ERROR').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32) || 'ERROR';
      failures.push({ id: 'turn-error:' + String(data.seq || node.id || order[index]), kind: chibiFailureKind(code), code: code, turn: turn, source: 'turn' });
    } else if (node.kind === 'turn-max-tokens') {
      failures.push({ id: 'turn-limit:' + String(data.seq || node.id || order[index]), kind: 'limit', code: 'MAX_TOKENS', turn: Number(data.turn) || 0, source: 'turn' });
    }
  }
  return {
    ready: true,
    messages: messages,
    failures: failures.filter(item => !(item.source === 'assistant' && terminalTurns.has(item.turn))),
  };
}

/** Read the public pending-interaction discriminator without depending on a UI class. */
function normalizeChibiWaiting(pending) {
  if (typeof pending === 'string') {
    const named = pending.trim().toLowerCase();
    return named ? named.slice(0, 32) : null;
  }
  if (!pending || typeof pending !== 'object') return null;
  const kind = typeof pending.kind === 'string' ? pending.kind.trim().toLowerCase() : '';
  return kind ? kind.slice(0, 32) : 'pending';
}

/** How long a real-text bubble stays up: long enough to read, bounded for the stage. */
function chibiMessageHold(text) {
  return Math.max(2800, Math.min(6800, 1800 + Array.from(String(text || '')).length * 85));
}

/** Planned spacing between two queued cues, in milliseconds. */
function chibiCueSpacing(ev) {
  if (!ev || typeof ev.type !== 'string') return 0;
  if (ev.type === 'waiting' || ev.type === 'resumed') return 160;
  if (ev.type === 'done') return 1600;
  if (ev.type === 'joined') return 980;
  if (ev.type === 'task-assigned') return 1220;
  if (ev.type === 'task-completed') return 620;
  if (ev.type === 'message-user') return Math.min(1100 + chibiMessageHold(ev.text), 4200);
  if (ev.type === 'message-assistant') return Math.min(900 + chibiMessageHold(ev.text), 3800);
  if (ev.type === 'message-sent') return Math.min(1150 + chibiMessageHold(ev.text), 4400);
  if (ev.type === 'message-failed') return 1300;
  if (ev.type === 'failed') return 1700;
  return 900;
}

const CHIBI_MAX_PENDING_CUES = 24;

function chibiCuePriority(type) {
  if (type === 'done' || type === 'joined' || type === 'task-completed') return 0;
  if (type === 'task-assigned') return 1;
  return 2;
}

function chibiRecomputeQueueNextAt(queue, now) {
  let next = Math.max(now + 420, Number(queue.runningUntil) || 0);
  for (const item of queue.items || []) {
    if (!item || item.type === 'waiting' || item.type === 'resumed') continue;
    next = Math.max(next, (Number(item.notBefore) || now + 420) + chibiCueSpacing(item));
  }
  queue.nextAt = next;
  return next;
}

/**
 * Append snapshot-diff cues to a queue that survives stage rebuilds. Due times
 * are absolute, so re-rendering does not reset the countdown or lose events that
 * have not started yet. Pending wait/resume cues coalesce, and a bounded backlog
 * sheds the oldest low-value decoration first (welcome, generic completion,
 * task-completed), then task cards, and only then high-value message/error cues.
 */
function enqueueChibiCues(queue, events, now) {
  if (!queue || !Array.isArray(queue.items) || !Array.isArray(events)) return [];
  if (typeof queue.nextId !== 'number') queue.nextId = 1;
  if (typeof queue.nextAt !== 'number') queue.nextAt = 0;
  if (typeof queue.runningUntil !== 'number') queue.runningUntil = 0;
  const added = [];
  for (const raw of events) {
    if (!raw || typeof raw.type !== 'string') continue;
    const ev = Object.assign({}, raw);
    if (ev.type === 'done') {
      // A newer completion supersedes any older pending completion for the same member.
      for (let i = queue.items.length - 1; i >= 0; i--) {
        if (queue.items[i] && queue.items[i].type === 'done' && queue.items[i].id === ev.id) queue.items.splice(i, 1);
      }
    }
    if (ev.type === 'waiting' || ev.type === 'resumed') {
      for (let i = queue.items.length - 1; i >= 0; i--) {
        if (queue.items[i].type === 'waiting' || queue.items[i].type === 'resumed') queue.items.splice(i, 1);
      }
      ev.notBefore = now + 120;
    } else {
      ev.notBefore = Math.max(now + 420, Number(queue.nextAt) || 0, Number(queue.runningUntil) || 0);
      queue.nextAt = ev.notBefore + chibiCueSpacing(ev);
    }
    ev.cueId = 'cue-' + queue.nextId++;
    ev.queuedAt = now;
    queue.items.push(ev);
    added.push(ev);
    while (queue.items.length > CHIBI_MAX_PENDING_CUES) {
      let drop = -1;
      let weakest = Infinity;
      for (let i = 0; i < queue.items.length; i++) {
        const priority = chibiCuePriority(queue.items[i].type);
        if (priority < weakest) { weakest = priority; drop = i; }
      }
      if (drop < 0) break;
      queue.items.splice(drop, 1);
    }
  }
  if (!queue.items.length) queue.nextAt = now + 420;
  else chibiRecomputeQueueNextAt(queue, now);
  return added;
}

/** Match a send_message target (short or full agent name, or session id) to one seat. */
function resolveChibiRecipient(agent, roster) {
  const raw = String(agent || '').trim();
  if (!raw || !Array.isArray(roster) || !roster.length) return null;
  const lower = raw.toLowerCase();
  const leaf = lower.split('/').filter(Boolean).pop() || lower;
  if (lower === 'lead' || lower === 'root') return 'lead';
  const matches = new Set();
  for (const member of roster) {
    const sid = member.id.startsWith('agent-') ? member.id.slice(6) : '';
    const keys = [member.id, member.sessionId, sid, member.agentName, member.name]
      .filter(value => typeof value === 'string' && value).map(value => value.toLowerCase());
    if (keys.includes(lower)) matches.add(member.id);
  }
  if (matches.size === 1) return Array.from(matches)[0];
  if (matches.size > 1) return null;
  for (const member of roster) {
    const names = [member.agentName, member.name]
      .filter(value => typeof value === 'string' && value).map(value => value.toLowerCase());
    if (names.includes(lower) || names.some(value => value.split('/').pop() === leaf)) matches.add(member.id);
  }
  return matches.size === 1 ? Array.from(matches)[0] : null;
}

/**
 * Subagents are opt-in studio members. The caller marks a child it deliberately
 * commissioned by starting its `description` (DSH catalog `label`) with this
 * exact tag; internal helpers such as Mnemon writes and untagged children stay
 * out of the roster. Returns the visible label without the marker, or null when
 * the entry is not tagged.
 */
const CHIBI_STUDIO_SUBAGENT_TAG = '[studio]';
function chibiStudioLabel(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\[studio\](?:\s|$)/i.test(trimmed)) return null;
  return trimmed.slice(CHIBI_STUDIO_SUBAGENT_TAG.length).trim();
}

/**
 * Pure adapter from DSH public Client stores to the atelier roster.
 * The first member is always the current session lead. Only local subagent
 * catalog entries explicitly tagged for the studio become assistants; children
 * of an untagged entry are pruned with it. Model ids come from the standard
 * modelSelection projection when the host has projected them, with role/name as
 * fallback keys.
 */
function deriveChibiLiveRoster(input) {
  const list = input && input.list;
  const statuses = input && input.statuses;
  const sessionId = input && input.sessionId;
  const t = input.t;
  if (!list || !sessionId || typeof t !== 'function') return { live: false, roster: [], totalMembers: 0 };
  const summaries = list.byId || {};
  const projections = list.projectionsBySession || {};
  const MAX_VISIBLE = 7;
  function prettyModel(raw) {
    const source = String(raw || '').toLowerCase();
    if (!source) return '';
    if (/deepseek/.test(source)) return 'DeepSeek';
    if (/chatgpt|openai|gpt|(^|[^a-z])o[134]([^0-9]|$)/.test(source)) return 'GPT';
    if (/chatglm|zhipu|z\.ai|(^|[^a-z])glm/.test(source)) return 'GLM';
    if (/anthropic|claude/.test(source)) return 'Claude';
    if (/google|gemini/.test(source)) return 'Gemini';
    if (/tongyi|dashscope|qwen/.test(source)) return 'Qwen';
    if (/moonshot|kimi/.test(source)) return 'Kimi';
    if (/xai|grok/.test(source)) return 'Grok';
    return String(raw).split('/').pop().slice(0, 28);
  }
  function isRunning(id) {
    const fromStore = statuses && typeof statuses.get === 'function' ? statuses.get(id) : undefined;
    if (fromStore && typeof fromStore.running === 'boolean') return fromStore.running;
    return summaries[id] && summaries[id].running === true;
  }
  function selectionOf(summary, fallback) {
    const projected = summary && summary.projectionValues ? summary.projectionValues.modelSelection : undefined;
    const pick = projected && (projected.next || projected.lastUsed);
    return pick || fallback || null;
  }
  function modelKey(sel) { return sel ? [sel.provider, sel.model].filter(Boolean).join('/') : ''; }
  const rootSummary = summaries[sessionId];
  const rootSel = selectionOf(rootSummary, input.modelSelection && (input.modelSelection.next || input.modelSelection.lastUsed));
  const rootModel = modelKey(rootSel);
  const leadName = prettyModel(rootSel && rootSel.model) || prettyModel(rootSel && rootSel.provider) || t('role.leadName');
  const roster = [{
    id: 'lead',
    name: leadName,
    role: t('role.liveLead'),
    model: rootModel,
    status: isRunning(sessionId) ? 'working' : 'idle',
    sessionId: sessionId,
    agentName: 'lead',
  }];
  const visited = new Set([sessionId]);
  function visit(parentId, depth) {
    const snap = projections[parentId];
    const entries = snap && snap.values && Array.isArray(snap.values.subagentCatalog) ? snap.values.subagentCatalog : [];
    for (const entry of entries) {
      if (!entry || !entry.id || visited.has(entry.id)) continue;
      visited.add(entry.id);
      if (entry.mode === 'external') continue;
      // Untagged children are not studio members, and an untagged parent's
      // subtree is pruned so nested replies cannot be attributed to the lead.
      const label = chibiStudioLabel(entry.label);
      if (label === null) continue;
      const summary = summaries[entry.id];
      const sel = selectionOf(summary, null);
      const modelName = prettyModel(sel && sel.model) || prettyModel(sel && sel.provider);
      const named = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : '';
      let name = named || label || modelName || String(entry.id).slice(-6);
      let role = '';
      if (named) role = [modelName, label].filter(Boolean).join(' · ');
      if (!role) role = label && name !== label ? label : (modelName || t(entry.mode === 'one-shot' ? 'role.oneShot' : 'role.subagent'));
      const running = isRunning(entry.id);
      const timing = summary && summary.projectionValues ? summary.projectionValues.subagentTiming : undefined;
      const done = !running && timing && timing.lastTurnCompleted === true;
      roster.push({
        id: 'agent-' + entry.id,
        name: name.slice(0, 36),
        role: role.slice(0, 48),
        model: modelKey(sel),
        status: running ? 'working' : done ? 'done' : 'idle',
        mode: entry.mode,
        sessionId: entry.id,
        agentName: named || null, parentSessionId: parentId,
      });
      if (depth < 4) visit(entry.id, depth + 1);
    }
  }
  visit(sessionId, 0);
  return { live: true, roster: roster, totalMembers: roster.length, maxVisible: MAX_VISIBLE };
}

/** Normalize the public agentTeam projection into the small shape the stage uses. */
function normalizeChibiTasks(team, rootSessionId) {
  const tasks = team && Array.isArray(team.tasks) ? team.tasks : [];
  return tasks.filter(task => task && task.status !== 'deleted').slice(0, 64).map(task => ({
    id: String(task.id),
    revision: Number(task.revision) || 0,
    subject: String(task.subject || '').slice(0, 96),
    status: task.status,
    ownerId: task.ownerId === rootSessionId ? 'lead' : task.ownerId ? 'agent-' + task.ownerId : null,
    ownerName: task.ownerName || null,
    blockedBy: Array.isArray(task.blockedBy) ? task.blockedBy.slice() : [],
    ready: task.ready === true,
  }));
}

/** Compare two live snapshots. Only real state transitions produce stage events. */
function diffChibiLive(previous, current) {
  const events = [];
  if (!previous || !current) return events;
  const prevMembers = new Map((previous.roster || []).map(member => [member.id, member]));
  for (const member of current.roster || []) {
    const old = prevMembers.get(member.id);
    if (!old) {
      if ((previous.roster || []).length > 0) events.push({ type: 'joined', id: member.id, name: member.name });
    } else if (old.status !== 'done' && member.status === 'done') {
      events.push({ type: 'done', id: member.id, name: member.name });
    }
  }
  const prevTasks = new Map((previous.tasks || []).map(task => [task.id, task]));
  for (const task of current.tasks || []) {
    const old = prevTasks.get(task.id);
    if (task.ownerId && task.status !== 'completed' && (!old || old.ownerId !== task.ownerId || old.status === 'pending' && task.status === 'in_progress')) {
      const from = old && old.ownerId && old.ownerId !== task.ownerId ? old.ownerId : 'lead';
      if (from !== task.ownerId) events.push({ type: 'task-assigned', taskId: task.id, from: from, to: task.ownerId, subject: task.subject });
    }
    if (old && old.status !== 'completed' && task.status === 'completed' && task.ownerId) {
      events.push({ type: 'task-completed', taskId: task.id, to: task.ownerId, subject: task.subject });
    }
  }
  if (previous.chatReady === true && current.chatReady === true) {
    const seen = new Set((previous.messages || []).map(message => message.id));
    const since = Number(previous.observedAt) || 0;
    for (const message of current.messages || []) {
      if (seen.has(message.id)) continue;
      // Older transcript pages can arrive after the first empty snapshot. Only
      // recent finalized events are cues; history must never replay as new speech.
      if (since > 0 && message.time && message.time < since - 1500) continue;
      if (message.role === 'user') {
        events.push({ type: 'message-user', id: message.id, text: message.text });
      } else if (message.role === 'assistant') {
        events.push({ type: 'message-assistant', id: message.id, to: 'lead', text: message.text });
      } else if (message.role === 'agent') {
        const to = resolveChibiRecipient(message.to, current.roster);
        if (message.delivered) {
          events.push({ type: 'message-sent', id: message.id, from: message.from || 'lead', to: to, agent: message.to, text: message.text });
        } else {
          events.push({ type: 'message-failed', id: message.id, from: message.from || 'lead', to: to, agent: message.to });
        }
      }
    }
  }
  if (previous.chatReady === true && current.chatReady === true) {
    const seenFailures = new Set((previous.failures || []).map(failure => failure.id));
    for (const failure of current.failures || []) {
      if (!seenFailures.has(failure.id)) events.push({ type: 'failed', id: failure.id, kind: failure.kind, code: failure.code, turn: failure.turn });
    }
  }
  const oldWaiting = previous.waiting || null;
  const newWaiting = current.waiting || null;
  if (oldWaiting !== newWaiting) {
    if (newWaiting) events.push({ type: 'waiting', kind: newWaiting });
    else events.push({ type: 'resumed', kind: oldWaiting });
  }
  return events;
}
