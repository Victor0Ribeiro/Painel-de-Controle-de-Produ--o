import { useState } from 'react';
import type { EvalSkill } from '../../../server/domain/evaluation.ts';
import type { Person, Sector } from '../../../server/domain/people.ts';
import { ROLE_LABEL, ROLES, type Role } from '../../../server/permissions.ts';
import { api } from '../api.ts';
import { attempt, ErrorBox, Field, Modal, PageHeader, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDateTime, SHIFT_LABEL } from '../format.ts';
import { useResources } from '../resources.tsx';
import PeopleImport from './PeopleImport.tsx';

type Tab = 'people' | 'sectors' | 'skills' | 'import';

interface PersonForm {
  id?: number;
  registration: string;
  name: string;
  shift: number | null;
  processId: number | null;
  sectorId: number | null;
  email: string;
  roles: Role[];
  active: boolean;
  pin: string;
  password: string;
}

const EMPTY_PERSON: PersonForm = {
  registration: '', name: '', shift: 1, processId: null, sectorId: null, email: '', roles: ['PRODUCAO'], active: true, pin: '', password: '',
};

const toForm = (p: Person): PersonForm => ({
  id: p.id, registration: p.registration, name: p.name, shift: p.shift, processId: p.process_id, sectorId: p.sector_id,
  email: p.email ?? '', roles: p.roles, active: !!p.active, pin: '', password: '',
});

/** Collaborators (operator = badge = login), their roles, sectors, skills, and the dashv2 import. PPCP, RH and TI. */
export default function People() {
  const [tab, setTab] = useState<Tab>('people');
  const people = useLoad(() => api.get<Person[]>('/people'), 'people', { keep: true });
  const sectors = useLoad(() => api.get<Sector[]>('/sectors'), 'sectors');
  const reload = () => { people.reload(); sectors.reload(); };

  return (
    <>
      <PageHeader title="Colaboradores" subtitle="Cada pessoa tem um crachá, perfis de acesso e um setor. O PIN e a senha iniciais são provisórios." />
      <Tabs<Tab> value={tab} onChange={setTab} options={[
        { value: 'people', label: 'Pessoas', count: people.data?.filter((p) => p.active).length },
        { value: 'sectors', label: 'Setores', count: sectors.data?.length },
        { value: 'skills', label: 'Habilidades' },
        { value: 'import', label: 'Importar planilha' },
      ]} />
      <ErrorBox error={people.error ?? sectors.error} />
      {tab === 'people' && <PeopleTable people={people.data ?? []} sectors={sectors.data ?? []} onSaved={reload} />}
      {tab === 'sectors' && <SectorsTable sectors={sectors.data ?? []} people={people.data ?? []} onSaved={reload} />}
      {tab === 'skills' && <SkillsList />}
      {tab === 'import' && <PeopleImport onImported={reload} />}
    </>
  );
}

function PeopleTable({ people, sectors, onSaved }: { people: Person[]; sectors: Sector[]; onSaved: () => void }) {
  const [form, setForm] = useState<PersonForm | null>(null);
  const [secretFor, setSecretFor] = useState<Person | null>(null);
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const shown = term ? people.filter((p) => `${p.name} ${p.registration} ${p.sector_name ?? ''}`.toLowerCase().includes(term)) : people;

  return (
    <section className="card">
      <div className="card-head">
        <input className="input" style={{ maxWidth: 280 }} placeholder="Buscar nome, crachá ou setor" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="btn btn-sm btn-primary" onClick={() => setForm({ ...EMPTY_PERSON })}>+ Colaborador</button>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Crachá</th><th>Nome</th><th>Setor</th><th>Perfis</th><th>Acesso</th><th /></tr></thead>
          <tbody>
            {shown.map((p) => (
              <tr key={p.id} className="clickable" style={p.active ? undefined : { opacity: 0.5 }} onClick={() => setForm(toForm(p))}>
                <td className="mono">{p.registration}</td>
                <td className="strong">{p.name}{p.is_master ? <span className="badge" style={{ marginLeft: 6 }}>mestre</span> : null}</td>
                <td>{p.sector_name ?? '—'}</td>
                <td className="small">{p.roles.map((r) => ROLE_LABEL[r]).join(', ') || '—'}</td>
                <td className="small">
                  {!p.has_pin && !p.has_password ? <span className="badge badge-wait">sem PIN</span>
                    : p.must_change_secret ? <span className="badge badge-wait">provisório</span>
                      : <span className="muted">{p.last_login_at ? `entrou ${fmtDateTime(p.last_login_at)}` : 'ok'}</span>}
                </td>
                <td>
                  {!p.is_master && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={(e) => { e.stopPropagation(); setSecretFor(p); }}>PIN/senha</button>
                  )}
                  {!p.active && <span className="badge">inativo</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {form && <PersonDialog form={form} sectors={sectors} onClose={() => setForm(null)} onSaved={() => { setForm(null); onSaved(); }} />}
      {secretFor && <SecretDialog person={secretFor} onClose={() => setSecretFor(null)} onSaved={() => { setSecretFor(null); onSaved(); }} />}
    </section>
  );
}

function PersonDialog({ form: initial, sectors, onClose, onSaved }: { form: PersonForm; sectors: Sector[]; onClose: () => void; onSaved: () => void }) {
  const { processes } = useResources();
  const [form, setForm] = useState(initial);
  const set = (patch: Partial<PersonForm>) => setForm({ ...form, ...patch });
  const toggleRole = (role: Role) => set({ roles: form.roles.includes(role) ? form.roles.filter((r) => r !== role) : [...form.roles, role] });

  const save = async () => {
    const { id, pin, password, ...body } = form;
    const payload = { ...body, email: body.email.trim() || null };
    const ok = await attempt(
      () => (id ? api.put(`/people/${id}`, payload) : api.post('/people', { ...payload, pin: pin || null, password: password || null })),
      'Colaborador salvo',
    );
    if (ok) onSaved();
  };

  return (
    <Modal title={form.id ? 'Editar colaborador' : 'Novo colaborador'} onClose={onClose} wide>
      <div className="form-grid">
        <Field label="Crachá / matrícula"><input autoFocus className="input mono" value={form.registration} onChange={(e) => set({ registration: e.target.value.toUpperCase() })} /></Field>
        <Field label="Nome"><input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Setor" hint={sectors.length === 0 ? 'Nenhum setor cadastrado: crie na aba Setores' : undefined}>
          <select className="input" value={form.sectorId ?? ''} onChange={(e) => set({ sectorId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">—</option>
            {sectors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Turno">
          <select className="input" value={form.shift ?? ''} onChange={(e) => set({ shift: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Sem turno (escritório)</option>
            {[1, 2, 3].map((s) => <option key={s} value={s}>{SHIFT_LABEL(s)}</option>)}
          </select>
        </Field>
        <Field label="Processo principal" hint="Usado nas filas de produção">
          <select className="input" value={form.processId ?? ''} onChange={(e) => set({ processId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">—</option>
            {processes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field label="E-mail" hint="Só para quem entra pelo escritório"><input className="input" type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} /></Field>
      </div>
      <Field label="Perfis de acesso">
        <div className="chips">
          {ROLES.map((role) => (
            <label key={role} className="check" style={{ marginRight: 12 }}>
              <input type="checkbox" checked={form.roles.includes(role)} onChange={() => toggleRole(role)} /> {ROLE_LABEL[role]}
            </label>
          ))}
        </div>
      </Field>
      {!form.id && (
        <div className="form-grid">
          <Field label="PIN provisório" hint="4 a 6 números; a pessoa troca no primeiro acesso">
            <input className="input mono" inputMode="numeric" maxLength={6} value={form.pin} onChange={(e) => set({ pin: e.target.value.replace(/\D/g, '') })} />
          </Field>
          <Field label="Senha provisória" hint="Opcional; mínimo 8 caracteres">
            <input className="input" type="password" autoComplete="new-password" value={form.password} onChange={(e) => set({ password: e.target.value })} />
          </Field>
        </div>
      )}
      <label className="check"><input type="checkbox" checked={form.active} onChange={(e) => set({ active: e.target.checked })} /> Ativo (desmarque para bloquear o acesso)</label>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" onClick={() => void save()}>Salvar</button>
      </div>
    </Modal>
  );
}

function SecretDialog({ person, onClose, onSaved }: { person: Person; onClose: () => void; onSaved: () => void }) {
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const save = async () => {
    const ok = await attempt(() => api.post(`/people/${person.id}/secret`, { pin: pin || null, password: password || null }), 'Acesso provisório definido');
    if (ok) onSaved();
  };
  return (
    <Modal title={`PIN/senha provisórios · ${person.name}`} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>A pessoa será avisada para trocar a cada login até criar o próprio PIN/senha.</p>
      <Field label="Novo PIN provisório"><input autoFocus className="input mono" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></Field>
      <Field label="Nova senha provisória" hint={person.email ? `Login por ${person.email}` : 'Cadastre um e-mail para a pessoa entrar pelo escritório'}>
        <input className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!pin && !password} onClick={() => void save()}>Salvar</button>
      </div>
    </Modal>
  );
}

function SectorsTable({ sectors, people, onSaved }: { sectors: Sector[]; people: Person[]; onSaved: () => void }) {
  const [form, setForm] = useState<{ id?: number; name: string; leaderId: number | null } | null>(null);
  const save = async () => {
    if (!form) return;
    const { id, ...body } = form;
    const ok = await attempt(() => (id ? api.put(`/sectors/${id}`, body) : api.post('/sectors', body)), 'Setor salvo');
    if (ok) { setForm(null); onSaved(); }
  };
  const members = form?.id ? people.filter((p) => p.sector_id === form.id && p.active) : [];

  return (
    <section className="card">
      <div className="card-head">
        <h2>Setores</h2>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => setForm({ name: '', leaderId: null })}>+ Setor</button>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Setor</th><th>Líder</th><th>Pessoas</th></tr></thead>
          <tbody>
            {sectors.map((s) => (
              <tr key={s.id} className="clickable" onClick={() => setForm({ id: s.id, name: s.name, leaderId: s.leader_id })}>
                <td className="strong">{s.name}</td><td>{s.leader_name ?? '—'}</td><td>{s.members}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {form && (
        <Modal title={form.id ? 'Editar setor' : 'Novo setor'} onClose={() => setForm(null)}>
          <Field label="Nome"><input autoFocus className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Líder" hint={form.id ? 'O líder avalia as pessoas do próprio setor' : 'Defina o líder depois de colocar pessoas no setor'}>
            <select className="input" disabled={!form.id} value={form.leaderId ?? ''} onChange={(e) => setForm({ ...form, leaderId: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Sem líder</option>
              {members.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setForm(null)}>Cancelar</button>
            <button type="button" className="btn btn-primary" onClick={() => void save()}>Salvar</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function SkillsList() {
  const skills = useLoad(() => api.get<EvalSkill[]>('/skills'), 'skills');
  const [name, setName] = useState('');
  const add = async () => {
    const list = await attempt(() => api.post<EvalSkill[]>('/skills', { name }), 'Habilidade criada');
    if (list) { skills.setData(list); setName(''); }
  };
  const remove = async (skill: EvalSkill) => {
    if (!window.confirm(`Remover "${skill.name}"? As notas dessa habilidade serão apagadas.`)) return;
    const list = await attempt(() => api.delete<EvalSkill[]>(`/skills/${skill.id}`), 'Habilidade removida');
    if (list) skills.setData(list);
  };
  return (
    <section className="card">
      <h2>Habilidades avaliadas (nota de 0 a 10)</h2>
      <ErrorBox error={skills.error} />
      <div className="chips" style={{ marginBottom: 14 }}>
        {skills.data?.map((s) => (
          <span key={s.id} className="chip">{s.name}
            <button type="button" className="btn-icon" aria-label={`Remover ${s.name}`} onClick={() => void remove(s)}>×</button>
          </span>
        ))}
      </div>
      <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input className="input" style={{ maxWidth: 280 }} placeholder="Nova habilidade" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn btn-primary" disabled={!name.trim()}>Adicionar</button>
      </form>
    </section>
  );
}
