-- Indexes for links added by the maintenance, receiving and quality rounds (0012–0014) that the app
-- filters or joins on. Postgres does not index foreign keys by itself: with little data nothing
-- changes, but as notes, scans and reports pile up these lookups would scan whole tables.
-- Only adds indexes: no data or behaviour change. Links to people (created_by, decided_by…) are left
-- out on purpose: people are deactivated, never deleted, and no screen filters by them.

-- Receiving: what each purchase line already has on notes (receivable OCs, checking a note).
CREATE INDEX IF NOT EXISTS idx_receipt_lines_po_line ON mrp.receipt_lines (purchase_order_line_id);
CREATE INDEX IF NOT EXISTS idx_receipt_lines_item ON mrp.receipt_lines (item_id);
-- Receiving list filtered by status, newest first.
CREATE INDEX IF NOT EXISTS idx_receipts_status ON mrp.receipts (status, id);

-- Purchase list (scan): which lines already became a purchase order.
CREATE INDEX IF NOT EXISTS idx_purchase_scan_lines_po_line ON mrp.purchase_scan_lines (purchase_order_line_id);
CREATE INDEX IF NOT EXISTS idx_purchase_scan_lines_item ON mrp.purchase_scan_lines (item_id);

-- Quality Pareto by reason, and checking whether a reason is in use.
CREATE INDEX IF NOT EXISTS idx_operation_reports_scrap_reason ON mrp.operation_reports (scrap_reason_id) WHERE scrap_reason_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_operation_reports_rework_reason ON mrp.operation_reports (rework_reason_id) WHERE rework_reason_id IS NOT NULL;

-- Maintenance tickets of a sector.
CREATE INDEX IF NOT EXISTS idx_maintenance_sector ON mrp.maintenance_orders (sector_id);

-- Routings that use a workstation (capacity per workstation, editing a workstation).
CREATE INDEX IF NOT EXISTS idx_routing_steps_workstation ON mrp.routing_steps (workstation_id);
