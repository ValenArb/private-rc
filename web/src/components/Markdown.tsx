import { memo, useRef, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { safeExternalUrl } from '../lib/redirect';
import { copyText, IconButton } from './ui';

function CodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  return (
    <div className="code-block">
      <pre ref={ref} tabIndex={0}>{children}</pre>
      <IconButton icon="copy" label="Copiar código" onClick={() => void copyText(ref.current?.textContent ?? '')} />
    </div>
  );
}

function ExternalLink({ href, children }: { href?: string; children?: ReactNode }) {
  const url = safeExternalUrl(href);
  if (!url) return <span className="plain-link" title={href}>{children}</span>;
  return <a href={url} target="_blank" rel="noopener noreferrer">{children}</a>;
}

const components: Components = {
  a: ({ href, children }) => <ExternalLink href={href}>{children}</ExternalLink>,
  // Never loaded: a remote image would tell its server when and where this is read.
  img: ({ src, alt }) => <ExternalLink href={typeof src === 'string' ? src : undefined}>[Imagen{alt ? `: ${alt}` : ''}]</ExternalLink>,
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  table: ({ children }) => <div className="table-scroll" tabIndex={0}><table>{children}</table></div>,
  h1: ({ children }) => <h3>{children}</h3>,
  h2: ({ children }) => <h3>{children}</h3>,
  h3: ({ children }) => <h4>{children}</h4>,
};

const plugins = [remarkGfm];

/** Raw HTML is shown as text (react-markdown's default without rehype-raw). */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={plugins} components={components} urlTransform={(url) => url}>{text}</ReactMarkdown>
    </div>
  );
});
