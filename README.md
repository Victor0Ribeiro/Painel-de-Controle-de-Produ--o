# MRP Bancadas

Plataforma web (PC e celular) para a fábrica: pedidos de venda, cadastro de itens com desenhos técnicos,
roteiros, emissão de ordens de produção, separação no almoxarifado, linha de produção, sequência de trabalho
por pessoa e avaliação de colaboradores.

> Refatoração em andamento, por fases: o que foi combinado, o que está feito e o que falta fica em
> [docs/PROGRESSO.md](docs/PROGRESSO.md).

## Como rodar

Requisito: **Node.js 24+**. Banco: **Supabase (Postgres)** em produção; sem `DATABASE_URL` o app usa um
Postgres local embutido (PGlite, em `data/pglite`) — nada para instalar.

```bash
npm install
npm run build     # gera o frontend em dist/
npm start         # sobe em http://localhost:3000
```

Ao iniciar, o terminal mostra também o endereço para abrir **no celular** (mesma rede Wi-Fi),
ex.: `http://192.168.x.x:3000`. Se o celular não abrir, libere a porta 3000 no Firewall do Windows.

Desenvolvimento com recarga automática: `npm run dev` → abra http://localhost:5173.

| Comando | O que faz |
|---|---|
| `npm test` | testes (domínio + API) |
| `npm run test:coverage` | testes com cobertura |
| `npm run typecheck` | checagem de tipos |
| `npm run db:migrate` | cria/atualiza as tabelas (schema `mrp`) no banco configurado |
| `npm run db:seed` | coloca os dados de exemplo **se o banco estiver vazio** |
| `npm run admin:create` | cria ou atualiza o usuário **mestre** (acesso total) com `ADMIN_EMAIL`, `ADMIN_PASSWORD` e `ADMIN_NAME` (opcional) |
| `npm run storage:setup` | cria no Supabase Storage o bucket privado `drawings` dos desenhos técnicos (uma vez) |
| `npm run build:vercel` | gera o pacote de deploy da Vercel em `.vercel/output` |

Configuração em `.env` (copie de `.env.example`; o `.env` não vai para o git).

## Login e perfis

- **Chão de fábrica** — número do crachá + **PIN**. **Escritório** — e-mail + senha.
- PIN e senha provisórios são definidos em *Colaboradores* e trocados no primeiro acesso
  ("Deixar para depois" volta a perguntar a cada login). Ficam só como *hash* (scrypt) no banco.
- Cada pessoa tem um ou mais **perfis**, e o menu mostra só as telas que eles usam. O servidor confere a
  permissão em toda requisição (esconder o menu é conveniência, não proteção).

| Perfil | Principais acessos |
|---|---|
| **Mestre** (dono) | tudo |
| **PPCP** | tudo do dia a dia: pedidos, itens, OPs, sequência, separação, colaboradores |
| **Comercial** | pedidos de venda e clientes, itens, painel e relatórios |
| **Engenharia** | itens, roteiros, desenhos técnicos e tintas |
| **Logística** | separação, estoque; vê pedidos e OPs |
| **Produção** | linha de produção, "Meu posto", apontamentos |
| **Compras** | vê pedidos, OPs e estoque |
| **RH / TI** | colaboradores, setores, avaliações |

- **Líder de setor** (definido em *Colaboradores → Setores*) vê e avalia só as pessoas do próprio setor.
- Cada ação (emitir, separar, iniciar, apontar, estornar…) fica registrada com quem estava logado.

## Supabase e Vercel

- As tabelas ficam no schema **`mrp`**, isolado do resto do banco e **fora da API pública** do Supabase
  (só o servidor do MRP acessa, pela `DATABASE_URL`).
- Deploy: `vercel.json` roda `npm run build:vercel`, que gera o site estático + uma função `/api` (Express).
- Variáveis na Vercel: `DATABASE_URL` (Supabase *Transaction pooler*, porta 6543), `SESSION_SECRET`, `APP_TZ`,
  `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` (desenhos técnicos). Variável nova só vale após um novo deploy.
- **Desenhos técnicos** ficam no Supabase Storage (bucket privado `drawings`): o navegador envia o arquivo direto
  por um link assinado e curto; para ver, o servidor gera outro link assinado. Sem as chaves, só os desenhos
  ficam indisponíveis. Rodando local sem as chaves, os arquivos vão para `data/uploads`.
- Antes do primeiro deploy: `npm run db:migrate`, `npm run db:seed` (opcional), `npm run admin:create` e
  `npm run storage:setup` apontando para o Supabase.
- Publicar: `npm run build:vercel` e `npx vercel deploy --prebuilt --prod`. Antes de migrar produção,
  faça backup do schema `mrp` (cópia em `data/backups/`, fora do git).

## Telas

| Aba | Para quê |
|---|---|
| **Pedidos de venda** | o Comercial lança a OV (OV-000001…): cliente, pedido do cliente, prazo, produtos acabados e quantidades, sem preço. Rascunho → *Enviar ao PPCP* (trava a edição) → aprovação na próxima fase; cancelável até ser aprovado |
| **Clientes** | nome, CNPJ/CPF e cidade; nome e documento não se repetem |
| **Painel** | resumo: OPs por situação, atrasadas, carga por setor, o que está em andamento |
| **Ordens de produção** | busca, filtro por situação e período (emissão/entrega/conclusão), detalhe e impressão da OP |
| **Nova OP** | escolhe o item → consumo calculado (qtd/un × qtd), etapas do roteiro com posto e operador(es) |
| **Roteiros de item** | cadastro do item (código de **6 números**, sugerido automaticamente), acabamento (pintada/zincada/oleada/sem) e tinta, estrutura de materiais (multinível), sequência de processos e **desenhos técnicos** (por processo ou do item final, com revisões A, B, C…; a OP guarda a revisão vigente) |
| **Tintas** | código (ex.: P27) e descrição das tintas das peças pintadas |
| **Almoxarifado** | lista de separação por OP, baixa de estoque, concluir separação |
| **Estoque** | saldo de cada item: em estoque, reservado, disponível, separado, total e a produzir; filtro por tipo, nome/número e situação |
| **Linha de produção** | quadro por setor (corte, dobra, solda, …) com iniciar/concluir |
| **Sequência por pessoa** | fila de cada operador: busca, reordenar (arrastar ou setas), transferir |
| **Histórico** | o que passou por cada setor/posto/pessoa num intervalo de datas |
| **Meu posto** | tela do operador no celular: próxima tarefa com botões grandes |
| **Colaboradores** | pessoas (matrícula, turno, setor, perfis, PIN/senha), setores com líder, habilidades e importação da planilha |
| **Avaliações** | notas de 0 a 10 por habilidade; compara a pessoa com o time do líder e com o setor |
| **Postos e máquinas** | máquinas, bancadas e cabines de cada processo |

## Exportação de ordens

Em **Ordens de produção** (ou no detalhe de uma OP), botão **Exportar**:

- **Planilha Excel (.xlsx)** com 3 abas — *Ordens*, *Etapas* (posto, operadores com matrícula, início/fim, minutos)
  e *Materiais* (necessário × separado). Datas vêm como data do Excel, com filtro e cabeçalho congelado.
- **Fichas para imprimir / PDF** — uma ficha por página; no diálogo de impressão escolha "Salvar como PDF".

Sem seleção, exporta todas as OPs do filtro atual (aba + busca + período); marcando as caixas, só as selecionadas.
Pela API: `GET /api/orders/export.xlsx?ids=1,2,3` (ou os mesmos filtros de `/api/orders`).

## Regras de apontamento

Verificadas no servidor (a tela só mostra o motivo do bloqueio):

1. **Não pula etapa** — uma etapa de produção só inicia/aponta se todas as anteriores estiverem concluídas.
2. **Material separado** — a etapa só inicia se todo o material consumido *nela* já foi separado.
3. **Quantidade total** — o apontamento é sempre da quantidade total da OP; não há apontamento parcial.
4. **Iniciar → Apontar** — a etapa precisa ser iniciada antes de ser apontada (registra o tempo).
5. **Estorno** só da última etapa apontada.
6. **Separação** é por material, inteira, e exige saldo em estoque. Ela corre **em paralelo** à produção
   (separa-se o material de cada etapa antes dela) e conclui sozinha quando tudo foi separado.
   Desfazer a separação só é possível enquanto a etapa que consome o material não começou.

## Material por etapa

No roteiro do item, cada material fica dentro da etapa em que é consumido (ex.: chapa → Corte, tinta → Pintura,
caixa → Embalagem). Na OP, cada material herda a etapa. Material sem etapa vai para a 1ª etapa de produção.
Roteiro e materiais são salvos juntos (`PUT /api/items/:id/process`).

## Regras principais

- Itens **Produto acabado** e **Fabricado** recebem OP; os demais (matéria-prima, comprado, insumo, embalagem) são consumidos.
- Ao emitir a OP: materiais = estrutura × quantidade; etapas = roteiro + **Separação** no início
  (se há materiais) + **Endereçamento** no fim (OP principal). Componentes fabricados geram **OPs filhas** (opcional).
- Cada operador atribuído recebe a etapa no **fim da sua fila**; a ordem pode ser alterada em "Sequência por pessoa".
- Situação da OP é calculada pelas etapas: Aberta → Em separação → Em produção → Concluída (ou Cancelada).
- Separação baixa o estoque do material; conclusão da OP soma o produto no estoque; estorno desfaz.
- Endereçamento exige o endereço de armazenagem (ex.: `A-03-02`).
- Cancelar uma OP devolve ao estoque o material que já tinha sido separado para ela.

## Como o estoque é calculado

Considera apenas OPs em aberto (aberta, em separação, em produção).

| Coluna | Cálculo |
|---|---|
| Em estoque | saldo no almoxarifado (a separação já baixa o saldo) |
| Reservado | Σ (necessário − separado) dos materiais das OPs em aberto |
| Disponível | em estoque − reservado — negativo = **falta** |
| Separado | Σ separado das OPs em aberto (material já na produção) |
| Total | em estoque + separado |
| A produzir | Σ quantidade das OPs em aberto do próprio item |

## Estrutura

```
db/migrations/      schema `mrp` em SQL, aplicado em ordem por `npm run db:migrate`
server/            API Express + Postgres (Supabase; PGlite no local e nos testes)
  domain/          regras: items, orders, execution, queue, stock, sales, people, drawings, paints…
  app.ts           rotas /api/* (+ people-routes.ts, sales-routes.ts)
  permissions.ts   perfis e o que cada um pode fazer
  storage.ts       arquivos dos desenhos (Supabase Storage ou pasta local)
  validation.ts    validação de entrada (zod)
  seed.ts          dados de exemplo (item 000394 e afins)
web/src/           React + Vite
  pages/           uma tela por aba
tests/             vitest (domínio e API)
docs/PROGRESSO.md  andamento da refatoração por fases
```

Integração futura com o MRP: toda a operação passa pela API REST em `/api` (itens, OPs, operações, filas),
então um conector pode importar itens/estruturas e exportar apontamentos sem mexer nas telas.
