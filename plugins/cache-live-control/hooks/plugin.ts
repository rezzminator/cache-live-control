import type { Register } from 'claude-code';
import { streamUntilAborted, untilAborted } from '../src/abort';
import { cacheState, cacheSessionStart, cacheTurnStart, cacheTurnStep, cacheTurnComplete, cachePromptSubmit, cacheSessionCompact, cacheSessionEnd, registerCache } from './cache-live-control';
import { keepwarmState, keepwarmSessionStart, keepwarmTurnStart, keepwarmTurnStep, keepwarmTurnComplete, keepwarmPromptSubmit, keepwarmSessionCompact, keepwarmSessionEnd, registerKeepwarm } from './keepwarm';

// Claude Code loads one hooks module per plugin (hooks.json `modules` holds at most one path) and refuses
// the same event registered twice under one matcher, so this file is that module. The seven events both
// features hook are registered once each, the TTL control outermost and keep-warm inside it, as two modules
// would chain; every other hook is registered by its own adapter (registerCache, registerKeepwarm). Every hook ends when its
// dispatch's signal aborts (untilAborted, streamUntilAborted).
export const register: Register = (on, options) => {
  const cache = cacheState(options), keep = keepwarmState(options);
  registerCache(on, cache);
  registerKeepwarm(on, keep);
  on('session.start', ($, e, next) => untilAborted(cacheSessionStart($, e, Object.assign((passed: typeof e) => keepwarmSessionStart($, passed, next, keep), next), cache), next.signal));
  on('prompt.submit', ($, e, next) => untilAborted(cachePromptSubmit($, e, Object.assign((passed: typeof e) => keepwarmPromptSubmit($, passed, next, keep), next), cache), next.signal));
  on('turn.start', ($, e, next) => untilAborted(cacheTurnStart($, e, Object.assign((passed: typeof e) => keepwarmTurnStart($, passed, next, keep), next), cache), next.signal));
  on('turn.complete', ($, e, next) => untilAborted(cacheTurnComplete($, e, Object.assign((passed: typeof e) => keepwarmTurnComplete($, passed, next, keep), next), cache), next.signal));
  // Matched on a message: over an empty conversation the hook stays out, as `next(e)` there is refused ("empty messages"), and Claude Code answers as with no plugin.
  on('session.compact', { messages: { role: ['user', 'assistant'] } }, ($, e, next) => untilAborted(cacheSessionCompact($, e, Object.assign((passed: typeof e) => keepwarmSessionCompact($, passed, next, keep), next), cache), next.signal));
  on('session.end', ($, e, next) => untilAborted(cacheSessionEnd($, e, Object.assign((passed: typeof e) => keepwarmSessionEnd($, passed, next, keep), next), cache), next.signal));
  on('turn.step', async function* ($, e, next) { return yield* streamUntilAborted(cacheTurnStep($, e, Object.assign((passed: typeof e) => keepwarmTurnStep($, passed, next, keep), next), cache), next.signal); });
};
