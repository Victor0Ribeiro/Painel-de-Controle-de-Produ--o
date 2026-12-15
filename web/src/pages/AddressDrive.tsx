import { useState } from 'react';
import { Link } from 'react-router-dom';
import { groupCode } from '../../../server/domain/codes.ts';
import type { StockRow } from '../../../server/domain/stock.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { LocationPicker } from '../components/LocationPicker.tsx';
import { attempt, Empty, ErrorBox, Loading, PageHeader, useLoad } from '../components/ui.tsx';
import { fmtQty } from '../format.ts';

const num = (v: string): number => Number(v.replace(',', '.'));
const EPSILON = 1e-9;

interface Created { code: string; itemCode: string; description: string; qty: number; unit: string; location: string }

/**
 * /placas/mutirao: puts every balance without plate on the shelves, shelf by shelf. The location stays chosen
 * while the team goes through what is on that shelf; each item becomes a plate whose label prints in batch.
 */
export default function AddressDrive() {
  const [location, setLocation] = useState('');
  const [filter, setFilter] = useState('');
  const [created, setCreated] = useState<Created[]>([]);
  const list = useLoad(() => api.get<StockRow[]>('/stock?situation=SEM_ENDERECO'), 'address-drive');
  const rows = (list.data ?? []).filter((r) => {
    const f = filter.trim().toLowerCase();
    return !f || r.code.includes(f) || r.description.toLowerCase().includes(f);
  });
  const onCreated = (entry: Created) => { setCreated((c) => [entry, ...c]); list.reload(); };
  const total = list.data?.length ?? 0;

  return (
    <>
      <PageHeader
        title="Mutirão de endereçamento"
        subtitle="Vá de prateleira em prateleira: escolha ou leia o endereço, conte o que está nele e crie a placa de cada item. As etiquetas saem juntas no fim."
        actions={<Link className="btn" to="/placas"><Icon name="tag" size={16} /> Placas</Link>}
      />
      <ErrorBox error={list.error} />

      <section className="card drive-where">
        <div className="wizard-step">1 · Endereço onde você está</div>
        <LocationPicker value={location} onChange={setLocation} big hint="Fica escolhido enquanto você endereça os itens desta prateleira" />
      </section>

      <section className="card">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div className="wizard-step">2 · Itens ainda sem endereço {list.data && <span className="muted">({total})</span>}</div>
          {total > 6 && (
            <div className="search-box" style={{ minWidth: 220 }}>
              <Icon name="search" size={16} />
              <input className="input" placeholder="Filtrar item" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
          )}
        </div>
        <Loading show={list.loading && !list.data} />
        {list.data && total === 0 && <Empty icon="check">Todo o estoque está endereçado: nenhum saldo sem placa.</Empty>}
        {!location && total > 0 && <p className="muted small">Escolha o endereço acima para liberar os botões.</p>}
        <div className="drive-list">
          {rows.map((r) => <DriveRow key={`${r.id}-${r.loose}`} row={r} location={location} onCreated={onCreated} />)}
        </div>
      </section>

      {created.length > 0 && <CreatedPlates created={created} />}
    </>
  );
}

function DriveRow({ row, location, onCreated }: { row: StockRow; location: string; onCreated: (c: Created) => void }) {
  const [qty, setQty] = useState(String(row.loose));
  const [busy, setBusy] = useState(false);
  const value = num(qty);
  const valid = location !== '' && value > 0 && value <= row.loose + EPSILON;
  const save = async () => {
    setBusy(true);
    const plate = await attempt(
      () => api.post<{ code: string }>('/plates/address', { itemId: row.id, qty: value, locationCode: location, note: 'Mutirão de endereçamento' }),
      `${fmtQty(value)} ${row.unit} de ${row.code} em ${location}`,
    );
    setBusy(false);
    if (plate) onCreated({ code: plate.code, itemCode: row.code, description: row.description, qty: value, unit: row.unit, location });
  };
  return (
    <div className="drive-row">
      <div className="drive-item">
        <div><span className="mono strong">{row.code}</span> {row.description}</div>
        <div className="muted small">sem endereço: <strong>{fmtQty(row.loose)} {row.unit}</strong>{row.addresses.length > 0 && <> · já tem placa em {row.addresses.join(', ')}</>}</div>
      </div>
      <label className="drive-qty">
        <span className="muted small">Qtd. aqui</span>
        <input className="input num" inputMode="decimal" value={qty} aria-label={`Quantidade de ${row.code}`}
          onChange={(e) => setQty(e.target.value)} onFocus={(e) => e.target.select()} />
      </label>
      <button type="button" className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}>
        <Icon name="pin" size={16} /> {busy ? 'Gravando…' : location ? `Endereçar em ${location}` : 'Endereçar'}
      </button>
    </div>
  );
}

function CreatedPlates({ created }: { created: Created[] }) {
  const print = () => window.open(`/placas/imprimir?codes=${created.map((c) => c.code).join(',')}`, '_blank');
  return (
    <section className="card">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div className="wizard-step">3 · Placas criadas agora ({created.length})</div>
        <button type="button" className="btn btn-primary" onClick={print}><Icon name="printer" size={16} /> Imprimir {created.length} etiqueta(s)</button>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Placa</th><th>Item</th><th className="num">Qtd.</th><th>Endereço</th></tr></thead>
          <tbody>
            {created.map((c) => (
              <tr key={c.code}>
                <td className="nowrap"><Link className="mono strong" to={`/placas/${c.code}`}>{groupCode(c.code)}</Link></td>
                <td><span className="mono">{c.itemCode}</span> <span className="muted small">{c.description}</span></td>
                <td className="num nowrap strong">{fmtQty(c.qty)} <span className="muted small">{c.unit}</span></td>
                <td className="mono">{c.location}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
