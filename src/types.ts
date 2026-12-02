/**
 * Tipos compartilhados entre orquestrador, servidor, CLI e dashboard.
 */

export const WORKER_ROLES = ["research", "analysis", "writing", "build", "design"] as const;

export type WorkerRole = (typeof WORKER_ROLES)[number];

export type Role = "planner" | WorkerRole | "reviewer" | "synthesizer";

/**
 * Público de um documento de apoio: um papel específico ou "all" para
 * compartilhar o conteúdo com todos os agentes da missão.
 */
export type DocumentAudience = Role | "all";

export const ROLE_LABELS: Record<Role, string> = {
  planner: "Planejamento",
  research: "Pesquisa",
  analysis: "Análise",
  writing: "Conteúdo",
  build: "Execução",
  design: "Design & UX",
  reviewer: "Revisão",
  synthesizer: "Síntese",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  planner: "Transforma o briefing em um plano de tarefas com dependências.",
  research: "Investiga contexto, público, referências e lacunas.",
  analysis: "Estrutura estratégia, métricas, riscos e decisões.",
  writing: "Produz narrativa, mensagens e textos prontos para uso.",
  build: "Monta o plano de execução, entregáveis e checklist.",
  design: "Define experiência, direção visual e jornada.",
  reviewer: "Avalia com rigor: exige nota mínima de 85 e devolve qualquer entrega abaixo do padrão.",
  synthesizer: "Consolida tudo em um entregável final coeso.",
};

export const EFFORT_LEVELS = ["low", "medium", "high"] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** Esforço da missão: fixo para todas as etapas ou automático por tarefa. */
export type EffortSetting = "auto" | EffortLevel;

export const EFFORT_LABELS: Record<EffortSetting, string> = {
  auto: "Automático",
  low: "Baixo",
  medium: "Médio",
  high: "Alto",
};

export const EFFORT_DESCRIPTIONS: Record<EffortSetting, string> = {
  auto: "O planejador escolhe o esforço de cada tarefa conforme a complexidade.",
  low: "Respostas diretas e rápidas, para tarefas simples.",
  medium: "Equilíbrio entre profundidade e velocidade.",
  high: "Máxima profundidade, com alternativas, evidências e detalhes.",
};

export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === "string" && (EFFORT_LEVELS as readonly string[]).includes(value);
}

export function isEffortSetting(value: unknown): value is EffortSetting {
  return value === "auto" || isEffortLevel(value);
}

export function normalizeEffortSetting(
  value: unknown,
  fallback: EffortSetting = "auto",
): EffortSetting {
  if (typeof value !== "string") return fallback;
  const normalized = value.trim().toLowerCase();
  return isEffortSetting(normalized) ? normalized : fallback;
}

/** Limites do briefing aceitos pela API, pela CLI e pelo dashboard. */
export const BRIEFING_LIMITS = {
  goal: 20_000,
  context: 60_000,
} as const;

export interface Briefing {
  goal: string;
  context?: string;
  constraints?: string[];
  deliverables?: string[];
  successCriteria?: string[];
}

export interface TaskDefinition {
  id: string;
  title: string;
  description: string;
  role: WorkerRole;
  dependsOn: string[];
  acceptanceCriteria: string[];
  /** Nível de esforço decidido pelo planejador ou herdado da missão. */
  effort?: EffortLevel;
}

export type TaskStatus =
  | "pending"
  | "running"
  | "reviewing"
  | "revising"
  | "done"
  | "failed";

export interface ReviewResult {
  verdict: "approve" | "revise";
  score: number;
  feedback: string;
  reviewedAt: string;
}

export interface TaskState extends TaskDefinition {
  status: TaskStatus;
  attempts: number;
  maxAttempts: number;
  assignedAgentId?: string;
  artifactId?: string;
  review?: ReviewResult;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  /** Retorno da última revisão, preservado entre reinícios da missão. */
  retryFeedback?: string;
}

export type AgentStatus = "idle" | "working" | "reviewing" | "done" | "error";

export interface AgentInfo {
  id: string;
  name: string;
  role: Role;
  tagline: string;
  color: string;
  status: AgentStatus;
  currentTaskId?: string;
  completedTasks: number;
}

export type ArtifactKind = "task" | "final" | "report";

export interface Artifact {
  id: string;
  taskId?: string;
  title: string;
  role: Role;
  kind: ArtifactKind;
  filename: string;
  createdAt: string;
  bytes: number;
  version: number;
}

export type EventLevel = "info" | "success" | "warn" | "error";

export interface RunEvent {
  id: string;
  at: string;
  type: string;
  message: string;
  level: EventLevel;
  taskId?: string;
  agentId?: string;
}

export type RunStatus =
  | "planning"
  | "running"
  | "synthesizing"
  | "completed"
  | "failed"
  | "cancelled";

export interface RunStats {
  totalTasks: number;
  doneTasks: number;
  failedTasks: number;
  revisions: number;
  inputTokens: number;
  outputTokens: number;
}

export interface AgentDocument {
  id: string;
  role: DocumentAudience;
  filename: string;
  title: string;
  bytes: number;
  createdAt: string;
}

export interface AgentDocumentInput {
  role: DocumentAudience;
  filename?: string;
  content: string;
}

export interface RunState {
  id: string;
  briefing: Briefing;
  status: RunStatus;
  provider: string;
  model: string;
  concurrency: number;
  /** Missões antigas podem não ter esse campo; nesse caso vale "auto". */
  effort?: EffortSetting;
  startedAt: string;
  finishedAt?: string;
  retryCount?: number;
  lastRetryAt?: string;
  /** Reinícios automáticos já consumidos depois de uma falha. */
  autoRetryCount?: number;
  /** Próxima tentativa automática agendada, quando houver. */
  autoRetryAt?: string;
  documents: AgentDocument[];
  tasks: TaskState[];
  agents: AgentInfo[];
  events: RunEvent[];
  artifacts: Artifact[];
  finalArtifactId?: string;
  stats: RunStats;
  error?: string;
}

export interface RunSummary {
  id: string;
  goal: string;
  status: RunStatus;
  provider: string;
  model: string;
  effort?: EffortSetting;
  startedAt: string;
  finishedAt?: string;
  tasksDone: number;
  tasksTotal: number;
}

export interface RunOptions {
  provider: string;
  model: string;
  concurrency: number;
  effort?: EffortSetting;
}
