# Conectar seus agentes do OpenCode

Este guia explica como usar os agentes que você já configurou no OpenCode como os especialistas da AgentHub.

A integração é opcional. O caminho padrão (`mock`) continua funcionando sem OpenCode, sem chave e sem rede.

## O que a integração faz

O provider `opencode` transforma cada etapa da AgentHub em uma chamada do CLI:

```text
opencode run --format json --agent <id-do-agente>
```

O prompt da etapa é enviado pelo **stdin**. O adaptador lê os eventos NDJSON, extrai o texto final e soma os tokens informados em `step_finish`.

Cada chamada cria uma **sessão nova**. O contexto compartilhado entre tarefas não vem do histórico da sessão: a AgentHub monta o prompt com o briefing e com os artefatos das dependências, como faz com qualquer outro provider.

O que continua sendo responsabilidade da AgentHub:

- criar o plano e validar o DAG;
- decidir quando uma tarefa pode rodar;
- controlar concorrência e dependências;
- revisar cada entrega e pedir correção;
- consolidar o documento final e o relatório.

O que vem do OpenCode:

- modelo e autenticação;
- system prompt, skills e MCP do agente;
- permissões de ferramentas;
- cota e custo do provider usado pelo OpenCode.

```mermaid
sequenceDiagram
    participant H as AgentHub
    participant C as opencode CLI
    participant S as Serviço OpenCode
    participant M as Modelo

    H->>C: opencode run --format json --agent <id>
    H->>C: prompt pelo stdin
    C->>S: cria sessão e envia o prompt
    S->>M: chamada com modelo/permissões do agente
    M-->>S: resposta
    S-->>C: eventos NDJSON
    C-->>H: text + step_finish (tokens) + error
    H->>H: salva artefato, revisa e segue o DAG
```

## Pré-requisitos

- AgentHub com Node.js 20.3 ou superior;
- OpenCode V2 instalado e autenticado (`opencode --version`);
- um agente `primary` ou `all` para cada papel que você quer usar.

Agentes com `mode: subagent` rodam apenas como filhos de outro agente e **não podem ser selecionados diretamente** por `opencode run --agent`. Se o seu agente é um subagente puro, promova-o para `primary`/`all` ou crie um agente principal que delegue a ele.

## Configuração rápida

### Setup já incluído neste repositório

Os dez agentes de exemplo já estão em `.opencode/agents/` e o arquivo `.env.opencode` mapeia cada papel para o agente correspondente. O script carrega esse arquivo sem alterar o resto do seu ambiente:

```powershell
npm run serve:opencode
```

Para uma missão pela CLI:

```powershell
npm run mission:opencode -- "Criar um guia de rotina para freelancers"
```

O perfil usa concorrência 2, `AGENTHUB_OPENCODE_TIMEOUT_MS=900000` e os ids `agenthub-atlas`, `agenthub-nova`, `agenthub-kepler`, `agenthub-lumen`, `agenthub-terminal`, `agenthub-iris`, `agenthub-vega` e `agenthub-orion`. O papel de execução usa o terminal; os demais são somente leitura.

### Gerar imagens e vídeos com Python

O arquivo `.env.opencode-python` ativa o perfil de execução: os papéis de trabalho usam o agente **agenthub-python**, enquanto planejamento, revisão e síntese continuam somente texto.

O arquivo `.env.opencode-terminal` dá terminal a **todos os papéis de trabalho** usando o agente **agenthub-terminal**. Ele usa concorrência 1 e `AGENTHUB_OPENCODE_AUTO=true`:

```powershell
npm run serve:python
npm run mission:python -- "Criar 3 imagens e um vídeo de 10s para o lançamento"
```

- Concorrência 1 e `AGENTHUB_OPENCODE_ALLOW_TOOLS=true`.
- Os arquivos ficam em `.agenthub/workspace/<tarefa>/`.
- O agente pode rodar `python`, `py`, `pip`, `ffmpeg`, `ffprobe` e `cd`.
- A escrita é limitada a `.agenthub/workspace/`; os demais agentes continuam sem edição e sem shell.
- O relatório da tarefa lista caminho, formato, dimensões/duração e comando de reprodução. Os binários não entram na lista de artefatos do dashboard.
- Não é um sandbox: Python tem acesso à rede e ao filesystem do usuário. Rode apenas missões confiáveis.

### Um agente para todos os papéis

Use esta opção para testar o fluxo com um único agente:

**PowerShell**

```powershell
$env:AGENTHUB_OPENCODE_AGENT = "plan"
npm run mission -- "Criar um guia de rotina para freelancers" --provider opencode
```

**Bash**

```bash
export AGENTHUB_OPENCODE_AGENT="plan"
npm run mission -- "Criar um guia de rotina para freelancers" --provider opencode
```

### Um agente por papel

O mapa é um JSON de `papel → id do agente`:

```powershell
$env:AGENTHUB_OPENCODE_AGENTS = '{"planner":"plan","research":"plan","analysis":"plan","writing":"plan","build":"build","design":"plan","reviewer":"plan","synthesizer":"plan"}'
npm run mission -- "Criar um guia de rotina para freelancers" --provider opencode
```

Papéis disponíveis:

| Papel | Persona | Responsabilidade |
| --- | --- | --- |
| `planner` | Atlas | Divide o briefing em um DAG de tarefas. |
| `research` | Nova | Investiga contexto, público, referências e lacunas. |
| `analysis` | Kepler | Estrutura estratégia, métricas e riscos. |
| `writing` | Lumen | Produz narrativa e textos prontos. |
| `build` | Forge | Monta o plano de execução e os entregáveis. |
| `design` | Iris | Define experiência, direção visual e jornada. |
| `reviewer` | Vega | Avalia cada entrega contra os critérios. |
| `synthesizer` | Orion | Consolida o documento final. |

Se um papel não estiver no mapa, o agente definido em `AGENTHUB_OPENCODE_AGENT` é usado como fallback. Sem fallback, a chamada daquele papel falha com uma mensagem explícita.

### Pela CLI

Os mesmos ajustes podem ser feitos por flags, sem exportar variáveis:

```bash
npm run mission -- "Criar um guia de rotina" \
  --provider opencode \
  --opencode-agent plan
```

```bash
npm run mission -- "Criar um guia de rotina" \
  --provider opencode \
  --opencode-map '{"planner":"plan","reviewer":"plan","synthesizer":"plan"}' \
  --concurrency 2
```

As flags `--opencode-agent`, `--opencode-map`, `--opencode-model`, `--opencode-bin` e `--opencode-tools` são convertidas em variáveis de ambiente antes de o servidor subir.

### Pelo dashboard

Suba o servidor com a configuração no ambiente:

**PowerShell**

```powershell
$env:AGENTHUB_OPENCODE_AGENT = "plan"
npm run serve
```

A opção **OpenCode (agentes locais)** aparece habilitada no formulário de nova missão. Sem configuração, ela aparece como “não configurado” e fica desabilitada.

## Agentes prontos para usar

O diretório [`examples/opencode/agents`](../examples/opencode/agents) contém dez agentes de exemplo: oito perfis de papel somente leitura, um executor Python com permissões restritas ao workspace e um executor de terminal com shell amplo e escrita restrita ao workspace.

```text
examples/opencode/agents/
├── agenthub-atlas.md
├── agenthub-nova.md
├── agenthub-kepler.md
├── agenthub-lumen.md
├── agenthub-forge.md
├── agenthub-iris.md
├── agenthub-vega.md
├── agenthub-orion.md
├── agenthub-python.md
└── agenthub-terminal.md
```

Copie os arquivos para um destes locais:

- `.opencode/agents/` no projeto em que a AgentHub roda;
- `~/.config/opencode/agents/` para disponibilizar em todos os projetos.

Depois use o mapa completo:

```powershell
$env:AGENTHUB_OPENCODE_AGENTS = '{"planner":"agenthub-atlas","research":"agenthub-nova","analysis":"agenthub-kepler","writing":"agenthub-lumen","build":"agenthub-terminal","design":"agenthub-iris","reviewer":"agenthub-vega","synthesizer":"agenthub-orion"}'
npm run mission -- "Criar um guia de rotina para freelancers" --provider opencode --concurrency 2
```

Os templates são um ponto de partida. Eles não substituem o prompt de papel que a AgentHub envia; servem para dar identidade, modelo e permissões ao agente no OpenCode.

## Como o prompt é montado

Cada chamada combina três blocos:

```text
# Instruções do papel
<system prompt da etapa>

# Entrada da missão
<briefing, tarefa, critérios e artefatos>

# Modo de execução
<regra de ferramentas + prioridade das instruções>
```

Por padrão, o adaptador instrui o agente a **não usar ferramentas, não editar arquivos, não executar comandos e não fazer perguntas**. Isso reduz o risco de cinco tarefas paralelas mexerem no mesmo diretório.

Essa instrução é apenas texto: **não é um sandbox**. A garantia real vem das permissões do próprio agente no OpenCode.

## Permissões e segurança

### Agente somente leitura

Um agente de exemplo:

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

Regras importantes:

- `mode: primary` ou `mode: all` permite a seleção direta;
- `edit` cobre edição, escrita e patch de arquivos;
- `shell` cobre comandos;
- a última regra que casa vence, então coloque regras amplas antes das exceções;
- um agente sem permissão explícita pode herdar o comportamento padrão do OpenCode.

### Ferramentas

Se você quiser que os agentes usem ferramentas:

```powershell
$env:AGENTHUB_OPENCODE_ALLOW_TOOLS = "true"
```

Isso remove a instrução de “não use ferramentas”, mas não altera permissões. Aprovações do OpenCode podem bloquear a execução; `AGENTHUB_OPENCODE_AUTO=true` passa `--auto`, que aprova automaticamente o que não estiver explicitamente negado. Use com cautela.

Com ferramentas habilitadas, tarefas paralelas podem disputar o mesmo diretório. Opções:

- use agentes somente leitura para papéis de pesquisa, análise, design e revisão;
- rode a missão em um worktree separado;
- aponte `AGENTHUB_OPENCODE_CWD` para um diretório isolado.

### Diretório de trabalho

```powershell
$env:AGENTHUB_OPENCODE_CWD = "C:\work\minha-missao"
```

O diretório é passado ao processo do OpenCode. Um diretório separado evita que agentes com ferramentas alterem o projeto principal.

### Ambiente e segredos

O processo do OpenCode herda o ambiente do servidor da AgentHub, incluindo chaves configuradas. Não exponha o dashboard sem autenticação e não execute agentes de terceiros sem revisar as permissões.

## Variáveis de ambiente

| Variável | Padrão | Função |
| --- | --- | --- |
| `AGENTHUB_PROVIDER` | `mock` | Pode ser `mock`, `openai` ou `opencode`. |
| `AGENTHUB_OPENCODE_AGENT` | — | Um agente para todos os papéis. |
| `AGENTHUB_OPENCODE_AGENTS` | — | Mapa JSON `papel → agente`; sobrepõe o atalho. |
| `AGENTHUB_OPENCODE_BIN` | `opencode` | Executável do CLI. |
| `AGENTHUB_OPENCODE_MODEL` | — | Modelo opcional no formato `provider/modelo`. |
| `AGENTHUB_OPENCODE_EFFORT_MODELS` | — | JSON `esforço → provider/modelo#variante` para trocar o modelo por esforço. |
| `AGENTHUB_OPENCODE_CWD` | diretório atual | Diretório de trabalho dos agentes. |
| `AGENTHUB_OPENCODE_TIMEOUT_MS` | `600000` | Timeout por chamada, em ms. |
| `AGENTHUB_OPENCODE_ALLOW_TOOLS` | `false` | Remove a instrução de não usar ferramentas. |
| `AGENTHUB_OPENCODE_AUTO` | `false` | Passa `--auto` ao OpenCode. |
| `AGENTHUB_OPENCODE_STANDALONE` | `false` | Passa `--standalone`, usando um servidor privado. |

## Escolher o esforço

A AgentHub aceita `auto`, `low`, `medium` e `high` no dashboard, na API (`"effort"`) e na CLI (`--effort`). Em todos os casos, a diretiva de esforço entra no prompt enviado ao agente.

No modo `auto`, Atlas escolhe o esforço de cada tarefa no próprio plano. O dashboard mostra o nível no cartão da tarefa e a revisão continua usando um padrão mínimo de qualidade.

### Controle real por variantes do modelo

O OpenCode aceita `--model provider/modelo#variante`. Se o seu modelo tiver variantes de raciocínio, mapeie cada nível:

```powershell
$env:AGENTHUB_OPENCODE_EFFORT_MODELS = '{"low":"opencode/modelo#low","medium":"opencode/modelo#medium","high":"opencode/modelo#high"}'
```

O adaptador usa a variante quando `meta.effort` existe; sem mapeamento, usa `AGENTHUB_OPENCODE_MODEL` ou o modelo padrão do agente. As variantes precisam existir de verdade: um nome inventado faz o CLI falhar na resolução do modelo. Consulte `opencode models` e a documentação do provider antes de configurar.

Sem variantes, o esforço continua funcionando por instrução no prompt — a diferença é que o modelo não muda.

## Tempo, custo e concorrência

- Cada chamada abre um processo e uma sessão. Em testes reais, tarefas com o agente `plan` levaram de dezenas de segundos a alguns minutos.
- O timeout é **por chamada**, não por missão. O padrão é 10 minutos.
- Uma missão completa com 6 tarefas, revisões e síntese pode levar bem mais de 10 minutos. Aumente `AGENTHUB_OPENCODE_TIMEOUT_MS` se necessário e não confunda com o timeout do seu terminal.
- A concorrência padrão é 3. Para começar, use 2 e acompanhe o consumo no dashboard.
- Os tokens vêm dos eventos `step_finish` do OpenCode. Se o CLI não informar, a AgentHub estima por caracteres.
- A AgentHub não impõe orçamento. O custo é o do modelo configurado no OpenCode.
- O dashboard mostra o estado por tarefa, não o streaming token a token.

### Reiniciar sem perder trabalho

Se uma missão falhar ou for cancelada, use **Reiniciar missão** no dashboard ou `POST /api/runs/:id/retry`. Tarefas já aprovadas e seus artefatos são preservados. Se uma tarefa incompleta tiver artefato salvo em disco, a Vega o reavalia antes de gerar de novo; quando ele é aprovado, nenhuma nova chamada ao OpenCode é feita para aquela tarefa. Isso é útil em pesquisas longas que falharam apenas na revisão.

Por padrão o AgentHub também reinicia sozinho: falhas agendam uma nova tentativa com espera crescente (15s, 30s, 60s, 120s, 120s) e limite de 5 ciclos, e missões interrompidas por reinício do servidor voltam automaticamente na subida. Para controlar:

```powershell
$env:AGENTHUB_AUTO_RETRY = "false"       # desliga
$env:AGENTHUB_AUTO_RETRY_MAX = "5"       # ciclos por missão
$env:AGENTHUB_AUTO_RETRY_DELAY_MS = "15000"
```

## Solução de problemas

| Sintoma | Causa provável | O que fazer |
| --- | --- | --- |
| `Provider opencode sem agentes` | Nenhum mapa/atalho definido. | Defina `AGENTHUB_OPENCODE_AGENT` ou `AGENTHUB_OPENCODE_AGENTS`. |
| `Nenhum agente mapeado para o papel...` | O mapa não cobre o papel e não há fallback. | Adicione a chave do papel ou defina o agente único. |
| `OpenCode saiu com código 1` | Agente inexistente, modo inválido, modelo sem acesso ou erro de autenticação. | Rode o mesmo comando manualmente e leia a mensagem extraída do evento `error`. |
| `model not found` / erro ao resolver variante | `AGENTHUB_OPENCODE_EFFORT_MODELS` aponta para uma variante que não existe. | Confira `opencode models` ou remova o mapeamento; o prompt continua aplicando o esforço. |
| `não retornou texto` | O agente não produziu uma resposta final. | Verifique autenticação/modelo e teste `opencode run --agent <id> "Responda OK"`. |
| Timeout | Tarefa longa ou modelo lento. | Aumente `AGENTHUB_OPENCODE_TIMEOUT_MS` e reduza a concorrência. |
| Agente pede permissão e trava | Permissão `ask` no OpenCode. | Use um agente somente leitura ou configure `--auto` com cautela. |
| Erro de execução no PowerShell | Política de execução bloqueia `opencode.ps1`. | Use `cmd /c opencode ...` ou ajuste a política; o adaptador já chama o CLI via `cmd.exe` no Windows. |
| `opencode` não encontrado | CLI fora do PATH. | Instale o OpenCode ou defina `AGENTHUB_OPENCODE_BIN`. |
| Subagente não selecionável | `mode: subagent`. | Promova para `primary`/`all` ou crie um agente principal. |

### Teste mínimo

Antes de rodar uma missão inteira, valide o agente manualmente:

```powershell
cmd /c "opencode run --agent plan --format json ""Responda apenas OK"""
```

Se o CLI responder, configure a AgentHub e comece com concorrência 2.

## Limitações desta integração

- É um adaptador de **CLI**, não a API de servidor do OpenCode. Não há streaming token a token nem reutilização de sessão.
- Cada etapa recebe uma sessão nova; o contexto é reconstruído pelo prompt da AgentHub.
- O adaptador não altera permissões do OpenCode; elas continuam valendo.
- Não há sandbox de ferramentas, orçamento por missão ou controle de custo.
- Agentes `subagent` puros não são selecionáveis diretamente.
- O comportamento depende da versão do CLI. O formato NDJSON foi validado com OpenCode V2; versões futuras podem mudar eventos.
- A integração nativa com o servidor do OpenCode (sessões, streaming e aprovação em tempo real) está no roadmap.
