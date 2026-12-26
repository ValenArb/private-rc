import { describe, expect, it } from 'vitest';
import { buildTimeline, emptyLog, hasGap, mergeEvents, pendingRequests, reduceLog, type EventLog } from '../src/lib/events';
import type { EventData, EventType, SessionEvent } from '../src/types';

const ev = <T extends EventType>(seq: number, type: T, data: Partial<EventData[T]> = {}) =>
  ({ session_id: 's', seq, at: '2026-01-01T00:00:00Z', type, data }) as unknown as SessionEvent;
const note = (seq: number) => ev(seq, 'notice', { level: 'info', text: String(seq) });
const seqs = (log: { events: SessionEvent[] }) => log.events.map((event) => event.seq);
const latest = (...events: SessionEvent[]): EventLog => reduceLog(emptyLog, { type: 'latest', events, hasOlder: false });

describe('merge', () => {
  it('drops duplicates and sorts', () => {
    expect(mergeEvents([note(2), note(4)], [note(3), note(4), note(3), note(1)]).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });
  it('keeps the same array when nothing is new', () => {
    const current = [note(1)];
    expect(mergeEvents(current, [note(1)])).toBe(current);
  });
});

describe('cursor', () => {
  it('does not advance past a gap until it is filled', () => {
    let log = reduceLog(latest(note(5)), { type: 'live', event: note(8) });
    expect([log.cursor, hasGap(log)]).toEqual([5, true]);
    log = reduceLog(log, { type: 'backfill', events: [note(6)], complete: false });
    expect(log.cursor).toBe(6);
    log = reduceLog(log, { type: 'backfill', events: [note(7), note(8)], complete: true });
    expect([log.cursor, hasGap(log), seqs(log)]).toEqual([8, false, [5, 6, 7, 8]]);
  });
  it('accepts a sequence with holes once the server says it is complete', () => {
    const log = reduceLog(reduceLog(latest(note(5)), { type: 'live', event: note(9) }), { type: 'backfill', events: [note(9)], complete: true });
    expect(log.cursor).toBe(9);
  });
  it('is not moved by older pages', () => {
    const log = reduceLog(latest(note(5)), { type: 'older', events: [note(3), note(4)], hasOlder: false });
    expect([log.cursor, seqs(log)]).toEqual([5, [3, 4, 5]]);
  });
  it('ignores a replayed event', () => {
    const log = latest(note(1));
    expect(reduceLog(log, { type: 'live', event: note(1) })).toBe(log);
  });
});

describe('streaming', () => {
  const delta = (text: string, message_id = 'm', kind: 'text' | 'thinking' = 'text') => ({ message_id, kind, text });
  it('joins deltas and replaces them with the final event', () => {
    let log = reduceLog(latest(note(1)), { type: 'deltas', deltas: [delta('Ho'), delta('la')] });
    expect(log.streams.map((s) => s.text)).toEqual(['Hola']);
    log = reduceLog(log, { type: 'live', event: ev(2, 'assistant_text', { message_id: 'm', text: 'Hola.' }) });
    expect(log.streams).toEqual([]);
    expect(reduceLog(log, { type: 'deltas', deltas: [delta('tarde')] })).toBe(log);
  });
  it('keeps thinking and text with the same id apart', () => {
    let log = reduceLog(latest(), { type: 'deltas', deltas: [delta('a', 'm', 'thinking'), delta('b')] });
    log = reduceLog(log, { type: 'live', event: ev(1, 'thinking', { message_id: 'm', text: 'a' }) });
    expect(log.streams.map((s) => s.key)).toEqual(['text:m']);
  });
  it('drops partial text on disconnection and at the end of the turn', () => {
    const log = reduceLog(latest(), { type: 'deltas', deltas: [delta('a')] });
    expect(reduceLog(log, { type: 'disconnected' }).streams).toEqual([]);
    expect(reduceLog(log, { type: 'live', event: ev(1, 'turn_end') }).streams).toEqual([]);
  });
});

describe('timeline', () => {
  const use = (seq: number, id: string, parent: string | null = null) => ev(seq, 'tool_use', { tool_use_id: id, name: 'Read', input: {}, parent_tool_use_id: parent });
  it('pairs results and nests subagent calls', () => {
    const items = buildTimeline([use(1, 'a'), use(2, 'b', 'a'), ev(3, 'tool_result', { tool_use_id: 'b' }), ev(4, 'tool_result', { tool_use_id: 'a' })]);
    expect(items).toHaveLength(1);
    const node = items[0]?.kind === 'tool' ? items[0].node : null;
    expect([node?.result?.seq, node?.children[0]?.result?.seq]).toEqual([4, 3]);
  });
  it('keeps calls and results whose other half is not loaded', () => {
    const items = buildTimeline([ev(5, 'tool_result', { tool_use_id: 'old' }), use(6, 'c', 'old')]);
    expect(items.map((item) => item.kind)).toEqual(['event', 'tool']);
    expect(items[1]?.kind === 'tool' && items[1].node.detached).toBe(true);
  });
});

describe('pending requests', () => {
  const ask = (seq: number, id: string) => ev(seq, 'permission_request', { request_id: id });
  it('joins listed and live ones, minus resolved and answered', () => {
    const live = [ask(5, 'b'), ask(6, 'c'), ev(7, 'permission_resolved', { request_id: 'b' }), ev(8, 'permission_resolved', { request_id: 'z' })];
    expect(pendingRequests([ask(1, 'a'), ask(2, 'z')], live, new Set(['c'])).map((r) => r.request_id)).toEqual(['a']);
  });
});
