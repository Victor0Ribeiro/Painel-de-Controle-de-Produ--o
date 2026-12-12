# MRP Bancadas

Esse é o sistema que eu fiz pra controlar a fábrica de bancadas, do pedido do cliente até a expedição.
Roda no navegador do PC e no celular. A ideia é simples: ninguém mais precisa ficar perguntando "em que pé
tá aquele pedido?". Tá tudo aqui.

O fluxo:

```
Comercial lança o pedido (OV)
   → PPCP aprova: reserva o que já tem no estoque e solta as OPs do que falta
      → Compras vê o que precisa comprar e faz a OC
      → Chão de fábrica aponta cada etapa pelo QR da OP (boas, retrabalho, refugo)
         → refugo vira pedido de reposição, que o PPCP aprova ou não
      → OP pronta vai pro estoque com etiqueta de endereço
   → Logística expede o pedido
```

## Rodando na minha máquina

Precisa do **Node.js 24+**. Em produção o banco é o **Supabase (Postgres)**. Sem `DATABASE_URL`, o app sobe
com um Postgres embutido (PGlite, em `data/pglite`) e não precisa instalar nada.

```bash
npm install
npm run build     # gera o front em dist/
npm start         # http://localhost:3000
```

Quando sobe, o terminal mostra também o endereço pra abrir **no celular** (mesma rede Wi-Fi), tipo
`http://192.168.x.x:3000`. Se o celular não abrir, libera a porta 3000 no Firewall do Windows.

Pra desenvolver com recarga automática: `npm run dev` e abre http://localhost:5173.

> ⚠️ Atenção: o meu `.env` aponta pro banco de **produção**. Pra testar sem medo, sobe assim:
> `env -u DATABASE_URL PGLITE_DIR=/uma/pasta/temporaria node server/index.ts`

| Comando | Pra quê |
|---|---|
| `npm test` | roda os testes (regras + API) |
| `npm run typecheck` | checa os tipos |
| `npm run db:migrate` | cria/atualiza as tabelas (schema `mrp`) no banco do `.env` |
| `npm run db:seed` | coloca dados de exemplo, **só se o banco estiver vazio** |
| `npm run admin:create` | cria ou atualiza o usuário **mestre** (`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`) |
| `npm run storage:setup` | cria no Supabase o bucket privado dos desenhos (uma vez só) |
| `npm run build:vercel` | monta o pacote de deploy da Vercel |

As configurações ficam no `.env`. Copia do `.env.example`, porque o `.env` não vai pro git.

## Quem entra e o que vê

- **Chão de fábrica** entra com o **crachá + PIN**. **Escritório** entra com **e-mail + senha**.
- PIN e senha começam provisórios (eu ou o RH definimos em *Colaboradores*) e a pessoa troca no primeiro acesso.
- Cada pessoa tem um ou mais **perfis**, e o menu só mostra o que ela usa. O servidor confere a permissão em toda
  chamada, então esconder o menu é só conforto, não é segurança.

| Perfil | O que faz |
|---|---|
| **Mestre** (eu) | tudo |
| **PPCP** | o coração: aprova pedido, emite OP, sequencia, decide reposição, compras |
| **Comercial** | lança pedido e cliente, acompanha produção e indicadores |
| **Engenharia** | itens, roteiros, desenhos e tintas |
| **Compras** | sugestões, ordens de compra, fornecedores |
| **Logística** | separação, recebimento de compra, expedição |
| **Produção** | aponta as etapas (celular), linha de produção |
| **RH / TI** | colaboradores, setores, avaliações |

O **líder de setor** vê e avalia só o pessoal do setor dele. E tudo que alguém faz (emitir, separar, apontar,
estornar, aprovar…) fica registrado com o nome de quem tava logado.

## As telas

**Vendas**
- **Pedidos de venda.** O Comercial lança a OV (OV-000001…) com cliente, número do pedido do cliente, prazo e
  produtos, sem preço. Salva como rascunho e, quando tá certo, *envia pro PPCP*.
  O PPCP abre o pedido e vê, item por item, quanto tem livre no estoque e quanto vai ter que produzir.
  - **Aprovar** reserva o estoque e já solta as OPs (com as filhas dos componentes) com o prazo do pedido.
  - **Reprovar** exige motivo, e o Comercial vê o motivo no próprio pedido.
- **Clientes.** Nome, CNPJ/CPF e cidade. Não deixa cadastrar o mesmo cliente duas vezes.
- **Expedição.** Mostra os pedidos aprovados e quanto já tá pronto de cada item. Dá pra expedir em partes, com
  NF e transportadora. Quando sai tudo, o pedido fica como *Expedida*.

**Planejamento**
- **Painel.** O resumo do dia: OPs por situação, atrasadas, carga por setor.
- **Ordens de produção.** Busca (por OP, item, OV ou cliente), filtros, detalhe e impressão.
  A **OP impressa em A4** tem:
  - um bloco por etapa, com os materiais, o tempo estimado (min/un × quantidade) e um **QR**;
  - o desenho no verso.

  Quando a OP termina, imprime a **etiqueta de endereço**. A numeração é contínua (OP-000001…), não zera no ano.
- **Roteiros de item.** Cadastro do item (código de 6 números, o sistema sugere o próximo), acabamento e tinta,
  estrutura de materiais, sequência de processos e **desenhos técnicos com revisão** (A, B, C…).
  A OP guarda a revisão que valia quando foi emitida.
- **Reposição de refugo.** Todo refugo apontado cai aqui. O PPCP aprova (sai uma OP de reposição, prioridade alta,
  ligada ao mesmo pedido) ou reprova (o Comercial fica sabendo).
- **Tintas.** Código e descrição (ex.: P27 — tinta pó cinza).

**Compras**
- **Compras.** Três abas:
  - *Sugestões* calcula a falta: reservado + estoque de segurança − estoque − o que já tá comprado. Marca os itens,
    escolhe o fornecedor e gera a OC (OC-000001…). Cada linha fica ligada às OVs que precisam dela. Peça fabricada
    abaixo do mínimo vira sugestão de **OP de estoque de segurança**.
  - *Ordens de compra* mostra as OCs, com recebimento parcial ou total entrando direto no estoque.
  - *Parâmetros* é onde fica o estoque de segurança e o fornecedor padrão de cada item.
- **Fornecedores.** O cadastro básico.

**Chão de fábrica**
- **Ler QR da etapa.** O operador aponta o celular pro QR da OP e cai direto no apontamento. A câmera normal do
  celular também abre o link, e dá pra digitar o código da etapa.
- **Apontamento.** Informa quantas peças ficaram **boas**, quantas foram de **retrabalho** e quantas viraram
  **refugo**, e pode apontar aos poucos. A etapa seguinte libera assim que a anterior entrega alguma peça boa,
  e só aceita até o que chegou nela.
- **Almoxarifado.** Separação por OP, com baixa no estoque.
- **Estoque.** Saldo, reservado (das OPs e dos pedidos aprovados), disponível, separado e a produzir.
- **Linha de produção**, **Sequência por pessoa** e **Meu posto**: o quadro por setor, a fila de cada um e a tela
  grandona do operador. Se a máquina do posto está parada por um chamado, a etapa não começa até a manutenção
  liberar.
- **Apontamento sem internet.** Se cai a conexão, o apontamento fica guardado no celular e vai sozinho quando ela
  volta, sem duplicar.
- **Painel de TV.** Tela escura pra deixar na TV da fábrica: OPs em produção, atrasadas e entregas do dia, máquinas
  paradas, chamados urgentes e preventivas atrasadas. Atualiza a cada 30 s.

**Manutenção**
- **Chamados de manutenção.** Qualquer um abre (inclusive pelo QR colado na máquina): urgência, tipo, causa,
  máquina e foto. Só o pessoal da manutenção atende e encerra, e o encerramento exige o que foi feito, quem fez,
  quanto tempo, peças (as do estoque baixam sozinhas), custo de fora e foto. Máquina parada vira prejuízo pelo
  custo/hora dela. Quem é da manutenção pode ligar o **aviso no celular** pra chamado que parou a produção ou é de
  segurança (no iPhone, precisa adicionar o site à tela de início).
- **Preventiva programada.** Plano por máquina com intervalo em dias e checklist. O chamado abre sozinho alguns
  dias antes do vencimento, e só encerra com o checklist completo (item com problema exige observação).
- **Máquinas.** Cadastro endereçado por setor e posto, horas de trabalho por dia, **peças críticas** (com estoque
  mínimo), o histórico de chamados e a etiqueta com QR.
- **Indicadores da manutenção.** Tempo médio de atendimento e de conclusão, máquinas que mais quebram, MTBF,
  horas paradas, prejuízo, custo de fora, causas e o trabalho de cada técnico. Também o **OEE por máquina**
  (disponibilidade × performance × qualidade) e as peças críticas abaixo do mínimo.

**Gestão**
- **Indicadores de qualidade.** FPY, % de retrabalho e % de refugo no período, com a pizza das peças e as tabelas
  por processo, por pessoa e por item. Tudo sai dos apontamentos.
- **Histórico**, **Colaboradores** (pessoas, setores, líderes, perfis, importação da planilha),
  **Avaliações** (notas de 0 a 10 por habilidade) e **Postos de trabalho**.

## Regras que o sistema segura sozinho

1. **Etapa não pula etapa.** Só começa quando a anterior já entregou peça, e nunca aponta mais do que chegou.
2. **Material antes.** A etapa só começa com o material dela separado.
3. **A OP conclui sozinha** quando a última etapa fecha tudo o que chegou nela. O que entra no estoque é o que saiu
   bom (boas + retrabalho), não a quantidade original.
4. **Refugo não some.** Baixa na hora e abre um pedido de reposição pro PPCP.
5. **Estorno** só da última etapa apontada, e não deixa estornar se a reposição daquele refugo já foi decidida.
6. **Pedido aprovado** só é cancelado pelo PPCP e só se nenhuma OP dele começou. Aí as OPs são canceladas junto.
7. **Expedição** só leva o que tá reservado ou foi produzido pro pedido, nunca o estoque de outro cliente.

## Supabase e Vercel

- As tabelas ficam no schema **`mrp`**, separado do resto e fora da API pública do Supabase. Só o servidor acessa.
- Na Vercel preciso destas variáveis: `DATABASE_URL` (Transaction pooler, porta 6543), `SESSION_SECRET`, `APP_TZ`,
  `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` (desenhos). Pro aviso no celular: `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` (gerar com `npx web-push generate-vapid-keys`). Variável nova só vale
  depois de um deploy novo.
- **Backup diário:** `node --env-file=.env scripts/backup-db.ts <pasta>` salva o schema `mrp` em JSON compactado e
  guarda os 30 últimos.
- Os **desenhos** ficam no Supabase Storage (bucket privado `drawings`). O navegador manda o arquivo direto por um
  link assinado e curto. Sem as chaves, só os desenhos ficam fora; o resto funciona.
- Pra publicar: `npm run build:vercel` e depois `npx vercel deploy --prebuilt --prod`.
- **Antes de migrar produção, sempre**: backup do schema `mrp` (vai pra `data/backups/`, fora do git) e um ensaio
  da migração numa transação desfeita.

## Exportar ordens

Em **Ordens de produção**, o botão **Exportar** gera:
- uma **planilha Excel** com as abas *Ordens*, *Etapas* e *Materiais*;
- ou as **fichas pra imprimir / salvar em PDF**.

Sem marcar nada, sai tudo do filtro atual. Marcando, só as selecionadas.

## Como o código tá organizado

```
db/migrations/      o schema mrp, em SQL, aplicado em ordem pelo db:migrate
server/             API Express + Postgres (Supabase; PGlite local e nos testes)
  domain/           as regras: sales, orders, execution, quality, purchasing, shipping, stock, items, people…
  *-routes.ts       as rotas /api/* separadas por assunto
  permissions.ts    o que cada perfil pode fazer
  storage.ts        arquivos dos desenhos (Supabase Storage ou pasta local)
web/src/            React + Vite, uma página por tela
tests/              vitest (regras e API)
```

Tudo passa pela API em `/api`. Se um dia eu quiser ligar isso com outro sistema (ERP, nota fiscal),
dá pra fazer um conector sem mexer nas telas.
