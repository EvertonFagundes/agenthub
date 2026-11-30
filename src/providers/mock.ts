import type { CompletionRequest, CompletionResult, Provider, StorySection } from "./types.js";
import { defaultPlan } from "../plan.js";
import type { Role } from "../types.js";
import { estimateTokens, hashString, truncate } from "../utils.js";

type DelayOption = number | [number, number];

interface MockProviderOptions {
  delayMs?: DelayOption;
}

function abortError(): Error {
  const error = new Error("Execução cancelada");
  error.name = "AbortError";
  return error;
}

async function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortError();
  if (ms <= 0) return;

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    function onAbort(): void {
      clearTimeout(timer);
      reject(abortError());
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function briefGoal(goal: string | undefined): string {
  return truncate((goal ?? "a missão definida pelo time").trim(), 220);
}

function shortGoal(goal: string | undefined): string {
  return truncate((goal ?? "a missão").trim(), 145);
}

function adjustments(feedback: string | undefined, attempt: number): string {
  if (attempt <= 1) return "";
  return `

## Ajustes incorporados na revisão

A versão anterior recebeu o seguinte retorno do time de revisão:

> ${truncate(feedback ?? "Reforçar especificidade e critérios verificáveis.", 500)}

Nesta versão, os pontos foram incorporados de forma explícita:

- Responsáveis e critérios de verificação foram adicionados ao checklist.
- As metas agora têm linha de base, janela de medição e ação de rollback.
- As suposições críticas foram separadas do que já está decidido.
`;
}

function researchOutput(goal: string, taskTitle: string): string {
  return `# ${taskTitle}

**Missão:** ${briefGoal(goal)}

> Esta entrega organiza o contexto que o restante do time precisa para decidir com segurança. Onde não existe dado primário, a hipótese está marcada como **suposição a validar**.

## 1. Leitura do contexto

A missão pede uma solução compreensível no primeiro contato e valiosa antes de exigir esforço do público. Para **${shortGoal(goal)}**, o risco central não é falta de opções — é falta de clareza sobre **para quem**, **qual mudança** e **por que agora**.

### Público provável

- **Núcleo:** quem já sente o problema e busca ativamente uma alternativa.
- **Adjacente:** quem reconhece o problema, mas ainda resolve com processos manuais.
- **Cético:** quem já testou soluções parecidas e não percebeu diferença suficiente para trocar.

## 2. Panorama e concorrência

Três padrões costumam aparecer em mercados nesta fase:

1. **Comoditização da mensagem** — todos prometem simplicidade, velocidade e resultado sem provar.
2. **Excesso de funcionalidades** — a proposta cresce, mas a razão para escolher não fica mais clara.
3. **Atrito na primeira experiência** — o valor existe, mas demora a aparecer.

**Suposição a validar:** há espaço para uma proposta que ganhe por clareza e prova rápida, não por volume de recursos.

## 3. Insights acionáveis

1. **Clareza vence quantidade.** A primeira tela e a primeira frase precisam responder “o que muda para mim?”.
2. **Prova antes de compromisso.** Demonstrar valor com um artefato concreto reduz a hesitação mais do que qualquer promessa.
3. **Uma decisão por vez.** A jornada deve pedir o próximo passo, não o compromisso final.
4. **Consistência entre canais.** A mesma promessa precisa aparecer na landing page, no e-mail e no atendimento.

## 4. O que ainda não sabemos

- Qual segmento responde mais rápido ao primeiro contato?
- Quanto tempo o público tolera até perceber valor?
- Qual objeção domina a decisão: preço, confiança ou esforço de mudança?

## 5. Recomendação para o time

Priorizar um recorte de público e uma promessa única antes de ampliar canais. A próxima tarefa deve transformar os insights acima em uma tese de posicionamento com critérios mensuráveis.`;
}

function strategyOutput(goal: string, taskTitle: string, attempt: number, feedback?: string): string {
  return `# ${taskTitle}

**Missão:** ${briefGoal(goal)}

## Tese central

Para o público que precisa resolver **${shortGoal(goal)}**, a proposta deve ser a forma **mais clara e verificável** de chegar ao resultado — porque cada etapa reduz uma decisão em vez de criar novas.

## Público prioritário

**Núcleo:** pessoas ou equipes que já reconhecem o problema, comparam alternativas e valorizam previsibilidade.

**Por que começar por aqui:** o problema é urgente o suficiente para justificar uma troca, e o valor pode ser demonstrado em uma primeira experiência curta.

## Proposta de valor

> Entregar o resultado essencial em menos etapas, com prova visível de progresso e sem exigir que o público aprenda um processo novo.

### Três pilares

1. **Clareza** — a promessa, o próximo passo e o resultado esperado são compreensíveis em segundos.
2. **Prova** — cada etapa produz algo concreto que o público pode ver, usar ou compartilhar.
3. **Continuidade** — o valor não termina no primeiro uso; existe um caminho natural para voltar.

## Diferenciais defensáveis

- Uma jornada desenhada em torno de uma decisão, não de um catálogo de recursos.
- Consistência entre promessa, entrega e comunicação.
- Aprendizado acumulado sobre objeções e uso real.

## Decisões e trade-offs

| Decisão | Ganho | Custo aceito |
| --- | --- | --- |
| Um público prioritário | Mensagem mais afiada | Menor alcance inicial |
| Um resultado principal | Prova de valor rápida | Menos amplitude de recursos |
| Poucos pontos de contato | Consistência | Crescimento mais lento |

## Critérios de sucesso

| Critério | Como saberemos |
| --- | --- |
| Compreensão | O público consegue explicar a proposta com as próprias palavras |
| Ativação | A primeira experiência leva ao resultado essencial sem ajuda |
| Retenção | Uma parcela relevante retorna para o segundo uso |
| Eficiência | O custo de aquisição se mantém sustentável com o tempo de retorno |

## O que não vamos fazer agora

Não vamos competir por amplitude de funcionalidades nem por preço. A prioridade é provar que a proposta é compreendida e que o valor aparece cedo.${adjustments(feedback, attempt)}`;
}

function designOutput(goal: string, taskTitle: string): string {
  return `# ${taskTitle}

**Missão:** ${briefGoal(goal)}

## Princípio norteador

**Mostrar o valor antes de pedir esforço.** A experiência deve provar que a promessa é real no primeiro contato e tornar o próximo passo óbvio.

## Jornada em cinco etapas

1. **Descoberta** — uma promessa específica e uma prova visual do resultado.
2. **Primeiro passo** — uma ação de baixo compromisso, com expectativa clara de tempo.
3. **Momento de valor** — o resultado essencial aparece antes de qualquer cadastro longo.
4. **Confirmação** — o público entende o que ganhou e o que pode fazer agora.
5. **Retorno** — um motivo relevante para voltar, sem ruído promocional.

## Direção visual

- **Tom:** confiante, limpo e humano; menos “dashboard corporativo”, mais clareza editorial.
- **Hierarquia:** uma ideia por seção, com contraste forte entre promessa e detalhe.
- **Cor:** base neutra com uma cor de destaque usada apenas para ação e progresso.
- **Tipografia:** títulos expressivos, corpo altamente legível, números tabulares para métricas.
- **Movimento:** transições curtas que explicam mudança de estado, nunca decoração.

## Momentos que precisam encantar

- A primeira frase precisa gerar reconhecimento imediato.
- O primeiro resultado precisa parecer “meu”, não uma demonstração genérica.
- O estado vazio deve orientar a próxima ação, não parecer um erro.

## Critérios de qualidade

- A promessa principal é compreensível sem rolar a página.
- O caminho até o momento de valor tem no máximo três decisões.
- Nenhuma tela depende de instrução externa para ser entendida.
- Estados de carregamento, vazio e erro mantêm a mesma voz e direção.

## Acessibilidade e inclusão

Contraste mínimo AA, navegação por teclado em todos os fluxos, textos alternativos e linguagem sem jargão interno. A experiência precisa funcionar bem em telas pequenas e conexões lentas.`;
}

function writingOutput(goal: string, taskTitle: string): string {
  return `# ${taskTitle}

**Missão:** ${briefGoal(goal)}

## Mensagem central

> **${shortGoal(goal)}** — com um caminho claro, prova em cada etapa e menos esforço para chegar ao resultado.

## Pilares de mensagem

1. **Clareza:** você entende o que vai acontecer antes de começar.
2. **Prova:** cada etapa entrega algo concreto, não uma promessa.
3. **Continuidade:** o valor continua depois do primeiro uso.

## Tom de voz

Direto, caloroso e específico. Frases curtas. Zero superlativos vazios. Explicar antes de persuadir. Falar com uma pessoa, não com “o mercado”.

**Evitar:** “revolucionário”, “único no mercado”, “solução completa para tudo”.

## Textos prontos

### Headline

**${shortGoal(goal)}, sem complicação.**

### Subheadline

Um caminho claro para chegar ao resultado — com prova em cada etapa e sem processos desnecessários.

### CTA principal

**Começar agora →**

### Microcopy de apoio

Leva menos de 2 minutos para entender. Você não precisa configurar nada para ver o primeiro resultado.

### E-mail de convite

**Assunto:** O caminho mais claro para ${shortGoal(goal)}

Olá,

Se você já tentou resolver isso antes e sentiu que faltava clareza, este convite é para você.

Criamos uma forma mais direta de chegar ao resultado: você entende o próximo passo, vê uma prova concreta e decide com calma.

**Comece pelo primeiro passo →**

Se não fizer sentido, tudo bem — sem sequência automática de mensagens.

## Objeções e respostas

| Objeção | Resposta |
| --- | --- |
| “Já tentei algo parecido.” | A diferença está na primeira experiência: você vê o resultado antes de assumir um compromisso longo. |
| “Vai dar trabalho configurar.” | O primeiro passo foi desenhado para produzir valor sem configuração. |
| “Não sei se serve para o meu caso.” | A proposta começa por um recorte claro e mostra exemplos concretos antes da decisão. |
| “Quanto custa?” | O preço aparece junto do valor esperado, sem letras miúdas. |

## Regra editorial

Se uma frase puder ser usada por qualquer concorrente, ela ainda não está pronta. Toda peça precisa citar uma mudança concreta para o público.`;
}

function buildOutput(goal: string, taskTitle: string): string {
  return `# ${taskTitle}

**Missão:** ${briefGoal(goal)}

## Fases de execução

| Fase | Entrega principal | Papel responsável | Depende de |
| --- | --- | --- | --- |
| 1. Fundação | Diagnóstico, tese e critérios de sucesso | Análise | Pesquisa |
| 2. Experiência | Jornada, direção visual e protótipo do momento de valor | Design | Fundação |
| 3. Narrativa | Mensagem central, textos e materiais dos canais prioritários | Conteúdo | Fundação |
| 4. Montagem | Fluxo ponta a ponta, instrumentação e checklist | Execução | Experiência + Narrativa |
| 5. Validação | Teste com público real e ajuste do primeiro contato | Pesquisa + Revisão | Montagem |

## Sequência recomendada

1. **Semana 1 — decidir:** fechar público, proposta e critério de sucesso.
2. **Semana 2 — desenhar:** validar a jornada e o momento de valor em baixa fidelidade.
3. **Semana 3 — construir:** montar o fluxo mínimo com instrumentação desde o início.
4. **Semana 4 — validar:** testar com 5 a 8 pessoas do público prioritário e corrigir atritos.

## Dependências críticas

- Nenhum texto final antes da tese de posicionamento.
- Nenhuma automação antes de validar o caminho manual.
- Nenhum investimento em mídia antes de confirmar a ativação.

## Checklist de prontidão

- [ ] Público prioritário e promessa central documentados.
- [ ] Jornada do primeiro contato até o valor revisada.
- [ ] Textos e estados de interface aprovados.
- [ ] Instrumentação das métricas principais funcionando.
- [ ] Plano de resposta a incidentes e contato de suporte definidos.
- [ ] Critério de pausa e rollback acordado com o time.

## Plano de contingência

Se a ativação ficar abaixo da meta, reduzir o escopo da jornada e testar uma promessa mais específica antes de ampliar o tráfego. Se a compreensão ficar baixa, revisar a primeira frase e os exemplos, não adicionar novas funcionalidades.`;
}

function metricsOutput(goal: string, taskTitle: string, attempt: number, feedback?: string): string {
  return `# ${taskTitle}

**Missão:** ${briefGoal(goal)}

## Painel de métricas

| Métrica | Definição | Linha de base | Meta inicial | Frequência |
| --- | --- | --- | --- | --- |
| Compreensão | % do público que explica a proposta corretamente | A medir | 70% | Rodada de teste |
| Ativação | % que chega ao momento de valor | A medir | 45% | Diária |
| Tempo até valor | Tempo entre primeiro acesso e resultado essencial | A medir | < 3 min | Diária |
| Retenção | % que retorna em 7 dias | A medir | 25% | Semanal |
| Eficiência | Custo por ativação | A medir | Dentro do teto | Semanal |

> As metas iniciais são hipóteses de trabalho. A primeira rodada de teste define a linha de base real e substitui os valores acima.

## Riscos priorizados

| Risco | Probabilidade | Impacto | Mitigação |
| --- | --- | --- | --- |
| Proposta clara, mas valor demora a aparecer | Média | Alto | Encurtar a jornada e testar o momento de valor em protótipo |
| Público interpreta a promessa de forma diferente | Alta | Alto | Teste de compreensão antes de investir em mídia |
| Métricas instrumentadas de forma inconsistente | Média | Médio | Definir um único evento-fonte por métrica |
| Dependência de um único canal | Média | Médio | Validar dois canais com verbas separadas |
| Sobrecarga no suporte durante o lançamento | Baixa | Médio | FAQ, respostas prontas e horário de plantão |

## Checklist de go-live

- [ ] Promessa, público e critérios de sucesso congelados para a primeira rodada.
- [ ] Evento de ativação testado em ambiente de produção.
- [ ] Responsável por cada métrica definido.
- [ ] Painel de acompanhamento acessível ao time.
- [ ] Fluxo de suporte e respostas para objeções revisados.
- [ ] Revisão de acessibilidade e navegação concluída.
- [ ] Critério de pausa definido: ativação abaixo de 20% após 72 horas.

## Definição de pronto

O plano só está pronto quando cada métrica tem um responsável, uma fonte de dados confiável e uma decisão associada. Medir sem decidir gera ruído, não aprendizado.${adjustments(feedback, attempt)}`;
}

function genericOutput(goal: string, taskTitle: string, role: Role): string {
  return `# ${taskTitle}

**Missão:** ${briefGoal(goal)}

## Entrega

Como especialista de **${role}**, consolidei o contexto disponível em uma entrega objetiva para o restante do time.

## Pontos principais

- O trabalho parte de uma promessa clara e de um público prioritário bem definido.
- Cada decisão deve ter um critério verificável e um responsável.
- O que ainda é suposição precisa ser validado antes de virar investimento.

## Próximo passo

Transformar os pontos acima em uma ação concreta, com dono, prazo e critério de verificação.`;
}

function reviewJson(taskTitle: string, attempt: number): string {
  const needsRevision = attempt <= 1 && /m[eé]trica|risco|checklist/i.test(taskTitle);
  if (needsRevision) {
    return JSON.stringify(
      {
        verdict: "revise",
        score: 74,
        feedback:
          "A entrega está sólida e os riscos estão bem priorizados, mas o checklist de go-live não define responsáveis nem critério de rollback. Inclua os dois para tornar o plano operacional.",
      },
      null,
      2,
    );
  }

  const score = 86 + (hashString(taskTitle) % 7);
  return JSON.stringify(
    {
      verdict: "approve",
      score,
      feedback: `Critérios atendidos: a entrega é específica, acionável e consistente com o briefing. Estrutura clara, decisões explícitas e critérios verificáveis. Pequena melhoria sugerida: manter a linha de base das métricas atualizada após a primeira rodada de testes.`,
    },
    null,
    2,
  );
}

function stripFirstHeading(markdown: string): string {
  return markdown.replace(/^#\s+.+\n+/, "").trim();
}

function demoteHeadings(markdown: string): string {
  return markdown.replace(/^(#{1,5})\s+/gm, "#$1 ");
}

function firstParagraph(markdown: string): string {
  const line = markdown
    .split("\n")
    .map((item) => item.trim())
    .find(
      (item) =>
        item.length > 60 &&
        !item.startsWith("#") &&
        !item.startsWith(">") &&
        !item.startsWith("|") &&
        !item.startsWith("-") &&
        !item.startsWith("*") &&
        !/^\d+[.)]\s/.test(item) &&
        !item.startsWith("```"),
    );

  const plain = (line ?? "Entrega consolidada e revisada pelo time.")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

  const sentences = plain.match(/[^.!?]+[.!?]+/g) ?? [];
  let summary = "";

  for (const sentence of sentences) {
    const next = `${summary}${summary ? " " : ""}${sentence.trim()}`;
    if (next.length > 180) break;
    summary = next;
    if (summary.length >= 100) break;
  }

  return truncate(summary || plain, 180);
}

function synthesizeOutput(goal: string, sections: StorySection[]): string {
  const summaries = sections
    .map((section) => `- **${section.title}:** ${firstParagraph(section.content)}`)
    .join("\n");

  const body = sections
    .map(
      (section, index) =>
        `## ${index + 1}. ${section.title}\n\n${demoteHeadings(stripFirstHeading(section.content))}`,
    )
    .join("\n\n---\n\n");

  const provenance = sections
    .map((section) => `| ${section.title} | ${section.role} | Aprovado |`)
    .join("\n");

  return `# ${briefGoal(goal)}

**Entregável final · AgentHub**

Este documento consolida o trabalho de ${sections.length} especialistas, cada entrega revisada antes de entrar aqui. O resultado foi organizado para ser lido de cima para baixo: primeiro a decisão, depois o racional, por fim a execução.

## Resumo executivo

${summaries}

**Recomendação:** começar pelo recorte de público mais urgente, provar valor na primeira experiência e só então ampliar canais. O critério para avançar é compreensão e ativação, não volume de tráfego.

${body}

---

## Como este entregável foi produzido

| Contribuição | Papel | Estado |
| --- | --- | --- |
${provenance}

> Documento gerado pela AgentHub. As seções acima refletem o consenso do time de agentes após revisão.`;
}

export class MockProvider implements Provider {
  readonly kind = "mock";
  readonly model = "simulação local";
  private readonly delayMs: DelayOption;

  constructor(options: MockProviderOptions = {}) {
    this.delayMs = options.delayMs ?? [180, 420];
  }

  private delayFor(request: CompletionRequest): number {
    if (typeof this.delayMs === "number") return this.delayMs;
    const [min, max] = this.delayMs;
    const span = Math.max(1, max - min + 1);
    const key = `${request.meta.kind}:${request.meta.taskId ?? ""}:${request.meta.attempt ?? 1}`;
    return min + (hashString(key) % span);
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    await wait(this.delayFor(request), request.signal);

    const { meta } = request;
    const goal = meta.goal ?? "Missão sem título";
    const taskTitle = meta.taskTitle ?? "Entrega";
    const attempt = meta.attempt ?? 1;
    let text: string;

    switch (meta.kind) {
      case "plan": {
        text = JSON.stringify({ plan: defaultPlan(goal) }, null, 2);
        break;
      }
      case "review": {
        text = reviewJson(taskTitle, attempt);
        break;
      }
      case "synthesize": {
        text = synthesizeOutput(goal, meta.sections ?? []);
        break;
      }
      case "task":
      default: {
        switch (meta.role) {
          case "research":
            text = researchOutput(goal, taskTitle);
            break;
          case "analysis":
            text = /m[eé]trica|risco|checklist|qualidade/i.test(taskTitle)
              ? metricsOutput(goal, taskTitle, attempt, meta.feedback)
              : strategyOutput(goal, taskTitle, attempt, meta.feedback);
            break;
          case "writing":
            text = writingOutput(goal, taskTitle);
            break;
          case "build":
            text = buildOutput(goal, taskTitle);
            break;
          case "design":
            text = designOutput(goal, taskTitle);
            break;
          default:
            text = genericOutput(goal, taskTitle, meta.role ?? "analysis");
        }
      }
    }

    return {
      text,
      usage: {
        inputTokens: estimateTokens(`${request.system}\n${request.user}`),
        outputTokens: estimateTokens(text),
      },
    };
  }
}
