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
- Quando o PIN ou a senha muda (pela própria pessoa ou pelo RH), as sessões abertas em outros aparelhos caem.
- Cada pessoa tem um ou mais **perfis**, e o menu só mostra o que ela usa. O servidor confere a permissão em toda
  chamada, então esconder o menu é só conforto, não é segurança.

| Perfil | O que faz |
|---|---|
| **Mestre** (eu) | tudo |
| **PPCP** | o coração: aprova pedido, emite OP, sequencia, decide reposição e ajuste de estoque, compras |
| **Comercial** | lança pedido e cliente, acompanha produção e indicadores |
| **Engenharia** | itens, roteiros, desenhos e tintas |
| **Compras** | lista de compra, ordens de compra, fornecedores, decide ajustes de estoque |
| **Recebimento** | lança a nota do fornecedor e confere o que chegou |
| **Logística** | separação e expedição (vê as notas de entrada) |
| **Produção** | aponta as etapas (celular), linha de produção |
| **RH / TI** | colaboradores, setores, avaliações |

O **líder de setor** vê e avalia só o pessoal do setor dele. E tudo que alguém faz (emitir, separar, apontar,
estornar, aprovar…) fica registrado com o nome de quem tava logado.

## As telas

O menu é dividido por área: **Vendas**, **Compras e estoque**, **Planejamento**, **Produção**,
**Qualidade e indicadores**, **Manutenção** e **Pessoas e cadastros**. Cada área abre e fecha (sanfona), no PC e
no celular, e o sistema lembra quais ficaram abertas. A área e a tela em que você está ficam destacadas em laranja,
e no PC o topo da página mostra o caminho (ex.: *Planejamento › Ordens de produção*). No celular, a barra de baixo
mostra as telas mais usadas por quem tá logado.

**Minhas anotações.** Um botão flutuante, em todas as telas, abre as anotações pessoais de quem está logado. Ninguém
mais vê, nem o master. Cada anotação é uma conversa: você escreve e cada mensagem fica com data e hora. Dá para
fixar no topo, marcar como resolvida, buscar e ligar a anotação à tela em que você está (ex.: a OP-000041), com um
atalho de volta para ela. Cada anotação pode ter um checklist (marque os itens; a lista mostra quantos já foram
feitos) e receber anexos pelo clipe: fotos (da câmera ou da galeria) e PDFs de até 20 MB, que aparecem na conversa
e abrem em outra aba. Arraste o botão para o canto que preferir; cada aparelho lembra o seu. As anotações
ficam no servidor, então o que foi escrito no PC aparece no celular.

- **Início.** A primeira tela é uma caixa "sanfona" por área, só das áreas do perfil da pessoa. Fechada, a caixa
  já mostra os avisos (pedidos esperando aprovação, OPs atrasadas, notas a conferir, chamados urgentes…); aberta,
  mostra os números e os atalhos da área. As caixas com aviso abrem sozinhas na primeira vez, e depois o sistema
  lembra quais a pessoa deixou abertas. Em cima ficam atalhos rápidos (apontar produção, nova OP, abrir chamado…).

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
- **Painel da produção** (/painel). O resumo do dia: OPs por situação, atrasadas, carga por setor.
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
- **Carga por posto.** Quantas horas de trabalho ainda faltam em cada posto (peças restantes × tempo padrão) e
  quantos dias isso dá nas horas por dia do posto, com etapas atrasadas, parada aberta e a fila de cada um.
- **Tintas.** Código e descrição (ex.: P27 — tinta pó cinza).

**Compras**
- **Compras.** Três abas:
  - *Lista de compra*: o botão **Varrer estoque agora** calcula a falta dos itens comprados e insumos (reservado +
    estoque de segurança − estoque − o que já tá comprado) e grava uma lista datada (LC-000001…) com quem varreu.
    Marca os itens, escolhe o fornecedor e gera a OC (OC-000001…); a lista mostra o que já virou OC e fecha quando
    tudo virou. Uma varredura nova substitui a lista aberta. Peça fabricada abaixo do mínimo vira sugestão de
    **OP de estoque de segurança**.
  - *Ordens de compra* mostra as OCs e o quanto já chegou.
  - *Parâmetros* é onde fica o estoque de segurança e o fornecedor padrão de cada item.
- **Recebimento.** Toda entrada de compra passa por uma nota (REC-000001…) ligada a uma OC: número, série, emissão e
  quantidade por item, nunca mais do que a OC ainda espera. Quando o material chega, o recebimento confere o
  físico e dá entrada: só o conferido entra no estoque, e se chegou menos tem que dizer o porquê. Nota errada se
  cancela com motivo.
- **Fornecedores.** O cadastro básico.

**Chão de fábrica**
- **Ler QR.** Lê o QR da etapa da OP (cai no apontamento), de uma placa de licença ou de um endereço, em iPhone
  e Android. A câmera normal do celular também abre o link, e dá pra digitar o código. O QR da etapa tem
  **14 dígitos sorteados** (o último confere os outros), pra ninguém adivinhar; folhas impressas antes disso não
  valem mais: reimprima a OP.
- **Apontamento.** Informa quantas peças ficaram **boas**, quantas foram de **retrabalho** e quantas viraram
  **refugo**, e pode apontar aos poucos. Refugo e retrabalho exigem o **motivo** (lista cadastrada).
  A etapa seguinte libera assim que a anterior entrega alguma peça boa,
  e só aceita até o que chegou nela. Na **última etapa** pede o endereço de armazenagem (lista ou QR da
  prateleira): as peças boas viram uma placa de licença lá.
- **Almoxarifado.** Separação por OP numa janela guiada: "retire N do item de tal endereço e placa", confirma (toque ou
  QR da placa), "coloque na entrada do posto" (ex.: ENTRADA_SOLDA), confirma (toque ou QR do endereço) e no fim mostra o
  resumo de onde saiu, o quê, quanto e para onde foi. Ao ler outra placa do mesmo item, sugere trocar a origem para ela.
  A etapa consome o material quando começa.
- **Estoque.** Saldo, onde o item está (endereços), saldo ainda sem endereço, bloqueado, reservado, disponível,
  separado e a produzir; no detalhe, as placas, o que espera na entrada dos postos e as últimas movimentações.
- **Placas de licença.** Cada volume tem uma placa de **11 dígitos sorteados** com item, quantidade e endereço.
  Ler, transferir (inteira ou parte), dividir, endereçar o saldo antigo, pedir ajuste e imprimir etiqueta.
- **Mutirão de endereçamento.** Escolhe ou lê o endereço da prateleira e cria, item a item, a placa do saldo que
  ainda está sem endereço; as etiquetas das placas criadas saem juntas. No Estoque, a aba **Sem endereço** mostra o que falta.
- **Movimentações.** Histórico de tudo: saldo inicial, recebimento, produção, separação, devolução, consumo,
  expedição, transferência, divisão, ajuste e manutenção, com documento, endereços, placa e quem fez.
  Filtros e exportação em CSV.
- **Endereços.** Dois tipos: **armazenagem** (guarda placas: M01_A, SAIDA_PINTURA, QUARENTENA…) e **consumo**
  (entrada de um setor ou posto: ENTRADA_PINTURA…). Só a **TI** cria e edita. Endereço bloqueado (quarentena)
  não conta no estoque. Etiquetas térmicas de placa e de endereço (100×50, 60×40, 50×30 mm…).
- **Ajustes de estoque.** O saldo não se edita mais no cadastro do item. Quem achar diferença abre um pedido
  (AJ-000001…) com o item, o que consta no sistema, o que contou no físico, o motivo e a explicação; fica gravado
  quem pediu. Compras ou PPCP aprova (o saldo anda pela diferença) ou reprova com motivo. Quem pediu não decide
  o próprio pedido.
- **Linha de produção**, **Sequência por pessoa** e **Meu posto**: o quadro por setor, a fila de cada um e a tela
  grandona do operador. Se a máquina do posto está parada por um chamado, a etapa não começa até a manutenção
  liberar. Pelo **Meu posto** o operador também registra **parada do posto** por outro motivo (falta de material,
  falta de operador, setup, aguardando PPCP, qualidade); ela aparece na TV e conta no OEE.
- **Apontamento sem internet.** Se cai a conexão, o apontamento fica guardado no celular e vai sozinho quando ela
  volta, sem duplicar.
- **Painel de TV.** Tela escura pra deixar na TV da fábrica. Na engrenagem se escolhe o que mostrar: produção,
  OPs em aberto e atrasadas, qualidade (retrabalho, refugo, FPY e motivos), manutenção, postos, pedidos de venda
  pendentes, compras e recebimento, e separação de material. Dá pra mostrar tudo junto ou um bloco por vez,
  trocando a cada 10, 20, 30 ou 60 s. A escolha fica salva em cada TV. Máquinas e postos parados aparecem sempre
  no topo. Atualiza a cada 30 s. Todo perfil pode abrir a TV, então os blocos de vendas e compras ficam visíveis
  pra quem estiver na frente dela.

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

**Tarefas**
- **Quadro de tarefas.** Escopos (projetos) com tarefas e subtarefas; o progresso sai das subtarefas marcadas.
  Quadro com as colunas A fazer, Fazendo, Aguardando e Feita (arrasta para mudar), filtros por escopo, setor e
  pessoa, e **Minhas tarefas** agrupadas por prazo. Só líderes de setor, PPCP e TI criam e atribuem (o líder, só
  no próprio setor). Cada tarefa é pública, só do time ou só dos atribuídos; quem foi atribuído muda o status e
  marca subtarefas, e todo mundo que vê comenta. Tudo fica no histórico. Uma anotação pessoal pode **virar tarefa**.
- **Modelos e repetições.** Uma tarefa que volta sempre vira modelo: cria-se com um toque, ou o sistema cria
  sozinho toda semana (nos dias marcados) ou todo mês. Enquanto a anterior não está feita, não cria outra.
- **Linha do tempo.** Barras do início ao prazo de cada tarefa, por escopo, pessoa ou setor.
- **Avisos no celular.** Quem liga os avisos em "Minhas tarefas" recebe as tarefas passadas para si, os
  comentários, a mudança de situação das que criou e, a partir das 7h, um resumo do que está atrasado ou vence hoje.

**Gestão**
- **Indicadores de qualidade.** FPY, % de retrabalho e % de refugo no período, com a pizza das peças e as tabelas
  por processo, por pessoa e por item, e o **Pareto** dos motivos de refugo e de retrabalho (em destaque os que
  somam 80%). PPCP e Engenharia mantêm a lista de motivos. Tudo sai dos apontamentos.
- **Histórico**, **Colaboradores** (pessoas, setores, líderes, perfis, importação da planilha),
  **Avaliações** (notas de 0 a 10 por habilidade) e **Postos de trabalho**.

## Regras que o sistema segura sozinho

1. **Etapa não pula etapa.** Só começa quando a anterior já entregou peça, e nunca aponta mais do que chegou.
2. **Material antes.** A etapa só começa com o material dela separado na entrada do posto; sem endereço de
   consumo cadastrado, a separação é bloqueada. O material sai do estoque quando a etapa começa.
3. **A OP conclui sozinha** quando a última etapa fecha tudo o que chegou nela. O que entra no estoque é o que saiu
   bom (boas + retrabalho), não a quantidade original.
4. **Refugo não some.** Baixa na hora e abre um pedido de reposição pro PPCP.
5. **Estorno** só da última etapa apontada, e não deixa estornar se a reposição daquele refugo já foi decidida.
6. **Pedido aprovado** só é cancelado pelo PPCP e só se nenhuma OP dele começou. Aí as OPs são canceladas junto.
7. **Expedição** só leva o que tá reservado ou foi produzido pro pedido, nunca o estoque de outro cliente.
8. **Saldo não se digita.** Só muda por nota conferida no recebimento, produção, separação, expedição ou ajuste
   aprovado por Compras/PPCP, e cada mudança fica nas movimentações.
9. **Placa usada não volta.** Reabrir uma OP concluída só desfaz a placa de produção se ela estiver intacta.

## Supabase e Vercel

- As tabelas ficam no schema **`mrp`**, separado do resto e fora da API pública do Supabase. Só o servidor acessa.
- Na Vercel preciso destas variáveis: `DATABASE_URL` (Transaction pooler, porta 6543), `SESSION_SECRET`, `APP_TZ`,
  `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` (desenhos). Pro aviso no celular: `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` (gerar com `npx web-push generate-vapid-keys`). Variável nova só vale
  depois de um deploy novo.
- **Backup diário:** `node --env-file=.env scripts/backup-db.ts <pasta>` salva o schema `mrp` em JSON compactado e
  guarda os 30 últimos. Depois de salvar, ele **testa a restauração**: sobe o retrato num banco vazio, confere
  linha por linha e as ligações entre tabelas, e anota *RESTAURACAO OK* (ou FALHOU) no `backup.log`. Dá pra testar
  um arquivo antigo com `node scripts/restore-check.ts <arquivo ou pasta>`.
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
