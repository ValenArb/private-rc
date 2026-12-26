import type { Delta, EventOf, PermissionRequest, SessionEvent } from '../types';

export interface Stream {
  key: string;
  kind: 'text' | 'thinking';
  message_id: string;
  text: string;
}

export interface EventLog {
  /** Ascending and unique by seq. */
  events: SessionEvent[];
  /** Every event up to this seq (from the first loaded one) is here. New subscriptions start after it. */
  cursor: number;
  hasOlder: boolean;
  streams: Stream[];
}

export type LogAction =
  | { type: 'latest'; events: SessionEvent[]; hasOlder: boolean }
  | { type: 'older'; events: SessionEvent[]; hasOlder: boolean }
  /** A page requested with after=cursor. `complete` when the server has nothing newer. */
  | { type: 'backfill'; events: SessionEvent[]; complete: boolean }
  | { type: 'live'; event: SessionEvent }
  | { type: 'deltas'; deltas: Pick<Delta, 'message_id' | 'kind' | 'text'>[] }
  /** The connection dropped: partial texts can no longer be completed. */
  | { type: 'disconnected' };

export const emptyLog: EventLog = { events: [], cursor: 0, hasOlder: false, streams: [] };

export function mergeEvents(current: SessionEvent[], incoming: SessionEvent[]): SessionEvent[] {
  const known = new Set(current.map((event) => event.seq));
  const fresh: SessionEvent[] = [];
  for (const event of incoming) {
    if (known.has(event.seq)) continue;
    known.add(event.seq);
    fresh.push(event);
  }
  if (fresh.length === 0) return current;
  const last = current.at(-1);
  const ordered = fresh.every((event, i) => event.seq > (i === 0 ? (last?.seq ?? -Infinity) : fresh[i - 1]!.seq));
  const merged = [...current, ...fresh];
  return ordered ? merged : merged.sort((a, b) => a.seq - b.seq);
}

const streamKey = (kind: Stream['kind'], id: string) => `${kind}:${id}`;

function finalKey(event: SessionEvent): string | null {
  if (event.type === 'assistant_text') return streamKey('text', event.data.message_id);
  if (event.type === 'thinking') return streamKey('thinking', event.data.message_id);
  return null;
}

function settle(streams: Stream[], incoming: SessionEvent[]): Stream[] {
  if (streams.length === 0) return streams;
  if (incoming.some((event) => event.type === 'turn_end')) return [];
  const done = new Set(incoming.map(finalKey));
  const left = streams.filter((stream) => !done.has(stream.key));
  return left.length === streams.length ? streams : left;
}

const maxSeq = (events: SessionEvent[]) => events.at(-1)?.seq ?? 0;

export function reduceLog(log: EventLog, action: LogAction): EventLog {
  switch (action.type) {
    case 'latest': {
      const events = mergeEvents([], action.events);
      return { events, cursor: maxSeq(events), hasOlder: action.hasOlder, streams: [] };
    }
    case 'older':
      return { ...log, events: mergeEvents(log.events, action.events), hasOlder: action.hasOlder };
    case 'backfill': {
      const events = mergeEvents(log.events, action.events);
      const pageEnd = action.events.reduce((max, event) => Math.max(max, event.seq), log.cursor);
      return {
        ...log,
        events,
        cursor: action.complete ? Math.max(pageEnd, maxSeq(events)) : pageEnd,
        streams: settle(log.streams, action.events),
      };
    }
    case 'live': {
      const events = mergeEvents(log.events, [action.event]);
      if (events === log.events) return log;
      let cursor = log.cursor;
      for (const event of events) if (event.seq === cursor + 1) cursor = event.seq;
      return { ...log, events, cursor, streams: settle(log.streams, [action.event]) };
    }
    case 'deltas': {
      const finished = new Set(log.events.slice(-60).map(finalKey));
      let streams = log.streams;
      for (const { message_id, kind, text } of action.deltas) {
        const key = streamKey(kind, message_id);
        if (finished.has(key) || !text) continue;
        streams = streams.some((stream) => stream.key === key)
          ? streams.map((stream) => (stream.key === key ? { ...stream, text: stream.text + text } : stream))
          : [...streams, { key, kind, message_id, text }];
      }
      return streams === log.streams ? log : { ...log, streams };
    }
    case 'disconnected':
      return log.streams.length ? { ...log, streams: [] } : log;
  }
}

/** True when a live event arrived ahead of others that are still missing. */
export const hasGap = (log: EventLog) => maxSeq(log.events) > log.cursor;

export interface ToolNode {
  use: EventOf<'tool_use'>;
  result?: EventOf<'tool_result'>;
  children: ToolNode[];
  /** Belongs to a subagent whose own call is not loaded. */
  detached: boolean;
}

export type TimelineItem =
  | { kind: 'event'; key: number; event: EventOf<'user_message' | 'assistant_text' | 'thinking' | 'turn_end' | 'notice' | 'tool_result'> }
  | { kind: 'tool'; key: number; node: ToolNode }
  | { kind: 'decision'; key: number; event: EventOf<'permission_resolved'>; request?: PermissionRequest };

export function buildTimeline(events: SessionEvent[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  const tools = new Map<string, ToolNode>();
  const requests = new Map<string, PermissionRequest>();
  for (const event of events) {
    switch (event.type) {
      case 'tool_use': {
        const { tool_use_id, parent_tool_use_id } = event.data;
        const parent = parent_tool_use_id ? tools.get(parent_tool_use_id) : undefined;
        const node: ToolNode = { use: event, children: [], detached: Boolean(parent_tool_use_id) && !parent };
        tools.set(tool_use_id, node);
        if (parent) parent.children.push(node);
        else items.push({ kind: 'tool', key: event.seq, node });
        break;
      }
      case 'tool_result': {
        const node = tools.get(event.data.tool_use_id);
        if (node) node.result = event;
        else items.push({ kind: 'event', key: event.seq, event });
        break;
      }
      case 'permission_request':
        requests.set(event.data.request_id, event.data);
        break;
      case 'permission_resolved':
        items.push({ kind: 'decision', key: event.seq, event, request: requests.get(event.data.request_id) });
        break;
      default:
        items.push({ kind: 'event', key: event.seq, event });
    }
  }
  return items;
}

/** Unresolved requests, oldest first: those the server listed plus those seen live. */
export function pendingRequests(listed: SessionEvent[], events: SessionEvent[], answered: ReadonlySet<string>): PermissionRequest[] {
  const pending = new Map<string, PermissionRequest>();
  const resolved = new Set<string>();
  for (const event of mergeEvents(listed, events)) {
    if (event.type === 'permission_request') pending.set(event.data.request_id, event.data);
    else if (event.type === 'permission_resolved') resolved.add(event.data.request_id);
  }
  return [...pending.values()].filter(({ request_id }) => !resolved.has(request_id) && !answered.has(request_id));
}
