import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import type { Machine, MachinePart, MaintenanceSummary } from '../../../server/domain/maintenance-types.ts';
import type { Sector } from '../../../server/domain/people.ts';
import type { Workstation } from '../../../server/domain/resources.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { fmtMoney, MaintenanceStatusBadge, UrgencyBadge } from '../components/MaintenanceUi.tsx';
import { Qr } from '../components/Qr.tsx';
import { attempt, Drawer, Empty, ErrorBox, Field, ItemSearch, Modal, PageHeader, useLoad } from '../components/ui.tsx';
import { fmtDateTime, fmtQty } from '../format.ts';
import { usePrint } from '../usePrint.ts';

interface MachineForm {
  code: string; name: string; manufacturer: string; model: string; serialNumber: string;
  sectorId: number | null; workstationId: number | null; downtimeCostPerHour: string; hoursPerDay: string; notes: string; active: boolean;
}

const toForm = (m?: Machine): MachineForm => ({
  code: m?.code ?? '', name: m?.name ?? '', manufacturer: m?.manufacturer ?? '', model: m?.model ?? '', serialNumber: m?.serial_number ?? '',
  sectorId: m?.sector_id ?? null, workstationId: m?.workstation_id ?? null,
  downtimeCostPerHour: m?.downtime_cost_per_hour == null ? '' : String(m.downtime_cost_per_hour),
  hoursPerDay: String(m?.hours_per_day ?? 8), notes: m?.notes ?? '', active: m ? m.active === 1 : true,
});

/** QR printed on the machine: opens "abrir chamado" with the machine already chosen. */
const ticketLink = (machineId: number): string => `${window.location.origin}/manutencao/novo?maquina=${machineId}`;

/** Machines and equipment, each addressed to a sector and a workstation (bancada/posto), with its ticket history. */
export default function Machines() {
  const { can } = useAuth();
  const editable = can('maintenance.machines');
  const list = useLoad(() => api.get<Machine[]>('/machines'), 'machines', { keep: true });
  const [editing, setEditing] = useState<Machine | 'new' | null>(null);
  const [viewing, setViewing] = useState<Machine | null>(null);
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const rows = (list.data ?? []).filter((m) => !term || `${m.code} ${m.name} ${m.sector_name ?? ''} ${m.workstation_name ?? ''} ${m.manufacturer ?? ''}`.toLowerCase().includes(term));

  return (
    <>
      <PageHeader
        title="Máquinas e equipamentos"
        subtitle="Cada máquina fica endereçada a um setor e a uma bancada/posto. A etiqueta QR abre o chamado já com a máquina escolhida."
        actions={editable ? <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}><Icon name="plus" size={16} /> Nova máquina</button> : undefined}
      />
      <input className="input" style={{ maxWidth: 360, marginBottom: 12 }} placeholder="Buscar código, nome, setor, bancada ou fabricante" value={q} onChange={(e) => setQ(e.target.value)} />
      <ErrorBox error={list.error} />
      <section className="card">
        {list.data && rows.length === 0 ? <Empty icon="wrench">Nenhuma máquina cadastrada.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Código</th><th>Máquina</th><th>Setor</th><th>Bancada/posto</th><th>Fabricante / modelo</th><th className="num">Prejuízo/h parada</th><th>Situação</th></tr></thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.id} className="clickable" onClick={() => setViewing(m)}>
                    <td className="mono strong">{m.code}</td>
                    <td>{m.name}{m.active ? '' : <span className="muted small"> · inativa</span>}</td>
                    <td>{m.sector_name ?? '—'}</td>
                    <td>{m.workstation_name ?? '—'}</td>
                    <td className="small">{[m.manufacturer, m.model].filter(Boolean).join(' · ') || '—'}</td>
                    <td className="num">{fmtMoney(m.downtime_cost_per_hour)}</td>
                    <td>
                      {m.stopped ? <span className="badge urg-parou"><Icon name="x" size={12} /> Parada</span>
                        : m.open_orders ? <span className="badge urg-reduzida">{m.open_orders} chamado(s)</span>
                          : <span className="badge urg-segue"><Icon name="check" size={12} /> Ok</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {viewing && <MachineDrawer machine={viewing} editable={editable} onClose={() => setViewing(null)} onEdit={() => { setEditing(viewing); setViewing(null); }} />}
      {editing && <MachineModal machine={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />}
    </>
  );
}

function MachineDrawer({ machine, editable, onClose, onEdit }: { machine: Machine; editable: boolean; onClose: () => void; onEdit: () => void }) {
  const detail = useLoad(() => api.get<{ machine: Machine; history: MaintenanceSummary[]; parts: MachinePart[] }>(`/machines/${machine.id}`), `machine-${machine.id}`);
  const [printing, setPrinting] = useState(false);
  usePrint(printing, `Etiqueta ${machine.code}`, () => setPrinting(false));
  const history = detail.data?.history ?? [];
  return (
    <Drawer
      title={`${machine.code} · ${machine.name}`}
      subtitle={[machine.sector_name, machine.workstation_name].filter(Boolean).join(' · ') || 'Sem endereço'}
      onClose={onClose}
      footer={(
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => setPrinting(true)}><Icon name="printer" size={15} /> Etiqueta QR</button>
          {editable && <button type="button" className="btn" onClick={onEdit}><Icon name="pencil" size={15} /> Editar</button>}
          <Link className="btn btn-primary" to={`/manutencao/novo?maquina=${machine.id}`}><Icon name="plus" size={15} /> Abrir chamado</Link>
        </div>
      )}
    >
      <dl className="detail-grid">
        <div><dt>Fabricante</dt><dd>{machine.manufacturer ?? '—'}</dd></div>
        <div><dt>Modelo</dt><dd>{machine.model ?? '—'}</dd></div>
        <div><dt>Nº de série</dt><dd>{machine.serial_number ?? '—'}</dd></div>
        <div><dt>Prejuízo por hora parada</dt><dd>{fmtMoney(machine.downtime_cost_per_hour)}</dd></div>
        <div><dt>Horas por dia útil</dt><dd>{fmtQty(machine.hours_per_day)} h</dd></div>
      </dl>
      {machine.notes && <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{machine.notes}</p>}
      <MachineParts machineId={machine.id} parts={detail.data?.parts} editable={editable} onChange={detail.reload} />
      <h3 className="small strong" style={{ marginTop: 16 }}>Histórico de chamados ({history.length})</h3>
      <ErrorBox error={detail.error} />
      {detail.data && history.length === 0 && <p className="muted small">Nenhum chamado para esta máquina.</p>}
      <ul className="plain-list">
        {history.map((h) => (
          <li key={h.id}>
            <Link to={`/manutencao/${h.id}`} className="history-row">
              <span className="mono strong">{h.number}</span> <MaintenanceStatusBadge status={h.status} /> <UrgencyBadge urgency={h.urgency} />
              <div className="small">{h.description}</div>
              <div className="small muted">{fmtDateTime(h.opened_at)}{h.closed_at ? ` → ${fmtDateTime(h.closed_at)}` : ''}</div>
            </Link>
          </li>
        ))}
      </ul>
      {printing && createPortal(
        <div className="print-portal">
          <div className="machine-label">
            <Qr value={ticketLink(machine.id)} size={150} title={`Abrir chamado ${machine.code}`} />
            <div>
              <div className="machine-label-code">{machine.code}</div>
              <div className="machine-label-name">{machine.name}</div>
              <div>{[machine.sector_name, machine.workstation_name].filter(Boolean).join(' · ')}</div>
              <div className="machine-label-hint">Problema nesta máquina? Aponte a câmera e abra um chamado de manutenção.</div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </Drawer>
  );
}

function MachineModal({ machine, onClose, onSaved }: { machine?: Machine; onClose: () => void; onSaved: () => void }) {
  const sectors = useLoad(() => api.get<Sector[]>('/sectors'), 'sectors');
  const stations = useLoad(() => api.get<Workstation[]>('/workstations'), 'workstations');
  const [form, setForm] = useState<MachineForm>(toForm(machine));
  const set = <K extends keyof MachineForm>(key: K, value: MachineForm[K]) => setForm({ ...form, [key]: value });
  const save = async () => {
    const number = (value: string) => (value.trim() === '' ? null : Number(value.replace(',', '.')));
    const body = { ...form, downtimeCostPerHour: number(form.downtimeCostPerHour), hoursPerDay: number(form.hoursPerDay) };
    const saved = await attempt(
      () => (machine ? api.put<Machine>(`/machines/${machine.id}`, body) : api.post<Machine>('/machines', body)),
      machine ? 'Máquina atualizada' : 'Máquina cadastrada',
    );
    if (saved) onSaved();
  };
  return (
    <Modal title={machine ? `Editar ${machine.code}` : 'Nova máquina'} onClose={onClose} wide>
      <ErrorBox error={sectors.error ?? stations.error} />
      <div className="form-grid">
        <Field label="Código / patrimônio"><input className="input" value={form.code} onChange={(e) => set('code', e.target.value)} placeholder="MAQ-010" /></Field>
        <Field label="Nome"><input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Compressor de ar" /></Field>
        <Field label="Fabricante"><input className="input" value={form.manufacturer} onChange={(e) => set('manufacturer', e.target.value)} /></Field>
        <Field label="Modelo"><input className="input" value={form.model} onChange={(e) => set('model', e.target.value)} /></Field>
        <Field label="Nº de série"><input className="input" value={form.serialNumber} onChange={(e) => set('serialNumber', e.target.value)} /></Field>
        <Field label="Setor">
          <select className="input" value={form.sectorId ?? ''} onChange={(e) => set('sectorId', e.target.value ? Number(e.target.value) : null)}>
            <option value="">Sem setor</option>
            {(sectors.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Bancada / posto">
          <select className="input" value={form.workstationId ?? ''} onChange={(e) => set('workstationId', e.target.value ? Number(e.target.value) : null)}>
            <option value="">Sem bancada</option>
            {(stations.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </Field>
        <Field label="Prejuízo por hora parada (R$)" hint="Usado quando um chamado parar a produção.">
          <input className="input num" inputMode="decimal" value={form.downtimeCostPerHour} onChange={(e) => set('downtimeCostPerHour', e.target.value)} />
        </Field>
        <Field label="Horas disponíveis por dia útil" hint="Base do OEE (ex.: 8,8 em um turno).">
          <input className="input num" inputMode="decimal" value={form.hoursPerDay} onChange={(e) => set('hoursPerDay', e.target.value)} />
        </Field>
      </div>
      <Field label="Observações"><textarea className="input" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
      <label className="row small" style={{ marginTop: 10 }}><input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} /> Máquina ativa</label>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Voltar</button>
        <button type="button" className="btn btn-primary" disabled={!form.code.trim() || !form.name.trim()} onClick={() => void save()}>Salvar</button>
      </div>
    </Modal>
  );
}

/** Critical spare parts of the machine; the minimum is the item's safety stock (it feeds purchase suggestions). */
function MachineParts({ machineId, parts, editable, onChange }: { machineId: number; parts?: MachinePart[]; editable: boolean; onChange: () => void }) {
  const [adding, setAdding] = useState(false);
  const add = async (itemId: number) => {
    if (await attempt(() => api.post<MachinePart[]>(`/machines/${machineId}/parts`, { itemId }), 'Peça adicionada')) {
      setAdding(false);
      onChange();
    }
  };
  const remove = async (itemId: number) => {
    if (await attempt(() => api.delete<MachinePart[]>(`/machines/${machineId}/parts/${itemId}`), 'Peça retirada da lista')) onChange();
  };
  return (
    <>
      <div className="row" style={{ marginTop: 16, justifyContent: 'space-between' }}>
        <h3 className="small strong" style={{ margin: 0 }}>Peças de reposição críticas ({parts?.length ?? 0})</h3>
        {editable && !adding && <button type="button" className="btn btn-sm" onClick={() => setAdding(true)}><Icon name="plus" size={14} /> Peça</button>}
      </div>
      {adding && <div style={{ marginTop: 8 }}><ItemSearch autoFocus onSelect={(item) => void add(item.id)} placeholder="Buscar peça no almoxarifado" /></div>}
      {parts && parts.length === 0 && !adding && <p className="muted small">Nenhuma peça cadastrada. O mínimo de cada peça é o estoque de segurança do item.</p>}
      <ul className="plain-list">
        {(parts ?? []).map((p) => (
          <li key={p.item_id} className="part-row">
            <div className="grow">
              <span className="mono strong">{p.item_code}</span> {p.item_description}
              <div className={`small ${p.below_minimum ? 'qty-short' : 'muted'}`}>
                estoque {fmtQty(p.stock)} {p.unit} · mínimo {fmtQty(p.safety_stock)}{p.below_minimum ? ' · abaixo do mínimo' : ''}
              </div>
            </div>
            {editable && <button type="button" className="btn btn-sm btn-ghost" aria-label={`Tirar ${p.item_code}`} onClick={() => void remove(p.item_id)}><Icon name="x" size={14} /></button>}
          </li>
        ))}
      </ul>
    </>
  );
}
