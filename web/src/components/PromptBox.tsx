import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MAX_IMAGES } from '../constants';
import { prepareImage, type Attachment } from '../lib/images';
import { Icon } from './Icon';
import { IconButton } from './ui';

export function useAttachments() {
  const [items, setItems] = useState<Attachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const current = useRef(items);
  current.current = items;
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      current.current.forEach((item) => URL.revokeObjectURL(item.preview));
    };
  }, []);

  const add = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    setLoading(true);
    const room = MAX_IMAGES - current.current.length;
    const added: Attachment[] = [];
    let problem = files.length > room ? `Se pueden mandar hasta ${MAX_IMAGES} imágenes por mensaje.` : null;
    for (const file of files.slice(0, Math.max(0, room))) {
      try {
        added.push(await prepareImage(file));
      } catch (reason) {
        problem = (reason as Error).message;
      }
    }
    if (!mounted.current) return added.forEach((item) => URL.revokeObjectURL(item.preview));
    setItems((all) => [...all, ...added].slice(0, MAX_IMAGES));
    setError(problem);
    setLoading(false);
  }, []);

  const remove = useCallback((id: string) => {
    setItems((all) => all.filter((item) => {
      if (item.id === id) URL.revokeObjectURL(item.preview);
      return item.id !== id;
    }));
    setError(null);
  }, []);

  const clear = useCallback(() => {
    current.current.forEach((item) => URL.revokeObjectURL(item.preview));
    setItems([]);
    setError(null);
  }, []);

  return { items, error, loading, add, remove, clear };
}

const imageFiles = (list: FileList | null | undefined) => [...(list ?? [])].filter((file) => file.type.startsWith('image/'));

/** On touch keyboards Enter is the only way to add a line, so it does not send. */
const enterSends = () => matchMedia('(hover: hover) and (pointer: fine)').matches;

export function PromptBox({ id, label, value, onChange, attachments, placeholder, readOnly, minRows = 1, onSubmit, children }: {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  attachments: ReturnType<typeof useAttachments>;
  placeholder: string;
  readOnly: boolean;
  minRows?: number;
  onSubmit?: () => void;
  children?: ReactNode;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const element = area.current!;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [value]);

  return (
    <div
      className={`prompt ${dragging ? 'is-dragging' : ''}`}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (!readOnly) void attachments.add(imageFiles(event.dataTransfer.files));
      }}
    >
      {attachments.items.length > 0 && (
        <ul className="previews">
          {attachments.items.map((item) => (
            <li key={item.id}>
              <img src={item.preview} alt={item.name} />
              {item.resized && <span className="tag">achicada</span>}
              <button type="button" aria-label={`Quitar ${item.name}`} disabled={readOnly} onClick={() => attachments.remove(item.id)}><Icon name="close" /></button>
            </li>
          ))}
        </ul>
      )}
      {attachments.error && <p className="field-error" role="alert">{attachments.error}</p>}
      <textarea
        ref={area}
        id={id}
        aria-label={label}
        rows={minRows}
        value={value}
        placeholder={placeholder}
        readOnly={readOnly}
        enterKeyHint={onSubmit && enterSends() ? 'send' : 'enter'}
        onChange={(event) => onChange(event.target.value)}
        onPaste={(event) => {
          const files = imageFiles(event.clipboardData.files);
          if (files.length === 0) return;
          event.preventDefault();
          void attachments.add(files);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || !onSubmit) return;
          if (!enterSends() && !event.ctrlKey && !event.metaKey) return;
          event.preventDefault();
          onSubmit();
        }}
      />
      <div className="prompt-bar">
        <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(event) => {
          void attachments.add([...(event.target.files ?? [])]);
          event.target.value = '';
        }} />
        <IconButton icon="image" label="Adjuntar imágenes" disabled={readOnly || attachments.loading || attachments.items.length >= MAX_IMAGES} onClick={() => picker.current?.click()} />
        {attachments.loading && <span className="hint" role="status">Preparando…</span>}
        {children}
      </div>
    </div>
  );
}
