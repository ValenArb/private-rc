import { collapseContext, type DiffRow, type FileDiff } from '../lib/diff';
import { revealHidden } from '../lib/text';

const SIGN: Record<DiffRow['type'], string> = { add: '+', del: '−', ctx: '', skip: '⋯', note: '' };

/** `full` shows every line and any hidden character: used when approving. */
export function DiffView({ diffs, full = false }: { diffs: FileDiff[]; full?: boolean }) {
  return (
    <div className="diffs">
      {diffs.map((diff, index) => (
        <div key={index} className="diff" role="group" tabIndex={0}
          aria-label={`${diffs.length > 1 ? `Cambio ${index + 1} de ${diffs.length}: ` : ''}${diff.added} líneas agregadas, ${diff.removed} quitadas`}>
          {diffs.length > 1 && <p className="diff-title">Cambio {index + 1} de {diffs.length}</p>}
          <table>
            <tbody>
              {(full ? diff.rows : collapseContext(diff.rows)).map((row, i) => (
                <tr key={i} className={`diff-${row.type}`}>
                  <td className="diff-line">{row.newLine ?? row.oldLine ?? ''}</td>
                  <td className="diff-sign">{SIGN[row.type]}</td>
                  <td className="diff-text">{(full ? revealHidden(row.text) : row.text) || ' '}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
