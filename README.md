# MRP Bancadas

Plataforma web (PC e celular) para o chão de fábrica: roteiros de item, emissão de ordens de produção,
separação no almoxarifado, linha de produção e sequência de trabalho por pessoa.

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
| `npm run admin:create` | cria o administrador (`ADMIN_EMAIL`, `ADMIN_PASSWORD` como variáveis de ambiente) |
| `npm run build:vercel` | gera o pacote de deploy da Vercel em `.vercel/output` |

Configuração em `.env` (copie de `.env.example`; o `.env` não vai para o git).

## Login

- **Usuário de teste com crachá** — entra só com o número do crachá.
- **Admin** — e-mail e senha; é quem cria/desativa crachás (menu *Administração → Crachás de teste*).
- Cada ação (emitir, separar, iniciar, apontar, estornar…) fica registrada com quem estava logado.
- A senha do admin nunca vai para o código: fica só como *hash* (scrypt) no banco.

## Supabase e Vercel

- As tabelas ficam no schema **`mrp`**, isolado do resto do banco e **fora da API pública** do Supabase
  (só o servidor do MRP acessa, pela `DATABASE_URL`).
- Deploy: `vercel.json` roda `npm run build:vercel`, que gera o site estático + uma função `/api` (Express).
- Variáveis na Vercel: `DATABASE_URL` (Supabase *Transaction pooler*, porta 6543), `SESSION_SECRET`, `APP_TZ`.
- Antes do primeiro deploy: `npm run db:migrate`, `npm run db:seed` (opcional) e `npm run admin:create`
  apontando para o Supabase.

## Telas

| Aba | Para quê |
|---|---|
| **Painel** | resumo: OPs por situação, atrasadas, carga por setor, o que está em andamento |
| **Ordens de produção** | busca, filtro por situação e período (emissão/entrega/conclusão), detalhe e impressão da OP |
| **Nova OP** | escolhe o item → consumo calculado (qtd/un × qtd), etapas do roteiro com posto e operador(es) |
| **Roteiros de item** | estrutura de materiais (multinível) e sequência de processos de cada item |
| **Almoxarifado** | lista de separação por OP, baixa de estoque, concluir separação |
| **Estoque** | saldo de cada item: em estoque, reservado, disponível, separado, total e a produzir; filtro por tipo, nome/número e situação |
| **Linha de produção** | quadro por setor (corte, dobra, solda, …) com iniciar/concluir |
| **Sequência por pessoa** | fila de cada operador: busca, reordenar (arrastar ou setas), transferir |
| **Histórico** | o que passou por cada setor/posto/pessoa num intervalo de datas |
| **Meu posto** | tela do operador no celular: próxima tarefa com botões grandes |
| **Operadores e postos** | cadastro de pessoas (matrícula, turno) e máquinas/bancadas/cabines |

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
server/            API Express + SQLite (node:sqlite)
  db.ts            schema
  domain/          regras: items, orders, execution, queue, reports, resources
  app.ts           rotas /api/*
  validation.ts    validação de entrada (zod)
  seed.ts          dados de exemplo (item 000394 e afins)
web/src/           React + Vite
  pages/           uma tela por aba
tests/             vitest (domínio e API)
```

Integração futura com o MRP: toda a operação passa pela API REST em `/api` (itens, OPs, operações, filas),
então um conector pode importar itens/estruturas e exportar apontamentos sem mexer nas telas.
