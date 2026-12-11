-- Fase 2b-2: o PPCP aprova ou reprova a OV. A aprovação reserva o produto em estoque e emite OPs do que falta.

-- Origem de toda ordem: OV (venda), OE (estoque/manual), OR (reposição de refugo), OS (estoque de segurança).
ALTER TABLE mrp.production_orders
  ADD COLUMN origin text NOT NULL DEFAULT 'OE' CHECK (origin IN ('OV','OE','OR','OS')),
  ADD COLUMN sales_order_id integer REFERENCES mrp.sales_orders(id),
  ADD COLUMN sales_order_line_id integer REFERENCES mrp.sales_order_lines(id),
  -- Quantidade boa que a OP entregou ao concluir (apontamento parcial, fase 3). Nula = a quantidade da OP.
  ADD COLUMN produced_qty double precision;
CREATE INDEX idx_orders_sales_order ON mrp.production_orders (sales_order_id);
CREATE INDEX idx_orders_sales_line ON mrp.production_orders (sales_order_line_id);

-- Quanto do estoque foi reservado na aprovação e quanto já foi expedido (fase 6).
ALTER TABLE mrp.sales_order_lines
  ADD COLUMN reserved_qty double precision NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
  ADD COLUMN shipped_qty double precision NOT NULL DEFAULT 0 CHECK (shipped_qty >= 0);

ALTER TABLE mrp.sales_orders
  ADD COLUMN decided_by integer REFERENCES mrp.operators(id) ON DELETE SET NULL,
  ADD COLUMN decided_at text,
  ADD COLUMN rejection_reason text;

ALTER TABLE mrp.sales_orders DROP CONSTRAINT IF EXISTS sales_orders_status_check;
ALTER TABLE mrp.sales_orders ADD CONSTRAINT sales_orders_status_check
  CHECK (status IN ('RASCUNHO','ENVIADA','APROVADA','REPROVADA','CANCELADA','EXPEDIDA'));
