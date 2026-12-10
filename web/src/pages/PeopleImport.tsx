import { useState } from 'react';
import type { ImportResult } from '../../../server/domain/people.ts';
import { api } from '../api.ts';
import { attempt, ErrorBox } from '../components/ui.tsx';

/** Reads a local file as base64 (without the data: prefix). */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
    reader.readAsDataURL(file);
  });
}

const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Imports the dashv2 workbook (funcionarios.xlsx): preview first, then confirm. */
export default function PeopleImport({ onImported }: { onImported: () => void }) {
  const [file, setFile] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = async (picked: File | undefined) => {
    setPreview(null);
    setError(null);
    setFile(null);
    if (!picked) return;
    if (picked.size > MAX_FILE_BYTES) {
      setError('Arquivo grande demais (máximo 5 MB).');
      return;
    }
    setBusy(true);
    try {
      const content = await readBase64(picked);
      setFile(content);
      setPreview(await api.post<ImportResult>('/people/import', { file: content, dryRun: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!file) return;
    setBusy(true);
    const done = await attempt(() => api.post<ImportResult>('/people/import', { file }), 'Planilha importada');
    setBusy(false);
    if (done) {
      setPreview(null);
      setFile(null);
      onImported();
    }
  };

  return (
    <section className="card">
      <h2>Importar do dashboard de colaboradores</h2>
      <p className="muted">
        Envie a planilha <span className="mono">funcionarios.xlsx</span> (abas Funcionarios, Setores e Habilidades). As pessoas são
        encontradas pelo crachá: quem já existe é atualizado, quem não existe é criado com o perfil Produção e sem PIN.
      </p>
      <input type="file" accept=".xlsx" disabled={busy} onChange={(e) => void choose(e.target.files?.[0])} />
      <ErrorBox error={error} />
      {busy && <p className="muted">Lendo a planilha…</p>}
      {preview && (
        <div style={{ marginTop: 16 }}>
          <h3>Prévia (nada foi gravado ainda)</h3>
          <ul>
            <li>{preview.created} pessoas novas e {preview.updated} atualizadas</li>
            <li>{preview.sectors} setores novos e {preview.skills} habilidades novas</li>
            <li>{preview.scores} notas</li>
          </ul>
          {preview.warnings.length > 0 && (
            <div className="gate"><div><strong>Atenção</strong><ul style={{ margin: 0 }}>{preview.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div></div>
          )}
          <button type="button" className="btn btn-primary" style={{ marginTop: 12 }} disabled={busy} onClick={() => void confirm()}>Confirmar importação</button>
        </div>
      )}
    </section>
  );
}
