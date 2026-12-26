import { useState } from 'react';
import { useAction } from '../hooks/util';
import { api } from '../lib/api';
import { load, save } from '../lib/storage';
import { toast } from '../lib/store';
import type { Session } from '../types';
import { PromptBox, useAttachments } from './PromptBox';
import { Alert, Button, IconButton } from './ui';

export function Composer({ session, onOptions, modeLabel }: { session: Session; onOptions: () => void; modeLabel: string }) {
  const draftKey = `draft.${session.id}`;
  const [text, setText] = useState(() => load(draftKey) ?? '');
  const attachments = useAttachments();
  const { run, busy, error } = useAction();
  const interrupt = useAction();
  const offline = session.state === 'offline';
  const working = session.state === 'running' || session.state === 'waiting' || session.state === 'starting';
  const empty = !text.trim() && attachments.items.length === 0;

  const change = (value: string) => {
    setText(value);
    save(draftKey, value);
  };

  const send = async () => {
    if (empty || offline || attachments.loading) return;
    const images = attachments.items.map((item) => item.payload);
    // The text is only cleared once the server accepted it.
    const sent = await run(() => api.post(`/api/sessions/${session.id}/message`, { text: text.trim(), ...(images.length ? { images } : {}) }));
    if (!sent) return;
    change('');
    attachments.clear();
    if (working) toast('Mensaje en cola: Claude lo lee al terminar este turno.');
  };

  return (
    <div className="composer">
      {error && <Alert>No se envió. {error}</Alert>}
      {interrupt.error && <Alert>{interrupt.error}</Alert>}
      {offline && <p className="composer-note">{session.device_name} está desconectado. Podés dejar escrito el mensaje y mandarlo cuando vuelva.</p>}
      <PromptBox label="Mensaje para Claude" value={text} onChange={change} attachments={attachments} readOnly={busy !== null}
        placeholder={working ? 'Sumá algo para el próximo turno' : 'Escribile a Claude'} onSubmit={() => void send()}>
        <button type="button" className="mode-btn" onClick={onOptions}>{modeLabel}</button>
        <span className="spacer" />
        {working && (
          <Button icon="stop" busy={interrupt.busy !== null} onClick={() => void interrupt.run(() => api.post(`/api/sessions/${session.id}/interrupt`))}>Interrumpir</Button>
        )}
        <IconButton icon="send" label={busy ? 'Enviando' : 'Enviar'} className="send-btn" aria-busy={busy !== null || undefined}
          disabled={empty || offline || busy !== null || attachments.loading} onClick={() => void send()} />
      </PromptBox>
    </div>
  );
}
