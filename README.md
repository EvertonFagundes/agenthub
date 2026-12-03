<div align="center">

<img src="public/favicon.svg" alt="AgentHub" width="72" />

# AgentHub

**Um objetivo. Um time inteiro.**

Central de trabalho local para equipes de agentes de IA: um briefing entra, o plano é dividido em tarefas, especialistas trabalham em paralelo, cada entrega passa por revisão e tudo é consolidado em um documento final.

`Node.js` · `TypeScript` · `zero dependências de runtime` · `dashboard ao vivo`

[![CI](https://github.com/EvertonFagundes/agenthub/actions/workflows/ci.yml/badge.svg)](https://github.com/EvertonFagundes/agenthub/actions/workflows/ci.yml)
[![Licença: MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue.svg)](LICENSE)

</div>

![Dashboard da AgentHub com uma missão concluída](docs/dashboard.png)

---

## O problema

Pedir um trabalho complexo para um único agente costuma produzir um resultado raso: o contexto se perde, as tarefas se misturam, ninguém revisa nada e o documento final é só uma resposta longa.

A AgentHub aplica a lógica de uma equipe de verdade:

- **um propósito compartilhado** — todo mundo recebe o mesmo briefing;
- **um plano explícito** — tarefas com papéis, dependências e critérios de aceite;
- **trabalho em paralelo** — especialistas independentes avançam ao mesmo tempo;
- **documentos de apoio** — anexe briefings, checklists e padrões para um papel específico ou compartilhe com todo o time;
- **controle de qualidade** — uma revisora criteriosa exige nota mínima de 85/100 e devolve qualquer entrega abaixo do padrão;
- **retomada sem perder trabalho** — missões que falham podem ser reiniciadas preservando tarefas e artefatos já aprovados;
- **esforço sob controle** — escolha rápido, equilibrado ou profundo; no modo automático, o planejador decide o esforço de cada tarefa;
- **consolidação** — um editor transforma peças separadas em um entregável coeso;
- **observabilidade** — plano, agentes, tarefas, eventos e artefatos ao vivo.

## Demonstração em 30 segundos

```bash
npm install
npm run demo
```

O dashboard abre em **http://127.0.0.1:4317**. Não precisa de chave de API.

A missão de demonstração cria o plano de lançamento do **Saldo**, um app de finanças pessoais. Seis tarefas são distribuídas entre cinco especialistas, uma delas recebe pedido de revisão e o resultado final é publicado em Markdown. O conteúdo é gerado pelo **modo simulação** — o objetivo é mostrar o fluxo completo, não substituir pesquisa real.

Todo artefato abre no dashboard com Markdown renderizado e pode ser baixado:

![Entregável final aberto no dashboard](docs/modal.png)

## Documentação

- [Arquitetura e ciclo de vida](docs/architecture.md) — componentes, DAG, scheduler, revisão, persistência e API.
- [Conectar agentes do OpenCode](docs/opencode.md) — configuração, permissões, templates, custos e solução de problemas.
- [Agentes de exemplo para OpenCode](examples/opencode/agents) — oito perfis `primary` somente leitura, um por papel.

## Como funciona

```mermaid
flowchart LR
    B["Briefing<br/>objetivo + contexto + critérios"] --> P["Atlas<br/>Planejador"]
    P --> T1["Nova<br/>Pesquisa"]
    P --> T2["Kepler<br/>Estratégia"]
    P --> T3["Iris<br/>Design & UX"]

    T1 --> T2
    T1 --> T3
    T2 --> T4["Lumen<br/>Narrativa"]
    T2 --> T5["Forge<br/>Execução"]
    T3 --> T5
    T4 --> T6["Kepler<br/>Métricas e riscos"]
    T5 --> T6

    T1 & T2 & T3 & T4 & T5 & T6 --> V{"Vega<br/>Revisão"}
    V -->|"pede ajuste (até 3x)"| Workers["Especialista<br/>refaz a tarefa"]
    Workers --> V
    V -->|"aprovado"| O["Orion<br/>Síntese"]
    O --> F["final.md<br/>+ report.md"]
```

### 1. Planejar

Atlas recebe o briefing e devolve um **DAG de tarefas**: título, descrição, papel responsável, dependências e critérios de aceite verificáveis. O plano é validado antes de rodar — ids duplicados, referências inexistentes e ciclos são rejeitados. Se o modelo devolver um formato inválido duas vezes, a AgentHub usa um plano de contingência.

### 2. Executar

O scheduler libera uma tarefa quando **todas as dependências foram aprovadas** e o especialista daquele papel está livre. Tarefas independentes rodam em paralelo, até o limite configurado (1 a 6). Cada especialista recebe:

- o briefing completo;
- sua tarefa e os critérios de aceite;
- os artefatos das tarefas anteriores;
- o retorno da revisão, quando está refazendo algo.

Cada entrega é salva em `artifacts/<tarefa>.md` antes de ir para revisão.

### Controle de esforço

Nem toda tarefa precisa da mesma profundidade. O seletor **Esforço** do dashboard aceita quatro modos:

| Modo | Comportamento |
| --- | --- |
| `auto` | Atlas define `low`, `medium` ou `high` para cada tarefa conforme a complexidade. É o padrão. |
| `low` | Respostas diretas e rápidas, sem pesquisa adicional nem seções opcionais. Ideal para tarefas simples. |
| `medium` | Equilíbrio entre profundidade e velocidade. |
| `high` | Máxima profundidade, com alternativas, evidências, riscos e detalhes. |

No modo automático, o plano mostra o esforço escolhido em cada cartão de tarefa. O nível efetivo também vai no `CompletionMeta` da chamada, o que permite ao provider aplicar o controle de forma nativa. Missões reiniciadas preservam o esforço já definido.

### 3. Revisar

Vega aplica um checklist de excelência antes de aprovar qualquer entrega:

- todos os critérios de aceite e restrições do briefing foram cumpridos de forma verificável;
- há decisões, exemplos, números e evidências, não promessas vagas;
- fatos têm fonte, origem ou data, ou estão marcados como hipótese;
- não há placeholders (`TODO`, `TBD`, `FIXME`, `lorem ipsum`, "preencher depois") nem seções vazias;
- a entrega está pronta para entrar no documento final sem retrabalho.

A nota mínima para aprovação é **85/100** por padrão e pode ser ajustada com `AGENTHUB_MIN_SCORE` (por exemplo, `80` para aceitar entregas boas que ficariam presas em retrabalho por detalhes). Se qualquer item falhar, Vega devolve `revise` com 2 a 5 correções concretas, em ordem de impacto. Há ainda um portão determinístico na orquestração: mesmo que o modelo aprove, nota abaixo do mínimo ou placeholder obriga o especialista a refazer.

```json
{
  "verdict": "revise",
  "score": 72,
  "feedback": "1. Falta fonte nas três métricas de mercado. 2. O plano de canais não define dono nem orçamento."
}
```

Se o veredito for `revise`, o especialista recebe o feedback e refaz a tarefa. O ciclo tem no máximo **3 tentativas**; se ainda não passar, a missão falha de forma explícita em vez de publicar algo abaixo do padrão.

### 4. Consolidar

Orion recebe apenas os artefatos aprovados e produz o entregável final: resumo executivo, seções conectadas por tema, riscos, critérios de sucesso e próximos passos. Também é gerado um `report.md` com tarefas, notas, tentativas, tokens e artefatos.

### 5. Observar

O dashboard fala com o servidor por **Server-Sent Events**. A cada transição de estado, os painéis são atualizados:

- pipeline de quatro fases;
- cartões dos oito agentes com status e tarefa atual;
- quadro Kanban com dependências, tentativas e notas;
- linha do tempo de eventos;
- artefatos navegáveis e baixáveis em Markdown.

## Briefing

O campo **Objetivo** aceita até 20.000 caracteres e o **Contexto** até 60.000. Nos dois, o botão **Carregar arquivo** lê `.md`, `.txt`, `.csv` e outros formatos de texto direto para o campo. O arquivo não vira um anexo separado: o conteúdo passa a fazer parte do briefing enviado a todos os agentes.

## Documentos de apoio

Além do briefing, você pode anexar arquivos de texto para um agente específico ou compartilhar o mesmo conteúdo com todos os agentes. É útil para passar um padrão editorial à Lumen, um checklist à Vega, um briefing de pesquisa à Nova — ou um guia de tom e formato que todo o time precisa seguir.

No dashboard, escolha o destino em **Documentos de apoio** e clique em **Anexar**. A opção padrão é **Todo o time · compartilhado**; troque pelo agente desejado para restringir o documento a um papel. O arquivo é lido no navegador e enviado junto com a missão:

| Destino | Quando o documento é usado |
| --- | --- |
| Todo o time (compartilhado) | no planejamento, em todas as tarefas, na revisão e na síntese |
| Planejamento (Atlas) | ao dividir o briefing em tarefas |
| Pesquisa, Análise, Conteúdo, Execução, Design | na tarefa daquele papel |
| Revisão (Vega) | como critério adicional ao avaliar entregas |
| Síntese (Orion) | ao consolidar o entregável final |

Formatos aceitos: `.md`, `.markdown`, `.txt`, `.csv`, `.json`, `.yml`, `.yaml` e `.xml`. Limites: 60.000 caracteres por documento, 12 documentos e 240.000 caracteres no total. PDFs e DOCX ainda não são interpretados; converta para texto antes de anexar.

Os arquivos ficam em `.agenthub/runs/<id>/inputs/<destino>/`, sendo `all` o diretório dos compartilhados. Apenas os metadados ficam no `state.json`. Documentos são preservados quando uma missão é reiniciada.

## Agentes reais

A AgentHub não é acoplada a um fornecedor. O provider `openai` funciona com qualquer API compatível com `POST /chat/completions` — OpenAI, OpenRouter, Groq, Together, Ollama, LM Studio e afins. O provider `opencode` usa os agentes que você já configurou no OpenCode local.

### OpenAI

**PowerShell**

```powershell
$env:OPENAI_API_KEY = "sk-..."
npm run mission -- "Criar o plano de lançamento de um SaaS de agenda para clínicas" --provider openai
```

**Bash**

```bash
export OPENAI_API_KEY="sk-..."
npm run mission -- "Criar o plano de lançamento de um SaaS de agenda para clínicas" --provider openai
```

### Endpoint compatível local (ex.: Ollama)

```powershell
$env:OPENAI_BASE_URL = "http://127.0.0.1:11434/v1"
$env:OPENAI_API_KEY = "ollama"
npm run mission -- "Plano de conteúdo para 30 dias" --provider openai --model qwen2.5:14b
```

### Seus agentes do OpenCode

O provider `opencode` executa uma chamada do CLI para cada etapa e usa os agentes, modelos, permissões, skills e MCP que você já configurou no OpenCode. O AgentHub continua responsável pelo plano, pelas dependências, pela revisão e pela síntese. O guia completo está em [docs/opencode.md](docs/opencode.md).

Pré-requisitos:

- OpenCode V2 instalado e autenticado (`opencode --version`);
- um agente `primary` ou `all` para cada papel que você quer usar. Agentes `subagent` puros não podem ser selecionados diretamente pelo `opencode run --agent`.

Este repositório já vem com os dez agentes em `.opencode/agents/` e três perfis de ambiente: `.env.opencode` (papel de execução com terminal), `.env.opencode-python` (execução restrita a Python) e `.env.opencode-terminal` (todos os papéis de trabalho com terminal). Para subir o dashboard já com OpenCode:

```powershell
npm run serve:opencode
```

O seletor **OpenCode (agentes locais)** aparece habilitado. Para rodar uma missão pela CLI:

```powershell
npm run mission:opencode -- "Criar um guia de rotina para freelancers"
```

O perfil usa concorrência 2 e timeout de 15 minutos por chamada. Para usar seus próprios agentes, edite `AGENTHUB_OPENCODE_AGENTS` em `.env.opencode` ou exporte as variáveis no terminal.

### Terminal

No perfil padrão, o papel **Execução (Forge)** usa o agente **agenthub-terminal**: ele pode rodar comandos locais e gerar arquivos reais em `.agenthub/workspace/`. Pesquisa, análise, conteúdo e design continuam somente leitura para reduzir conflitos.

Para dar terminal a **todos os papéis de trabalho**, use o perfil dedicado:

```powershell
npm run serve:terminal

# ou uma missão direta
npm run mission:terminal -- "Gerar um contrato em DOCX e PDF e validar os arquivos"
```

Esse perfil usa concorrência 1 para evitar que dois agentes disputem o mesmo terminal/workspace. O shell é amplo, mas o prompt instrui o agente a trabalhar apenas em `.agenthub/workspace/`, não alterar o projeto e não executar comandos destrutivos. Isso **não é um sandbox**: rode apenas missões confiáveis.

### Gerar imagens e vídeos com Python

O perfil `python` usa o agente **agenthub-python** para as tarefas de trabalho: ele pode executar Python, instalar dependências com `pip` e chamar FFmpeg. Planejamento, revisão e síntese continuam somente texto.

```powershell
npm run serve:python

# ou uma missão direta
npm run mission:python -- "Criar 3 imagens e um vídeo de 10s para o lançamento"
```

Os arquivos são salvos em `.agenthub/workspace/<tarefa>/`. O dashboard mostra o relatório Markdown com caminho, formato, dimensões/duração e comando para reproduzir; os binários não aparecem como artefatos do dashboard.

Pré-requisitos: Python no PATH e as bibliotecas usadas (Pillow, MoviePy, imageio) mais FFmpeg. O perfil usa concorrência 1 para evitar disputa pelo workspace. As permissões limitam a escrita a `.agenthub/workspace/` e o shell a `python`, `py`, `pip`, `ffmpeg`, `ffprobe` e `cd`, mas **não é um sandbox**: o código Python pode acessar rede e arquivos. Rode apenas missões confiáveis.

O jeito mais rápido com um agente existente é usar o mesmo agente para todos os papéis:

```powershell
$env:AGENTHUB_OPENCODE_AGENT = "plan"
npm run mission -- "Criar um guia de rotina para freelancers" --provider opencode
```

Para dar um agente diferente a cada papel:

```powershell
$env:AGENTHUB_OPENCODE_AGENTS = '{"planner":"plan","research":"plan","analysis":"plan","writing":"plan","build":"build","design":"plan","reviewer":"plan","synthesizer":"plan"}'
npm run mission -- "Criar um guia de rotina para freelancers" --provider opencode
```

Cada chamada roda `opencode run --format json --agent <id>`, envia o prompt pelo **stdin** e lê os eventos NDJSON. Uma sessão nova é criada por chamada; o estado compartilhado entre tarefas continua sendo passado pelo próprio briefing da AgentHub.

Para garantir que um agente não altere arquivos, crie um agente dedicado e somente leitura:

```md
---
description: Pesquisa e organiza contexto para a AgentHub
mode: primary
permissions:
  - action: edit
    resource: "*"
    effect: deny
  - action: shell
    resource: "*"
    effect: deny
---

Você é um pesquisador. Produza notas estruturadas, com fatos, suposições e lacunas separados.
```

Salve em `.opencode/agents/agenthub-pesquisa.md` (o id vira `agenthub-pesquisa`) ou em `~/.config/opencode/agents/`. Use o id no mapa `AGENTHUB_OPENCODE_AGENTS`.

Há oito agentes prontos, um por papel, em [`examples/opencode/agents`](examples/opencode/agents); copie para `.opencode/agents/` e use os ids `agenthub-atlas`, `agenthub-nova` etc.

O adaptador orienta o agente a não usar ferramentas por padrão, mas **quem garante isso são as permissões do agente**, não o prompt. Se você habilitar `AGENTHUB_OPENCODE_ALLOW_TOOLS=true`, tarefas paralelas podem disputar o mesmo diretório: rode em um worktree separado ou use `AGENTHUB_OPENCODE_CWD` para isolar o trabalho.

### Variáveis de ambiente

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `OPENAI_API_KEY` | — | Chave do provider compatível |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Base da API compatível |
| `AGENTHUB_OPENAI_REASONING_EFFORT` | `auto` | Envia `reasoning_effort` em modelos compatíveis: `auto`, `always` ou `never` |
| `AGENTHUB_PROVIDER` | `mock` | `mock`, `openai` ou `opencode` |
| `AGENTHUB_MODEL` | `gpt-4.1-mini` | Modelo usado pelos agentes |
| `AGENTHUB_CONCURRENCY` | `3` | Tarefas simultâneas (1–6) |
| `AGENTHUB_EFFORT` | `auto` | Esforço padrão: `auto`, `low`, `medium` ou `high` |
| `AGENTHUB_PORT` | `4317` | Porta do dashboard |
| `AGENTHUB_HOST` | `127.0.0.1` | Interface de escuta. Mantenha loopback para uso local |
| `AGENTHUB_DATA_DIR` | `.agenthub` | Onde as missões são salvas |
| `AGENTHUB_MOCK_DELAY_MS` | aleatório | Latência simulada por chamada |
| `AGENTHUB_OPENCODE_AGENT` | — | Um agente do OpenCode para todos os papéis |
| `AGENTHUB_OPENCODE_AGENTS` | — | JSON `papel → agente` (sobrepõe o atalho) |
| `AGENTHUB_OPENCODE_BIN` | `opencode` | Executável do OpenCode |
| `AGENTHUB_OPENCODE_MODEL` | — | Modelo opcional no formato `provider/modelo` |
| `AGENTHUB_OPENCODE_EFFORT_MODELS` | — | JSON `esforço → modelo#variante` para controle real de esforço |
| `AGENTHUB_OPENCODE_CWD` | diretório atual | Diretório de trabalho dos agentes |
| `AGENTHUB_OPENCODE_TIMEOUT_MS` | `600000` | Timeout por chamada, em ms |
| `AGENTHUB_OPENCODE_ALLOW_TOOLS` | `false` | Instrui o agente a poder usar ferramentas |
| `AGENTHUB_OPENCODE_AUTO` | `false` | Passa `--auto` ao OpenCode (aprovação automática) |
| `AGENTHUB_OPENCODE_STANDALONE` | `false` | Passa `--standalone` ao OpenCode |

Copie `.env.example` para `.env` se preferir manter tudo em um arquivo. O arquivo `.env` não é carregado automaticamente; exporte as variáveis ou use seu gerenciador de secrets preferido.

## CLI

```text
agenthub demo                       # missão de demonstração no modo simulação
agenthub run "objetivo"             # inicia uma missão
agenthub serve                      # sobe apenas o dashboard
agenthub list                       # lista missões salvas
```

Opções:

```text
--provider mock|openai|opencode    # provider dos agentes
--model <nome>                      # modelo OpenAI/compatível
--opencode-agent <id>               # um agente do OpenCode para todos os papéis
--opencode-map <json>               # mapa papel → agente do OpenCode
--opencode-model <modelo>           # modelo opcional do OpenCode
--opencode-bin <caminho>            # executável do OpenCode
--opencode-tools                    # permite ferramentas nos agentes do OpenCode
--concurrency <1-6>                 # tarefas simultâneas
--effort auto|low|medium|high       # esforço dos agentes (padrão: auto)
--context <texto>                   # contexto adicional do briefing
--port <porta>                      # porta do dashboard
--data-dir <caminho>                # diretório de dados
--no-open                           # não abrir o navegador
--exit                              # encerrar ao fim da missão
```

Exemplos:

```bash
npm run demo -- --concurrency 5
npm run mission -- "Checklist rápido de lançamento" --effort low
npm run mission -- "Plano de go-to-market para um app de meditação" --provider openai
npm run mission -- "Guia de rotina para freelancers" --provider opencode --opencode-agent plan
npm run serve
npm run list
```

Depois de compilar:

```bash
npm run build
node dist/cli.js demo
```

## API HTTP

O dashboard é só um cliente. Também é possível operar a central pela API local:

| Método | Rota | Função |
| --- | --- | --- |
| `GET` | `/api/health` | Status do servidor e providers disponíveis |
| `GET` | `/api/runs` | Histórico de missões |
| `POST` | `/api/runs` | Cria uma missão |
| `GET` | `/api/runs/:id` | Estado completo da missão |
| `GET` | `/api/runs/:id/events` | Stream SSE de atualizações |
| `GET` | `/api/runs/:id/artifacts/:artifactId` | Conteúdo do artefato (`?download=1`) |
| `POST` | `/api/runs/:id/cancel` | Cancela a missão |
| `POST` | `/api/runs/:id/retry` | Reinicia uma missão falha ou cancelada |

Se uma missão falhar ou for cancelada, o dashboard mostra o botão **Reiniciar missão**. A retomada preserva as tarefas aprovadas e os artefatos em disco; tarefas incompletas voltam para a fila e artefatos existentes são reavaliados antes de uma nova geração. A API equivalente é `POST /api/runs/:id/retry`.

### Reinício automático

Por padrão, uma missão que falha é reiniciada sozinha, sem perder o que já foi aprovado. Também são retomadas automaticamente as missões interrompidas por queda ou reinício do servidor.

- Espera crescente entre tentativas: 15s, 30s, 60s, 120s, 120s.
- Limite de **5 reinícios automáticos** por missão para não gastar tokens em loop.
- Ao esgotar o limite, o dashboard mostra o botão **Reiniciar missão**, que zera o contador.
- O retorno da última revisão é preservado entre reinícios, então o especialista continua do ponto de correção em vez de recomeçar do zero.
- A reconexão do dashboard é automática: o stream SSE reabre e o estado volta a atualizar quando o servidor volta.

Ajuste por variável de ambiente ou flag:

```powershell
$env:AGENTHUB_AUTO_RETRY = "false"        # desliga o reinício automático
$env:AGENTHUB_AUTO_RETRY_MAX = "5"        # ciclos por missão
$env:AGENTHUB_AUTO_RETRY_DELAY_MS = "15000"

npm run serve -- --no-auto-retry --auto-retry-max 3 --auto-retry-delay 30000
```

Exemplo:

```bash
curl -X POST http://127.0.0.1:4317/api/runs \
  -H "Content-Type: application/json" \
  -d '{"goal":"Criar um plano de conteúdo para 30 dias","provider":"mock","concurrency":3,"effort":"low"}'
```

`effort` é opcional e aceita `auto`, `low`, `medium` ou `high`. Sem o campo, vale o padrão do servidor (`AGENTHUB_EFFORT`).

`goal` aceita até 20.000 caracteres e `context` até 60.000. Valores acima desses limites retornam `400`.

Documentos de apoio podem ser enviados no mesmo `POST`, um por destino:

```json
{
  "goal": "Criar o plano de lançamento do Saldo",
  "provider": "mock",
  "documents": [
    {
      "role": "all",
      "filename": "guia-do-time.md",
      "content": "# Guia\n\nTom direto, frases curtas e toda métrica com responsável."
    },
    {
      "role": "writing",
      "filename": "tom-de-voz.md",
      "content": "# Tom de voz\n\nDireto, caloroso e específico. Frases curtas."
    },
    {
      "role": "reviewer",
      "filename": "checklist.md",
      "content": "- Toda métrica precisa de um responsável\n- Nenhum dado sem fonte"
    }
  ]
}
```

O campo `documents` é opcional. Use `"role": "all"` para compartilhar com todos os agentes; os papéis específicos aceitos são `planner`, `research`, `analysis`, `writing`, `build`, `design`, `reviewer` e `synthesizer`.

## Arquitetura

```text
src/
├── cli.ts          # comandos, terminal e abertura do dashboard
├── server.ts       # HTTP, SSE, API e arquivos estáticos
├── engine.ts       # orquestração, DAG, revisão, cancelamento e persistência
├── plan.ts         # plano de contingência e validação/normalização do DAG
├── prompts.ts      # contratos de prompt de cada papel
├── agents.ts       # elenco, papéis e identidade visual
├── providers/
│   ├── mock.ts     # simulação determinística, sem API
│   ├── openai.ts   # provider compatível com /chat/completions
│   ├── opencode.ts # adaptador CLI para agentes do OpenCode
│   └── index.ts    # factory e detecção de configuração
├── store.ts        # state.json, artefatos e documentos de apoio em disco
├── documents.ts    # validação e limites dos documentos de apoio
├── config.ts       # variáveis de ambiente e defaults
├── version.ts      # versão lida do package.json
├── demo.ts         # briefing da demonstração
├── types.ts        # tipos compartilhados
└── utils.ts        # extração de JSON, markdown e utilidades

public/
├── index.html      # dashboard (HTML)
├── styles.css      # tema escuro, layout responsivo
├── app.js          # estado, SSE, Kanban, timeline e renderer Markdown
└── favicon.svg

test/
├── utils.test.ts   # parser de JSON e utilidades
├── config.test.ts  # defaults, portas e concorrência
├── documents.test.ts # validação e limites dos documentos de apoio
├── plan.test.ts    # validação de DAG e ciclos
├── openai.test.ts  # provider compatível com OpenAI
├── opencode.test.ts # parser NDJSON, mapeamento e spawn do CLI
├── server.test.ts  # API HTTP, estáticos, SSE, documentos e encerramento
└── hub.test.ts     # missão completa, paralelismo, documentos e cancelamento

docs/
├── architecture.md # arquitetura, ciclo de vida, dados e API
├── opencode.md     # guia detalhado da integração com OpenCode
├── dashboard.png
└── modal.png

examples/
└── opencode/
    └── agents/     # oito agentes primary somente leitura
```

Decisões de projeto:

- **Sem framework no frontend.** O dashboard é HTML/CSS/JavaScript puro; o renderer Markdown escapa todo HTML antes de formatar.
- **Sem banco de dados.** Cada missão vira uma pasta com `state.json` e artefatos Markdown, fácil de versionar, inspecionar e apagar.
- **Terminal opcional.** `mock` e `openai` não executam comandos, não acessam arquivos e não navegam na web. O provider `opencode` pode dar aos agentes as ferramentas que eles já têm. O perfil padrão usa o `agenthub-terminal` no papel de execução; `serve:terminal` libera terminal para todos os papéis de trabalho. A segurança depende das permissões do agente e do bom senso da missão; não é um sandbox.
- **Local-first.** O servidor escuta em `127.0.0.1` e não envia telemetria. As únicas chamadas externas vão para o endpoint configurado.
- **Estado explícito.** Cada tarefa tem máquina de estados (`pending → running → reviewing → revising → done/failed`) e a missão inteira também. Nada de progresso implícito.

## Desenvolvimento

```bash
npm install
npm run check      # typecheck + testes + build
npm run serve
```

`npm test` roda a suíte; `npm run check` é o mesmo pipeline do CI. Testes atuais cobrem:

- extração de JSON com cercas, texto ao redor e chaves em strings;
- validação de plano, papéis, dependências, ciclos e limite de tarefas;
- configuração por ambiente: portas inválidas, concorrência fora da faixa e defaults;
- documentos de apoio: validação, limites, destinos por papel ou compartilhados, injeção no prompt e persistência em disco;
- missão completa com revisão e correção;
- execução paralela respeitando o limite de concorrência;
- cancelamento com preservação do estado;
- retomada de missão falha preservando tarefas aprovadas, manual e automática;
- reaproveitamento de artefato existente antes de gerar de novo;
- servidor HTTP: health, estáticos, CSP, validação de briefing, documentos, download de artefatos, bloqueio de Host externo e encerramento com SSE aberto;
- parser NDJSON, tokens, erros e mapeamento de agentes do OpenCode;
- execução do adaptador do OpenCode com um CLI falso, incluindo stdin;
- perfis com ferramentas: Python restrito e terminal amplo com escrita limitada à workspace.

O GitHub Actions roda `typecheck`, testes e build em cada push para `main`.

## Limitações e segurança

- O modo simulação é um **template determinístico**, não inteligência real. Use um modelo para conteúdo de verdade.
- Documentos de apoio são texto puro: PDF, DOCX e imagens não são interpretados. O conteúdo é incluído no prompt com orçamento limitado e fica salvo localmente em `.agenthub/`.
- A revisão também é feita por LLM; ela reduz erros, mas não garante correção factual.
- O provider `opencode` depende do CLI V2 e de agentes `primary`/`all`. Agentes `subagent` puros não são selecionáveis diretamente.
- Cada chamada do OpenCode abre um processo e uma sessão; uma missão completa pode levar muitos minutos. O timeout é por chamada, não por missão, e o dashboard acompanha o estado por tarefa — não o streaming token a token.
- O AgentHub não impõe permissões de ferramentas aos agentes do OpenCode. O `agenthub-terminal` pode executar comandos e gravar em `.agenthub/workspace/`, mas **não é um sandbox**: comandos de shell podem alcançar outros caminhos. Use `serve:terminal` com concorrência 1, revise o agente e rode apenas missões confiáveis.
- Missões interrompidas por queda ou reinício do servidor são retomadas automaticamente ao subir de novo (até o limite de reinícios configurado); o dashboard reconecta sozinho e volta a acompanhar o estado.
- O dashboard não tem autenticação e foi desenhado para uso local. Escutando em loopback, o servidor rejeita requisições cujo `Host` não seja local (proteção contra DNS rebinding). Ainda assim, não exponha a porta na internet sem adicionar autenticação, TLS e limites de requisição.
- Não há controle de custo por missão. Acompanhe o uso de tokens no dashboard e no relatório.
- Conteúdo de LLM é tratado como não confiável: o dashboard escapa HTML, mas você deve revisar o resultado antes de publicar ou executar qualquer coisa.

## Roadmap

- orçamento máximo de tokens por missão;
- exportação do pacote final em ZIP/PDF;
- múltiplos revisores e votação;
- sandbox real para ferramentas (shell, navegador e arquivos);
- integração nativa com o servidor do OpenCode, com streaming e permissões em tempo real;
- adaptadores para outros formatos de API;
- autenticação para uso em rede local compartilhada.

## Licença

[MIT](LICENSE) © 2026 Everton Fagundes
