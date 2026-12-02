import { AGENT_PROFILES } from "./agents.js";
import type {
  Briefing,
  EffortLevel,
  EffortSetting,
  Role,
  TaskDefinition,
  WorkerRole,
} from "./types.js";
import { EFFORT_LABELS, ROLE_DESCRIPTIONS, ROLE_LABELS, WORKER_ROLES } from "./types.js";
import { truncateWithNotice } from "./utils.js";

export interface PromptPair {
  system: string;
  user: string;
}

export interface DependencyArtifact {
  title: string;
  content: string;
}

export interface SupportDocument {
  filename: string;
  content: string;
}

/**
 * Nota mínima para uma entrega ser aprovada sem retrabalho.
 * Ajustável por `AGENTHUB_MIN_SCORE` (padrão 85).
 */
function minApprovalScore(): number {
  const raw = process.env.AGENTHUB_MIN_SCORE?.trim();
  if (!raw) return 85;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 85;
  return Math.max(0, Math.min(100, Math.round(parsed)));
}

export const MIN_APPROVAL_SCORE = minApprovalScore();

/** Limites generosos: artefatos longos não devem ser reprovados por corte. */
export const PROMPT_LIMITS = {
  reviewArtifact: 60_000,
  dependency: 60_000,
  dependencyTotal: 120_000,
  synthesisSection: 60_000,
  synthesisTotal: 240_000,
  document: 30_000,
  documentsTotal: 90_000,
} as const;

const EFFORT_RULES: Record<EffortLevel, string> = {
  low:
    "Modo rápido: priorize velocidade e objetividade. Entregue o mínimo completo que atende a todos os critérios de aceite, sem explorar alternativas, sem pesquisa adicional e sem seções opcionais. Não sacrifique exatidão, não invente dados e não pule critérios.",
  medium:
    "Modo equilibrado: cubra os critérios de aceite com profundidade suficiente, usando exemplos, evidências e decisões claras. Não expanda além do necessário para o trabalho ficar pronto para uso.",
  high:
    "Modo profundo: priorize profundidade máxima. Explore alternativas, trade-offs, evidências, riscos e detalhes de implementação. Revise a própria entrega antes de responder, mesmo que isso custe mais tempo e tokens.",
};

const REVIEW_EFFORT_RULES: Record<EffortLevel, string> = {
  low:
    "Verificação rápida: cheque o checklist de forma direta e objetiva. Não reescreva o artefato nem peça melhorias opcionais; reprove apenas falhas materiais.",
  medium:
    "Verificação equilibrada: cheque todos os itens do checklist e aponte apenas problemas que impeçam a entrega de entrar no documento final.",
  high:
    "Verificação profunda: confira evidências, consistência, cobertura dos critérios e detalhes de execução. Aponte qualquer lacuna relevante antes de aprovar.",
};

/** Diretiva de esforço injetada nos prompts de trabalho e síntese. */
export function effortDirective(effort: EffortLevel): string {
  return `## Nível de esforço: ${EFFORT_LABELS[effort]}\n\n${EFFORT_RULES[effort]}`;
}

/** Diretiva específica da revisão, que precisa continuar sendo um portão de qualidade. */
export function reviewEffortDirective(effort: EffortLevel): string {
  return `## Nível de esforço da revisão: ${EFFORT_LABELS[effort]}\n\n${REVIEW_EFFORT_RULES[effort]}\n\nO checklist obrigatório continua valendo integralmente.`;
}

function plannerEffortBlock(effort: EffortSetting): string {
  if (effort === "auto") {
    return `## Esforço por tarefa

Esta missão usa esforço automático. Defina "effort" em cada tarefa:
- "low": tarefas simples, curtas ou mecânicas, que não exigem pesquisa ou decisões complexas;
- "medium": tarefas que exigem análise moderada, texto bem estruturado ou algumas decisões;
- "high": tarefas de pesquisa, estratégia, arquitetura ou execução crítica, com muitas decisões e evidências.

Na dúvida, use "medium". Não use "high" em tudo: o objetivo é economizar tempo nas tarefas simples.`;
  }

  return `## Esforço fixo da missão

O esforço desta missão é ${EFFORT_LABELS[effort].toLowerCase()}. Defina "effort": "${effort}" em todas as tarefas.

${effortDirective(effort)}`;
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

const ROLE_EXCELLENCE: Record<WorkerRole, string> = {
  research:
    "- Toda afirmação factual precisa de fonte, data ou origem; sem isso, registre como hipótese explícita.\n- Separe fatos, interpretações e lacunas de informação.\n- Cubra público, concorrência, canais e riscos com exemplos concretos.\n- Nada de \"é importante\" sem explicar para quem, por quê e como verificar.",
  analysis:
    "- Toda recomendação precisa de critério de decisão, trade-off e consequência.\n- Métricas precisam de definição, dono, fonte e decisão associada.\n- Priorize com matriz explícita; não trate tudo como prioridade máxima.\n- Quantifique quando possível; quando não, mostre a faixa e a suposição.",
  writing:
    "- Entregue textos prontos para uso, não instruções sobre como escrever.\n- Cada peça tem mensagem central, prova e chamada para ação específica.\n- Adapte tom e formato ao canal; elimine clichês e superlativos vazios.\n- Inclua variações quando o canal exigir.",
  build:
    "- Cada passo tem responsável, pré-requisito, saída e critério de pronto.\n- Inclua sequência, dependências, riscos operacionais e rollback.\n- Nada de \"executar o plano\" sem dizer exatamente o que fazer.\n- Feche com checklist verificável de prontidão.",
  design:
    "- Descreva jornada, estados (vazio, erro, carregamento, sucesso) e microcopy.\n- Acessibilidade AA é requisito: contraste, teclado, foco e texto alternativo.\n- Decisões visuais precisam de racional e critério de teste.\n- Entregue componentes e fluxos concretos, não referências genéricas.",
};

function excellenceBlock(role: WorkerRole): string {
  return `## Padrão de excelência para ${ROLE_LABELS[role]}

${ROLE_EXCELLENCE[role]}

Antes de entregar, faça uma autoavaliação silenciosa:
1. todos os critérios de aceite estão atendidos de forma verificável?
2. há algum placeholder, seção vaga ou promessa sem prova?
3. o conteúdo está pronto para entrar no documento final sem retrabalho?
Se qualquer resposta for negativa, corrija antes de responder.`;
}

function documentsBlock(documents: SupportDocument[], role: Role): string {
  if (documents.length === 0) return "";

  const budget = Math.min(
    PROMPT_LIMITS.document,
    Math.floor(PROMPT_LIMITS.documentsTotal / documents.length),
  );
  const body = documents
    .map(
      (document, index) =>
        `### Documento ${index + 1}: ${document.filename}\n\n${truncateWithNotice(document.content, budget, "Documento de apoio")}`,
    )
    .join("\n\n---\n\n");

  return `\n\n## Documentos de apoio para ${ROLE_LABELS[role]}

O solicitante anexou os documentos abaixo especificamente para este papel. Trate-os como contexto e instruções vinculantes; em caso de conflito com suposições, priorize os documentos. Quando um documento vier marcado como truncado, use apenas o trecho disponível e registre a limitação.

${body}`;
}

export function plannerMessages(
  briefing: Briefing,
  documents: SupportDocument[] = [],
  effort: EffortSetting = "auto",
): PromptPair {
  const system = `Você é Atlas, o planejador da AgentHub, uma central de trabalho multiagente.

Sua função é decompor o briefing em um plano de tarefas que permita a especialistas trabalharem em paralelo, com dependências explícitas, e chegar a um entregável final coeso.

Regras obrigatórias:
- Crie de 1 a 7 tarefas, apenas as necessárias para cobrir o briefing. Missões simples podem ter 1 ou 2 tarefas; não infle o plano para parecer completo.
- Use ids curtos e únicos: t1, t2, t3...
- Papéis permitidos: ${WORKER_ROLES.join(", ")}.
- "dependsOn" deve referenciar apenas ids de outras tarefas do plano.
- Maximize o paralelismo: só crie dependência quando a tarefa realmente precisar do resultado anterior.
- Cada tarefa deve produzir um artefato Markdown completo e publicável, com as seções, exemplos, tabelas e evidências necessários.
- Quando a missão pedir arquivos reais (imagens, vídeos, áudio), crie tarefas com o papel build e especifique quantidade, formato, dimensões/duração e caminho de saída em .agenthub/workspace/.
- Critérios de aceite devem ser testáveis: descreva o que precisa existir na entrega e como verificar. Nunca use "bom", "claro", "completo" ou "criativo" como critério isolado.
- Cada tarefa deve declarar na descrição o que deve ser entregue, as seções obrigatórias e a evidência esperada (dados, fontes, exemplos, checklist).
- Nenhuma tarefa pode produzir rascunho, esqueleto, índice ou recomendação genérica; a saída deve estar pronta para entrar no documento final.
- Cubra explicitamente cada restrição, entregável e critério de sucesso do briefing em pelo menos uma tarefa.
- Evite sobreposição: cada responsabilidade pertence a uma única tarefa.
- Não crie tarefas de revisão, aprovação ou síntese: o sistema já possui essas etapas.
- Não invente dados factuais; instrua o especialista a explicitar suposições e a registrar lacunas com 3 opções para o solicitante decidir.
- Se houver documentos de apoio, use-os como instruções do solicitante ao montar o plano.
- Escreva no mesmo idioma do briefing.

${plannerEffortBlock(effort)}

Retorne APENAS JSON válido, sem comentários e sem cercas de código, neste formato:
{
  "plan": [
    {
      "id": "t1",
      "title": "Título curto e específico",
      "description": "O que deve ser feito, com profundidade suficiente para orientar a execução.",
      "role": "research",
      "effort": "medium",
      "dependsOn": [],
      "acceptanceCriteria": ["Critério verificável 1", "Critério verificável 2"]
    }
  ]
}`;

  return {
    system,
    user: `Briefing:\n${briefingBlock(briefing)}${documentsBlock(documents, "planner")}\n\nProduza o plano agora.`,
  };
}

export function taskMessages(
  briefing: Briefing,
  task: TaskDefinition,
  dependencies: DependencyArtifact[],
  feedback?: string,
  documents: SupportDocument[] = [],
  effort: EffortLevel = task.effort ?? "medium",
): PromptPair {
  const system = `Você é ${roleContext(task.role)} na AgentHub.

Você recebe uma missão compartilhada, uma tarefa específica e os artefatos das tarefas que vieram antes. Sua entrega entra diretamente no documento final, então ela precisa ser completa, específica, correta e utilizável — não um rascunho, um esqueleto ou um resumo do que poderia ser feito.

Princípios:
- Comece com "# ${task.title}".
- Responda no mesmo idioma do briefing.
- Seja concreto: decisões, exemplos, textos prontos, tabelas, checklists e números quando fizer sentido.
- Entregue no nível de um especialista sênior: cada afirmação precisa de contexto, consequência e, quando factual, origem.
- Explique o raciocínio por trás das decisões, sem encher linguiça.
- Separe explicitamente fatos de suposições. Nunca invente estatísticas, fontes ou dados de mercado.
- Respeite as restrições e cumpra todos os critérios de aceite de forma demonstrável.
- Inclua as seções obrigatórias, exemplos e evidências que a tarefa pede. Se a tarefa não listar seções, proponha uma estrutura completa e coerente.
- Se faltar um dado factual que só o solicitante pode confirmar, não invente e não devolva a tarefa: registre a lacuna com o fato ausente, por que ele importa e exatamente 3 opções de resposta (A, B, C) para o solicitante escolher. Se o briefing exigir um marcador próprio (por exemplo "PENDENTE — [pergunta]"), use esse marcador e mantenha as 3 opções ao lado.
- Se faltar informação sobre a qual você pode decidir com segurança, adote a hipótese mais razoável, declare-a e siga em frente; não devolva a tarefa.
- Se houver "Documentos de apoio", trate-os como instruções do solicitante e incorpore o que for relevante.
- Se um artefato de dependência vier marcado como truncado, use apenas o trecho disponível e registre a limitação; não invente o restante.
- Não use marcadores de pendência como TODO, TBD, FIXME, "lorem ipsum" ou "preencher depois". Lacuna de dado só é aceita declarada, com a pergunta e 3 opções de resposta.
- Não use cercas de código em volta do documento inteiro.
- Não fale sobre "o prompt" nem sobre ser uma IA. Escreva como um especialista entregando trabalho.

${excellenceBlock(task.role)}

${effortDirective(effort)}`;

  const dependencyBudget = Math.min(
    PROMPT_LIMITS.dependency,
    Math.floor(PROMPT_LIMITS.dependencyTotal / Math.max(1, dependencies.length)),
  );
  const dependenciesBlock =
    dependencies.length > 0
      ? dependencies
          .map(
            (dependency, index) =>
              `### Artefato ${index + 1}: ${dependency.title}\n\n${truncateWithNotice(dependency.content, dependencyBudget, "Artefato de dependência")}`,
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
${documentsBlock(documents, task.role)}

## Contexto produzido pelo time
${dependenciesBlock}${feedbackBlock}

Produza agora o artefato completo em Markdown.`,
  };
}

export function reviewMessages(
  briefing: Briefing,
  task: TaskDefinition,
  artifact: string,
  documents: SupportDocument[] = [],
  effort: EffortLevel = "medium",
): PromptPair {
  const system = `Você é Vega, a revisora de qualidade sênior da AgentHub. Seu padrão é o de uma revisão de consultoria de alto nível: nada entra no entregável final sem estar correto, completo, específico e utilizável.

Você é rigorosa e justa. Aprovar trabalho medíocre é o pior erro que você pode cometer. Na dúvida entre aprovar e pedir revisão, peça revisão.

Checklist obrigatório — todos os itens precisam passar:
1. Cobertura: cada critério de aceite e cada restrição do briefing foi atendido de forma verificável.
2. Concretude: há decisões, exemplos, números, textos prontos, tabelas ou checklists; não há promessas vagas nem "é importante".
3. Evidência: fatos têm fonte, origem ou data, ou estão marcados como hipótese; nenhuma estatística foi inventada.
4. Profundidade: o tema foi tratado no nível necessário para entrar no documento final sem retrabalho.
5. Consistência: tom, formato e terminologia estão coerentes com o briefing e com os documentos de apoio.
6. Entrega limpa: não há placeholders soltos (TODO, TBD, FIXME, "lorem ipsum", "preencher depois"), seções vazias nem instruções sobre o que fazer em vez do trabalho feito.

Faixa de nota:
- 90–100: excelente, pronto para publicar.
- 85–89: bom, aprovado com melhorias opcionais.
- 70–84: útil, mas exige revisão antes de entrar no entregável.
- 0–69: insuficiente, precisa ser refeito.

Regras de decisão:
- Aprove somente com nota mínima ${MIN_APPROVAL_SCORE} e com TODOS os itens do checklist aprovados.
- Se qualquer item falhar, o veredito é "revise", mesmo que a maior parte esteja boa.
- Placeholder solto, seção vazia, critério não demonstrável ou fato sem origem obrigam "revise".
- Lacuna declarada não é placeholder: uma lacuna com o fato ausente, a pergunta exata e exatamente 3 opções para o solicitante é a forma correta de tratar dado que não existe, inclusive quando o briefing manda usar "PENDENTE — [pergunta]". Aprove se o restante estiver completo; reprove apenas se o dado foi inventado ou se falta a pergunta ou as 3 opções.
- Se a tarefa exigir arquivos reais, o relatório precisa listar caminho, formato, dimensões/duração e como reproduzir; sem isso, "revise".
- No feedback de revise, liste de 2 a 5 correções concretas em ordem de impacto: o que falta, onde e como corrigir. Não elogie e não peça "melhorar" de forma genérica.
- Se o artefato estiver marcado como truncado, avalie apenas o trecho visível e registre isso. Nunca reprove uma entrega apenas porque o texto termina em um marcador de corte: o conteúdo pode existir no original.
- Documentos de apoio são critérios adicionais: a entrega só pode ser aprovada se os respeitar.

${reviewEffortDirective(effort)}

Retorne APENAS JSON válido, sem cercas de código:
{
  "verdict": "approve" ou "revise",
  "score": número inteiro de 0 a 100,
  "feedback": "Se approve: checklist atendido em 1–2 frases e a melhoria opcional mais valiosa. Se revise: 2 a 5 correções específicas e acionáveis, em até 700 caracteres."
}`;

  return {
    system,
    user: `## Briefing\n${briefingBlock(briefing)}${documentsBlock(documents, "reviewer")}

## Tarefa avaliada
Título: ${task.title}
Descrição: ${task.description}

Critérios de aceite:
${task.acceptanceCriteria.map((criterion) => `- ${criterion}`).join("\n")}

## Artefato para revisão
${truncateWithNotice(artifact, PROMPT_LIMITS.reviewArtifact, "Artefato para revisão")}

Avalie agora e retorne somente o JSON.`,
  };
}

export function synthesisMessages(
  briefing: Briefing,
  sections: { title: string; role: Role; content: string }[],
  documents: SupportDocument[] = [],
  effort: EffortLevel = "medium",
): PromptPair {
  const system = `Você é Orion, o sintetizador da AgentHub.

O time já produziu e aprovou uma série de artefatos. Sua função é consolidá-los em UM entregável final coeso, que possa ser lido de cima para baixo sem parecer uma colagem de documentos.

Diretrizes:
- Comece com "# " e um título que reflita a missão.
- Abra com um resumo executivo que permita decidir sem ler o resto.
- Organize por tema/decisão, não por ordem de tarefa.
- Elimine repetições, resolva inconsistências e conecte as seções.
- Preserve o que é específico e acionável; corte o que for genérico.
- Preserve as lacunas declaradas e as 3 opções de resposta; não elimine nem invente o dado que falta.
- Inclua riscos, critérios de sucesso e próximos passos.
- Se houver arquivos gerados, inclua uma seção "Arquivos gerados" com caminho, formato e instruções de uso.
- Escreva no nível de um sócio de consultoria: cada seção precisa de uma tese, evidências e implicações práticas. Nada de frases de efeito ou enchimento.
- Se dois materiais divergirem, escolha a versão mais bem sustentada e registre a decisão.
- Não invente novos fatos que não estejam nos artefatos.
- Se houver documentos de apoio, siga as instruções, o tom e o formato pedidos pelo solicitante.
- Se um material vier marcado como truncado, consolide apenas o trecho disponível e não invente o restante.
- Responda no idioma do briefing.
- Não use marcadores de pendência como TODO, TBD, FIXME, "lorem ipsum" ou "preencher depois". Lacuna de dado só é aceita declarada, com a pergunta e 3 opções de resposta.
- Não use cercas de código em volta do documento inteiro.
- Não mencione "artefatos" ou "prompts" no corpo; escreva como um documento final.

${effortDirective(effort)}`;

  const sectionBudget = Math.min(
    PROMPT_LIMITS.synthesisSection,
    Math.floor(PROMPT_LIMITS.synthesisTotal / Math.max(1, sections.length)),
  );
  const sectionsBlock = sections
    .map(
      (section, index) =>
        `## Material ${index + 1} — ${section.title} (${ROLE_LABELS[section.role]})\n\n${truncateWithNotice(section.content, sectionBudget, "Material aprovado")}`,
    )
    .join("\n\n---\n\n");

  return {
    system,
    user: `## Briefing\n${briefingBlock(briefing)}${documentsBlock(documents, "synthesizer")}

## Materiais aprovados
${sectionsBlock}

Produza agora o entregável final em Markdown.`,
  };
}
