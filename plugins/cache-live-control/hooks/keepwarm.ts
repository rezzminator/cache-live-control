import type { EngineInterface, EventName, Hook, On, PluginOptions, Timer } from 'claude-code';
import { resolveKeepwarmOptions, type KeepwarmOptions } from '../src/options';
import { resolveTtl, observeTtl, badTtl, type Ttl, type TtlResolution, type TtlEnv } from '../src/keepwarm/ttl';
import { fromStop, fromAgents, reconcile, ownedFromTool, warmReceipt, sanitizeLabel, firstSeen, type WaitItem, type EndedItem, type WaitSnapshot } from '../src/keepwarm/waits';
import { TTL_MS, WARM_1H, nextFireAt } from '../src/keepwarm/schedule';
import { budgetLedger, closeLedger, emptySessionLedger, recordWarm, recordOutcome, warmSpend, pokeForecast, wakeForecast, type Usage, type SessionLedger, type ClosedLedger } from '../src/keepwarm/budget';
import { decideWarm, reseedSkip, type Decision, type ReasonCode } from '../src/keepwarm/decision';
import { parseControl, effectiveEnabled } from '../src/keepwarm/control';
import { pickRestore, restoredObserved, snapshotSession, sessionKey, sessionPrefix, staleKeys, supersededBy, type Anchor } from '../src/keepwarm/resume';
import { metaRow, rowLevel, type LogRow } from '../src/keepwarm/log';
import { retentionFailure, STATE_RETENTION_DAYS, stateRetentionArgv } from '../src/keepwarm/retention';
import { untilAborted } from '../src/abort';
import { pluginLogIo } from './cache-live-control';
import { VERSION } from '../src/version';
import { PluginLogQueue, endFlush, levelRow, pluginLogDir, type PluginLogLevel } from '../src/plugin-log';
import { compactFacts, compactOutcome, compactReset } from '../src/keepwarm/compact';
import { pokeKey, pokesFor, pokeSent, type PokeCount } from '../src/keepwarm/pokes';
import { pokeMessage, pokeCompact, formatState, sessionState, stateDirectory, formatOutcome, type StatusView, type PokeLimit } from '../src/keepwarm/status';
type Episode = { pending: boolean; items: WaitItem[]; known: boolean; started: number; originalExpiry: number; context: number; model: string; spent: number; warms: number; epoch: number; lastPoke: number | null; failed?: string; compacted?: boolean };
/** The main chat's poke in flight: its text, the episode it serves and, once its turn started, that turn's id; `entered` once the submit
 * resolved, which Claude Code does when the poke's turn has started, so an unbound poke binds to the next main step. */
type Poke = { text: string; episode: Episode; sessionId: string; turnId?: string; entered?: boolean };
type WarmCharge = { a: SubState; epoch: number; at: number; text: string; wake: number; turnId?: string; episode: NonNullable<SubState['episode']>; sessionId: string; owner?: State };
type State = { stateDir: string; stateWarning?: string; stateWrites: Promise<void>; stateLast: string; charges: Map<string, WarmCharge>; subagents: Map<string, SubState>; options: KeepwarmOptions; config: Record<string, unknown>; ttlEnv: TtlEnv; ttl: TtlResolution; observed: Ttl | null; anchor: Anchor | null; override: boolean | null; busy: boolean; epoch: number; inFlight: boolean; poke?: Poke; pokes: PokeCount | null; timer?: Timer; episode: Episode | null; closing: Episode | null; seen: Map<string, number>; monitors: Set<string>; reason: ReasonCode; now: number; nextAt: number; id: string; session: SessionLedger; lastOutcome: ClosedLedger | null; plog: PluginLogQueue; stores: Promise<void>; instance: string; startedAt: number; claimedAt?: number; logError?: string; logOff?: boolean; skippedWritten?: boolean; inactive?: boolean; ended?: EndedItem; detail?: string };
async function readOptionEnv($: EngineInterface) {
  return { CACHE_LIVE_CONTROL_KEEPWARM_SUBAGENTS: await $.env.get('CACHE_LIVE_CONTROL_KEEPWARM_SUBAGENTS'), CACHE_LIVE_CONTROL_KEEPWARM: await $.env.get('CACHE_LIVE_CONTROL_KEEPWARM'), CACHE_LIVE_CONTROL_KEEPWARM_MIN_CONTEXT: await $.env.get('CACHE_LIVE_CONTROL_KEEPWARM_MIN_CONTEXT'), CACHE_LIVE_CONTROL_KEEPWARM_MAX_POKES: await $.env.get('CACHE_LIVE_CONTROL_KEEPWARM_MAX_POKES'), CACHE_LIVE_CONTROL_KEEPWARM_SUBAGENT_MIN_CONTEXT: await $.env.get('CACHE_LIVE_CONTROL_KEEPWARM_SUBAGENT_MIN_CONTEXT') };
}
async function readTtlEnv($: EngineInterface): Promise<TtlEnv> { return { FORCE_PROMPT_CACHING_5M: await $.env.get('FORCE_PROMPT_CACHING_5M'), CLAUDE_CODE_PROMPT_CACHE_TTL: await $.env.get('CLAUDE_CODE_PROMPT_CACHE_TTL'), CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: await $.env.get('CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL'), ENABLE_PROMPT_CACHING_1H: await $.env.get('ENABLE_PROMPT_CACHING_1H') }; }
function enabled(s: State) { return effectiveEnabled(s.options.enabled, s.override); }
const validUsage = (u: Usage | undefined): u is Usage => !!u && [u.input_tokens, u.output_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens].every(n => Number.isFinite(n) && n >= 0);
/** The main chat's count for the wait it stands at: its key is the sorted set of the episode's pending ids. */
function mainPokes(s: State): PokeLimit { return { count: pokesFor(s.pokes, pokeKey((s.episode?.items ?? []).map(i => i.id))).count, max: s.options.maxPokes }; }
function view(s: State): StatusView {
  const e = s.episode;
  return { enabled: enabled(s), source: s.override === null ? 'launch' : 'session', reason: s.reason, pokes: mainPokes(s), items: (e?.items ?? []).map(i => ({ ...i, firstSeenAt: s.seen.get(i.id) ?? s.now })), now: s.now, warms: e?.warms ?? 0, nextInMs: s.nextAt - s.now, ttl: s.ttl.ttl, ttlSource: s.ttl.source, context: s.anchor?.context ?? null, ledger: e ? budgetLedger({ context: e.context, ttl: s.ttl.ttl, spent: e.spent, warms: e.warms }) : null, session: s.session, lastOutcome: s.lastOutcome, ...(s.reason === 'poke-failed' || s.reason === 'timer-failed' ? { detail: s.detail } : {}), warnings: [...(s.options.bad.length ? ['bad options: ' + s.options.bad.join(', ')] : []), ...badTtl(s.ttlEnv), ...(s.stateWarning ? [s.stateWarning] : []), ...(s.logError ? [s.logError] : [])] };
}
/** The status line carries only problems (bad options, a failed log write); the warming state reaches a status line through the
 * session-state JSON and `/keepwarm status`. */
function paint($: EngineInterface, s: State) {
  const warnings = view(s).warnings ?? [];
  $.ui.status(warnings.length ? warnings.join(' · ') : undefined); publishState($, s);
}
/** Serialize immutable main-session snapshots; filesystem failures belong in the plugin debug log, never the chat. */
function publishState($: EngineInterface, s: State, remove = false) {
  if (!s.id || !s.stateDir) return;
  const path = `${s.stateDir}/${s.id}.json`, data = sessionState(view(s), s.id);
  const key = remove ? '' : JSON.stringify({ ...data, updatedAt: 0 });
  if (!remove && s.stateLast === key) return;
  s.stateLast = key;
  const argv = ['node', `${$.plugin.root}/hooks/keepwarm-state-file.mjs`, remove ? 'delete' : 'write', s.stateDir, s.id];
  s.stateWrites = s.stateWrites.then(async () => {
    const updatedAt = await $.clock.now();
    const result = await $.process.run([...argv, JSON.stringify({ ...data, updatedAt })], { timeoutMs: 10000 });
    if (result.exitCode !== 0) throw new Error(`exit ${result.exitCode}: ${result.stderr} ${result.stdout}`);
  }).catch(error => { s.stateLast = ''; $.ui.log(`keep-warm state ${path}: ${String(error)}`, { to: 'debug' }); });
}
function stopTimers(s: State) { s.timer?.cancel(); s.timer = undefined; }
/** Ends the episode. Its poke counter goes with it; a poke whose turn never started is no longer this plugin's to charge. */
/** Ends any wait; returns whether a wait on items or a poke stood. */
function cancel($: EngineInterface, s: State, reason: ReasonCode, closing = false): boolean {
  const stood = !!s.episode?.items.length || !!s.poke;
  ++s.epoch; stopTimers(s); s.nextAt = 0;
  if (closing && s.episode?.warms) s.closing ??= s.episode;
  if (s.poke && !s.poke.turnId) { s.poke.episode.pending = false; s.poke = undefined; s.inFlight = false; }
  s.episode = null; s.pokes = null; s.reason = reason; $.ui.status(undefined); publishState($, s);
  return stood;
}
/** Queues the session snapshot behind every earlier store write; no hook waits on it. */
function persist($: EngineInterface, s: State) {
  if (!s.id) return;
  const key = sessionKey(s.id, s.instance), data = snapshotSession({ sessionId: s.id, savedAt: s.now, anchor: s.anchor, ledger: s.session, claimedAt: s.claimedAt });
  s.stores = s.stores.then(() => $.store.set(key, data)).catch(error => plog($, s, 'error', 'store-write-failed', `store write failed (${String(error)})`, 'hooks/keepwarm.ts#persist'));
}
/** A decision row: an error row for a failed poke, timer or inventory, else info; it never reaches the screen; the session state shows a stop. */
function log($: EngineInterface, s: State, event: string, reason = s.reason, usage?: Usage, episode = s.episode, row?: LogRow, extra?: Partial<LogRow>, standing = true) {
  const r = metaRow({ ...(row ?? { at: s.now, ...(s.anchor ? { anchorAt: s.anchor.at } : {}), event, epoch: episode?.epoch ?? s.epoch, items: episode?.items ?? [], ttl: s.ttl.ttl, ttlSource: s.ttl.source, context: episode?.context ?? s.anchor?.context ?? null, spent: episode?.spent ?? 0, reason, ...(usage ? { usage } : {}), ...(episode ? { ledger: budgetLedger({ context: episode.context, ttl: s.ttl.ttl, spent: episode.spent, warms: episode.warms }), warms: episode.warms, pokes: { count: pokesFor(s.pokes, pokeKey(episode.items.map(i => i.id))).count, max: s.options.maxPokes } } : {}), session: s.session }), ...extra });
  const level = rowLevel(r, { standing, skippedWritten: !!s.skippedWritten }); if (level === null) return;
  if (r.event === 'compact' && r.outcome === 'skipped') s.skippedWritten = true;
  plog($, s, level, r.event, r.reason ? `${r.event}: ${r.reason}` : r.event, 'hooks/keepwarm.ts#log', { ...r }, false);
}
/** The one plugin-log write, queued: its write runs off the hook's path, after every earlier one; an error is also shown on screen, a
 * warning or info row never is. */
function plog($: EngineInterface, s: State, level: PluginLogLevel, event: string, msg: string, where: string, detail: Record<string, unknown> = {}, show = level === 'error') {
  if (show) $.ui.toast(`keep-warm · ${msg}`);
  s.plog.add(levelRow({ plugin: 'keep-warm', version: VERSION, level, event: event.toLowerCase(), msg, where, ...(s.id ? { session: s.id } : {}), detail }, Date.now()));
  void flushLog($, s);
}
/** Writes the queued rows; only session end awaits it, bounded. */
async function flushLog($: EngineInterface, s: State) {
  try {
    const flushed = await s.plog.flush(pluginLogIo($));
    // The library's one line per failing streak; nothing held after a write is the streak's end (an off log has none).
    if (flushed.screen !== undefined) { s.logError = flushed.screen; $.ui.toast(flushed.screen); if (!s.inactive) paint($, s); }
    else if (s.logError && !s.logOff && flushed.held === 0) { s.logError = undefined; if (!s.inactive) paint($, s); }
  } catch (error) { $.ui.toast(`keep-warm · logging failed (${String(error)})`); }
}
async function restore($: EngineInterface, s: State, prune: boolean) {
  try {
    const entries: { key: string; value: unknown }[] = [];
    for (const key of await $.store.keys()) if (key.startsWith('session:')) entries.push({ key, value: await $.store.get(key) });
    const stale = new Set(staleKeys(entries, { now: s.now }));
    if (prune) for (const key of stale) await $.store.delete(key);
    const prefix = sessionPrefix(s.id), restored = pickRestore(entries.filter(e => e.key.startsWith(prefix) && !stale.has(e.key)).map(e => e.value), { sessionId: s.id, now: s.now });
    if (restored.kind === 'restored') { s.anchor = restored.anchor; s.session = restored.ledger; s.reason = 'resumed'; s.observed = restoredObserved(restored.anchor); s.ttl = resolveTtl(s.ttlEnv, s.observed); }
    else if (restored.kind === 'rejected') plog($, s, 'error', 'resume-refused', `resume refused (${restored.reason})`, 'hooks/keepwarm.ts#restore');
  } catch (error) { plog($, s, 'error', 'restore-failed', `restore failed (${String(error)})`, 'hooks/keepwarm.ts#restore'); }
}
/** Deletes the session state files untouched past the retention, this session's spared; unawaited, so session start never waits on it. */
function retainStates($: EngineInterface, s: State) {
  const argv = stateRetentionArgv(s.stateDir, s.id); if (!argv) return;
  void $.process.run(argv, { cwd: '/', timeoutMs: 10_000 }).then((out) => { const failure = retentionFailure(out); if (failure !== undefined) throw new Error(failure); })
    .catch((error: unknown) => plog($, s, 'warning', 'retention-failed', `deleting session state files older than ${STATE_RETENTION_DAYS} days failed: ${error instanceof Error ? error.message : String(error)}; they stay until the next session start`, 'hooks/keepwarm.ts#retainStates'));
}
function queueLog($: EngineInterface, s: State, event: string, standing = true) { try { log($, s, event, s.reason, undefined, s.episode, undefined, undefined, standing); } catch (error) { $.ui.toast(`keep-warm · logging failed (${String(error)})`); } }
function decision(s: State, epoch: number, fault?: 'poke-failed' | 'timer-failed'): Decision {
  const e = s.episode, ledger = e ? budgetLedger({ context: e.context, ttl: s.ttl.ttl, spent: e.spent, warms: e.warms }) : null;
  return decideWarm({ fault: fault ?? (e?.failed ? 'poke-failed' : undefined), enabled: enabled(s), busy: s.busy, currentEpoch: s.epoch === epoch, inFlight: s.inFlight, known: e?.known ?? false, context: s.anchor?.context ?? null, minContext: s.options.minContext, lastSendAt: s.anchor?.at ?? null, now: s.now, ttl: s.ttl.ttl, warm1h: WARM_1H, items: (e?.items ?? []).map(i => ({ id: i.id, expectedBackAt: null, wake: ['agent', 'command', 'monitor', 'workflow'].includes(i.kind) ? 'yes' : 'unknown' })), ...(s.ended ? { endedId: s.ended.item.id } : {}), pokes: mainPokes(s), spent: e?.spent ?? 0, forecast: pokeForecast({ context: s.anchor?.context ?? 0, tail: s.anchor?.tail ?? 0, previous: e?.lastPoke ?? null }), saved: ledger?.allowance ?? 0 });
}
/** The main chat's wait from now on these items: its episode continues (a Stop after its own poke) or starts, and its poke is armed;
 * the one door for a Stop and a plugin reload's rediscovery. */
async function waitOn($: EngineInterface, s: State, snapshot: WaitSnapshot, previous: Episode | null, epoch: number) {
  if (snapshot.known) s.seen = firstSeen(snapshot.items, s.seen, s.now); s.ended = snapshot.ended?.[0]; s.ttlEnv = await readTtlEnv($); s.ttl = resolveTtl(s.ttlEnv, s.observed);
  // The same episode continues across its pokes' Stops, keeping its spend, its last poke and any failure; a changed id set is a fresh key.
  if (previous) Object.assign(previous, { items: snapshot.items, known: snapshot.known, epoch });
  s.episode = previous ?? { pending: false, items: snapshot.items, known: snapshot.known, started: s.now, originalExpiry: (s.anchor?.at ?? s.now) + TTL_MS[s.ttl.ttl], context: s.anchor?.context ?? 0, model: s.anchor?.model ?? '', spent: 0, warms: 0, epoch, lastPoke: null };
  await arm($, s, epoch);
}
/** A plugin reload drops the episode while the main chat may sit idle on a running agent with no Stop to come: rediscover that wait
 * live from the agent list, never from saved state, and arm it as its Stop would; its poke count starts over. */
async function rediscover($: EngineInterface, s: State) {
  const where = 'hooks/keepwarm.ts#session.start', skip = (why: string) => plog($, s, 'debug', 'reseed-skipped', `no wait rediscovered at session start: ${why}`, where, { reason: why });
  const why = reseedSkip({ anchor: !!s.anchor, enabled: enabled(s) }); if (why) { skip(why); return; }
  const epoch = ++s.epoch; let found: ReturnType<typeof fromAgents>;
  try { found = fromAgents(await $.agent.list()); }
  catch (error) { if (s.epoch !== epoch) return; $.ui.toast(`keep-warm · agent-list-failed (${String(error)})`); queueLog($, s, 'agent-list-failed'); return; }
  if (s.epoch !== epoch) return;
  const none = reseedSkip({ anchor: true, enabled: true, items: found.items.length }); if (none) { skip(none); return; }
  s.now = await $.clock.now(); if (s.epoch !== epoch) return;
  // Each item counts as pending since its agent started, not since the reload.
  // The claim stands an older copy of this plugin, whose timer outlives the reload, down at its fire.
  s.seen = found.started; s.claimedAt = s.now; persist($, s); await waitOn($, s, { known: true, items: found.items }, null, epoch);
}
function refuse($: EngineInterface, s: State, d: Decision) { stopTimers(s); s.reason = d.reason; s.detail = d.reason === 'poke-failed' ? s.episode?.failed ?? s.detail : d.itemId; paint($, s); }
async function arm($: EngineInterface, s: State, epoch: number) {
  const now = await $.clock.now(); if (s.epoch !== epoch) return; s.now = now;
  const d = decision(s, epoch); s.reason = d.reason;
  queueLog($, s, 'decision');
  if (d.action !== 'warm' || !s.anchor) { refuse($, s, d); return; }
  s.nextAt = nextFireAt({ lastSendAt: s.anchor.at, ttl: s.ttl.ttl });
  try {
    s.timer = $.clock.after(Math.max(0, s.nextAt - s.now), () => { void fire($, s, epoch); });
    paint($, s);
  } catch (error) { s.reason = decision(s, epoch, 'timer-failed').reason; s.detail = String(error); stopTimers(s); paint($, s); log($, s, 'stop'); }
}
/** The tool names the model can call now; a failed list is one warning row and `null`, never a held poke. */
async function pokeTools($: EngineInterface, s: State): Promise<string[] | null> {
  try { return (await $.tool.list()).map(t => t.name); }
  catch (error) { plog($, s, 'warning', 'tool-list-failed', 'tool list failed; the poke goes without its compaction line', 'hooks/keepwarm.ts#fire', { error: String(error) }); return null; }
}
/** A poke that never entered: no poke was sent, so its count is given back, and the episode stops on the failure without retrying. */
function failPoke($: EngineInterface, s: State, e: Episode, text: string, before: PokeCount | null, detail: string) {
  if (s.poke?.text === text && !s.poke.turnId) { s.poke = undefined; s.inFlight = false; e.pending = false; }
  e.failed = detail;
  if (s.episode !== e) return;
  s.pokes = before; s.reason = 'poke-failed'; s.detail = detail; stopTimers(s); paint($, s); log($, s, 'stop');
}
/** Whether a newer copy of this plugin claimed the session's wait; a failed read is a warning and the poke goes ahead. */
async function superseded($: EngineInterface, s: State): Promise<boolean> {
  try {
    const prefix = sessionPrefix(s.id), entries: { key: string; value: unknown }[] = [];
    for (const key of await $.store.keys()) if (key.startsWith(prefix)) entries.push({ key, value: await $.store.get(key) });
    return supersededBy(entries, { sessionId: s.id, instance: s.instance, startedAt: s.startedAt });
  } catch (error) { plog($, s, 'warning', 'claim-check-failed', `reading the session's claims failed (${String(error)}); the poke goes ahead`, 'hooks/keepwarm.ts#fire'); return false; }
}
async function fire($: EngineInterface, s: State, epoch: number) {
  const e = s.episode;
  if (!e || s.epoch !== epoch) return;
  s.timer = undefined;
  try {
    s.now = await $.clock.now(); if (s.epoch !== epoch) return;
    if (await superseded($, s)) { if (s.epoch === epoch) { ++s.epoch; s.episode = null; s.pokes = null; plog($, s, 'debug', 'superseded', 'a reloaded copy claimed this wait; this copy sends no poke', 'hooks/keepwarm.ts#fire'); } return; }
    try { const agents = await $.agent.list(); if (s.epoch !== epoch) return; const refined = reconcile(e.items, agents); e.items = refined.items; s.ended = refined.ended[0]; }
    catch (error) { if (s.epoch !== epoch) return; $.ui.toast(`keep-warm · agent-list-failed (${String(error)})`); queueLog($, s, 'agent-list-failed'); }
    const now = await $.clock.now(); if (s.epoch !== epoch) return; s.now = now;
    const d = decision(s, epoch); s.reason = d.reason; queueLog($, s, 'decision');
    if (d.action !== 'warm') { refuse($, s, d); return; }
    const tools = await pokeTools($, s); if (s.epoch !== epoch) return;
    const before = s.pokes; s.pokes = pokeSent(s.pokes, pokeKey(e.items.map(i => i.id)));
    const text = pokeMessage({ n: s.pokes.count, max: s.options.maxPokes, now: s.now, compact: pokeCompact({ tools, ttl: s.ttl }), items: e.items.map(i => ({ ...i, firstSeenAt: s.seen.get(i.id) ?? s.now })) });
    s.poke = { text, episode: e, sessionId: s.id }; s.inFlight = true; e.pending = true; queueLog($, s, 'admit'); s.reason = 'in-flight'; paint($, s);
    // A real prompt in the main chat, framed as this plugin's message; its turn settles at `turn.complete`, which re-arms.
    let result: Awaited<ReturnType<EngineInterface['prompt']['submit']>>;
    try { result = await $.prompt.submit({ text }); }
    catch (error) { failPoke($, s, e, text, before, `threw: ${String(error).replace(/^Error: /, '')}`); return; }
    if (typeof result.drop === 'string') failPoke($, s, e, text, before, `dropped: ${result.drop}`);
    else if (s.poke?.text === text && !s.poke.turnId) s.poke.entered = true;
  } catch (error) { if (s.epoch === epoch) { s.reason = decision(s, epoch, 'poke-failed').reason; s.detail = `admission failed: ${String(error)}`; stopTimers(s); paint($, s); log($, s, 'stop'); } }
}
/** The poke's own turn ended: its real usage is charged once, and the wait continues unless the turn failed. */
async function settlePoke($: EngineInterface, s: State, p: Poke, usage: Usage | undefined, reason: string) {
  const ep = p.episode; s.poke = undefined; s.inFlight = false; ep.pending = false;
  if (p.sessionId !== s.id) return;
  s.now = await $.clock.now();
  if (!validUsage(usage)) ep.failed = 'usage unknown';
  else { const spend = warmSpend(usage); ep.spent += spend; ep.warms++; ep.lastPoke = spend; s.session = recordWarm(s.session, usage); log($, s, 'poke', reason === 'answer' ? 'eligible' : 'poke-failed', usage, ep); }
  if (reason !== 'answer') ep.failed ??= reason;
  persist($, s);
  if (s.episode === ep && (s.reason === 'in-flight' || ep.failed)) await arm($, s, s.epoch);
}
type SubEpisode = { started: number; context: number; spent: number; warms: number; wakes: number; lastPoke: number | null };
type SubState = { id: string; epoch: number; anchor: Anchor | null; observed: Ttl | null; ttl: TtlResolution; owned: Map<string, WaitItem>; seen: Map<string, number>; pokes: PokeCount | null; parentContext: number | null; episode: SubEpisode | null; timer?: Timer; guard?: Timer; pending?: { text: string; turnId?: string }; requestTurn?: string };
const subKey = (a: SubState) => pokeKey([...a.owned.keys()]);
const subLimited = (s: State, a: SubState) => !a.episode && !!a.pokes && a.pokes.key === subKey(a) && a.pokes.count >= s.options.maxPokes;
function subStatus(s: State): string {
  const agents = [...s.subagents.values()].filter(a => a.episode || subLimited(s, a));
  return ` · sub-agents ${agents.length}` + agents.map(a => { const label = sanitizeLabel(a.owned.values().next().value?.label ?? 'your background work'), c = pokesFor(a.pokes, subKey(a)).count; return a.episode ? ` · ${label}: ${a.episode.warms} warms, pokes ${c}/${s.options.maxPokes}, spent ≈ ${Math.round(a.episode.spent / 100) / 10}k-eq` : ` · ${label}: poke limit reached ${c}/${s.options.maxPokes}`; }).join('');
}
function subState(s: State, id: string): SubState {
  let a = s.subagents.get(id);
  if (!a) { a = { id, epoch: 0, anchor: null, observed: null, ttl: resolveTtl(s.ttlEnv, null, 'subagent'), owned: new Map(), seen: new Map(), pokes: null, parentContext: null, episode: null }; s.subagents.set(id, a); }
  return a;
}
function own(a: SubState, item: WaitItem, now: number) { a.owned.set(item.id, item); if (!a.seen.has(item.id)) a.seen.set(item.id, now); }
function endSub(s: State, a: SubState, forget = false) { ++a.epoch; a.timer?.cancel(); a.guard?.cancel(); a.timer = undefined; a.guard = undefined; a.pending = undefined; a.episode = null; a.requestTurn = undefined; if (forget) { a.owned.clear(); a.seen.clear(); a.anchor = null; a.pokes = null; } }
/** Real activity in a sub-agent: its wait ends and its poke counter starts over. */
function activeSub(s: State, a: SubState) { endSub(s, a); a.pokes = null; }
function departSubs(s: State) { const owner = { ...s, inactive: true }; for (const c of s.charges.values()) if (c.sessionId === s.id && !c.owner) c.owner = owner; }
function endSubs(s: State) { for (const a of s.subagents.values()) endSub(s, a, true); s.subagents.clear(); }
function logSub($: EngineInterface, s: State, a: SubState, event: string, reason: ReasonCode, usage?: Usage, e = a.episode, standing = true) {
  log($, s, event, reason, usage, null, { kind: 'subagent', agentId: a.id, at: s.now, event, reason, epoch: a.epoch, items: [...a.owned.values()], ttl: a.ttl.ttl, ttlSource: a.ttl.source, context: e?.context ?? a.anchor?.context ?? null, ...(a.anchor ? { anchorAt: a.anchor.at } : {}), spent: e?.spent ?? 0, warms: e?.warms ?? 0, pokes: { count: pokesFor(a.pokes, subKey(a)).count, max: s.options.maxPokes }, ...(usage ? { usage } : {}), ...(e ? { ledger: budgetLedger({ context: e.context, ttl: a.ttl.ttl, spent: e.spent, warms: e.warms }) } : {}) }, undefined, standing);
}
/** The parent turn a sub-agent poke wakes: Claude Code hands the spawning parent an interim notification for it. */
function subWake(s: State, a: SubState): number { return wakeForecast({ parentContext: a.parentContext ?? s.anchor?.context ?? a.anchor?.context ?? 0 }); }
function subDecision(s: State, a: SubState, epoch: number, status: string): Decision {
  const e = a.episode, anchor = a.anchor;
  return decideWarm({ agentStatus: status, enabled: enabled(s) && s.options.subagents, busy: false, currentEpoch: a.epoch === epoch, inFlight: s.charges.has(a.id), known: true, context: anchor?.context ?? null, minContext: s.options.subagentMinContext, lastSendAt: anchor?.at ?? null, now: s.now, ttl: a.ttl.ttl, warm1h: WARM_1H, items: [...a.owned.values()].map(i => ({ id: i.id, expectedBackAt: null, wake: 'yes' })), pokes: { count: pokesFor(a.pokes, subKey(a)).count, max: s.options.maxPokes }, spent: (e?.spent ?? 0) + (e?.wakes ?? 0), forecast: pokeForecast({ context: anchor?.context ?? 0, tail: anchor?.tail ?? 0, previous: e?.lastPoke ?? null }) + subWake(s, a), saved: e ? budgetLedger({ context: e.context, ttl: a.ttl.ttl, spent: e.spent, warms: e.warms }).allowance : 0 });
}
async function subRoster($: EngineInterface, s: State, a: SubState, epoch: number) {
  const agents = await $.agent.list();
  if (a.epoch !== epoch || s.subagents.get(a.id) !== a) return 'unknown';
  for (const child of agents) if (child.parentId === a.id && !['completed', 'failed', 'killed'].includes(child.status)) own(a, { id: child.id, kind: 'agent', label: sanitizeLabel(child.description) }, s.now);
  const refined = reconcile([...a.owned.values()], agents, true); a.owned = new Map(refined.items.map(i => [i.id, i]));
  const self = agents.find(agent => agent.id === a.id), parent = self?.parentId ? s.subagents.get(self.parentId)?.anchor : undefined;
  a.parentContext = parent?.context ?? null;
  return self?.status ?? 'unknown';
}
async function armSub($: EngineInterface, s: State, a: SubState) {
  if (!a.episode || a.pending || a.timer) return;
  const epoch = a.epoch;
  try {
    const status = await subRoster($, s, a, epoch); s.now = await $.clock.now(); if (a.epoch !== epoch) return;
    const d = subDecision(s, a, epoch, status); logSub($, s, a, 'decision', d.reason);
    if (d.action !== 'warm' || !a.anchor) { endSub(s, a); return; }
    a.timer = $.clock.after(Math.max(0, nextFireAt({ lastSendAt: a.anchor.at, ttl: a.ttl.ttl }) - s.now), () => { void fireSub($, s, a, epoch); });
  } catch (error) { $.ui.toast(`keep-warm · sub-agent admission failed (${String(error)})`); if (a.epoch === epoch) { logSub($, s, a, 'stop', 'inventory-unknown'); endSub(s, a); } }
}
async function fireSub($: EngineInterface, s: State, a: SubState, epoch: number) {
  if (a.epoch !== epoch || !a.episode) return; a.timer = undefined;
  const before = a.pokes;
  try {
    // The roster is checked again at the send boundary, not reused from arming.
    const status = await subRoster($, s, a, epoch); s.now = await $.clock.now(); if (a.epoch !== epoch) return;
    const d = subDecision(s, a, epoch, status);
    if (d.action !== 'warm') { logSub($, s, a, 'stop', d.reason); endSub(s, a); return; }
    a.pokes = pokeSent(a.pokes, subKey(a));
    const text = pokeMessage({ n: a.pokes.count, max: s.options.maxPokes, now: s.now, compact: false, items: [...a.owned.values()].map(i => ({ ...i, firstSeenAt: a.seen.get(i.id) ?? s.now })) });
    a.pending = { text }; s.charges.set(a.id, { a, epoch, at: s.now, text, wake: subWake(s, a), episode: a.episode!, sessionId: s.id });
    a.guard = $.clock.every(60000, () => { if (a.epoch === epoch && a.pending) { plog($, s, 'warning', 'sub-agent-poke-unsettled', 'sub-agent poke did not settle; episode stopped', 'hooks/keepwarm.ts#fireSub', { agentId: a.id }); endSub(s, a); } });
    try { logSub($, s, a, 'admit', d.reason); } catch (error) { $.ui.toast(`keep-warm · sub-agent log failed (${String(error)})`); }
    const sent = await $.session.send({ to: { agentId: a.id }, text });
    if (!sent.isDelivered && a.epoch === epoch) { s.charges.delete(a.id); a.pokes = before; $.ui.toast(`keep-warm · sub-agent send refused (${sent.reason})`); logSub($, s, a, 'stop', 'poke-failed'); endSub(s, a); }
  } catch (error) { if (s.charges.get(a.id)?.epoch === epoch && !s.charges.get(a.id)?.turnId) { s.charges.delete(a.id); a.pokes = before; } $.ui.toast(`keep-warm · sub-agent send failed (${String(error)})`); if (a.epoch === epoch) { logSub($, s, a, 'stop', 'poke-failed'); endSub(s, a); } }
}
async function completeSub($: EngineInterface, s: State, a: SubState, turnId: string, usage: Usage | undefined, ok: boolean) {
  const charge = s.charges.get(a.id);
  if (charge?.turnId === turnId) {
    s.charges.delete(a.id);
    const e = charge.episode, active = a.epoch === charge.epoch && s.subagents.get(a.id) === a && !!a.pending;
    const owner = charge.owner ?? s; owner.now = s.now;
    if (active) { a.guard?.cancel(); a.guard = undefined; a.pending = undefined; }
    if (!validUsage(usage)) { logSub($, owner, a, 'stop', 'usage-unknown', undefined, e); if (active) endSub(s, a); return; }
    const spend = warmSpend(usage); e.spent += spend; e.warms++; e.lastPoke = spend; e.wakes += charge.wake; owner.session = recordWarm(owner.session, usage);
    logSub($, owner, a, 'warm', ok ? 'eligible' : 'poke-failed', usage, e); persist($, owner);
    if (!active) return;
    if (!ok || !a.anchor || usage.cache_read_input_tokens < e.context * 0.9) { logSub($, s, a, 'stop', ok ? 'cache-cold' : 'poke-failed'); endSub(s, a); return; }
  } else if (!a.episode && a.anchor && a.requestTurn === turnId && a.owned.size && enabled(s) && s.options.subagents) {
    a.episode = { started: s.now, context: a.anchor.context, spent: 0, warms: 0, wakes: 0, lastPoke: null };
  } else return;
  await armSub($, s, a);
}

/** `off` ends every wait; `on` arms the main wait already standing at once and keeps every sub-agent's, never waiting for another Stop. */
async function toggle($: EngineInterface, s: State, on: boolean) {
  s.override = on; s.now = await $.clock.now();
  if (!on) { endSubs(s); cancel($, s, 'off'); }
  else if (s.episode && !s.busy) { stopTimers(s); await arm($, s, s.epoch); }
  else if (s.reason === 'off') s.reason = 'idle';
  log($, s, on ? 'on' : 'cancel'); paint($, s);
}
type HookArgs<E extends EventName> = Parameters<Hook<E>>;

export function keepwarmState(options: PluginOptions): State {
  const s: State = { stateDir: '', stateWrites: Promise.resolve(), stateLast: '', charges: new Map(), subagents: new Map(), options: resolveKeepwarmOptions(options, {}), config: options, ttlEnv: {}, ttl: { ttl: '5m', source: 'assumed' }, observed: null, anchor: null, override: null, busy: false, epoch: 0, inFlight: false, pokes: null, episode: null, closing: null, seen: new Map(), monitors: new Set(), reason: 'idle', now: 0, nextAt: 0, id: '', session: emptySessionLedger(), lastOutcome: null, plog: new PluginLogQueue(undefined, 'keep-warm', VERSION), stores: Promise.resolve(), instance: crypto.randomUUID(), startedAt: 0 };
  return s;
}

export async function keepwarmSessionStart($: EngineInterface, e: HookArgs<'session.start'>[1], next: HookArgs<'session.start'>[2], s: State) {
  departSubs(s); endSubs(s); cancel($, s, 'idle'); s.poke = undefined; s.inFlight = false; s.override = null; s.anchor = null; s.observed = null; s.busy = false; s.closing = null; s.seen.clear(); s.monitors.clear(); s.session = emptySessionLedger(); s.lastOutcome = null; s.logError = undefined; s.skippedWritten = false; s.claimedAt = undefined;
  s.options = resolveKeepwarmOptions(s.config, await readOptionEnv($)); const logDir = pluginLogDir(await $.env.get('PLUGIN_LOG_DIR'), await $.env.get('HOME'), 'cache-live-control'); s.plog = new PluginLogQueue(logDir, 'keep-warm', VERSION); s.logOff = logDir === undefined; s.ttlEnv = await readTtlEnv($); s.ttl = resolveTtl(s.ttlEnv, null); s.id = await $.session.id(); s.now = await $.clock.now(); s.startedAt = s.now;
  const state = stateDirectory({ CACHE_LIVE_CONTROL_KEEPWARM_STATE_DIR: await $.env.get('CACHE_LIVE_CONTROL_KEEPWARM_STATE_DIR'), XDG_STATE_HOME: await $.env.get('XDG_STATE_HOME'), HOME: await $.env.get('HOME') }); s.stateDir = state.dir; s.stateWarning = state.warning; s.stateLast = '';
  $.command.register({ name: 'keepwarm', description: 'Control warming — /keepwarm [on|off|status] for this chat only; no argument shows state and spend.', argumentHint: '[on|off|status]', immediate: true });
  await restore($, s, true); retainStates($, s);
  if (s.options.bad.length) plog($, s, 'error', 'bad-options', `bad options: ${s.options.bad.join(', ')}`, 'hooks/keepwarm.ts#session.start', { bad: s.options.bad });
  log($, s, 'LOADED'); paint($, s); await rediscover($, s); return next(e);
}
export async function keepwarmPromptSubmit($: EngineInterface, e: HookArgs<'prompt.submit'>[1], next: HookArgs<'prompt.submit'>[2], s: State) {
  // This plugin's own poke is not activity: its turn runs, and the wait continues after it.
  if (e.origin?.kind === 'plugin' && s.poke && e.text === s.poke.text) { stopTimers(s); s.busy = true; return next(e); }
  const stood = cancel($, s, 'busy', true); s.busy = true; queueLog($, s, 'cancel', stood); return next(e);
}
export async function* keepwarmTurnStep($: EngineInterface, e: HookArgs<'turn.step'>[1], next: HookArgs<'turn.step'>[2], s: State) {
  if (e.agentId) {
    const charge = s.charges.get(e.agentId), a = charge?.turnId === e.turnId ? charge.a : subState(s, e.agentId), epoch = a.epoch, sentAt = await $.clock.now(), previous = a.anchor;
    a.requestTurn = e.turnId; const result = yield* next(e), u = result.usage;
    if (a.epoch !== epoch || s.subagents.get(a.id) !== a) return result;
    if (u && u.cache_read_input_tokens + u.cache_creation_input_tokens > 0) {
      if (previous) a.observed = observeTtl({ gapMs: sentAt - previous.at, read: u.cache_read_input_tokens, prevContext: previous.context }) ?? a.observed;
      a.ttl = resolveTtl(s.ttlEnv, a.observed, 'subagent');
      a.anchor = { at: sentAt, context: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens, tail: u.output_tokens, model: u.model, ttl: a.ttl.ttl, ttlSource: a.ttl.source };
    } else a.anchor = null;
    s.now = await $.clock.now(); logSub($, s, a, 'step', a.anchor ? 'eligible' : 'usage-unknown', undefined, a.episode, !!a.episode); return result;
  }
  // A step of the poke's own turn re-anchors the wait; any other main step is real activity and ends it.
  const poking = !!s.poke && (s.poke.turnId === e.turnId || !s.poke.turnId && !!s.poke.entered);
  // A step that ended no wait, closed no episode and is no poke's changes nothing: its row is not written.
  let stood = poking || cancel($, s, 'busy', true); if (poking) { s.poke!.turnId = e.turnId; stopTimers(s); }
  s.busy = true;
  const epoch = s.epoch, id = s.id, sentAt = await $.clock.now(), previous = s.anchor, result = yield* next(e), u = result.usage;
  if (s.epoch !== epoch || s.id !== id) return result;
  if (s.closing && !poking) { stood = true; const closed = s.closing; s.closing = null; s.lastOutcome = closeLedger({ ledger: budgetLedger({ context: closed.context, ttl: s.ttl.ttl, spent: closed.spent, warms: closed.warms }), waitStartedAt: closed.started, originalExpiryAt: closed.originalExpiry, returnedAt: sentAt, usage: u, settled: !closed.pending, samePrefix: u ? u.model === closed.model && u.cache_read_input_tokens >= closed.context * 0.9 : null }); s.session = recordOutcome(s.session, s.lastOutcome); $.ui.toast(formatOutcome(s.lastOutcome), { timeoutMs: 10000 }); }
  if (u && u.cache_read_input_tokens + u.cache_creation_input_tokens > 0) { if (previous) s.observed = observeTtl({ gapMs: sentAt - previous.at, read: u.cache_read_input_tokens, prevContext: previous.context }) ?? s.observed; s.ttl = resolveTtl(s.ttlEnv, s.observed); s.anchor = { at: sentAt, context: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens, tail: u.output_tokens, model: u.model, ttl: s.ttl.ttl, ttlSource: s.ttl.source }; } else s.anchor = null;
  if (poking && s.anchor && s.episode?.compacted) Object.assign(s.episode, { context: s.anchor.context, model: s.anchor.model, compacted: false });
  s.now = await $.clock.now(); persist($, s); log($, s, 'step', s.reason, undefined, s.episode, undefined, undefined, stood); return result;
}
export async function keepwarmTurnStart($: EngineInterface, e: HookArgs<'turn.start'>[1], next: HookArgs<'turn.start'>[2], s: State) {
  if (e.agentId) {
    const charge = s.charges.get(e.agentId), a = s.subagents.get(e.agentId) ?? charge?.a ?? subState(s, e.agentId);
    if (charge && warmReceipt([{ role: 'user', text: e.text, toolUses: [] }], charge.text).own && !charge.turnId) { charge.turnId = e.turnId; if (a.pending) a.pending.turnId = e.turnId; }
    else if (charge?.turnId !== e.turnId) activeSub(s, a);
  } else if (s.poke && !s.poke.turnId && e.text.includes(s.poke.text)) { s.poke.turnId = e.turnId; stopTimers(s); s.busy = true; }
  return next(e);
}
export async function keepwarmTurnComplete($: EngineInterface, e: HookArgs<'turn.complete'>[1], next: HookArgs<'turn.complete'>[2], s: State) {
  const result = await next(e);
  if (!e.agentId) { if (s.poke?.turnId === e.turnId) await settlePoke($, s, s.poke, e.usage, e.reason); return result; }
  const charge = s.charges.get(e.agentId), a = charge?.a ?? s.subagents.get(e.agentId);
  if (a) {
    s.now = await $.clock.now();
    // A native send can skip this plugin's own start/step hooks. Completion is universal; bind it to the actual receipt.
    if (charge && !charge.turnId) {
      let messages;
      try { messages = await $.session.messages({ agentId: e.agentId }); }
      catch (error) { plog($, s, 'error', 'sub-agent-receipt-failed', `sub-agent receipt failed (${String(error)})`, 'hooks/keepwarm.ts#receipt', { agentId: a.id }); endSub(s, a); return result; }
      if (!Array.isArray(messages)) { plog($, s, 'error', 'sub-agent-receipt-refused', `sub-agent receipt refused (${messages.deny})`, 'hooks/keepwarm.ts#receipt', { agentId: a.id }); endSub(s, a); }
      else if (warmReceipt(messages, charge.text).own) {
        charge.turnId = e.turnId;
        if (a.epoch === charge.epoch && e.usage) a.anchor = { at: charge.at, context: e.usage.input_tokens + e.usage.cache_read_input_tokens + e.usage.cache_creation_input_tokens, tail: e.usage.output_tokens, model: e.usage.model, ttl: a.ttl.ttl, ttlSource: a.ttl.source };
      }
    }
    await completeSub($, s, a, e.turnId, e.usage, e.reason === 'answer');
  }
  return result;
}
export async function keepwarmSessionCompact($: EngineInterface, e: HookArgs<'session.compact'>[1], next: HookArgs<'session.compact'>[2], s: State) {
  const c = compactFacts(e);
  const reset = compactReset(c);
  // A compaction inside the plugin's own poke turn keeps the episode, its poke count and spend; the poke turn's next step re-anchors, and
  // the episode's prefix (its context and model, so its allowance) is retaken from that anchor.
  if (reset === 'main' && s.poke && s.episode === s.poke.episode) s.episode.compacted = true;
  else if (reset === 'main') { endSubs(s); cancel($, s, 'idle'); s.anchor = null; s.observed = null; s.closing = null; persist($, s); }
  else if (reset === 'agent') { const a = s.subagents.get(c.agentId!); if (a) { endSub(s, a); a.anchor = null; } }
  // Logged once the compaction answers: a vetoed one (`skip`) or a failed one installs nothing, and the live harness reads the outcome.
  let result: Awaited<ReturnType<typeof next>>;
  try { result = await next(e); } catch (error) { log($, s, 'compact', s.reason, undefined, s.episode, undefined, { ...c, outcome: 'failed' }); throw error; }
  log($, s, 'compact', s.reason, undefined, s.episode, undefined, { ...c, outcome: compactOutcome(result) }); return result;
}
export async function keepwarmSessionEnd($: EngineInterface, e: HookArgs<'session.end'>[1], next: HookArgs<'session.end'>[2], s: State) {
  departSubs(s); endSubs(s); cancel($, s, 'idle'); s.poke = undefined; s.inFlight = false; s.closing = null; s.override = null; publishState($, s, true); persist($, s);
  // The final flush: the state file's removal, the snapshot and every row already queued, bounded so a slow write never holds the end.
  const flushed = await endFlush(Promise.all([s.stateWrites, s.stores]).then(() => flushLog($, s)), (ms, signal) => $.clock.sleep(ms, { signal }), next.signal);
  if (flushed !== undefined) $.ui.log(`keep-warm session end: ${flushed}`, { to: 'debug' });
  s.anchor = null; s.seen.clear(); s.monitors.clear(); s.id = ''; s.skippedWritten = false; s.session = emptySessionLedger(); s.busy = false; s.lastOutcome = null; s.observed = null; s.ttl = resolveTtl(s.ttlEnv, null);
  const result = await next(e);
  if (e.reason === 'clear' || e.reason === 'resume') {
    s.id = result.sessionId; s.now = await $.clock.now(); s.stateLast = '';
    if (e.reason === 'resume') {
      await restore($, s, false);
    }
    paint($, s);
  }
  return result;
}

export function registerKeepwarm(on: On, s: State) {
  on('session.receive', ($, e, next) => untilAborted((async () => { if (e.agentId) { const a = s.subagents.get(e.agentId); if (a && !warmReceipt([{ role: 'user', text: e.text, toolUses: [] }], s.charges.get(a.id)?.text ?? '').own) { activeSub(s, a); if (e.origin?.kind === 'task-notification') { const id = /<task-id>([^<]+)<\/task-id>/.exec(e.text)?.[1]; if (id) a.owned.delete(id); } } } if (!e.agentId) { const stood = cancel($, s, 'busy', true); s.busy = true; queueLog($, s, 'cancel', stood); } return next(e); })(), next.signal));
  on('tool.call', ($, e, next) => untilAborted((async () => {
    const result = await next(e);
    if (e.agentId && !result.isError && !result.deny) { const item = ownedFromTool(e.tool, e, result.result); if (item) { s.now = await $.clock.now(); own(subState(s, e.agentId), item, s.now); } }
    else if (!e.agentId && !result.isError && !result.deny && e.tool === 'Monitor') { const item = ownedFromTool(e.tool, e, result.result); if (item) s.monitors.add(item.id); }
    if (e.tool === 'TaskStop' && typeof e.task_id === 'string' && !result.isError && !result.deny) for (const a of s.subagents.values()) { if (a.owned.has(e.task_id)) { a.owned.delete(e.task_id); activeSub(s, a); } }
    return result;
  })(), next.signal));
  on('classic.SubagentStop', ($, e, next) => untilAborted((async () => {
    const a = s.subagents.get(e.agent_id); if (a) { const snapshot = fromStop(e.background_tasks, s.now, new Set(a.owned.keys())); if (snapshot.known) a.owned = new Map([...a.owned].filter(([id]) => snapshot.items.some(i => i.id === id))); }
    return next(e);
  })(), next.signal));
  on('classic.Stop', ($, e, next) => untilAborted((async () => {
    const previous = s.episode; stopTimers(s); const epoch = ++s.epoch; s.busy = false;
    s.now = await $.clock.now(); if (s.epoch !== epoch) return next(e);
    await waitOn($, s, fromStop(e.background_tasks, s.now, s.monitors), previous, epoch); return next(e);
  })(), next.signal));
  on('classic.PostModelSwitch', ($, e, next) => untilAborted((async () => { endSubs(s); cancel($, s, 'idle'); s.anchor = null; s.observed = null; s.closing = null; persist($, s); log($, s, 'model-switch'); return next(e); })(), next.signal));
  on('command.run', { command: 'keepwarm' }, ($, e, next) => untilAborted((async () => { const action = parseControl(e.args); if (action === 'invalid') return { text: 'Usage: /keepwarm [on|off|status]' }; if (action !== 'status') await toggle($, s, action === 'on'); s.now = await $.clock.now(); return { text: formatState(view(s)) + subStatus(s) }; })(), next.signal));
}
