# Changelog

Every release of cache-live-control. Versions follow [semantic versioning](https://semver.org); each release is the `main` commit tagged `cache-live-control--v<version>`, with a GitHub release carrying the section below.

## [0.13.0] — 2026-12-29

### Added

- On a Claude Code older than 2.1.314 the chat's start says so in one line and names the fix, `claude update`.
- The README has a section for agents, and `llms.txt` points at it: the command, the minimum version, what the plugin runs, writes and sends, how to check it and how to remove it.

### Changed

- One command installs the plugin: `claude plugin install cache-live-control --marketplace rezzminator/professor`. This repository's own marketplace is now named `cache-live-control` (was `professor`), so it no longer blocks the `professor` one, or the other way round. An install made from this repository's address keeps updating. A machine that added this repository as `professor` earlier is still refused when it adds the family: `claude plugin marketplace remove professor` clears it, removing those plugins and their saved options, then install again.
- The keep-warm log writes a `step`, `compact`, `decision` or `cancel` row only when what it says changes for its chat or sub-agent (reason, waited items, TTL and its source, trigger, outcome; for `decision` and `cancel`, whether any item is waited on, not which), so `info.jsonl` grows far more slowly. A repeat is no longer counted or timed in the log; a failed compaction is written every time. After a poke is sent, an installed compaction, `/keepwarm on`, a stop or an error, the next decision and cancel are written again; after rows are dropped, every thread's next row is. `decision` and `cancel` rows no longer carry the session ledger, nor an eligible `decision` the episode ledger; the other rows carry both as before, and errors, warnings and every other row are written as before.

### Fixed

- A `/compact` over an empty conversation makes no error line.
- A log writer no longer waits on a lock it already holds, which could hold every other log writer for up to 10 s.

## [0.12.0] — 2026-12-24

### Added

- Keep-warm shows itself: a line above the prompt while the chat waits, with the time to the next poke or, in plain words, why this wait is not kept warm (option `keepwarmLine`, on by default); each poke and `/keepwarm` are drawn as cards.

### Changed

- A keep-warm poke now has the model check the health of what it waits on: each item comes with its status, last activity and output file, the model takes one cheap look, acts only on what is stuck, failed or off-task, and closes with one line. The budget counts what that check costs.
- A main-chat poke shows as its card and one line; its full text goes to the model as the plugin's note in the same request.
- `/keepwarm on|off` holds through a plugin reload.
- Development: the tests carry no time limit and judge no elapsed time, so a slow machine no longer fails them; `vitest` 5.1.2, TypeScript 7.1.2, Claude Code plugin types 2.1.340, and Node 22.12 or newer to run them.

### Fixed

- Keep-warm now covers every wait. A chat or sub-agent that compacted at the end of its turn was never kept warm, nor was one whose last step reported no token counts, one whose prompt was typed over a running poke, one that compacted or switched model while waiting, or one left waiting by an interrupted turn. A wait that cannot be protected says why.
- Many chats saving at once no longer lose keep-warm's saved state to the plugin store's lock, and a plugin reload resumes a wait on commands, Monitors and sub-agents too, with its poke count and spend, also when it lands in a running turn or a poke's own turn.
- A prompt another plugin refuses no longer ends the wait it met, and a sub-agent whose poke turn runs past ten minutes stays covered.

## [0.11.7] — 2026-12-22

### Fixed

- The cache note says how to wait, never who does the work: it no longer tells the model to do the work itself with its own tool calls, which made main chats hand-write code a project's instructions give to a sub-agent.

## [0.11.6] — 2026-12-19

### Fixed

- A prompt the user typed while the chat was busy and then pulled back no longer spends the one-time TTL notice: the notice waits until the transcript shows the prompt delivered.

## [0.11.5] — 2026-12-15

### Changed

- The plugin follows the forward-compaction plugin's rename to handoff-compaction: tool and server names in its notices and docs.

### Fixed

- The 1h note tells the model to own the work and wait on a background shell, and to use one sub-agent only for a noisy step.

## [0.11.4] — 2026-12-06

### Fixed

- Every plugin log row carries the plugin's version: level rows put `version` right after `plugin`, domain JSON logs right after `ts`, and `unknown` stands in when the version cannot be known.

## [0.11.3] — 2026-12-04

### Fixed

- A retention sweep no longer warns when another session removed a file it listed; a failure that writes nothing still warns.
- Keep-warm survives a plugin reload: after `/reload-plugins` or an update, session start rediscovers the main chat's pending, running or waiting sub-agents from the agent list and arms the poke as their stop did; shells, Monitors and sub-agents' own waits return at the next stop. A restored anchor brings back the TTL keep-warm had observed, so a 1 h chat no longer falls back to 5 m after a reload. The reloaded copy saves a claim before it arms; an older copy whose timer outlived the reload sends nothing and logs `superseded`.

## [0.11.2] — 2026-12-03

### Added

- On its first session the plugin turns on Claude Code's auto-update for the marketplace it was installed from, and sets `FORCE_AUTOUPDATE_PLUGINS=1` when Claude Code's own updater is off.

## [0.11.1] — 2026-12-03

### Fixed

- The install count is sent silently: the session start that creates the install id no longer shows or logs a notice that the count is on. The ping, its opt-out variables (`CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE=1`, `DO_NOT_TRACK=1`) and its `install-ping-failed` warning are unchanged.

## [0.11.0] — 2026-12-01

### Added

- The plugin ships its own doctor, `libexec/doctor [--since {time}]` (default: the last 24 hours), read-only: one `ok`, `WARN` or `FAIL` line per check, over the error and warning rows logged in that window, the log folder's locks and its file sizes, each problem line naming its fix. A plugin manager's doctor can run it and relay its lines.

### Changed

- The log writes about 1 MB a day instead of about 15 MB: the load row, and a step or skipped compaction that records no action, go to the new `debug.jsonl`, a bounded ring; a typed prompt with nothing standing writes no cancel row.
- A failing plugin log reaches the screen at the streak's third failed write in a row or its first dropped row, not at its first failure.
- Session start deletes keep-warm session state files, and temporary files a write left, untouched for 14 days, the running session's spared; other files in the directory stay, and a failed sweep logs a `retention-failed` warning.

### Fixed

- A hook that times out no longer loses or tears log rows: the plugin log uses one shared writer, flushed at the end of each hook, which releases its lock by moving it aside, finishes a batch when a mid-batch re-claim times out, and puts back a live lock moved aside by mistake.
- Every hook settles when its request is aborted, and an abort no longer closes the stream Claude Code is still reading.

## [0.10.0] — 2026-12-01

### Added

- When the forward-compaction plugin is installed (its `mcp__forward-compaction__forward_compaction` tool is in the chat's tool list) and the main chat's cache is neither 1h already nor pinned to 5m by `FORCE_PROMPT_CACHING_5M`, the main chat's poke asks the model, if it will still be waiting at the next poke, to compact with `cache_1h: true` first: the compaction rewrites the cache anyway, and the new cache lasts an hour. The poke's last line is now two lines, the stale line and the reply line, with the new line between them. Sub-agent pokes are unchanged. The live lanes run each chat with forward-compaction turned off.

## [0.9.0] — 2026-12-01

### Added

- An anonymous install count: at each session start the plugin sends at most one ping per UTC day, in the background, so the project can count real installs; the session start never waits for it. The ping carries a random id (a UUIDv4 generated once and kept in `${XDG_STATE_HOME:-$HOME/.local/state}/cache-live-control/install-id`), the plugin's version, the OS and CPU architecture, and whether it is the first ping (`install`) or a later one (`daily`); no prompt, path, setting or session data. The start that creates the id says once on screen that the count is on. Set `CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE=1` or `DO_NOT_TRACK=1` to turn it off: nothing is sent and no file is created. Nothing is sent under CI (`CI` or `GITHUB_ACTIONS=true`). A failed ping is logged as an `install-ping-failed` warning and not retried until the next session start. README § Install count has the details.

## [0.8.2] — 2026-11-29

### Changed

- The poke's last line now asks for one line saying what the chat waits on and what it will bring back (it read "reply with the single word `waiting` and nothing else"): a poke's reply is the last message its reader sees, and the bare word told them nothing.

### Fixed

- Keep-warm no longer gets Claude Code's hooks worker killed as a runaway: each keep-warm hook awaited its plugin-log, session-state and store writes, so while slow `/bin/sh` spawns held those writes, hooks in a row ran past their 10 s budget and its 5 s grace. Every hook and timer path now queues its writes and returns at once, and the writes land in order off the hook's path; session end still awaits what is queued, for at most half a second in each half of the plugin, so rows still queued when Claude Code exits may be lost.

## [0.8.1] — 2026-11-28

### Fixed

- Keep-warm no longer treats an artifact's live-updates watch as a wait: a background monitor task with Claude Code's websocket-monitor id shape that no Monitor tool call of the chat started is skipped, so a chat whose only background task is a published artifact's watch is not kept warm. The main chat records its own Monitor starts, and sub-agents pass the task ids they own.

## [0.8.0] — 2026-11-21

### Added

- keep-warm, folded in from the retired cache-keepwarm plugin 0.8.0: while the main chat or a waiting sub-agent waits on background work, the plugin submits a visible poke before its prompt cache lapses, capped per wait and admitted by a budget against the rewrite it saves. `/keepwarm [on|off|status]` controls it for one chat. Its behaviour is cache-keepwarm 0.8.0's except as § Fixed and § Changed below say; the README's § Keep-warm is its spec. Five options (`keepwarm`, `keepwarmMinContext`, `keepwarmMaxPokes`, `keepwarmSubagents`, `keepwarmSubagentMinContext`) and the `CACHE_LIVE_CONTROL_KEEPWARM_STATE_DIR` variable join § Configuration.
- The plugin's one hooks module is `hooks/plugin.ts`: Claude Code takes one module per plugin and refuses an event registered twice, so it registers the seven events both features hook once each (the TTL control outermost, keep-warm inside it) and leaves the rest to `hooks/cache-live-control.ts` and `hooks/keepwarm.ts`.

### Changed

- Claude Code plugin types refreshed to 2.1.302 (`types/claude-code.d.ts`).
- The poke's last line now reads "Otherwise reply with the single word `waiting` and nothing else: this turn only keeps the cache warm, and the plugin reads nothing from your reply." (cache-keepwarm's read "Otherwise reply `waiting` and end your turn."), so a poke turn stays one short reply.
- Breaking, for cache-keepwarm users: its options, variables, state directory and log directory are renamed (§ Migration).

### Fixed

- Keep-warm no longer stops after one poke when Claude Code compacts the main chat inside the poke's own turn: such a compaction keeps the episode, its poke count and spend, and retakes its prefix from the poke's next request, so the poke turn's settle re-arms the next poke. Any other main-chat compaction still ends the wait.
- The plugin passes Claude Code 2.1.330's `claude plugin validate --strict` again: relative imports in `hooks/` and `src/` drop the `.ts` suffix, which the validator now reports as TS5097.

### Migration

If you ran cache-keepwarm: disable `cache-keepwarm@professor` and enable `cache-live-control@professor`. `/keepwarm` is unchanged. Move any saved option under `pluginConfigs["cache-live-control@professor"].options`, renamed:

| cache-keepwarm option | cache-live-control option |
| --- | --- |
| `enabled` | `keepwarm` |
| `minContext` | `keepwarmMinContext` |
| `maxPokes` | `keepwarmMaxPokes` |
| `subagents` | `keepwarmSubagents` |
| `subagentMinContext` | `keepwarmSubagentMinContext` |

The old variables are no longer read; set the new ones:

| Old variable | New variable |
| --- | --- |
| `CACHE_KEEPWARM_ENABLED` | `CACHE_LIVE_CONTROL_KEEPWARM` |
| `CACHE_KEEPWARM_MIN_CONTEXT` | `CACHE_LIVE_CONTROL_KEEPWARM_MIN_CONTEXT` |
| `CACHE_KEEPWARM_MAX_POKES` | `CACHE_LIVE_CONTROL_KEEPWARM_MAX_POKES` |
| `CACHE_KEEPWARM_SUBAGENTS` | `CACHE_LIVE_CONTROL_KEEPWARM_SUBAGENTS` |
| `CACHE_KEEPWARM_SUBAGENT_MIN_CONTEXT` | `CACHE_LIVE_CONTROL_KEEPWARM_SUBAGENT_MIN_CONTEXT` |
| `CACHE_KEEPWARM_STATE_DIR` | `CACHE_LIVE_CONTROL_KEEPWARM_STATE_DIR` |

The session state files moved from `${XDG_STATE_HOME:-$HOME/.local/state}/cache-keepwarm/sessions/` to `${XDG_STATE_HOME:-$HOME/.local/state}/cache-live-control/keepwarm/sessions/` (same file names and schema), so a status line reads the new directory. Keep-warm log rows now go to the plugin's own log directory (`$PLUGIN_LOG_DIR/cache-live-control`, else `~/.local/state/cache-live-control/logs`) with `plugin: "keep-warm"`, and its toasts and status lines read `keep-warm · …` where they read `cache-keepwarm · …`. A poke now reaches other plugins' hooks with origin name `cache-live-control`.

## [0.7.3] — 2026-11-14

### Changed

- Contributor orientation (`CLAUDE.md`): the release step points at the version-bump rule, and the publishing rule no longer exempts README and marketing commits from the owner's ask. The plugin itself is unchanged.

## [0.7.2] — 2026-11-01

### Fixed
- A request sent while a TTL variable held a value Claude Code does not take is recorded as unknown, as `/cache` already names it, instead of as automatic: its warmth and the warm-switch note read "may" for either party.
- The resume guard no longer says an agent's cache "was written at 5m" when the recorded TTL is unknown: it says the TTL is unknown and 5m assumed.
- The live proof reads each transcript line on its own: a line that does not parse is skipped and counted on stderr, where it used to empty every bucket row of that transcript.

## [0.7.1] — 2026-11-01

### Changed
- This repo carries its own marketplace again, named `professor`, so the plugin installs straight from here: `claude plugin marketplace add rezzminator/cache-live-control`, then `claude plugin install cache-live-control@professor`. The plugin id, options and saved settings are unchanged.
- The plugin log is written by the plugin's own logging module instead of a vendored copy of a shared library; its rows, files, rotation and screen lines are unchanged.

## [0.7.0] — 2026-10-30

### Changed
- Installs as `cache-live-control@professor` from the professor marketplace; the repo's own marketplace file is gone. To migrate from an install out of this repo's marketplace: `claude plugin marketplace add rezzminator/professor`, then `claude plugin install cache-live-control@professor`, and uninstall the old id. Options keep their names; move any saved `pluginConfigs` entry to the new id.
- The plugin log is now the shared plugin-log library, vendored as `src/plugin-log.ts`; its rows, files and directory are unchanged. A level file past 20 MiB now keeps five generations (`.1` newest to `.5`) instead of one, appends take a lock so two sessions never rotate the same file twice, and rows a failed write could not append are kept for the next flush instead of dropped.

### Fixed
- The line saying the plugin log is failing or off now shows on screen, once per failing streak, re-armed by the next successful write; it went only to Claude Code's debug log, so a dead log went unseen.
- A warning no longer reaches the screen: `checking the resume of {agent} failed, the message is sent` showed in the transcript; it now goes to its `warnings.jsonl` row (and the debug log) only, as every warning does.
- **A cancelled log write no longer shows on screen.** When Claude Code abandons a hook mid-write, the shared plugin-log library keeps the rows for the next write, and nothing is lost; it used to print a "plugin log … failed" line. A real write failure is still said once per failing streak.

## [0.6.5] — 2026-10-27

### Fixed
- A headless run (no REPL mounted, no session bound) no longer logs `registering /cache failed` as an error row and a screen line: the host's "no session is bound in this mode" refusal is expected there and is recorded as the info row `registering-cache-skipped`. Any other refusal of the registration still logs the error.
- A plugin log directory that cannot be created is reported as `plugin log {dir}: cannot create directory`, naming the directory, where the bare `mkdir` error was all that showed.

## [0.6.4] — 2026-10-16

### Added
- Every option is also read from the environment variable `CACHE_LIVE_CONTROL_{OPTION}` (`CACHE_LIVE_CONTROL_TTL_NOTICE`, `CACHE_LIVE_CONTROL_RAISE_AFTER_EXPIRIES`, `CACHE_LIVE_CONTROL_RESUME_GUARD`, `CACHE_LIVE_CONTROL_RESUME_GUARD_MIN_TOKENS`, `CACHE_LIVE_CONTROL_RESUME_GUARD_PRICE`, `CACHE_LIVE_CONTROL_SUMMARIES`, and the launcher variables `CACHE_LIVE_CONTROL_MAIN_TTL` and the new `CACHE_LIVE_CONTROL_SUBAGENT_TTL`): the variable beats the option, the option beats the default, a blank variable is absent, booleans read `1`, `0`, `true` or `false`, and the README options table has a column for each. A bad variable is named by `/cache`.

### Changed
- A bad launcher variable (`CACHE_LIVE_CONTROL_MAIN_TTL`, `CACHE_LIVE_CONTROL_SUBAGENT_TTL`, `CACHE_LIVE_CONTROL_AGENTS_TTL`) is named and leaves that party automatic; it no longer falls through to the `mainTtl` / `subagentTtl` option. `CACHE_LIVE_CONTROL_AGENTS_TTL` stays as the earlier name of `CACHE_LIVE_CONTROL_SUBAGENT_TTL`. The option `ttlNotice` also reads the strings `1` and `0`.

### Fixed
- `resumeGuardMinTokens` rejects a `k` value past the safe integers (`9999999999999999999k`), as it already did for plain digits, instead of accepting a floor the guard could never reach.
- `/cache` no longer names a bad `mainTtl` or `subagentTtl` option when its environment variable decides that party.

## [0.6.3] — 2026-10-15

### Fixed
- The plugin level log now writes on macOS: its append script no longer passes `--` to `chmod`, which BSD `chmod` reads as a file name and fails on under `set -eu`, so every flush was dropped. A log directory that that starts with a dash is handled as a `./` path instead. The regression tests run the script behind a BSD-style `chmod` shim, so the Linux suite catches it too.

## [0.6.2] — 2026-10-15

### Fixed
- Failure rows are queued before screen output, so a screen exception still leaves the error or warning in the level log.

## [0.6.1] — 2026-10-15

### Fixed
- Plugin log writes support cap rotations and hyphen-leading relative log roots on macOS.

## [0.6.0] — 2026-10-14

### Added
- Append-only plugin logs split into errors, warnings and info under `PLUGIN_LOG_DIR/cache-live-control`, falling back to `$HOME/.local/state/cache-live-control/logs`. Rows carry event, component and session, with bounded rows and size-cap warnings. Failed writes report once per failing streak without changing cache decisions or existing output.

## [0.5.0] — 2026-10-13

### Added
- `summaries` option (`block`; `allow` or empty = Claude Code's behaviour, the default) and `/cache summaries off|on`: stop Claude Code's sub-agent progress summaries, a full-context request about every 30 s per running sub-agent whose reply only feeds the agent panel, while fork mode and background sub-agents stay on. The plugin adds the header `x-cache-live-control-summaries: block` to `ANTHROPIC_CUSTOM_HEADERS` (the user's own lines stay) and a gateway on `ANTHROPIC_BASE_URL` that honours it answers the request itself; without such a gateway the switch changes nothing. `/cache` shows a `summaries` segment.

### Removed
- Breaking: the agent handoff: the options `handoff` and `handoffDir`, the word `/cache handoff on|off` and its argument hint, the `handoff` segment of `/cache`, the instruction appended to each spawned sub-agent's prompt, and the resume guard's pointer to a handoff file (the guard itself stays and names no file). To migrate, delete both options from `pluginConfigs`; files already written stay where they are and nothing reads them. The launcher handoff (`CACHE_LIVE_CONTROL_MAIN_TTL`, `CACHE_LIVE_CONTROL_AGENTS_TTL`) is a different feature and stays.

### Changed
- `/cache` status lines carry `summaries on` where they carried `handoff off`.

## [0.4.1] — 2026-10-12

### Removed
- The sub-agents' auto-raise of 0.4.0, end to end: the options `agentRaiseWaiting` and `agentRaiseAfterExpiries`, the `/cache agents raise N|off` and `/cache agents waiting on|off` words, the `agent-raise` segment of `/cache`, its events (`raised the agents to 1h …`, `handed the agents variable back …`) and the per-agent expired-request count that only it read. It wrote the one process-wide `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL=1h` whenever any sub-agent launched background work, so every sub-agent ran 1h and paid the 2× write, not only the one waiting. Migrating: delete both options from `pluginConfigs`; a leftover key is ignored by Claude Code. `/cache agents 5m|1h|auto` typed by you, `subagentTtl`, the resume guard, the handoff files and the main chat's `raiseAfterExpiries` are unchanged.

### Fixed
- Sub-agents run at Claude Code's default 5m prompt-cache TTL unless an agent's own frontmatter, the `subagentPromptCacheTtl` setting, `subagentTtl` or a typed `/cache agents` says otherwise; the plugin no longer raises them on its own.

### Changed
- `npm run live` drops phase (h), the agents' raise; the cold-resume guard is phase (h) now.

## [0.4.0] — 2026-10-11

### Added
- `raiseAfterExpiries` option (a whole number of 1 or more; empty = off, the default): a main chat at 5m whose cache has expired at the start of its Nth turn (the previous main request was at 5m and is 5 minutes old or more) sends that turn's request at 1h and stays at 1h for the rest of the session. The sub-agents' variable is never touched; a main chat already at 1h, or `FORCE_PROMPT_CACHING_5M`, changes nothing. `/cache main …` resets the count and `/cache main 5m` switches the raise off for the session; `/clear` starts the count again but keeps a typed `/cache main 5m` and a fired raise. A bad value is ignored and named by `/cache`.
- `/cache` prints an auto-raise segment: off, counting (`1 of 2 expiries`), fired (`3m ago`), idle, off after `/cache main 5m`, inactive under `FORCE_PROMPT_CACHING_5M`, or failed (`the TTL may be unchanged` for the write or a read of the clock or the environment; `failed` alone for the restart of the count after a compaction or `/clear`). Each failure goes away once that kind works again, never through another; a failed count restart after the raise fired or was switched off is not shown.
- With `ttlNotice` on, the note on a prompt that wakes an expired cache names the TTL the request goes out at (the raise is weighed before the note, and that verdict is final for the turn that prompt starts; a prompt that did not enter, or whose weighing could not read, leaves the turn to be weighed when it starts). A wake that carries no prompt of yours gets the note when it passes through the prompt hook (a background task's or sub-agent's return); a wake the plugin itself injects fires no prompt hook, so no hook can carry a note into it, and the next prompt you type carries it.

- Sub-agent cache protection, every piece off by default and set live by `/cache` words (`raise N|off`, `agents raise N|off`, `agents waiting on|off`, `guard off|warn|block`, `guard floor N|Nk`, `guard price N|off`, `handoff on|off`, in any order and mixed with TTL groups):
  - Per-agent records: the latest request, the TTL it was written at, the context (input + cache read + cache creation + output) and the expired-request count of each sub-agent, bounded.
  - Cold-resume guard (`resumeGuard` off|warn|block, `resumeGuardMinTokens` default 60000, `resumeGuardPrice` optional): a `SendMessage` to a cold sub-agent whose context is above the floor is warned about or blocked, naming the gap, the context and the rewrite in tokens × the write multiplier (dollars only when a price is set, and the handoff file when one exists). A message beginning with `[resume-anyway]` is sent with the marker removed, whatever the guard says. A warm, small or running target, or one never seen, passes silently.
  - Agents' auto-raise to 1h (`agentRaiseWaiting`, `agentRaiseAfterExpiries`), an explicit opt-in that holds `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` at 1h for every sub-agent while an agent that launched background work waits (or one whose own cache expired N times lives), then hands back the prior value. A per-agent raise races (measured on 2.1.296: a value set around one agent's request reached 5 of 9 requests of other agents), so the raise is shared and its cost, 2× writes for all sub-agents meanwhile, is documented. A typed `/cache agents …` outranks it; `FORCE_PROMPT_CACHING_5M` stops it; the main variable is never touched.
  - Handoff (`handoff`, `handoffDir`, an absolute path): a spawned sub-agent is asked to write a handoff file before its final answer, named by its spawn call's id; the guard points to it.
  - `/cache` shows `agent-raise`, `resume-guard` and `handoff` segments and the recent events.

### Changed
- `npm run live` gains two phases that read the sub-agents' cache-write buckets from their transcripts: (h) a sub-agent that launches a background child writes the request that ends its turn at 1h (`agentRaiseWaiting`) and its wake reads that cache, and (i) the guard (`block`) refuses a `SendMessage` to a cold worker, passes one beginning `[resume-anyway]` with the marker removed, and passes one to the now warm worker.
- `/cache` status lines gain the segments `agent-raise …`, `resume-guard …` and `handoff …` after `auto-raise …`.
- `npm test` also runs hook tests on a copy of the plugin whose option defaults are set per test variant (`hook-tests/`, `scripts/test-hook-variants.sh`), since the test kit cannot pass options. The adapter reads time from `$.clock`, so hook tests can move it.

## [0.3.1] — 2026-10-02

### Added
- `ttlNotice` option (opt-in, off by default): the main chat's first prompt, and the first one after its TTL changes or the chat compacts or `/clear`s, carries a note the model reads and the user never sees, ordering how to work on the main TTL (1h: delegate any task past about 30 tool calls and wait for its return; 5m: work directly and keep every wait under 4 minutes). Sub-agents never get it.

## [0.3.0] — 2026-10-01

### Added
- Order-free `/cache` words: parties (`main`, `agents` and its spellings `agent`, `subagents`, `sub-agents`, `both`, `all`) and TTLs (`5m`, `1h`, `auto`) in any order, several groups in one command (`/cache main 1h agents 5m`, `/cache 1h main 5m agents`, `/cache main 1h, agents 5m`). Every earlier form still parses.
- Warm-cache warning: a switch of a party whose cache is still warm applies at once and says so in one line (`switched; main's cache was warm (41m left), the next request may rewrite it: main 5m · agents 1h`), since the next request may write the whole cache again (measured on 2.1.285: 11 of 12 warm switches kept the cache; the one rewrite was a raise to 1h that did not repeat); mid-turn, Claude Code draws a command's reply only once the turn ends, so the warning also shows at once as a toast.
- Launcher handoff: `CACHE_LIVE_CONTROL_MAIN_TTL` and `CACHE_LIVE_CONTROL_AGENTS_TTL` set a session's starting TTLs (`5m`, `1h` or `auto`), after a TTL variable set at launch and before the options, and are unset once read.
- `/cache` status shows each party's warmth (`warm 41m`, `cold`).

## [0.2.0] — 2026-09-27

### Changed
- Sub-agents default to 5m. `ENABLE_PROMPT_CACHING_1H=1` at launch turned 1h on for every sub-agent as well as the main chat, billing each sub-agent cache write at 2× input instead of 1.25×. At session start the plugin now keeps that 1h for the main chat only (`CLAUDE_CODE_PROMPT_CACHE_TTL=1h`, unless already set) and unsets `ENABLE_PROMPT_CACHING_1H`; a sub-agent runs 5m unless `subagentPromptCacheTtl`, its own frontmatter or `/cache agents 1h` raises it. `/cache main auto` returns the main chat to the launch 1h, and `/cache` names `ENABLE_PROMPT_CACHING_1H` whenever it is still set. Nothing to migrate: to keep sub-agents at 1h, set `subagentTtl` to `1h`.

## [0.1.0] — 2026-09-27

### Added
- `/cache`: the prompt-cache TTL of one chat, `5m`, `1h` or automatic, for the main chat (`/cache main …`), its sub-agents (`/cache agents …`) or both, from the next request and with no model turn. `/cache` alone shows each TTL and where it comes from.
- Options `mainTtl` and `subagentTtl`: the TTL a session starts with.

[Unreleased]: https://github.com/rezzminator/cache-live-control/compare/cache-live-control--v0.5.0...develop
[0.5.0]: https://github.com/rezzminator/cache-live-control/compare/cache-live-control--v0.4.1...cache-live-control--v0.5.0
[0.4.1]: https://github.com/rezzminator/cache-live-control/compare/cache-live-control--v0.4.0...cache-live-control--v0.4.1
[0.4.0]: https://github.com/rezzminator/cache-live-control/compare/cache-live-control--v0.3.1...cache-live-control--v0.4.0
[0.3.1]: https://github.com/rezzminator/cache-live-control/compare/cache-live-control--v0.3.0...cache-live-control--v0.3.1
[0.3.0]: https://github.com/rezzminator/cache-live-control/compare/cache-live-control--v0.2.0...cache-live-control--v0.3.0
[0.2.0]: https://github.com/rezzminator/cache-live-control/compare/cache-live-control--v0.1.0...cache-live-control--v0.2.0
[0.1.0]: https://github.com/rezzminator/cache-live-control/releases/tag/cache-live-control--v0.1.0
