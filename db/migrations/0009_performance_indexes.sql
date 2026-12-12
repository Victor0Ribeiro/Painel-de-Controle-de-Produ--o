-- Indexes for links the app filters or joins on. Postgres does not index foreign keys by itself:
-- with little data nothing changes, but as orders pile up these lookups would scan whole tables.
-- Only adds indexes: no data or behaviour change.

-- Login check on every request (is this person a sector leader?).
CREATE INDEX IF NOT EXISTS idx_sectors_leader ON mrp.sectors (leader_id);

-- Queues, dashboard load by process, open steps per process.
CREATE INDEX IF NOT EXISTS idx_ops_process_status ON mrp.order_operations (process_id, status);
CREATE INDEX IF NOT EXISTS idx_ops_workstation ON mrp.order_operations (workstation_id);

-- Orders per item (stock: open orders, purchase suggestions), late orders, replacement orders.
CREATE INDEX IF NOT EXISTS idx_orders_item ON mrp.production_orders (item_id);
CREATE INDEX IF NOT EXISTS idx_orders_due ON mrp.production_orders (due_date);
CREATE INDEX IF NOT EXISTS idx_orders_source ON mrp.production_orders (source_order_id);

-- Where-used of a component, routing per process.
CREATE INDEX IF NOT EXISTS idx_bom_component ON mrp.bom_lines (component_item_id);
CREATE INDEX IF NOT EXISTS idx_bom_routing_step ON mrp.bom_lines (routing_step_id);
CREATE INDEX IF NOT EXISTS idx_routing_process ON mrp.routing_steps (process_id);
CREATE INDEX IF NOT EXISTS idx_workstations_process ON mrp.workstations (process_id);

-- Item master data.
CREATE INDEX IF NOT EXISTS idx_items_paint ON mrp.items (paint_id);
CREATE INDEX IF NOT EXISTS idx_items_supplier ON mrp.items (supplier_id);
CREATE INDEX IF NOT EXISTS idx_drawings_process ON mrp.drawings (process_id);
CREATE INDEX IF NOT EXISTS idx_order_drawings_revision ON mrp.order_drawing_revisions (drawing_revision_id);

-- Reports, events and quality indicators (by order, step, person).
CREATE INDEX IF NOT EXISTS idx_reports_order ON mrp.operation_reports (order_id);
CREATE INDEX IF NOT EXISTS idx_reports_operator ON mrp.operation_reports (operator_id);
CREATE INDEX IF NOT EXISTS idx_reports_person ON mrp.operation_reports (person_id);
CREATE INDEX IF NOT EXISTS idx_events_operation ON mrp.order_events (operation_id);
CREATE INDEX IF NOT EXISTS idx_events_operator ON mrp.order_events (operator_id);
CREATE INDEX IF NOT EXISTS idx_skill_scores_skill ON mrp.skill_scores (skill_id);

-- Scrap replacement requests.
CREATE INDEX IF NOT EXISTS idx_replacements_order ON mrp.replacement_requests (order_id);
CREATE INDEX IF NOT EXISTS idx_replacements_operation ON mrp.replacement_requests (operation_id);
CREATE INDEX IF NOT EXISTS idx_replacements_report ON mrp.replacement_requests (report_id);
CREATE INDEX IF NOT EXISTS idx_replacements_new_order ON mrp.replacement_requests (replacement_order_id);

-- Purchasing and shipping.
CREATE INDEX IF NOT EXISTS idx_purchase_supplier ON mrp.purchase_orders (supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_line_sales_order ON mrp.purchase_line_sales (sales_order_id);
CREATE INDEX IF NOT EXISTS idx_shipment_lines_sales_line ON mrp.shipment_lines (sales_order_line_id);
