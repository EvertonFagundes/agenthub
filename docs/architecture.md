# Arquitetura e ciclo de vida

Este documento explica como a AgentHub transforma um briefing em um entregável final: quais são as peças, como o trabalho é dividido, como o estado é persistido e onde ficam os pontos de extensão.

## Visão geral

A AgentHub é uma aplicação **local-first**. O dashboard é um cliente; toda a orquestração acontece no processo Node.js. Não há banco de dados, fila externa ou serviço de nuvem obrigatório.

```mermaid
flowchart LR
    U[Pessoa] --> D[Dashboard<br/>HTML/CSS/JS]
    D <-->|HTTP + SSE| S[server.ts]
    S --> H[Hub<br/>engine.ts]
    H --> P[Provider]
    P --> M[mock]
    P --> O[OpenAI / compatível]
    P --> C[OpenCode CLI]
    H --> R[RunStore]
    R --> F[.agenthub/runs/&lt;id&gt;/]
```

O fluxo principal é:

1. o briefing entra pela CLI ou pela API;
2. o planejador cria um DAG de tarefas;
3. o scheduler libera tarefas quando as dependências são aprovadas;
4. cada entrega é revisada e pode voltar para correção;
5. o sintetizador consolida apenas o que foi aprovado;
6. o dashboard recebe cada transição por SSE.

## Componentes

| Componente | Arquivo | Responsabilidade |
| --- | --- | --- |
| CLI | `src/cli.ts` | Comandos `demo`, `run`, `serve` e `list`; abre o dashboard e acompanha a missão no terminal. |
| Servidor HTTP | `src/server.ts` | API REST, stream SSE, arquivos estáticos, cabeçalhos de segurança e download de artefatos. |
| Orquestrador | `src/engine.ts` | Máquina de estados da missão, scheduler do DAG, revisão, cancelamento, eventos e síntese. |
| Planejamento | `src/plan.ts` | Plano de contingência e validação/normalização do DAG devolvido pelo planejador. |
| Prompts | `src/prompts.ts` | Contratos de prompt para planejar, executar, revisar e sintetizar, incluindo documentos de apoio por papel ou compartilhados. |
| Documentos | `src/documents.ts` | Validação, normalização e limites dos documentos de apoio, com destinos por papel ou `all`. |
| Elenco | `src/agents.ts` | Personas, papéis, cores e status dos oito agentes. |
| Providers | `src/providers/` | Adaptadores para simulação, APIs compatíveis com OpenAI e agentes do OpenCode. |
| Persistência | `src/store.ts` | `state.json` e artefatos Markdown em disco, com escrita serializada e atômica. |
| Dashboard | `public/` | Interface em HTML/CSS/JavaScript puro, sem framework. |
| Configuração | `src/config.ts` | Variáveis de ambiente, porta, concorrência e diretório de dados. |

## Ciclo de uma missão

### 1. Criação

O briefing é normalizado e validado: objetivo obrigatório (3 a 20.000 caracteres), contexto opcional (até 60.000 caracteres), restrições, entregáveis e critérios de sucesso. A missão nasce no estado `planning` e recebe um `runId`. No dashboard, objetivo e contexto também podem ser preenchidos por upload de arquivos de texto.

Opcionalmente, o pedido pode incluir **documentos de apoio por papel ou compartilhados**. Cada documento é validado, salvo em `inputs/<destino>/<documentId>.md` e registrado no `state.json` apenas com metadados. O destino `all` fica em `inputs/all/` e é injetado no planejamento, em todas as tarefas, na revisão e na síntese; os demais destinos continuam restritos ao papel escolhido. O conteúdo é lido do disco na hora de montar cada prompt, então reiniciar a missão não perde os documentos.

### 2. Planejamento

O papel **Atlas** recebe o briefing completo e deve devolver um JSON com 5 a 7 tarefas. Cada tarefa tem:

- `id` curto e único;
- `title` e `description`;
- `role` entre `research`, `analysis`, `writing`, `build` e `design`;
- `dependsOn` com ids de outras tarefas;
- `acceptanceCriteria` objetivos.

O plano passa por `normalizePlan` antes de rodar:

- ids duplicados são corrigidos;
- referências inexistentes e auto-dependências são removidas;
- papéis desconhecidos viram `analysis`;
- ciclos são rejeitados;
- o plano é limitado a 8 tarefas.

Se o formato for inválido, Atlas tenta mais uma vez. Se continuar inválido, a AgentHub usa um plano de contingência local. Falhas de comunicação com o provider não acionam o plano de contingência: a missão falha explicitamente.

### 3. Scheduler do DAG

O scheduler percorre as tarefas pendentes e libera uma tarefa quando:

1. todas as dependências estão `done` (aprovadas, não apenas executadas);
2. o papel da tarefa não está ocupado;
3. o limite de concorrência foi respeitado.

Cada papel executa uma tarefa por vez, mas papéis diferentes trabalham em paralelo. Se uma dependência falhar, as tarefas que dependem dela são marcadas como `failed` e a missão não publica um entregável incompleto.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> running: dependências aprovadas + papel livre
    running --> reviewing: artefato salvo
    reviewing --> done: verdict = approve
    reviewing --> revising: verdict = revise
    revising --> running: feedback incorporado
    reviewing --> failed: 3 tentativas sem aprovação
    running --> failed: erro do provider ou cancelamento
    done --> [*]
    failed --> [*]
```

### 4. Execução

O especialista recebe:

- o briefing compartilhado;
- sua tarefa, papel e critérios de aceite;
- os documentos de apoio anexados para o seu papel e os compartilhados com todo o time;
- os artefatos das tarefas anteriores (limitados para caber no contexto);
- o feedback da revisão anterior, quando está refazendo.

A entrega é limpa (remove cercas de Markdown que envolvem o documento inteiro) e salva em `artifacts/<task>.md` antes da revisão. O artefato tem versão incrementada a cada tentativa.

Os prompts têm orçamento de contexto: a revisão recebe até 60.000 caracteres por artefato; dependências recebem até 60.000 por artefato e 120.000 no total; a síntese recebe até 60.000 por material e 240.000 no total. Documentos de apoio recebem até 30.000 caracteres por documento e 90.000 no total. Quando um texto excede o orçamento, o prompt inclui um marcador explícito de truncamento para o modelo não confundir o corte com ausência de conteúdo.

### 5. Revisão

O papel **Vega** aplica um checklist de excelência: cobertura dos critérios de aceite, concretude, evidência, profundidade, consistência e ausência de placeholders. A resposta deve ser JSON:

```json
{
  "verdict": "revise",
  "score": 72,
  "feedback": "1. Falta fonte nas métricas. 2. O plano não define dono nem orçamento."
}
```

- `approve`: exige nota **mínima de 85/100** e todos os itens do checklist aprovados.
- `revise`: o especialista recebe as correções e tenta novamente.
- **Portão determinístico:** mesmo que o modelo responda `approve`, nota abaixo de 85 ou placeholder (`TODO`, `TBD`, `FIXME`, `lorem ipsum`, "preencher depois") é convertida em `revise` com um evento `review.gate`. Lacuna declarada com a pergunta e 3 opções não é placeholder, inclusive quando o briefing exige o marcador `PENDENTE — [pergunta]`.
- O limite é de **3 tentativas**. Se não houver aprovação, a tarefa falha.
- Se o revisor ficar indisponível após as tentativas, a tarefa segue com aprovação condicional e um aviso explícito no relatório. Esse fallback não passa pelo portão.

### 6. Síntese

O papel **Orion** recebe apenas os artefatos aprovados e produz `final.md`: resumo executivo, seções organizadas por tema, riscos, critérios de sucesso e próximos passos. Também é gerado `report.md` com tarefas, notas, tentativas, tokens e artefatos.

Se a chamada de síntese falhar, a AgentHub monta um documento local concatenando as entregas aprovadas, com um aviso de que a consolidação foi local.

### 7. Encerramento

A missão termina como:

- `completed`: todas as tarefas aprovadas e o entregável publicado;
- `failed`: erro de provider, dependência bloqueada ou revisão esgotada;
- `cancelled`: interrupção pelo usuário; o que já foi produzido permanece em disco.

## Persistência

Cada missão vive em:

```text
.agenthub/
└── runs/
    └── <runId>/
        ├── state.json
        ├── inputs/
        │   ├── planner/
        │   │   └── <documentId>.md
        │   └── research/
        │       └── <documentId>.md
        └── artifacts/
            ├── t1.md
            ├── t2.md
            ├── final.md
            └── report.md
```

- `state.json` guarda briefing, status, esforço, documentos (metadados), tarefas, agentes, eventos, artefatos e estatísticas.
- A escrita usa arquivo temporário + `rename`, com fila por missão, para evitar JSON truncado.
- Nomes de arquivo e ids são validados contra travessia de diretório.
- Não há banco de dados. Para apagar uma missão, basta remover a pasta.
- Missões interrompidas por queda do servidor são retomadas automaticamente na subida, respeitando o limite de reinícios automáticos; artefatos já gerados permanecem e a missão também pode ser reiniciada manualmente.

## API HTTP e tempo real

| Método | Rota | Função |
| --- | --- | --- |
| `GET` | `/api/health` | Status, providers disponíveis e defaults. |
| `GET` | `/api/runs` | Histórico resumido. |
| `POST` | `/api/runs` | Cria uma missão com briefing e documentos opcionais, ou a demonstração (`{"demo":true}`). |
| `GET` | `/api/runs/:id` | Estado completo. |
| `GET` | `/api/runs/:id/events` | Stream SSE com o estado a cada transição. |
| `GET` | `/api/runs/:id/artifacts/:artifactId` | Conteúdo do artefato; `?download=1` força download. |
| `POST` | `/api/runs/:id/cancel` | Cancela a missão. |
| `POST` | `/api/runs/:id/retry` | Reinicia uma missão falha ou cancelada preservando o trabalho aprovado. |

O corpo de `POST /api/runs` aceita `goal`, `context`, `constraints`, `deliverables`, `successCriteria`, `provider`, `model`, `concurrency`, `effort` e `documents`. Cada item de `documents` tem `role`, `filename` e `content`; os limites são 60.000 caracteres por documento, 12 documentos e 240.000 no total. Conteúdo binário é rejeitado.

`effort` aceita `auto`, `low`, `medium` ou `high`; valores desconhecidos retornam `400`. No modo `auto`, o plano normalizado carrega `task.effort` e o valor efetivo segue no `CompletionMeta` de cada chamada.

### Controle de esforço

O esforço é resolvido em duas camadas:

1. **missão** — `auto` ou um nível fixo (`low`, `medium`, `high`), persistido em `RunState.effort`;
2. **tarefa** — `TaskDefinition.effort`, definido pelo planejador no modo automático ou herdado da missão no modo fixo.

No modo `auto`, `normalizePlan` valida o `effort` devolvido pelo planejador. Se o campo faltar, usa um fallback por papel: pesquisa, análise e execução ficam em `high`; conteúdo e design, em `medium`. No modo fixo, todas as tarefas são sobrescritas pelo nível escolhido.

Cada prompt recebe uma diretiva diferente: `low` pede o mínimo completo sem pesquisa adicional, `medium` equilibra profundidade e velocidade, e `high` exige alternativas, evidências e revisão. A revisão tem uma diretiva própria para continuar sendo um portão de qualidade.

Providers podem usar `meta.effort` de forma nativa: o OpenCode troca o modelo por uma variante configurada em `AGENTHUB_OPENCODE_EFFORT_MODELS`; o OpenAI envia `reasoning_effort` quando o modelo é compatível. Sem essas opções, a diretiva no prompt continua valendo.

### Retomada

Uma missão `failed` ou `cancelled` pode ser reiniciada pelo botão **Reiniciar missão** no dashboard ou por `POST /api/runs/:id/retry`.

1. tarefas `done` e seus artefatos são mantidas;
2. tarefas incompletas voltam para `pending`;
3. se uma tarefa incompleta já tem artefato em disco, Vega reavalia esse artefato antes de gerar de novo;
4. se a reavaliação aprovar, a tarefa vira `done` sem consumir uma nova geração;
5. se pedir ajustes, a próxima geração continua com o feedback recebido;
6. o DAG, a revisão e a síntese seguem normalmente a partir do estado retomado.

O contador `retryCount` e o evento `run.retrying` registram cada reinício. Missões concluídas não podem ser reiniciadas.

### Reinício automático

Quando uma missão falha, o `Hub` agenda um reinício automático com espera exponencial (`AGENTHUB_AUTO_RETRY_DELAY_MS`, padrão 15s, dobrando até 2 min) e limite de ciclos (`AGENTHUB_AUTO_RETRY_MAX`, padrão 5). Cada ciclo emite `run.auto-retry`; ao esgotar o limite, emite `run.auto-retry-exhausted` e espera ação manual.

No `Hub.init`, missões que estavam em execução quando o servidor caiu são marcadas como interrompidas e entram na mesma fila de reinício automático. O contador persistido `autoRetryCount` sobrevive a reinícios do processo, então abrir e fechar o servidor não gera loops infinitos.

O retorno da última revisão é guardado em `task.retryFeedback` e reinjetado no prompt da próxima tentativa, para o especialista corrigir o ponto apontado em vez de recomeçar às cegas.

O dashboard mantém o stream SSE aberto quando a missão falha, porque ela pode voltar sozinha. Se a conexão cair, o `EventSource` reconecta a cada 2s (valor enviado no `retry:` do SSE) e recebe o estado atual assim que o servidor responde.

## Providers

A interface `Provider` tem um único método:

```ts
interface Provider {
  readonly kind: string;
  readonly model: string;
  complete(request: CompletionRequest): Promise<CompletionResult>;
}
```

| Provider | Como funciona | Ferramentas |
| --- | --- | --- |
| `mock` | Simulação determinística, sem rede. | Não. |
| `openai` | `POST /chat/completions` em qualquer endpoint compatível. | Não. |
| `opencode` | Executa `opencode run --agent` e lê eventos NDJSON. | Depende do agente. |

O `CompletionResult` carrega texto e tokens de entrada/saída. Quando o provider não informa tokens, a AgentHub estima por caracteres. Tarefas usam até 3 tentativas de comunicação; revisão e planejamento têm políticas próprias.

O guia do provider OpenCode está em [opencode.md](opencode.md).

## Segurança e limites

- O servidor escuta em `127.0.0.1` por padrão e não envia telemetria.
- O dashboard não tem autenticação; não exponha a porta na internet.
- Em loopback, requisições com `Host` não local são rejeitadas com `403` para dificultar DNS rebinding.
- Headers incluem CSP, `X-Frame-Options`, `Permissions-Policy`, `nosniff` e `Referrer-Policy`.
- O corpo de requisições é limitado a 1 MB; artefatos e ids são validados.
- O renderer Markdown escapa HTML antes de formatar; ainda assim, conteúdo de LLM é **não confiável** e deve ser revisado.
- `mock` e `openai` são somente texto: não executam shell, não editam arquivos e não navegam.
- O provider `opencode` pode dar aos agentes as ferramentas que eles já têm. A AgentHub **não impõe** permissões; elas vêm do arquivo do agente no OpenCode.
- O perfil padrão libera terminal apenas no papel de execução (`agenthub-terminal`); `serve:terminal` libera terminal para todos os papéis de trabalho com concorrência 1. A escrita é restrita por prompt/permissões a `.agenthub/workspace/`, mas **não há sandbox**: comandos de shell podem alcançar outros caminhos.
- Não há controle de custo por missão. Acompanhe tokens no dashboard e no relatório.

## Decisões de projeto

- **Sem framework no frontend.** O dashboard é HTML/CSS/JS puro e o renderer é pequeno e auditável.
- **Sem banco de dados.** Uma pasta por missão é fácil de inspecionar, versionar e apagar.
- **Estado explícito.** Toda tarefa e toda missão têm estados nomeados; não há progresso implícito.
- **Local-first.** O caminho padrão funciona offline com `mock`.
- **Texto por padrão.** Ferramentas são uma opção consciente do provider `opencode`, não o comportamento padrão. O terminal é habilitado por perfil e por agente.

## Como estender

### Novo provider

1. Implemente `Provider` em `src/providers/<nome>.ts`.
2. Registre o kind e as opções em `src/providers/index.ts`.
3. Inclua o provider em `providerAvailability` e na validação do servidor.
4. Adicione testes de parsing, erros e cancelamento.
5. Documente variáveis de ambiente e limites.

### Novo papel

1. Adicione o papel em `src/types.ts` e no elenco em `src/agents.ts`.
2. Ajuste os prompts e o scheduler se o papel não for um worker.
3. Atualize o dashboard (`ROLE_LABELS`, `ROLE_COLORS`) e os testes.

### Reinício automático

Já implementado: `Hub.scheduleAutoRetry` agenda a retomada com espera exponencial e limite, tanto depois de uma falha quanto no `Hub.init` para missões interrompidas. Tarefas que estavam em execução no momento da queda voltam para `pending`; artefatos em disco são reavaliados antes de gerar de novo. A idempotência é garantida pelo estado persistido em `state.json` e pelo contador `autoRetryCount`.
