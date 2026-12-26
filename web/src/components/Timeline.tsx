import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { clock, dateTime, duration, money } from '../lib/format';
import { buildTimeline, type EventLog, type TimelineItem } from '../lib/events';
import { plural } from '../lib/text';
import { describeTool } from '../lib/tools';
import type { EventOf } from '../types';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { ToolCard, ToolOutput } from './ToolCard';
import { Alert, Button } from './ui';

function Thinking({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <div className="thinking">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="spark" />{streaming ? 'Pensando…' : 'Razonamiento'}<Icon name="next" className="chevron" />
      </button>
      {open && <Markdown text={text} />}
    </div>
  );
}

const ORIGIN = { app: '', terminal: 'desde la terminal', history: '' };

function UserMessage({ event }: { event: EventOf<'user_message'> }) {
  const { text, image_count, origin } = event.data;
  return (
    <div className="user-message">
      <h3 className="sr-only">Vos</h3>
      {text && <p>{text}</p>}
      {image_count > 0 && <p className="attached"><Icon name="image" />{plural(image_count, 'imagen adjunta', 'imágenes adjuntas')}</p>}
      <time dateTime={event.at} title={dateTime(event.at)}>{[ORIGIN[origin], clock(event.at)].filter(Boolean).join(' · ')}</time>
    </div>
  );
}

function TurnEnd({ data }: { data: EventOf<'turn_end'>['data'] }) {
  const facts = [duration(data.duration_ms), money(data.cost_usd)].filter(Boolean).join(' · ');
  if (data.is_error) {
    return (
      <Alert>
        <strong>{data.subtype === 'error_max_turns' ? 'Llegó al máximo de pasos permitidos.' : 'El turno terminó con un error.'}</strong>
        {data.result && <p className="pre-wrap">{data.result}</p>}
        <p className="hint">{[data.subtype, facts].filter(Boolean).join(' · ')}</p>
      </Alert>
    );
  }
  return <p className="turn-end"><span>{['Turno terminado', facts].filter(Boolean).join(' · ')}</span></p>;
}

function DecisionLine({ item }: { item: Extract<TimelineItem, { kind: 'decision' }> }) {
  const { behavior, always, by } = item.event.data;
  const { request } = item;
  const allowed = behavior === 'allow';
  let text: string;
  if (by === 'interrupt') text = 'Pedido cancelado al interrumpir';
  else if (by === 'timeout') text = 'El pedido venció sin respuesta';
  else if (request?.kind === 'question') text = allowed ? 'Respondiste la pregunta' : 'No respondiste la pregunta';
  else if (request?.kind === 'plan') text = allowed ? 'Aprobaste el plan' : 'Pediste seguir planificando';
  else if (by === 'agent') text = allowed ? 'Permitido automáticamente' : 'Rechazado automáticamente';
  else text = allowed ? (always ? 'Permitiste siempre en esta sesión' : 'Permitiste') : 'Rechazaste';
  const view = request?.kind === 'permission' ? describeTool(request.tool_name, request.input) : null;
  return (
    <p className={`decision ${allowed ? 'is-allowed' : 'is-denied'}`}>
      <Icon name={allowed ? 'check' : 'close'} />
      <span>{text}{view && <>: {view.label.toLowerCase()} <code>{view.target.split('\n', 1)[0]}</code></>}</span>
    </p>
  );
}

const Item = memo(function Item({ item, root, live }: { item: TimelineItem; root: string; live: boolean }) {
  if (item.kind === 'tool') return <ToolCard node={item.node} root={root} live={live} />;
  if (item.kind === 'decision') return <DecisionLine item={item} />;
  const { event } = item;
  switch (event.type) {
    case 'user_message':
      return <UserMessage event={event} />;
    case 'assistant_text':
      return <Markdown text={event.data.text} />;
    case 'thinking':
      return <Thinking text={event.data.text} />;
    case 'tool_result':
      return <div className="tool tool-orphan"><ToolOutput text={event.data.text} isError={event.data.is_error} truncated={event.data.truncated} /></div>;
    case 'turn_end':
      return <TurnEnd data={event.data} />;
    case 'notice':
      return <Alert tone={event.data.level}><span className="pre-wrap">{event.data.text}</span></Alert>;
  }
});

interface Props {
  log: EventLog;
  root: string;
  /** The session is working: calls without a result are still running. */
  live: boolean;
  activity: string | null;
  older: 'idle' | 'loading' | 'error';
  onLoadOlder: () => void;
}

const NEAR_BOTTOM = 80;
const NEAR_TOP = 400;

export function Timeline({ log, root, live, activity, older, onLoadOlder }: Props) {
  const items = useMemo(() => buildTimeline(log.events), [log.events]);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const before = useRef({ first: log.events[0]?.seq, last: log.events.at(-1)?.seq, height: 0 });

  const toBottom = useCallback(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, []);

  // Older events go in above: keep what the reader was looking at in place.
  useLayoutEffect(() => {
    const element = scroller.current!;
    const { first, last, height } = before.current;
    const newFirst = log.events[0]?.seq;
    const newLast = log.events.at(-1)?.seq;
    if (first !== undefined && newFirst !== undefined && newFirst < first) element.scrollTop += element.scrollHeight - height;
    else if (stick.current) toBottom();
    if (newLast !== last && !stick.current) setUnseen(true);
    before.current = { first: newFirst, last: newLast, height: element.scrollHeight };
  }, [items, log.events, log.streams, toBottom]);

  // The composer, a request or an expanded card can change heights without new events.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (stick.current) toBottom();
      before.current.height = scroller.current?.scrollHeight ?? 0;
    });
    observer.observe(scroller.current!);
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, [toBottom]);

  const onScroll = () => {
    const element = scroller.current!;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM;
    stick.current = atBottom;
    setAway(!atBottom);
    if (atBottom) setUnseen(false);
    if (element.scrollTop < NEAR_TOP && older === 'idle' && log.hasOlder) onLoadOlder();
  };

  return (
    <div className="timeline-wrap">
      <div className="timeline" ref={scroller} onScroll={onScroll} tabIndex={0} role="log" aria-label="Conversación" aria-live="off">
        <div className="timeline-content" ref={content}>
          {log.hasOlder && (
            <div className="older">
              <Button variant="ghost" busy={older === 'loading'} onClick={onLoadOlder}>
                {older === 'error' ? 'No se pudo cargar. Reintentar' : 'Ver mensajes anteriores'}
              </Button>
            </div>
          )}
          {items.length === 0 && log.streams.length === 0 && !activity && <p className="list-empty">Todavía no hay mensajes.</p>}
          {items.map((item) => <Item key={item.key} item={item} root={root} live={live} />)}
          {log.streams.map((stream) => (stream.kind === 'thinking'
            ? <Thinking key={stream.key} text={stream.text} streaming />
            : <Markdown key={stream.key} text={stream.text} />))}
          {activity && <p className="activity"><span className="pulse" aria-hidden="true" />{activity}</p>}
        </div>
      </div>
      {away && (
        <button type="button" className="to-bottom" onClick={() => { stick.current = true; toBottom(); }}>
          <Icon name="down" />{unseen ? 'Hay mensajes nuevos' : <span className="sr-only">Ir al final</span>}
        </button>
      )}
    </div>
  );
}
