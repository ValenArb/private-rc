import { useEffect, useMemo, useState } from 'react';
import { useAction } from '../hooks/util';
import { countLines, plural, revealHidden } from '../lib/text';
import { collectAnswers, describeTool, parseQuestions, toolLabel, type Choice } from '../lib/tools';
import type { PermissionRequest } from '../types';
import { DiffView } from './DiffView';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { Extras } from './ToolCard';
import { Alert, Button } from './ui';

export interface Decision {
  behavior: 'allow' | 'deny';
  always?: boolean;
  message?: string;
  answers?: Record<string, string | string[]>;
}

interface Props {
  request: PermissionRequest;
  position: number;
  total: number;
  onMove: (step: number) => void;
  onDecide: (decision: Decision) => Promise<void>;
  /** Why it cannot be answered from here, if so. */
  blocked: string | null;
}

/** A tap meant for the previous card must not answer the one that just took its place. */
function useArmed(): boolean {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), 500);
    return () => clearTimeout(timer);
  }, []);
  return armed;
}

export function RequestCard({ request, position, total, onMove, onDecide, blocked }: Props) {
  const { run, busy, error } = useAction();
  const armed = useArmed();
  const decide = (decision: Decision, name: string) => void run(() => onDecide(decision), name);
  const shared = { request, decide, busy, locked: !armed || busy !== null, blocked: blocked !== null };
  const heading = request.kind === 'question' ? 'Claude te pregunta' : request.kind === 'plan' ? 'Plan para aprobar' : 'Claude pide permiso';
  return (
    <section className={`request request-${request.kind}`} aria-label={heading}>
      <header>
        <Icon name={request.kind === 'question' ? 'question' : request.kind === 'plan' ? 'checklist' : 'shield'} />
        <h2>{heading}</h2>
        {total > 1 && (
          <div className="request-pager">
            <button type="button" className="icon-btn" aria-label="Pedido anterior" disabled={position === 0} onClick={() => onMove(-1)}><Icon name="back" /></button>
            <span>{position + 1} de {total}</span>
            <button type="button" className="icon-btn" aria-label="Pedido siguiente" disabled={position === total - 1} onClick={() => onMove(1)}><Icon name="next" /></button>
          </div>
        )}
      </header>
      {request.kind === 'question' ? <QuestionBody {...shared} /> : request.kind === 'plan' ? <PlanBody {...shared} /> : <PermissionBody {...shared} />}
      {blocked && <p className="request-blocked">{blocked}</p>}
      {error && <Alert>{error}</Alert>}
    </section>
  );
}

interface BodyProps {
  request: PermissionRequest;
  decide: (decision: Decision, name: string) => void;
  busy: string | null;
  locked: boolean;
  blocked: boolean;
}

function DenyReason({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" className="link-btn" onClick={() => setOpen(true)}>{label}</button>;
  return (
    <label className="deny-reason">
      <span>Qué debería hacer en su lugar (se envía al rechazar)</span>
      <textarea autoFocus rows={2} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function PermissionBody({ request, decide, busy, locked, blocked }: BodyProps) {
  const [message, setMessage] = useState('');
  const view = useMemo(() => describeTool(request.tool_name, request.input), [request]);
  const { body } = view;
  const { description, ...extras } = view.extras;
  const about = [...new Set([description, request.description])].filter((item): item is string => typeof item === 'string' && item !== '');
  const text = body.kind === 'command' ? body.command : body.kind === 'json' ? JSON.stringify(request.input, null, 2) : '';
  const lines = body.kind === 'diff' ? body.diffs.reduce((n, diff) => n + diff.rows.length, 0) : countLines(text);
  return (
    <>
      <div className="request-scroll" tabIndex={0} role="group" aria-label="Lo que se va a hacer">
        <p className="request-what">
          <strong>{revealHidden(request.title || view.label)}</strong>
          <span className="tag">{revealHidden(toolLabel(request.tool_name))}</span>
          {lines > 8 && <span className="tag">{plural(lines, 'línea', 'líneas')}</span>}
        </p>
        {about.map((item) => <p key={item} className="request-about">{revealHidden(item)}</p>)}
        {body.kind === 'command' && <pre className="command">{revealHidden(text)}</pre>}
        {body.kind === 'json' && <pre>{revealHidden(text)}</pre>}
        {body.kind === 'diff' && (
          <>
            <p className="path">{revealHidden(body.path)}</p>
            {body.overwrites && <p className="hint">Es el contenido completo: si el archivo ya existe, lo reemplaza.</p>}
            <DiffView diffs={body.diffs} full />
          </>
        )}
        {(body.kind === 'target' || body.kind === 'prompt' || body.kind === 'todos') && <pre>{revealHidden(JSON.stringify(request.input, null, 2))}</pre>}
        {(body.kind === 'command' || body.kind === 'diff') && Object.keys(extras).length > 0 && <Extras values={extras} format={revealHidden} />}
      </div>
      {!blocked && (
        <footer>
          <DenyReason value={message} onChange={setMessage} label="Rechazar con un mensaje…" />
          <div className="request-actions">
            <Button variant="primary" icon="check" disabled={locked} busy={busy === 'allow'} onClick={() => decide({ behavior: 'allow' }, 'allow')}>Permitir</Button>
            <Button variant="danger" icon="close" disabled={locked} busy={busy === 'deny'}
              onClick={() => decide({ behavior: 'deny', message: message.trim() || undefined }, 'deny')}>Rechazar</Button>
            {request.can_always && (
              <Button className="span-all" disabled={locked} busy={busy === 'always'} onClick={() => decide({ behavior: 'allow', always: true }, 'always')}>
                Permitir siempre en esta sesión
              </Button>
            )}
          </div>
        </footer>
      )}
    </>
  );
}

function PlanBody({ request, decide, busy, locked, blocked }: BodyProps) {
  const [message, setMessage] = useState('');
  const plan = typeof request.input.plan === 'string' ? request.input.plan : '';
  const { plan: _shown, ...extras } = request.input;
  return (
    <>
      <div className="request-scroll" tabIndex={0} role="group" aria-label="Plan propuesto">
        {plan ? <Markdown text={plan} /> : <p>{request.description || 'Claude terminó de planificar. Leé la propuesta en la conversación antes de aprobar.'}</p>}
        {Object.keys(extras).length > 0 && <Extras values={extras} format={revealHidden} />}
      </div>
      {!blocked && (
        <footer>
          <DenyReason value={message} onChange={setMessage} label="Pedir cambios al plan…" />
          <div className="request-actions">
            <Button variant="primary" icon="check" disabled={locked} busy={busy === 'allow'} onClick={() => decide({ behavior: 'allow' }, 'allow')}>Aprobar plan</Button>
            <Button disabled={locked} busy={busy === 'deny'}
              onClick={() => decide({ behavior: 'deny', message: message.trim() || undefined }, 'deny')}>Seguir planificando</Button>
          </div>
        </footer>
      )}
    </>
  );
}

const noChoice: Choice = { selected: [], other: '', useOther: false };

function QuestionBody({ request, decide, busy, locked, blocked }: BodyProps) {
  const questions = useMemo(() => parseQuestions(request.input), [request]);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const answers = collectAnswers(questions, choices);
  const update = (question: string, patch: Partial<Choice>) =>
    setChoices((all) => ({ ...all, [question]: { ...(all[question] ?? noChoice), ...patch } }));

  return (
    <form className="request-form" onSubmit={(event) => { event.preventDefault(); if (answers && !locked) decide({ behavior: 'allow', answers }, 'allow'); }}>
      <div className="request-scroll">
        {questions.length === 0 && <pre>{revealHidden(JSON.stringify(request.input, null, 2))}</pre>}
        {questions.map(({ question, header, options, multiSelect }, index) => {
          const choice = choices[question] ?? noChoice;
          const type = multiSelect ? 'checkbox' : 'radio';
          const name = `${request.request_id}-${index}`;
          return (
            <fieldset key={index} className="question" disabled={blocked || busy !== null}>
              <legend>
                {header && <span className="tag">{header}</span>}
                {question}
                {multiSelect && <span className="hint"> Podés elegir varias.</span>}
              </legend>
              {options.map((option) => (
                <label key={option.label} className="option">
                  <input type={type} name={name} checked={choice.selected.includes(option.label)}
                    onChange={() => update(question, multiSelect
                      ? { selected: choice.selected.includes(option.label) ? choice.selected.filter((item) => item !== option.label) : [...choice.selected, option.label] }
                      : { selected: [option.label], useOther: false })} />
                  <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
                </label>
              ))}
              <label className="option">
                <input type={type} name={name} checked={choice.useOther}
                  onChange={() => update(question, multiSelect ? { useOther: !choice.useOther } : { useOther: true, selected: [] })} />
                <span><strong>Otra respuesta</strong></span>
              </label>
              {choice.useOther && (
                <textarea rows={2} autoFocus aria-label={`Otra respuesta para: ${question}`} placeholder="Escribí tu respuesta"
                  value={choice.other} onChange={(event) => update(question, { other: event.target.value })} />
              )}
            </fieldset>
          );
        })}
      </div>
      {!blocked && (
        <footer>
          <div className="request-actions">
            <Button type="submit" variant="primary" icon="send" disabled={locked || !answers} busy={busy === 'allow'}>Responder</Button>
            <Button disabled={locked} busy={busy === 'deny'} onClick={() => decide({ behavior: 'deny' }, 'deny')}>No responder</Button>
          </div>
        </footer>
      )}
    </form>
  );
}
