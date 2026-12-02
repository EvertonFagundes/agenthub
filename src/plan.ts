import type {
  EffortLevel,
  EffortSetting,
  TaskDefinition,
  WorkerRole,
} from "./types.js";
import { isEffortLevel, WORKER_ROLES } from "./types.js";
import { truncate } from "./utils.js";

export const MAX_TASKS = 8;

/** Esforço de segurança quando o planejador não informa nada no modo automático. */
export function fallbackEffortForRole(role: WorkerRole): EffortLevel {
  if (role === "research" || role === "analysis" || role === "build") return "high";
  return "medium";
}

/**
 * Plano de contingência usado pelo modo simulação e quando o planejador real
 * devolve um plano inválido. A estrutura funciona para a maioria dos briefings
 * de produto, conteúdo ou operação.
 */
export function defaultPlan(goal: string, effort: EffortSetting = "auto"): TaskDefinition[] {
  const shortGoal = truncate(goal, 140);
  const pick = (level: EffortLevel): EffortLevel => (effort === "auto" ? level : effort);

  return [
    {
      id: "t1",
      title: "Pesquisa e diagnóstico",
      description:
        `Investigar o contexto de "${shortGoal}": público, concorrência, referências, ` +
        "restrições e suposições que precisam ser validadas. Produza um diagnóstico objetivo " +
        "com os insights que devem orientar as próximas tarefas.",
      role: "research",
      effort: pick("high"),
      dependsOn: [],
      acceptanceCriteria: [
        "Resume público, contexto e concorrência de forma específica",
        "Separa fatos de suposições explicitamente",
        "Entrega pelo menos 3 insights acionáveis para o restante do trabalho",
      ],
    },
    {
      id: "t2",
      title: "Estratégia e posicionamento",
      description:
        `Definir a tese central de "${shortGoal}": público prioritário, proposta de valor, ` +
        "pilares estratégicos, diferenciais e critérios de sucesso. Tome decisões claras em vez " +
        "de listar alternativas sem escolha.",
      role: "analysis",
      effort: pick("high"),
      dependsOn: ["t1"],
      acceptanceCriteria: [
        "Apresenta uma tese central em uma frase",
        "Define público prioritário e proposta de valor",
        "Explicita trade-offs e critérios de sucesso mensuráveis",
      ],
    },
    {
      id: "t3",
      title: "Direção criativa e experiência",
      description:
        `Traduzir a estratégia de "${shortGoal}" em princípios de experiência, direção visual, ` +
        "jornada do público e critérios de qualidade percebida. Considere o primeiro contato, " +
        "o momento de valor e a continuidade.",
      role: "design",
      effort: pick("medium"),
      dependsOn: ["t1"],
      acceptanceCriteria: [
        "Descreve a jornada principal em etapas claras",
        "Define princípios de experiência e direção visual",
        "Inclui critérios objetivos de qualidade",
      ],
    },
    {
      id: "t4",
      title: "Narrativa e mensagens-chave",
      description:
        `Criar a narrativa de "${shortGoal}": mensagem central, pilares de mensagem, tom de voz, ` +
        "textos prontos para os pontos de contato prioritários e respostas às principais objeções. " +
        "Escreva em português claro, específico e sem clichês.",
      role: "writing",
      effort: pick("medium"),
      dependsOn: ["t2"],
      acceptanceCriteria: [
        "Tem mensagem central e 3 pilares de mensagem",
        "Entrega textos prontos para uso (headline, CTA e e-mail)",
        "Responde às objeções mais prováveis do público",
      ],
    },
    {
      id: "t5",
      title: "Plano de execução",
      description:
        `Transformar a estratégia e a experiência de "${shortGoal}" em um plano executável: ` +
        "fases, entregáveis, dependências, responsáveis por papel, sequência e plano de contingência. " +
        "Use uma tabela objetiva e um checklist de prontidão.",
      role: "build",
      effort: pick("high"),
      dependsOn: ["t2", "t3"],
      acceptanceCriteria: [
        "Organiza o trabalho em fases com entregáveis claros",
        "Mostra dependências, responsáveis e ordem de execução",
        "Inclui checklist de prontidão e plano de contingência",
      ],
    },
    {
      id: "t6",
      title: "Métricas, riscos e checklist de qualidade",
      description:
        `Fechar o trabalho de "${shortGoal}" com um painel de métricas, riscos priorizados, ` +
        "mitigações e um checklist de go-live. As metas devem ser mensuráveis e ligadas à " +
        "estratégia definida nas tarefas anteriores.",
      role: "analysis",
      effort: pick("high"),
      dependsOn: ["t4", "t5"],
      acceptanceCriteria: [
        "Define métricas com meta, frequência e responsável",
        "Prioriza riscos com probabilidade, impacto e mitigação",
        "Inclui checklist final de go-live verificável",
      ],
    },
  ];
}

function asString(value: unknown, max = 2000): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? truncate(trimmed, max) : undefined;
}

function normalizeRole(value: unknown): WorkerRole {
  return typeof value === "string" && (WORKER_ROLES as readonly string[]).includes(value)
    ? (value as WorkerRole)
    : "analysis";
}

function hasCycle(tasks: TaskDefinition[]): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const indegree = new Map<string, number>();
  const children = new Map<string, string[]>();

  for (const task of tasks) {
    indegree.set(task.id, 0);
    children.set(task.id, []);
  }

  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (!byId.has(dependency)) continue;
      indegree.set(task.id, (indegree.get(task.id) ?? 0) + 1);
      children.get(dependency)?.push(task.id);
    }
  }

  const queue = tasks.filter((task) => (indegree.get(task.id) ?? 0) === 0).map((task) => task.id);
  let visited = 0;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    visited += 1;
    for (const child of children.get(current) ?? []) {
      const next = (indegree.get(child) ?? 1) - 1;
      indegree.set(child, next);
      if (next === 0) queue.push(child);
    }
  }

  return visited !== tasks.length;
}

/**
 * Valida e normaliza o plano devolvido pelo planejador.
 * Retorna null quando o plano é inutilizável (vazio, com ciclo ou sem tarefas).
 *
 * Com `effort` fixo, todas as tarefas herdam esse nível. No modo `auto`, o
 * planejador pode definir o esforço por tarefa; quando não define, usamos um
 * padrão conservador baseado no papel.
 */
export function normalizePlan(
  raw: unknown,
  effort: EffortSetting = "auto",
): TaskDefinition[] | null {
  if (!raw || typeof raw !== "object") return null;

  const record = raw as Record<string, unknown>;
  const candidate = Array.isArray(record.plan)
    ? record.plan
    : Array.isArray(record.tasks)
      ? record.tasks
      : Array.isArray(raw)
        ? raw
        : null;

  if (!candidate || candidate.length === 0) return null;

  const limited = candidate.slice(0, MAX_TASKS);
  const tasks: TaskDefinition[] = [];
  const usedIds = new Set<string>();

  for (let index = 0; index < limited.length; index += 1) {
    const item = limited[index];
    if (!item || typeof item !== "object") continue;

    const task = item as Record<string, unknown>;
    const title = asString(task.title, 160);
    if (!title) continue;

    let id = asString(task.id, 40)?.replace(/[^a-zA-Z0-9_-]/g, "") ?? `t${index + 1}`;
    if (!id) id = `t${index + 1}`;
    if (usedIds.has(id)) id = `${id}-${index + 1}`;
    usedIds.add(id);

    const criteria = Array.isArray(task.acceptanceCriteria)
      ? task.acceptanceCriteria
          .map((criterion) => asString(criterion, 240))
          .filter((criterion): criterion is string => Boolean(criterion))
      : [];

    const role = normalizeRole(task.role);
    const taskEffort: EffortLevel =
      effort !== "auto"
        ? effort
        : isEffortLevel(task.effort)
          ? task.effort
          : fallbackEffortForRole(role);

    tasks.push({
      id,
      title,
      description:
        asString(task.description, 1200) ??
        `Executar a tarefa "${title}" com profundidade e critérios objetivos.`,
      role,
      effort: taskEffort,
      dependsOn: Array.isArray(task.dependsOn)
        ? [
            ...new Set(
              task.dependsOn
                .map((dependency) => asString(dependency, 40))
                .filter((dependency): dependency is string => Boolean(dependency)),
            ),
          ]
        : [],
      acceptanceCriteria:
        criteria.length > 0
          ? criteria
          : ["Entrega completa, específica e diretamente utilizável pelo restante do time"],
    });
  }

  if (tasks.length === 0) return null;

  const ids = new Set(tasks.map((task) => task.id));
  const normalized = tasks.map((task) => ({
    ...task,
    dependsOn: task.dependsOn.filter(
      (dependency) => ids.has(dependency) && dependency !== task.id,
    ),
  }));

  if (hasCycle(normalized)) return null;

  return normalized;
}
