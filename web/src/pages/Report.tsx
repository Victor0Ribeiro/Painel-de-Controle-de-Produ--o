import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { classifyScan, groupCode } from '../../../server/domain/codes.ts';
import { QrScanner } from '../components/QrScanner.tsx';
import { ReportForm, useStepByCode } from '../components/ReportDialog.tsx';
import { Icon } from '../components/icons.tsx';
import { ErrorBox, Loading, PageHeader, StatusBadge } from '../components/ui.tsx';
import { fmtQty } from '../format.ts';

/** What the QR of a step opens on the phone (/apontar/<14 dígitos>): the step summary and the report form. */
export default function Report() {
  const { code = '' } = useParams();
  const scan = classifyScan(code);
  if (scan.kind !== 'step') {
    return (
      <>
        <PageHeader title="Apontamento" />
        <section className="card">
          <p className="error-box" style={{ margin: 0 }}>{scan.kind === 'invalid' ? scan.reason : 'Este código não é de uma etapa.'}</p>
          <div className="page-actions" style={{ marginTop: 12 }}>
            <Link to="/ler-qr" className="btn btn-primary btn-lg"><Icon name="qr" size={18} /> Ler outro QR</Link>
          </div>
        </section>
      </>
    );
  }
  return <StepReport key={scan.code} code={scan.code} />;
}

function StepReport({ code }: { code: string }) {
  const { state, error } = useStepByCode(code);
  const [done, setDone] = useState<string | null>(null);

  if (done) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 32 }}>
        <Icon name="check" size={40} />
        <h2>{done}</h2>
        <p className="muted">Pode ler o próximo QR.</p>
        <div className="page-actions" style={{ justifyContent: 'center' }}>
          <Link to="/ler-qr" className="btn btn-primary btn-lg"><Icon name="qr" size={18} /> Ler outro QR</Link>
        </div>
      </div>
    );
  }

  const op = state?.op;
  return (
    <>
      <PageHeader title={op ? op.process_name : 'Apontamento'} subtitle={state ? `${state.order.number} · ${state.order.item_code} ${state.order.item_description}` : `Etapa ${groupCode(code)}`} />
      <ErrorBox error={error} />
      {error && <p><Link to="/ler-qr" className="btn btn-lg"><Icon name="qr" size={18} /> Ler outro QR</Link></p>}
      <Loading show={!state && !error} />
      {state && op && (
        <section className="card">
          {op.status === 'CONCLUIDA' || state.order.status === 'CONCLUIDA' || state.order.status === 'CANCELADA' ? (
            <p>Esta etapa não recebe mais apontamento: <StatusBadge status={op.status === 'CONCLUIDA' ? op.status : state.order.status} />
              {' '}({fmtQty(op.qty_done)} boas, {fmtQty(op.qty_scrap)} refugo).</p>
          ) : op.waiting_for.length > 0 || op.missing_materials.length > 0 ? (
            <p className="error-box" style={{ margin: 0 }}>
              {op.waiting_for.length > 0 ? `Aguardando peças de: ${op.waiting_for.join(', ')}. ` : ''}
              {op.missing_materials.length > 0 ? `Material ainda não separado na entrada do posto: ${op.missing_materials.join(', ')}. A etapa fica bloqueada até a separação.` : ''}
            </p>
          ) : (
            <ReportForm big order={state.order} op={op} onDone={() => setDone(`${op.process_name} apontada`)} />
          )}
          <p className="muted small" style={{ marginTop: 12 }}><Link to={`/ordens/${state.order.id}`}>Ver a OP completa</Link></p>
        </section>
      )}
    </>
  );
}

/**
 * Universal reader (/ler-qr): step of an OP, license plate or location.
 * Works on iPhone and Android; the code can also be typed (spaces are ignored).
 */
export function ScanQr() {
  const navigate = useNavigate();
  const [manual, setManual] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const open = (text: string) => {
    const scan = classifyScan(text);
    if (scan.kind === 'step') navigate(`/apontar/${scan.code}`);
    else if (scan.kind === 'plate') navigate(`/placas/${scan.code}`);
    else if (scan.kind === 'location') navigate(`/enderecos/${scan.code}`);
    else if (scan.kind === 'order') navigate(`/ordens/${scan.id}`);
    else setProblem(scan.reason);
  };

  return (
    <>
      <PageHeader title="Ler QR" subtitle="Etapa da OP, placa de licença ou endereço: aponte a câmera para o QR." />
      <section className="card">
        <QrScanner onScan={open} />
        {problem && <p className="error-box" style={{ marginTop: 12 }}>{problem}</p>}
        <form className="page-actions" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); if (manual.trim()) open(manual); }}>
          <input className="input input-lg num" placeholder="Ou digite: etapa (14 dígitos), placa (11) ou endereço" value={manual}
            onChange={(e) => { setManual(e.target.value); setProblem(null); }} autoCapitalize="characters" />
          <button type="submit" className="btn btn-primary btn-lg" disabled={!manual.trim()}>Abrir</button>
        </form>
      </section>
    </>
  );
}
