import { useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  CAUSE_LABEL, CAUSES, defaultPriority, MAINTENANCE_TYPE_LABEL, MAINTENANCE_TYPES, PRIORITIES, PRIORITY_LABEL, URGENCIES,
  type Cause, type Machine, type MaintenanceDetail, type MaintenanceType, type Urgency,
} from '../../../server/domain/maintenance-types.ts';
import type { Sector } from '../../../server/domain/people.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { uploadMaintenancePhoto, UrgencyBadge } from '../components/MaintenanceUi.tsx';
import { attempt, ErrorBox, Field, PageHeader, toast, useLoad } from '../components/ui.tsx';

export interface TicketFields {
  machineId: number | null;
  sectorId: number | null;
  urgency: Urgency;
  type: MaintenanceType;
  priority: number | null;
  reportedCause: Cause;
  description: string;
  machineStopped?: boolean;
}

const URGENCY_HINT: Record<Urgency, string> = {
  SEGURANCA: 'Risco para pessoas: choque, vazamento, proteção quebrada…',
  PAROU_PRODUCAO: 'A máquina ou o posto não produz.',
  PRODUCAO_REDUZIDA: 'Produz, mas mais devagar ou com defeito.',
  SEGUE_PRODUZINDO: 'Dá para esperar a manutenção programar.',
};

/** Fields of a ticket, used to open and to edit. Priority (and "máquina parada") only for the maintenance team. */
export function TicketForm({ value, onChange, maintenance, showStopped }: {
  value: TicketFields;
  onChange: (next: TicketFields) => void;
  maintenance: boolean;
  showStopped?: boolean;
}) {
  const machines = useLoad(() => api.get<Machine[]>('/machines?active=1'), 'machines-active');
  const sectors = useLoad(() => api.get<Sector[]>('/sectors'), 'sectors');
  const [noMachine, setNoMachine] = useState(value.machineId === null && value.sectorId !== null);
  const [q, setQ] = useState('');
  const set = <K extends keyof TicketFields>(key: K, v: TicketFields[K]) => onChange({ ...value, [key]: v });
  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (machines.data ?? []).filter((m) => !term || `${m.code} ${m.name} ${m.sector_name ?? ''} ${m.workstation_name ?? ''}`.toLowerCase().includes(term));
  }, [machines.data, q]);
  const chosen = machines.data?.find((m) => m.id === value.machineId);

  return (
    <div className="stack" style={{ gap: 16 }}>
      <ErrorBox error={machines.error ?? sectors.error} />
      <div className="field">
        <span className="field-label">Máquina</span>
        <div className="chips">
          <button type="button" className={`chip ${!noMachine ? 'active' : ''}`} onClick={() => setNoMachine(false)}>É uma máquina</button>
          <button type="button" className={`chip ${noMachine ? 'active' : ''}`} onClick={() => { setNoMachine(true); onChange({ ...value, machineId: null }); }}>Não é máquina (predial, elétrica…)</button>
        </div>
        {!noMachine && (chosen ? (
          <div className="machine-chosen">
            <Icon name="wrench" size={16} />
            <span className="grow"><b>{chosen.code}</b> · {chosen.name} <span className="muted small">{[chosen.sector_name, chosen.workstation_name].filter(Boolean).join(' · ')}</span></span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => set('machineId', null)}>Trocar</button>
          </div>
        ) : (
          <>
            <input className="input" placeholder="Buscar por código, nome, setor ou bancada" value={q} onChange={(e) => setQ(e.target.value)} />
            <ul className="machine-options">
              {list.slice(0, 40).map((m) => (
                <li key={m.id}>
                  <button type="button" onClick={() => onChange({ ...value, machineId: m.id, sectorId: m.sector_id })}>
                    <span className="mono strong">{m.code}</span> <span className="grow">{m.name}</span>
                    <span className="muted small">{[m.sector_name, m.workstation_name].filter(Boolean).join(' · ')}</span>
                  </button>
                </li>
              ))}
              {machines.data && list.length === 0 && <li className="muted small" style={{ padding: 10 }}>Nenhuma máquina encontrada. Escolha “Não é máquina” e informe o setor.</li>}
            </ul>
          </>
        ))}
      </div>

      {noMachine && (
        <Field label="Setor">
          <select className="input" value={value.sectorId ?? ''} onChange={(e) => set('sectorId', e.target.value ? Number(e.target.value) : null)}>
            <option value="">Selecione</option>
            {(sectors.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
      )}

      <div className="field">
        <span className="field-label">Urgência</span>
        <div className="urgency-options">
          {URGENCIES.map((u) => (
            <label key={u} className={`urgency-option ${value.urgency === u ? 'is-on' : ''}`}>
              <input type="radio" name="urgency" checked={value.urgency === u} onChange={() => onChange({ ...value, urgency: u, priority: maintenance ? value.priority : null })} />
              <UrgencyBadge urgency={u} />
              <span className="small muted">{URGENCY_HINT[u]}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="form-grid">
        <Field label="Tipo de manutenção">
          <select className="input" value={value.type} onChange={(e) => set('type', e.target.value as MaintenanceType)}>
            {MAINTENANCE_TYPES.map((t) => <option key={t} value={t}>{MAINTENANCE_TYPE_LABEL[t]}</option>)}
          </select>
        </Field>
        <Field label="Motivo provável">
          <select className="input" value={value.reportedCause} onChange={(e) => set('reportedCause', e.target.value as Cause)}>
            {CAUSES.map((c) => <option key={c} value={c}>{CAUSE_LABEL[c]}</option>)}
          </select>
        </Field>
        {maintenance ? (
          <Field label="Prioridade">
            <select className="input" value={value.priority ?? defaultPriority(value.urgency)} onChange={(e) => set('priority', Number(e.target.value))}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
            </select>
          </Field>
        ) : (
          <Field label="Prioridade" hint="Definida pela urgência; a manutenção pode ajustar.">
            <input className="input" readOnly value={PRIORITY_LABEL[defaultPriority(value.urgency)]} />
          </Field>
        )}
      </div>
      {showStopped && maintenance && (
        <label className="row small"><input type="checkbox" checked={value.machineStopped ?? false} onChange={(e) => set('machineStopped', e.target.checked)} /> Máquina parada (conta prejuízo pelas horas paradas)</label>
      )}
      <Field label="Descrição do problema">
        <textarea className="input" rows={4} maxLength={4000} placeholder="O que aconteceu? Quando começou? Algum barulho, cheiro, alarme?"
          value={value.description} onChange={(e) => set('description', e.target.value)} />
      </Field>
    </div>
  );
}

/** Open a maintenance ticket. Anyone can; a machine QR opens this page with the machine already chosen. */
export default function MaintenanceNew() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const fromQr = Number(params.get('maquina')) || null;
  const [fields, setFields] = useState<TicketFields>({
    machineId: fromQr, sectorId: null, urgency: 'SEGUE_PRODUZINDO', type: 'CORRETIVA', priority: null, reportedCause: 'DESCONHECIDA', description: '',
  });
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const ready = fields.description.trim() !== '' && (fields.machineId !== null || fields.sectorId !== null);

  const submit = async () => {
    setBusy(true);
    const created = await attempt(() => api.post<MaintenanceDetail>('/maintenance', fields));
    if (created) {
      for (const file of photos) {
        await uploadMaintenancePhoto(created.id, file, 'ABERTURA').catch(() => toast(`A foto ${file.name} não foi enviada; envie de novo no chamado.`, 'error'));
      }
      toast(`Chamado ${created.number} aberto`);
      navigate(`/manutencao/${created.id}`);
    }
    setBusy(false);
  };

  return (
    <>
      <PageHeader title="Abrir chamado de manutenção" subtitle="A manutenção recebe na hora. Quanto mais detalhe e foto, mais rápido o atendimento." back={{ to: '/manutencao', label: 'Chamados' }} />
      <section className="card">
        <TicketForm value={fields} onChange={setFields} maintenance={can('maintenance.work')} />
        <div className="field" style={{ marginTop: 16 }}>
          <span className="field-label">Fotos (opcional)</span>
          <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => { setPhotos([...photos, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => fileInput.current?.click()}><Icon name="plus" size={14} /> Tirar ou escolher foto</button>
            {photos.map((f, i) => (
              <span key={`${f.name}-${i}`} className="chip">{f.name}<button type="button" className="btn-icon" style={{ width: 22, height: 22 }} aria-label={`Remover ${f.name}`} onClick={() => setPhotos(photos.filter((_, j) => j !== i))}><Icon name="x" size={12} /></button></span>
            ))}
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
          <button type="button" className="btn btn-primary" disabled={!ready || busy} onClick={() => void submit()}>{busy ? 'Abrindo…' : 'Abrir chamado'}</button>
        </div>
      </section>
    </>
  );
}
