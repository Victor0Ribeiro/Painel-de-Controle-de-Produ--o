-- Setores padrão (inclui os administrativos). Antes eles só existiam nos dados de exemplo,
-- então bancos que já tinham dados ficaram sem nenhum setor para escolher no cadastro.
INSERT INTO mrp.sectors (name) VALUES
  ('Produção'), ('Logística'), ('PPCP'), ('Comercial'), ('Compras'), ('Engenharia'), ('Administrativo')
ON CONFLICT (name) DO NOTHING;

-- Quem ainda não tem setor recebe o do perfil de chão de fábrica (Logística antes de Produção).
UPDATE mrp.operators o SET sector_id = (SELECT id FROM mrp.sectors WHERE name = 'Logística')
WHERE o.sector_id IS NULL AND o.is_master = 0
  AND EXISTS (SELECT 1 FROM mrp.operator_roles r WHERE r.operator_id = o.id AND r.role = 'LOGISTICA');

UPDATE mrp.operators o SET sector_id = (SELECT id FROM mrp.sectors WHERE name = 'Produção')
WHERE o.sector_id IS NULL AND o.is_master = 0
  AND EXISTS (SELECT 1 FROM mrp.operator_roles r WHERE r.operator_id = o.id AND r.role = 'PRODUCAO');
