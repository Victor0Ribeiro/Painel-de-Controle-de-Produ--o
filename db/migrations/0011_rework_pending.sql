-- Rework stays pending at the step: reworked pieces no longer count as produced right away.
-- The step keeps them as "aguardando retrabalho" until someone reports the result of the rework
-- (good → released to the next step, scrap → replacement request). The step only closes at zero.
--
-- qty_done becomes "good pieces" (first pass + recovered by rework). Existing rows keep their
-- values: rework reported before this change was already released, so nothing is pending.
ALTER TABLE mrp.order_operations
  ADD COLUMN qty_rework_pending double precision NOT NULL DEFAULT 0 CHECK (qty_rework_pending >= 0);

-- PRODUCAO: normal report (good / rework / scrap). RETRABALHO: result of pending rework
-- (good = recovered, scrap = lost after rework). Quality indicators use the kind to keep FPY right.
ALTER TABLE mrp.operation_reports
  ADD COLUMN kind text NOT NULL DEFAULT 'PRODUCAO' CHECK (kind IN ('PRODUCAO', 'RETRABALHO'));
