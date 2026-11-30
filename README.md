<div align="center">

<img src="public/favicon.svg" alt="AgentHub" width="72" />

# AgentHub

**Um objetivo. Um time inteiro.**

Central de trabalho local para equipes de agentes de IA: um briefing entra, o plano é dividido em tarefas, especialistas trabalham em paralelo, cada entrega passa por revisão e tudo é consolidado em um documento final.

`Node.js` · `TypeScript` · `zero dependências de runtime` · `dashboard ao vivo`

</div>

![Dashboard da AgentHub com uma missão concluída](docs/dashboard.png)

---

## O problema

Pedir um trabalho complexo para um único agente costuma produzir um resultado raso: o contexto se perde, as tarefas se misturam, ninguém revisa nada e o documento final é só uma resposta longa.

A AgentHub aplica a lógica de uma equipe de verdade:

- **um propósito compartilhado** — todo mundo recebe o mesmo briefing;
- **um plano explícito** — tarefas com papéis, dependências e critérios de aceite;
- **trabalho em paralelo** — especialistas independentes avançam ao mesmo tempo;
- **controle de qualidade** — um revisor avalia cada entrega e pode pedir correção;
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

### 3. Revisar

Vega compara o artefato com os critérios de aceite e devolve um veredito estruturado:

```json
{
  "verdict": "approve",
  "score": 91,
  "feedback": "Critérios atendidos. Sugestão opcional: ..."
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

## Agentes reais

A AgentHub não é acoplada a um fornecedor. O provider `openai` funciona com qualquer API compatível com `POST /chat/completions` — OpenAI, OpenRouter, Groq, Together, Ollama, LM Studio e afins.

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

### Variáveis de ambiente

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `OPENAI_API_KEY` | — | Chave do provider compatível |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Base da API compatível |
| `AGENTHUB_PROVIDER` | `mock` | `mock` ou `openai` |
| `AGENTHUB_MODEL` | `gpt-4.1-mini` | Modelo usado pelos agentes |
| `AGENTHUB_CONCURRENCY` | `3` | Tarefas simultâneas (1–6) |
| `AGENTHUB_PORT` | `4317` | Porta do dashboard |
| `AGENTHUB_DATA_DIR` | `.agenthub` | Onde as missões são salvas |
| `AGENTHUB_MOCK_DELAY_MS` | aleatório | Latência simulada por chamada |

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
--provider mock|openai              # provider dos agentes
--model <nome>                      # modelo OpenAI/compatível
--concurrency <1-6>                 # tarefas simultâneas
--context <texto>                   # contexto adicional do briefing
--port <porta>                      # porta do dashboard
--data-dir <caminho>                # diretório de dados
--no-open                           # não abrir o navegador
--exit                              # encerrar ao fim da missão
```

Exemplos:

```bash
npm run demo -- --concurrency 5
npm run mission -- "Plano de go-to-market para um app de meditação" --provider openai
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

Exemplo:

```bash
curl -X POST http://127.0.0.1:4317/api/runs \
  -H "Content-Type: application/json" \
  -d '{"goal":"Criar um plano de conteúdo para 30 dias","provider":"mock","concurrency":3}'
```

## Arquitetura

```text
src/
├── cli.ts          # comandos, terminal e abertura do dashboard
├── server.ts       # HTTP, SSE, API e arquivos estáticos
├── engine.ts       # orquestração, DAG, revisão, cancelamento e persistência
├── plan.ts         # plano de contingência e validação/normalização do DAG
├── prompts.ts      # contratos de prompt dos quatro papéis
├── agents.ts       # elenco, papéis e identidade visual
├── providers/
│   ├── mock.ts     # simulação determinística, sem API
│   ├── openai.ts   # provider compatível com /chat/completions
│   └── index.ts    # factory e detecção de configuração
├── store.ts        # state.json e artefatos em disco
├── config.ts       # variáveis de ambiente e defaults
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
├── plan.test.ts    # validação de DAG e ciclos
└── hub.test.ts     # missão completa, paralelismo e cancelamento
```

Decisões de projeto:

- **Sem framework no frontend.** O dashboard é HTML/CSS/JavaScript puro; o renderer Markdown escapa todo HTML antes de formatar.
- **Sem banco de dados.** Cada missão vira uma pasta com `state.json` e artefatos Markdown, fácil de versionar, inspecionar e apagar.
- **Só texto, sem ferramentas.** Os agentes não executam comandos, não acessam arquivos e não navegam na web. Isso mantém a superfície de risco pequena; qualquer integração com ferramentas deve ser adicionada com sandbox e permissões explícitas.
- **Local-first.** O servidor escuta em `127.0.0.1` e não envia telemetria. As únicas chamadas externas vão para o endpoint configurado.
- **Estado explícito.** Cada tarefa tem máquina de estados (`pending → running → reviewing → revising → done/failed`) e a missão inteira também. Nada de progresso implícito.

## Desenvolvimento

```bash
npm install
npm run typecheck
npm test
npm run build
npm run serve
```

Testes atuais cobrem:

- extração de JSON com cercas, texto ao redor e chaves em strings;
- validação de plano, papéis, dependências, ciclos e limite de tarefas;
- missão completa com revisão e correção;
- execução paralela respeitando o limite de concorrência;
- cancelamento com preservação do estado.

O GitHub Actions roda `typecheck`, testes e build em cada push para `main`.

## Limitações e segurança

- O modo simulação é um **template determinístico**, não inteligência real. Use um modelo para conteúdo de verdade.
- A revisão também é feita por LLM; ela reduz erros, mas não garante correção factual.
- Missões em andamento não são retomadas depois de reiniciar o servidor: elas são marcadas como interrompidas e os artefatos já gerados continuam em disco.
- O dashboard não tem autenticação e foi desenhado para uso local. Não exponha a porta na internet sem adicionar autenticação, TLS e limites de requisição.
- Não há controle de custo por missão. Acompanhe o uso de tokens no dashboard e no relatório.
- Conteúdo de LLM é tratado como não confiável: o dashboard escapa HTML, mas você deve revisar o resultado antes de publicar ou executar qualquer coisa.

## Roadmap

- retomada de missões interrompidas;
- orçamento máximo de tokens por missão;
- exportação do pacote final em ZIP/PDF;
- múltiplos revisores e votação;
- integração opcional com ferramentas (shell, navegador, arquivos) via sandbox;
- adaptadores para outros formatos de API;
- autenticação para uso em rede local compartilhada.

## Licença

[MIT](LICENSE) © 2026 Everton Fagundes
