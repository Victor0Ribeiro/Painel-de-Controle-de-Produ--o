import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ReportForm, useStep } from '../components/ReportDialog.tsx';
import { Icon } from '../components/icons.tsx';
import { ErrorBox, Loading, PageHeader, StatusBadge } from '../components/ui.tsx';
import { fmtQty } from '../format.ts';

/** What the QR of a step opens on the phone: the step summary and the report form, big and simple. */
export default function Report() {
  const { id } = useParams();
  const operationId = Number(id);
  const { state, error } = useStep(operationId);
  const [done, setDone] = useState<string | null>(null);

  if (done) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 32 }}>
        <Icon name="check" size={40} />
        <h2>{done}</h2>
        <p className="muted">Pode ler o próximo QR.</p>
        <div className="page-actions" style={{ justifyContent: 'center' }}>
          <Link to="/ler-qr" className="btn btn-primary btn-lg"><Icon name="search" size={18} /> Ler outro QR</Link>
        </div>
      </div>
    );
  }

  const op = state?.op;
  return (
    <>
      <PageHeader title={op ? op.process_name : 'Apontamento'} subtitle={state ? `${state.order.number} · ${state.order.item_code} ${state.order.item_description}` : undefined} />
      <ErrorBox error={error} />
      <Loading show={!state && !error} />
      {state && op && (
        <section className="card">
          {op.status === 'CONCLUIDA' || state.order.status === 'CONCLUIDA' || state.order.status === 'CANCELADA' ? (
            <p>Esta etapa não recebe mais apontamento: <StatusBadge status={op.status === 'CONCLUIDA' ? op.status : state.order.status} />
              {' '}({fmtQty(op.qty_done)} produzidas, {fmtQty(op.qty_scrap)} refugo).</p>
          ) : op.waiting_for.length > 0 || op.missing_materials.length > 0 ? (
            <p className="error-box" style={{ margin: 0 }}>
              {op.waiting_for.length > 0 ? `Aguardando peças de: ${op.waiting_for.join(', ')}. ` : ''}
              {op.missing_materials.length > 0 ? `Material ainda não separado: ${op.missing_materials.join(', ')}.` : ''}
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

interface Detector { detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue: string }>> }
type DetectorCtor = new (options: { formats: string[] }) => Detector;

/** In-app QR reader (Chrome/Android). Elsewhere, the phone's own camera app opens the QR link too. */
export function ScanQr() {
  const navigate = useNavigate();
  const video = useRef<HTMLVideoElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [manual, setManual] = useState('');
  const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;

  useEffect(() => {
    if (!Ctor) { setMessage('Este navegador não lê QR dentro do app. Use a câmera do celular direto no QR, ou digite o código da etapa abaixo.'); return; }
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const detector = new Ctor({ formats: ['qr_code'] });
    const scan = async () => {
      if (stopped || !video.current) return;
      try {
        const [code] = await detector.detect(video.current);
        const match = code?.rawValue.match(/\/apontar\/(\d+)/);
        if (match) { navigate(`/apontar/${match[1]}`); return; }
      } catch { /* frame not ready yet */ }
      timer = window.setTimeout(() => void scan(), 300);
    };
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment' } })
      .then((s) => {
        stream = s;
        if (video.current) { video.current.srcObject = s; void video.current.play(); void scan(); }
      })
      .catch(() => setMessage('Sem acesso à câmera. Permita a câmera para este site ou digite o código da etapa.'));
    return () => { stopped = true; window.clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [Ctor, navigate]);

  return (
    <>
      <PageHeader title="Ler QR da etapa" subtitle="Aponte a câmera para o QR impresso na OP." />
      <section className="card">
        {Ctor && <video ref={video} className="scan-video" muted playsInline />}
        {message && <p className="muted">{message}</p>}
        <form className="page-actions" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); if (/^\d+$/.test(manual)) navigate(`/apontar/${manual}`); }}>
          <input className="input input-lg num" inputMode="numeric" placeholder="Código da etapa" value={manual} onChange={(e) => setManual(e.target.value.replace(/\D/g, ''))} />
          <button type="submit" className="btn btn-primary btn-lg" disabled={!manual}>Abrir</button>
        </form>
      </section>
    </>
  );
}
