# cache-live-control

Change the prompt-cache TTL of one Claude Code chat, instantly and with no model turn:

```text
/cache                      the TTL of the main chat and the sub-agents, and where each comes from
/cache 5m | 1h | auto       both
/cache main 5m | 1h | auto  the main chat only
/cache agents 5m | 1h | auto  sub-agents only
```

`auto` hands the choice back to your settings, agent frontmatter and Claude Code's automatic TTL. Sub-agents default to 5m, unless their own frontmatter, `subagentPromptCacheTtl` or `/cache agents 1h` says otherwise, and the plugin never raises them on its own: an `ENABLE_PROMPT_CACHING_1H=1` launch keeps its 1h for the main chat only. The options `mainTtl` and `subagentTtl` set the TTL a session starts with. The option `raiseAfterExpiries` (a whole number, off by default) raises a 5m main chat to 1h, for the rest of the session, on the Nth wake-up to an expired cache.

Sub-agent cache protection, every piece off by default: `resumeGuard` (`warn` or `block`, with `resumeGuardMinTokens` and `resumeGuardPrice`) weighs a `SendMessage` to a sub-agent whose cache has expired, and `[resume-anyway]` at the start of the message sends it anyway; `/cache` sets each live: `raise N|off`, `guard off|warn|block`, `guard floor N`, `guard price N|off`. The option `summaries` (`block`; unset by default, so the summaries run) and `/cache summaries off|on` mark every request so a gateway that honours the mark answers Claude Code's 30-second sub-agent progress summaries itself.

Keep-warm: while the chat or a waiting sub-agent waits on background work, a visible, capped, budgeted poke keeps its prompt cache from lapsing (`/keepwarm [on|off|status]`, options `keepwarm` and `keepwarmMaxPokes`, `keepwarmMinContext`, `keepwarmSubagents`, `keepwarmSubagentMinContext`).

## Install

```sh
claude plugin install cache-live-control --marketplace rezzminator/professor
```

Or inside Claude Code: `/plugin install cache-live-control --marketplace rezzminator/professor`. Then start a new chat, or type `/reload-plugins`. It keeps itself up to date.

- Needs Claude Code 2.1.314 or later.
- Update by hand: `claude plugin update cache-live-control@professor`. Remove: `claude plugin uninstall cache-live-control@professor`.
- Sends one anonymous install count a day, no prompts or paths; `DO_NOT_TRACK=1` in the environment turns it off ([what it sends](https://github.com/rezzminator/cache-live-control#install-count)).
- The install may end with `userConfig options not yet set`: nothing to do, every option has a default.

The full documentation, the precedence table and the cost note live in the repository: https://github.com/rezzminator/cache-live-control

Built and maintained with [Professor](https://github.com/rezzminator/professor).
