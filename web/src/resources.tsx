import type { Operator, Process, Workstation } from '../../server/domain/resources.ts';
import { api } from './api.ts';
import { useLoad } from './components/ui.tsx';
import { WORKSTATION_KIND_LABEL } from './format.ts';

export interface Resources {
  processes: Process[];
  workstations: Workstation[];
  operators: Operator[];
}

const EMPTY: Resources = { processes: [], workstations: [], operators: [] };

/** Master data used by most screens (processes, workstations, operators). */
export function useResources(): Resources & { error: string | null; reload: () => void } {
  const { data, error, reload } = useLoad(async (): Promise<Resources> => {
    const [processes, workstations, operators] = await Promise.all([
      api.get<Process[]>('/processes'),
      api.get<Workstation[]>('/workstations'),
      api.get<Operator[]>('/operators'),
    ]);
    return { processes, workstations, operators };
  }, 'resources', { keep: true });
  return { ...(data ?? EMPTY), error, reload };
}

/** Workstation dropdown: stations of the given process first, then the rest. */
export function WorkstationSelect({ workstations, processId, value, onChange, className = 'input' }: {
  workstations: Workstation[];
  processId: number | null;
  value: number | null;
  onChange: (id: number | null) => void;
  className?: string;
}) {
  const own = workstations.filter((w) => w.process_id === processId);
  const others = workstations.filter((w) => w.process_id !== processId);
  const label = (w: Workstation) => w.name;
  return (
    <select className={className} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">— posto/máquina —</option>
      {own.length > 0 && <optgroup label="Deste setor">{own.map((w) => <option key={w.id} value={w.id} title={WORKSTATION_KIND_LABEL[w.kind]}>{label(w)}</option>)}</optgroup>}
      {others.length > 0 && <optgroup label="Outros postos">{others.map((w) => <option key={w.id} value={w.id} title={WORKSTATION_KIND_LABEL[w.kind]}>{label(w)}</option>)}</optgroup>}
    </select>
  );
}
