import { expect, test } from 'vitest';
import { metaRow, rowLevel, type LogRow } from '../../plugins/cache-live-control/src/keepwarm/log.ts';
const base = { at: 1, epoch: 1, ttl: '5m', ttlSource: 'assumed', context: 50000, spent: 0 } as const;
const item = [{ id: 'a', kind: 'agent' }];
// A no-op row (no wait or poke standing) is written nowhere; a standing condition at most once a session; the load row is debug.
test.each([
  { name: 'a step ending no wait', row: { event: 'step', items: [], reason: 'busy' }, standing: false, skipped: false, level: null },
  { name: 'a step ending a wait', row: { event: 'step', items: [], reason: 'busy' }, standing: true, skipped: false, level: 'debug' },
  { name: 'a step over items', row: { event: 'step', items: item, reason: 'eligible' }, standing: true, skipped: false, level: 'info' },
  { name: 'a step that spent', row: { event: 'step', items: [], reason: 'busy', spent: 3 }, standing: true, skipped: false, level: 'info' },
  { name: 'a warm', row: { event: 'poke', items: item, reason: 'eligible', spent: 3 }, standing: true, skipped: false, level: 'info' },
  { name: 'a sub-agent step with no wait', row: { kind: 'subagent', agentId: 's', event: 'step', items: item, reason: 'eligible' }, standing: false, skipped: false, level: null },
  { name: 'a cancel ending nothing', row: { event: 'cancel', items: [], reason: 'busy' }, standing: false, skipped: false, level: null },
  { name: 'a cancel ending a wait', row: { event: 'cancel', items: [], reason: 'busy' }, standing: true, skipped: false, level: 'info' },
  { name: 'a decision with nothing pending', row: { event: 'decision', items: [], reason: 'nothing-pending' }, standing: true, skipped: false, level: null },
  { name: 'a nothing-pending decision over items', row: { event: 'decision', items: item, reason: 'nothing-pending' }, standing: true, skipped: false, level: 'info' },
  { name: 'an eligible decision', row: { event: 'decision', items: item, reason: 'eligible' }, standing: false, skipped: false, level: 'info' },
  { name: 'a first skipped compaction', row: { event: 'compact', items: [], trigger: 'auto', outcome: 'skipped' }, standing: true, skipped: false, level: 'debug' },
  { name: 'a later skipped compaction', row: { event: 'compact', items: [], trigger: 'auto', outcome: 'skipped' }, standing: true, skipped: true, level: null },
  { name: 'an installed compaction after a skipped one', row: { event: 'compact', items: [], trigger: 'auto', outcome: 'installed' }, standing: true, skipped: true, level: 'info' },
  { name: 'the load row', row: { event: 'LOADED', items: [], reason: 'idle' }, standing: true, skipped: false, level: 'debug' },
  { name: 'a failed agent list', row: { event: 'agent-list-failed', items: [], reason: 'idle' }, standing: false, skipped: false, level: 'error' },
  { name: 'a failed poke', row: { event: 'decision', items: [], reason: 'poke-failed' }, standing: false, skipped: false, level: 'error' },
  { name: 'an admission', row: { event: 'admit', items: item, reason: 'eligible' }, standing: false, skipped: false, level: 'info' },
])('$name is written at $level', ({ row, standing, skipped, level }) => {
  expect(rowLevel({ ...base, ...row } as LogRow, { standing, skippedWritten: skipped })).toBe(level);
});
test('a metadata row excludes arbitrary producer secrets', () => {
  const row = { at: 1, event: 'decision', epoch: 0, items: [{ id: 'a', kind: 'agent', label: 'sk-test-123' }], ttl: '5m', ttlSource: 'assumed', context: 50000, spent: 0, reason: 'eligible', secret: 'sk-test-123' } as unknown as LogRow;
  const actual = metaRow(row);
  expect(JSON.stringify(actual)).not.toContain('sk-test-123');
  expect(actual).toEqual({ at: 1, event: 'decision', epoch: 0, items: [{ id: 'a', kind: 'agent' }], ttl: '5m', ttlSource: 'assumed', context: 50000, spent: 0, reason: 'eligible' });
});
test('a row keeps the poke count of its wait, so a reached limit reads in the log', () => {
  const row = { at: 1, event: 'decision', epoch: 0, items: [], ttl: '5m', ttlSource: 'assumed', context: 50000, spent: 0, reason: 'poke-limit', pokes: { count: 4, max: 4, extra: 1 }, stray: '5m' } as unknown as LogRow;
  expect(metaRow(row)).toEqual({ at: 1, event: 'decision', epoch: 0, items: [], ttl: '5m', ttlSource: 'assumed', context: 50000, spent: 0, reason: 'poke-limit', pokes: { count: 4, max: 4 } });
});
test('sub-agent metadata retains identity but never its prompt or label', () => {
  const row = { kind: 'subagent', agentId: 'child', at: 1, event: 'warm', epoch: 2, items: [{ id: 'work', kind: 'command', label: 'secret-label' }], ttl: '5m', ttlSource: 'assumed', context: 50000, spent: 1, text: 'secret-message' } as unknown as LogRow;
  const actual = metaRow(row); expect(actual).toMatchObject({ kind: 'subagent', agentId: 'child' });
  expect(JSON.stringify(actual)).not.toMatch(/secret-label|secret-message/);
});
