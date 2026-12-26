import { memo, useMemo, useState } from 'react';
import type { ToolNode } from '../lib/events';
import { countLines, plural, stripAnsi } from '../lib/text';
import { describeTool, relativePath, type Todo } from '../lib/tools';
import { DiffView } from './DiffView';
import { Icon } from './Icon';
import { Markdown } from './Markdown';

export function TodoList({ todos }: { todos: Todo[] }) {
  const names = { pending: 'Pendiente', in_progress: 'En curso', completed: 'Hecha' };
  return (
    <ul className="todos">
      {todos.map((todo, index) => (
        <li key={index} className={`todo-${todo.status}`}>
          <span className="todo-box" aria-hidden="true">{todo.status === 'completed' && <Icon name="check" />}</span>
          <span className="sr-only">{names[todo.status]}: </span>
          <span>{todo.content}</span>
        </li>
      ))}
    </ul>
  );
}

export function ToolOutput({ text, isError, truncated }: { text: string; isError: boolean; truncated: boolean }) {
  const clean = useMemo(() => stripAnsi(text), [text]);
  return (
    <div className={isError ? 'tool-output is-error' : 'tool-output'}>
      <p className="tool-caption">{isError ? 'Error' : 'Resultado'}{clean && ` · ${plural(countLines(clean), 'línea', 'líneas')}`}</p>
      {clean ? <pre tabIndex={0}>{clean}</pre> : <p className="hint">Sin salida.</p>}
      {truncated && <p className="hint">El equipo recortó esta salida por ser muy larga.</p>}
    </div>
  );
}

/** One tool call with its result. Subagent calls are nested below. */
export const ToolCard = memo(function ToolCard({ node, root, live }: { node: ToolNode; root?: string; live: boolean }) {
  const { name, input } = node.use.data;
  const view = useMemo(() => describeTool(name, input), [name, input]);
  const [open, setOpen] = useState(view.body.kind === 'todos');
  const { result } = node;
  const failed = result?.data.is_error ?? false;
  const running = !result && live;
  const isPath = view.body.kind === 'diff' || name === 'Read';
  const target = isPath ? relativePath(view.target, root) : view.target;
  const extras = Object.keys(view.extras).length > 0;

  return (
    <div className={`tool ${failed ? 'is-failed' : ''} ${open ? 'is-open' : ''}`}>
      <button type="button" className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={view.icon} />
        <span className="tool-label">{view.label}</span>
        <span className="tool-target">{target.split('\n', 1)[0]}</span>
        {node.detached && <span className="tag">subagente</span>}
        {view.meta && <span className="tool-meta">{view.meta}</span>}
        {running ? <span className="spinner" role="img" aria-label="En curso" />
          : failed ? <span className="tool-failed">Falló</span>
            : <Icon name="next" className="chevron" />}
      </button>
      {open && (
        <div className="tool-body">
          {view.body.kind === 'command' && <pre className="command" tabIndex={0}>{view.body.command}</pre>}
          {view.body.kind === 'diff' && <><p className="path">{view.body.path}</p><DiffView diffs={view.body.diffs} /></>}
          {view.body.kind === 'todos' && <TodoList todos={view.body.todos} />}
          {view.body.kind === 'prompt' && <Markdown text={view.body.text} />}
          {view.body.kind === 'target' && <p className="path">{view.target}</p>}
          {view.body.kind === 'json' && <pre tabIndex={0}>{JSON.stringify(input, null, 2)}</pre>}
          {extras && view.body.kind !== 'todos' && <Extras values={view.extras} />}
          {result && (view.body.kind !== 'todos' || failed) && (
            <ToolOutput text={result.data.text} isError={failed} truncated={result.data.truncated} />
          )}
          {!result && !live && <p className="hint">Sin resultado registrado.</p>}
        </div>
      )}
      {node.children.length > 0 && (
        <div className="tool-children" role="group" aria-label="Pasos del subagente">
          {node.children.map((child) => <ToolCard key={child.use.seq} node={child} root={root} live={live && !result} />)}
        </div>
      )}
    </div>
  );
}, (a, b) => a.root === b.root && a.live === b.live && sameNode(a.node, b.node));

function sameNode(a: ToolNode, b: ToolNode): boolean {
  return a.use === b.use && a.result === b.result && a.detached === b.detached
    && a.children.length === b.children.length && a.children.every((child, i) => sameNode(child, b.children[i]!));
}

export function Extras({ values, format = (text) => text }: { values: Record<string, unknown>; format?: (text: string) => string }) {
  return (
    <dl className="extras">
      {Object.entries(values).map(([key, value]) => (
        <div key={key}>
          <dt>{format(key)}</dt>
          <dd>{format(typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? 'null')}</dd>
        </div>
      ))}
    </dl>
  );
}
