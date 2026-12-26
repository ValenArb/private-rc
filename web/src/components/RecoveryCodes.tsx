import { useState } from 'react';
import { Alert, Button, copyText } from './ui';

export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Códigos de recuperación de Private RC (${location.host})\nCada uno sirve una sola vez.\n\n${text}\n`], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'private-rc-codigos.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <div className="stack">
      <Alert tone="warning">Se muestran una sola vez. Guardalos fuera de este dispositivo: reemplazan al código de tu app de autenticación si la perdés, y cada uno sirve una vez.</Alert>
      <ul className="recovery-codes">{codes.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
      <div className="actions">
        <Button icon="copy" onClick={() => void copyText(text, 'Códigos copiados')}>Copiar</Button>
        <Button icon="download" onClick={download}>Descargar</Button>
      </div>
      <label className="check"><input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />Ya los guardé</label>
      <Button variant="primary" className="btn-block" disabled={!saved} onClick={onDone}>Listo</Button>
    </div>
  );
}
