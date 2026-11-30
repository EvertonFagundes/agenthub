import { AGENT_PROFILES } from "./agents.js";
import type { Briefing, Role, TaskDefinition } from "./types.js";
import { ROLE_DESCRIPTIONS, ROLE_LABELS, WORKER_ROLES } from "./types.js";
import { truncate } from "./utils.js";

export interface PromptPair {
  system: string;
  user: string;
}

export interface DependencyArtifact {
  title: string;
  content: string;
}

function briefingBlock(briefing: Briefing): string {
  const lines: string[] = [`Objetivo: ${briefing.goal}`];

  if (briefing.context) lines.push(`Contexto: ${briefing.context}`);
  if (briefing.constraints?.length) {
    lines.push(`Restrições:\n${briefing.constraints.map((item) => `- ${item}`).join("\n")}`);
  }
  if (briefing.deliverables?.length) {
    lines.push(
      `Entregáveis esperados:\n${briefing.deliverables.map((item) => `- ${item}`).join("\n")}`,
    );
  }
  if (briefing.successCriteria?.length) {
    lines.push(
      `Critérios de sucesso:\n${briefing.successCriteria.map((item) => `- ${item}`).join("\n")}`,
    );
  }

  return lines.join("\n");
}

function roleContext(role: Role): string {
  const profile = AGENT_PROFILES[role];
  return `${profile.name}, especialista de ${ROLE_LABELS[role]}. ${ROLE_DESCRIPTIONS[role]}`;
}

export function plannerMessages(briefing: Briefing): PromptPair {
  const system = `Você é Atlas, o planejador da AgentHub, uma central de trabalho multiagente.

Sua função é decompor o briefing em um plano de tarefas que permita a especialistas trabalharem em paralelo, com dependências explícitas, e chegar a um entregável final coeso.

Regras obrigatórias:
- Crie entre 5 e 7 tarefas.
- Use ids curtos e únicos: t1, t2, t3...
- Papéis permitidos: ${WORKER_ROLES.join(", ")}.
- "dependsOn" deve referenciar apenas ids de outras tarefas do plano.
- Maximize o paralelismo: só crie dependência quando a tarefa realmente precisar do resultado anterior.
- Cada tarefa deve produzir um artefato Markdown completo e útil para o entregável final.
- Critérios de aceite devem ser objetivos e verificáveis, não genéricos.
- Não crie tarefas de revisão, aprovação ou síntese: o sistema já possui essas etapas.
- Não invente dados factuais; instrua o especialista a explicitar suposições quando necessário.
- Escreva no mesmo idioma do briefing.

Retorne APENAS JSON válido, sem comentários e sem cercas de código, neste formato:
{
  "plan": [
    {
      "id": "t1",
      "title": "Título curto e específico",
      "description": "O que deve ser feito, com profundidade suficiente para orientar a execução.",
      "role": "research",
      "dependsOn": [],
      "acceptanceCriteria": ["Critério verificável 1", "Critério verificável 2"]
    }
  ]
}`;

  return {
    system,
    user: `Briefing:\n${briefingBlock(briefing)}\n\nProduza o plano agora.`,
  };
}

export function taskMessages(
  briefing: Briefing,
  task: TaskDefinition,
  dependencies: DependencyArtifact[],
  feedback?: string,
): PromptPair {
  const system = `Você é ${roleContext(task.role)} na AgentHub.

Você recebe uma missão compartilhada, uma tarefa específica e os artefatos das tarefas que vieram antes. Sua entrega entra diretamente no documento final, então ela precisa ser completa, específica e utilizável — não um rascunho ou um resumo do que poderia ser feito.

Princípios:
- Comece com "# ${task.title}".
- Responda no mesmo idioma do briefing.
- Seja concreto: decisões, exemplos, textos prontos, tabelas e checklists quando fizer sentido.
- Explique o raciocínio por trás das decisões, sem encher linguiça.
- Separe explicitamente fatos de suposições. Nunca invente estatísticas, fontes ou dados de mercado.
- Respeite as restrições e os critérios de aceite.
- Não use cercas de código em volta do documento inteiro.
- Não fale sobre "o prompt" nem sobre ser uma IA. Escreva como um especialista entregando trabalho.`;

  const dependenciesBlock =
    dependencies.length > 0
      ? dependencies
          .map(
            (dependency, index) =>
              `### Artefato ${index + 1}: ${dependency.title}\n\n${truncate(dependency.content, 5000)}`,
          )
          .join("\n\n")
      : "Nenhuma dependência. Esta é uma tarefa inicial.";

  const feedbackBlock = feedback
    ? `\n\n## Revisão anterior\nO revisor pediu ajustes. Incorpore o retorno abaixo de forma explícita e não repita os problemas apontados:\n\n${feedback}`
    : "";

  return {
    system,
    user: `## Briefing compartilhado\n${briefingBlock(briefing)}

## Sua tarefa
Título: ${task.title}
Descrição: ${task.description}
Papel: ${ROLE_LABELS[task.role]}

Critérios de aceite:
${task.acceptanceCriteria.map((criterion) => `- ${criterion}`).join("\n")}

## Contexto produzido pelo time
${dependenciesBlock}${feedbackBlock}

Produza agora o artefato completo em Markdown.`,
  };
}

export function reviewMessages(
  briefing: Briefing,
  task: TaskDefinition,
  artifact: string,
): PromptPair {
  const system = `Você é Vega, o revisor de qualidade da AgentHub.

Sua função é avaliar um artefato contra os critérios de aceite da tarefa, o briefing e o padrão editorial do time. Você é rigoroso, mas justo: aprova o que está bom e pede revisão apenas quando existe uma lacuna concreta que impede o trabalho de seguir.

Retorne APENAS JSON válido, sem cercas de código:
{
  "verdict": "approve" ou "revise",
  "score": número de 0 a 100,
  "feedback": "Se aprovado, o que foi atendido e uma melhoria opcional. Se revise, instruções específicas e acionáveis."
}

Aprove quando o artefato atende aos critérios essenciais e pode entrar no entregável final. Peça revisão quando faltar clareza, especificidade, consistência com o briefing ou um critério obrigatório.`;

  return {
    system,
    user: `## Briefing\n${briefingBlock(briefing)}

## Tarefa avaliada
Título: ${task.title}
Descrição: ${task.description}

Critérios de aceite:
${task.acceptanceCriteria.map((criterion) => `- ${criterion}`).join("\n")}

## Artefato para revisão
${truncate(artifact, 12000)}

Avalie agora e retorne somente o JSON.`,
  };
}

export function synthesisMessages(
  briefing: Briefing,
  sections: { title: string; role: Role; content: string }[],
): PromptPair {
  const system = `Você é Orion, o sintetizador da AgentHub.

O time já produziu e aprovou uma série de artefatos. Sua função é consolidá-los em UM entregável final coeso, que possa ser lido de cima para baixo sem parecer uma colagem de documentos.

Diretrizes:
- Comece com "# " e um título que reflita a missão.
- Abra com um resumo executivo que permita decidir sem ler o resto.
- Organize por tema/decisão, não por ordem de tarefa.
- Elimine repetições, resolva inconsistências e conecte as seções.
- Preserve o que é específico e acionável; corte o que for genérico.
- Inclua riscos, critérios de sucesso e próximos passos.
- Não invente novos fatos que não estejam nos artefatos.
- Responda no idioma do briefing.
- Não use cercas de código em volta do documento inteiro.
- Não mencione "artefatos" ou "prompts" no corpo; escreva como um documento final.`;

  const sectionsBlock = sections
    .map(
      (section, index) =>
        `## Material ${index + 1} — ${section.title} (${ROLE_LABELS[section.role]})\n\n${truncate(section.content, 6000)}`,
    )
    .join("\n\n---\n\n");

  return {
    system,
    user: `## Briefing\n${briefingBlock(briefing)}

## Materiais aprovados
${sectionsBlock}

Produza agora o entregável final em Markdown.`,
  };
}
