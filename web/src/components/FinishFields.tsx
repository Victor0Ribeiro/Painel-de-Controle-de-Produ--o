import type { Finish } from '../../../server/domain/items.ts';
import type { Paint } from '../../../server/domain/paints.ts';
import { api } from '../api.ts';
import { FINISH_LABEL } from '../format.ts';
import { Field, useLoad } from './ui.tsx';

export const MANUFACTURED_TYPES = ['ACABADO', 'FABRICADO'];

/** Finish of a produced item and, when painted, its paint (from the paint register). */
export function FinishFields({ finish, paintId, onChange }: {
  finish: Finish;
  paintId: number | null;
  onChange: (value: { finish: Finish; paintId: number | null }) => void;
}) {
  const paints = useLoad(() => api.get<Paint[]>('/paints'), 'paints');
  const options = (paints.data ?? []).filter((p) => p.active || p.id === paintId);
  return (
    <div className="form-grid">
      <Field label="Acabamento">
        <select className="input" value={finish} onChange={(e) => onChange({ finish: e.target.value as Finish, paintId: e.target.value === 'PINTADA' ? paintId : null })}>
          {Object.entries(FINISH_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Field>
      {finish === 'PINTADA' && (
        <Field label="Tinta" hint={options.length === 0 ? 'Nenhuma tinta cadastrada: cadastre em Tintas' : undefined}>
          <select className="input" value={paintId ?? ''} onChange={(e) => onChange({ finish, paintId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">— escolha a tinta —</option>
            {options.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.description}</option>)}
          </select>
        </Field>
      )}
    </div>
  );
}
