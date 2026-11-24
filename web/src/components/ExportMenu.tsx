import { useEffect, useRef, useState } from 'react';
import { qs } from '../api.ts';
import { Icon } from './icons.tsx';
import { toast } from './ui.tsx';

/**
 * Export of production orders: Excel workbook (orders, steps, materials) or printable
 * order sheets (browser "Salvar como PDF"). `ids` are the orders in scope.
 */
export function ExportMenu({ ids, label = 'Exportar', compact }: { ids: number[]; label?: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const empty = ids.length === 0;
  const idList = ids.join(',');
  const excel = () => {
    if (empty) { toast('Nenhuma ordem para exportar.', 'error'); return; }
    window.location.href = `/api/orders/export.xlsx${qs({ ids: idList })}`;
    toast(`Gerando planilha com ${ids.length} OP(s)…`);
    setOpen(false);
  };
  const print = () => {
    if (empty) { toast('Nenhuma ordem para imprimir.', 'error'); return; }
    window.open(`/ordens/imprimir${qs({ ids: idList })}`, '_blank');
    setOpen(false);
  };

  return (
    <div className="menu" ref={ref}>
      <button type="button" className={`btn ${compact ? 'btn-sm' : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name="download" size={16} /> {label} <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <div className="menu-panel" role="menu">
          <div className="menu-caption">{ids.length} ordem(ns)</div>
          <button type="button" role="menuitem" className="menu-item" onClick={excel}>
            <Icon name="sheet" className="menu-icon excel" />
            <span><strong>Planilha Excel</strong><small>Ordens, etapas e materiais (.xlsx)</small></span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={print}>
            <Icon name="printer" className="menu-icon" />
            <span><strong>Fichas para imprimir / PDF</strong><small>Uma ficha por página</small></span>
          </button>
        </div>
      )}
    </div>
  );
}
