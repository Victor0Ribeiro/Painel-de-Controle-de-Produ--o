import { Link } from 'react-router-dom';
import { MOVEMENT_LABEL, type Movement } from '../../../server/domain/inventory-types.ts';
import { fmtDateTime, fmtQty } from '../format.ts';
import { Empty } from './ui.tsx';

/** Effect on the free warehouse balance: +entrada, −saída, or "—" for moves that keep it (transfer, consumption). */
function Delta({ value, unit }: { value: number; unit: string }) {
  if (Math.abs(value) < 1e-9) return <span className="muted">—</span>;
  return <span className={value > 0 ? 'qty-ok' : 'qty-short'}>{value > 0 ? '+' : '−'}{fmtQty(Math.abs(value))} {unit}</span>;
}

function PlateLink({ code }: { code: string | null }) {
  return code ? <Link className="mono" to={`/placas/${code}`}>{code}</Link> : null;
}

function Where({ from, to }: { from: string | null; to: string | null }) {
  if (!from && !to) return <span className="muted">—</span>;
  const place = (code: string | null) => (code ? <Link className="mono" to={`/enderecos/${encodeURIComponent(code)}`}>{code}</Link> : <span className="muted">sem endereço</span>);
  return <span className="nowrap">{place(from)} → {place(to)}</span>;
}

/**
 * Stock history: what moved, how much, from where to where, which document and who.
 * `hideItem` on pages that are already about one item (item detail, a plate).
 */
export function MovementTable({ movements, hideItem, onNavigate }: { movements: Movement[]; hideItem?: boolean; onNavigate?: () => void }) {
  if (movements.length === 0) return <Empty icon="history">Nenhuma movimentação.</Empty>;
  return (
    <div className="table-wrap" style={{ margin: 0, padding: 0 }} onClick={(e) => { if ((e.target as HTMLElement).closest('a')) onNavigate?.(); }}>
      <table>
        <thead>
          <tr>
            <th>Quando</th>
            <th>Movimento</th>
            {!hideItem && <th>Item</th>}
            <th className="num">Qtd.</th>
            <th className="num">No estoque</th>
            <th>Placa</th>
            <th>De → para</th>
            <th>Documento</th>
            <th>Quem</th>
          </tr>
        </thead>
        <tbody>
          {movements.map((m) => (
            <tr key={m.id}>
              <td className="nowrap small">{fmtDateTime(m.created_at)}</td>
              <td>
                <div className="strong small">{MOVEMENT_LABEL[m.type] ?? m.type}</div>
                {m.note && <div className="cell-sub">{m.note}</div>}
              </td>
              {!hideItem && <td><span className="mono">{m.item_code}</span> <span className="muted small">{m.item_description}</span></td>}
              <td className="num nowrap">{fmtQty(m.qty)} <span className="muted small">{m.unit}</span></td>
              <td className="num nowrap"><Delta value={m.stock_delta} unit={m.unit} /><div className="cell-sub">saldo {fmtQty(m.stock_after)}</div></td>
              <td className="nowrap small"><PlateLink code={m.plate_code} />{m.to_plate_code && <> → <PlateLink code={m.to_plate_code} /></>}</td>
              <td className="small"><Where from={m.from_location_code} to={m.to_location_code} /></td>
              <td className="nowrap small">{m.order_id ? <Link to={`/ordens/${m.order_id}`}>{m.document}</Link> : (m.document ?? '—')}</td>
              <td className="small">{m.person_name ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
