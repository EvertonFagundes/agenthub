import { createAgentRoster } from "./agents.js";
import type { AutoRetryConfig } from "./config.js";
import { normalizeDocumentInputs } from "./documents.js";
import { defaultPlan, normalizePlan } from "./plan.js";
import {
  MIN_APPROVAL_SCORE,
  plannerMessages,
  reviewMessages,
  synthesisMessages,
  taskMessages,
  type DependencyArtifact,
  type PromptPair,
  type SupportDocument,
} from "./prompts.js";
import { createProvider } from "./providers/index.js";
import type {
  CompletionMeta,
  CompletionResult,
  Provider,
  StorySection,
} from "./providers/types.js";
import { RunStore } from "./store.js";
import type {
  AgentDocument,
  AgentInfo,
  Artifact,
  Briefing,
  EffortLevel,
  EffortSetting,
  ReviewResult,
  Role,
  RunEvent,
  RunOptions,
  RunState,
  RunStatus,
  RunSummary,
  TaskState,
  WorkerRole,
} from "./types.js";
import {
  BRIEFING_LIMITS,
  EFFORT_LABELS,
  isEffortLevel,
  normalizeEffortSetting,
  ROLE_LABELS,
  WORKER_ROLES,
} from "./types.js";
import {
  cleanMarkdown,
  extractJson,
  formatDuration,
  nowIso,
  sleep,
  truncate,
  uid,
} from "./utils.js";

const MAX_REVIEW_ATTEMPTS = 3;
const MAX_EVENTS = 400;
const TERMINAL_STATUSES: RunStatus[] = ["completed", "failed", "cancelled"];

export function isTerminal(status: RunStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

type ProviderFactory = (kind: string, model: string) => Provider;
type RunListener = (state: RunState) => void;

interface HubOptions {
  providerFactory?: ProviderFactory;
  autoRetry?: AutoRetryConfig;
  /** Retoma automaticamente missões interrompidas quando o servidor inicia. */
  autoResumeOnStart?: boolean;
}

const NO_AUTO_RETRY: AutoRetryConfig = {
  enabled: false,
  maxAttempts: 0,
  baseDelayMs: 0,
  maxDelayMs: 0,
};

class CancelledError extends Error {
  constructor() {
    super("Execução cancelada");
    this.name = "CancelledError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof CancelledError ||
    (error instanceof Error && (error.name === "AbortError" || error.name === "CancelledError"))
  );
}

const PLACEHOLDER_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: "TODO", pattern: /\bTODO\b/ },
  { label: "TBD", pattern: /\bTBD\b/ },
  { label: "FIXME", pattern: /\bFIXME\b/ },
  { label: "lorem ipsum", pattern: /\blorem\s+ipsum\b/i },
  { label: "preencher depois", pattern: /\bpreencher\s+depois\b/i },
];

/** Marcadores que denunciam entrega inacabada. Exportado para testes. */
export function findPlaceholders(content: string): string[] {
  return PLACEHOLDER_PATTERNS.filter(({ pattern }) => pattern.test(content)).map(
    ({ label }) => label,
  );
}

/**
 * Portão determinístico: mesmo que o revisor aprove, uma nota abaixo do mínimo
 * ou um placeholder obrigam retrabalho. O fallback de revisor indisponível não
 * passa por aqui.
 */
function applyReviewGate(
  review: ReviewResult,
  artifact: string,
): { review: ReviewResult; blocked: boolean } {
  if (review.verdict !== "approve") return { review, blocked: false };

  const problems: string[] = [];
  if (review.score < MIN_APPROVAL_SCORE) {
    problems.push(`nota ${review.score}/100 abaixo do mínimo ${MIN_APPROVAL_SCORE}`);
  }

  const placeholders = findPlaceholders(artifact);
  if (placeholders.length > 0) {
    problems.push(`placeholders pendentes (${placeholders.join(", ")})`);
  }

  if (problems.length === 0) return { review, blocked: false };

  return {
    blocked: true,
    review: {
      ...review,
      verdict: "revise",
      feedback: truncate(
        `Aprovação bloqueada pelo controle de qualidade: ${problems.join("; ")}. Corrija os pontos e reenvie.${review.feedback ? ` Revisor: ${review.feedback}` : ""}`,
        1200,
      ),
    },
  };
}

function normalizeBriefing(briefing: Briefing): Briefing {
  const cleanList = (items?: string[]): string[] | undefined => {
    const clean = (items ?? []).map((item) => item.trim()).filter(Boolean);
    return clean.length > 0 ? clean : undefined;
  };

  return {
    goal: briefing.goal.trim(),
    context: briefing.context?.trim() || undefined,
    constraints: cleanList(briefing.constraints),
    deliverables: cleanList(briefing.deliverables),
    successCriteria: cleanList(briefing.successCriteria),
  };
}

export class Hub {
  private readonly runs = new Map<string, RunState>();
  private readonly listeners = new Map<string, Set<RunListener>>();
  private readonly waiters = new Map<string, Set<(state: RunState) => void>>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly executions = new Map<string, Promise<void>>();
  private readonly providerFactory: ProviderFactory;
  private readonly autoRetry: AutoRetryConfig;
  private readonly autoResumeOnStart: boolean;
  private readonly retryTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    readonly store: RunStore,
    options: HubOptions = {},
  ) {
    this.providerFactory =
      options.providerFactory ?? ((kind, model) => createProvider(kind, { model }));
    this.autoRetry = options.autoRetry ?? NO_AUTO_RETRY;
    this.autoResumeOnStart = options.autoResumeOnStart ?? true;
  }

  async init(): Promise<void> {
    await this.store.init();
    const summaries = await this.store.list();
    const interrupted: string[] = [];

    for (const summary of summaries) {
      const state = await this.store.load(summary.id);
      if (!state) continue;

      // Compatibilidade com missões criadas antes dos documentos de apoio.
      state.documents ??= [];

      if (!isTerminal(state.status)) {
        state.status = "failed";
        state.error = "O servidor foi encerrado antes da conclusão desta missão.";
        state.finishedAt = nowIso();
        for (const task of state.tasks) {
          if (task.status !== "done" && task.status !== "failed") {
            task.status = "failed";
            task.error = task.error ?? "Interrompida pelo encerramento do servidor.";
          }
        }
        for (const agent of state.agents) {
          agent.status = agent.status === "working" || agent.status === "reviewing" ? "error" : "idle";
          delete agent.currentTaskId;
        }
        this.emit(state, "run.failed", "Missão interrompida: o servidor foi encerrado.", "error");
        await this.store.save(state);
        interrupted.push(state.id);
      }

      this.runs.set(state.id, state);
    }

    // Retoma sozinho o que foi interrompido por queda ou reinício do servidor.
    if (this.autoResumeOnStart) {
      for (const runId of interrupted) {
        const state = this.runs.get(runId);
        if (state) this.scheduleAutoRetry(state, "interrupção do servidor");
      }
    }
  }

  /** Cancela timers pendentes e libera o processo em testes e encerramentos. */
  dispose(): void {
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
  }

  summaries(): RunSummary[] {
    return [...this.runs.values()]
      .map((state) => ({
        id: state.id,
        goal: state.briefing.goal,
        status: state.status,
        provider: state.provider,
        model: state.model,
        effort: state.effort,
        startedAt: state.startedAt,
        finishedAt: state.finishedAt,
        tasksDone: state.tasks.filter((task) => task.status === "done").length,
        tasksTotal: state.tasks.length,
      }))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  get(runId: string): RunState | undefined {
    return this.runs.get(runId);
  }

  subscribe(runId: string, listener: RunListener): () => void {
    const set = this.listeners.get(runId) ?? new Set<RunListener>();
    set.add(listener);
    this.listeners.set(runId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(runId);
    };
  }

  waitFor(runId: string): Promise<RunState> {
    const state = this.runs.get(runId);
    if (!state) return Promise.reject(new Error(`Missão não encontrada: ${runId}`));

    const execution = this.executions.get(runId);
    if (execution) {
      return execution.then(() => this.runs.get(runId) ?? state);
    }
    if (isTerminal(state.status)) return Promise.resolve(state);

    return new Promise((resolve) => {
      const set = this.waiters.get(runId) ?? new Set<(state: RunState) => void>();
      set.add(resolve);
      this.waiters.set(runId, set);
    });
  }

  async startRun(
    briefingInput: Briefing,
    options: RunOptions,
    documentsInput: unknown = [],
  ): Promise<RunState> {
    const briefing = normalizeBriefing(briefingInput);
    if (briefing.goal.length < 3) {
      throw new Error("O objetivo da missão precisa ter pelo menos 3 caracteres.");
    }
    if (briefing.goal.length > BRIEFING_LIMITS.goal) {
      throw new Error(
        `O objetivo da missão é longo demais (máximo de ${BRIEFING_LIMITS.goal.toLocaleString("pt-BR")} caracteres).`,
      );
    }
    if ((briefing.context?.length ?? 0) > BRIEFING_LIMITS.context) {
      throw new Error(
        `O contexto da missão é longo demais (máximo de ${BRIEFING_LIMITS.context.toLocaleString("pt-BR")} caracteres).`,
      );
    }
    if (!WORKER_ROLES.length) throw new Error("Nenhum papel de trabalho configurado.");

    const normalizedDocuments = normalizeDocumentInputs(documentsInput);

    const provider = this.providerFactory(options.provider, options.model);
    const id = uid("run");
    const concurrency = Math.max(1, Math.min(6, Math.round(options.concurrency) || 3));
    const effort = normalizeEffortSetting(options.effort);

    const documents: AgentDocument[] = [];
    for (const document of normalizedDocuments) {
      const metadata: AgentDocument = {
        id: uid("doc"),
        role: document.role,
        filename: document.filename,
        title: document.title,
        bytes: 0,
        createdAt: nowIso(),
      };
      const bytes = await this.store.writeInput(id, metadata, document.content);
      documents.push({ ...metadata, bytes });
    }

    const state: RunState = {
      id,
      briefing,
      status: "planning",
      provider: provider.kind,
      model: provider.model,
      concurrency,
      effort,
      startedAt: nowIso(),
      documents,
      tasks: [],
      agents: createAgentRoster(),
      events: [],
      artifacts: [],
      stats: {
        totalTasks: 0,
        doneTasks: 0,
        failedTasks: 0,
        revisions: 0,
        inputTokens: 0,
        outputTokens: 0,
      },
    };

    this.emit(
      state,
      "run.created",
      `Missão criada. Até ${concurrency} tarefas podem rodar em paralelo.`,
      "info",
    );
    this.emit(
      state,
      "run.effort",
      effort === "auto"
        ? "Esforço automático: Atlas vai definir o nível de cada tarefa conforme a complexidade."
        : `Esforço ${EFFORT_LABELS[effort].toLowerCase()} para todas as etapas da missão.`,
      "info",
    );
    if (documents.length > 0) {
      const shared = documents.filter((document) => document.role === "all").length;
      const roles = new Set(
        documents.filter((document) => document.role !== "all").map((document) => document.role),
      ).size;
      const destinations: string[] = [];
      if (roles > 0) destinations.push(`${roles} agente(s)`);
      if (shared > 0) destinations.push(`${shared} compartilhado(s) com todos`);
      this.emit(
        state,
        "run.documents",
        `${documents.length} documento(s) de apoio anexado(s): ${destinations.join(" e ")}.`,
        "info",
      );
    }
    this.runs.set(id, state);

    const controller = new AbortController();
    this.controllers.set(id, controller);

    await this.store.save(state);
    this.publish(state);

    const execution = this.execute(state, provider, controller);
    this.executions.set(id, execution);
    void execution.then(
      () => this.executions.delete(id),
      () => this.executions.delete(id),
    );
    return state;
  }

  async cancel(runId: string): Promise<RunState> {
    const state = this.runs.get(runId);
    if (!state) throw new Error(`Missão não encontrada: ${runId}`);
    this.cancelAutoRetry(runId);
    if (isTerminal(state.status)) return state;

    this.controllers.get(runId)?.abort();
    this.markCancelled(state);
    await this.store.save(state);
    this.publish(state);
    await this.store.flush(runId);
    return state;
  }

  /**
   * Retoma uma missão que falhou ou foi cancelada sem descartar o trabalho já
   * aprovado. Tarefas concluídas e seus artefatos são preservados; tarefas
   * incompletas voltam para a fila e artefatos existentes são reavaliados antes
   * de uma nova geração.
   */
  async retry(runId: string, options: { automatic?: boolean } = {}): Promise<RunState> {
    const automatic = options.automatic === true;
    const state = this.runs.get(runId);
    if (!state) throw new Error(`Missão não encontrada: ${runId}`);
    if (this.executions.has(runId)) {
      throw new Error("A missão ainda está em execução. Aguarde ou cancele antes de reiniciar.");
    }
    if (!isTerminal(state.status)) {
      throw new Error("A missão ainda não terminou. Use cancelar se quiser interrompê-la.");
    }
    if (state.status === "completed") {
      throw new Error("Esta missão já foi concluída; não há nada para reiniciar.");
    }

    state.effort = normalizeEffortSetting(state.effort);
    this.cancelAutoRetry(runId);

    const provider = this.providerFactory(state.provider, state.model);
    const controller = new AbortController();
    this.controllers.set(runId, controller);

    state.retryCount = (state.retryCount ?? 0) + 1;
    state.lastRetryAt = nowIso();
    state.autoRetryAt = undefined;
    if (!automatic) state.autoRetryCount = 0;
    state.status = "running";
    state.error = undefined;
    state.finishedAt = undefined;
    state.finalArtifactId = undefined;

    for (const task of state.tasks) {
      if (task.status === "done") continue;
      if (task.review?.verdict === "revise") task.retryFeedback = task.review.feedback;
      task.status = "pending";
      task.attempts = 0;
      task.error = undefined;
      task.finishedAt = undefined;
      task.review = undefined;
      // task.artifactId é mantido para permitir o reaproveitamento do arquivo.
    }

    for (const agent of state.agents) {
      this.setAgent(agent, "idle");
    }

    const preserved = state.tasks.filter((task) => task.status === "done").length;
    this.emit(
      state,
      "run.retrying",
      automatic
        ? `Reinício automático (${state.retryCount}ª tentativa). ${preserved} tarefa(s) aprovada(s) preservada(s); a missão continua de onde parou.`
        : `Missão reiniciada (${state.retryCount}ª tentativa). ${preserved} tarefa(s) aprovada(s) e seus artefatos foram preservados.`,
      "info",
    );
    this.publish(state);

    const execution = this.executeResume(state, provider, controller);
    this.executions.set(runId, execution);
    void execution.then(
      () => this.executions.delete(runId),
      () => this.executions.delete(runId),
    );

    return state;
  }

  /**
   * Agenda um reinício automático para missões que falharam. A espera cresce
   * exponencialmente e o número de ciclos é limitado para não gastar tokens
   * indefinidamente quando a falha é de conteúdo, não de conexão.
   */
  private scheduleAutoRetry(state: RunState, reason: string): void {
    if (!this.autoRetry.enabled || this.autoRetry.maxAttempts <= 0) return;
    if (state.status !== "failed") return;
    if (this.retryTimers.has(state.id)) return;

    const used = state.autoRetryCount ?? 0;
    if (used >= this.autoRetry.maxAttempts) {
      this.emit(
        state,
        "run.auto-retry-exhausted",
        `Limite de ${this.autoRetry.maxAttempts} reinícios automáticos atingido. Use "Reiniciar missão" quando quiser tentar de novo.`,
        "error",
      );
      this.publish(state);
      return;
    }

    const delay = Math.min(
      this.autoRetry.maxDelayMs,
      this.autoRetry.baseDelayMs * 2 ** used,
    );
    state.autoRetryCount = used + 1;
    state.autoRetryAt = new Date(Date.now() + delay).toISOString();

    this.emit(
      state,
      "run.auto-retry",
      `Falha detectada (${reason}). Reinício automático ${used + 1}/${this.autoRetry.maxAttempts} em ${Math.round(delay / 1000)}s.`,
      "warn",
    );
    this.publish(state);

    const timer = setTimeout(() => {
      this.retryTimers.delete(state.id);
      const current = this.runs.get(state.id);
      if (!current || current.status !== "failed") return;

      const attempt = (): void => {
        const latest = this.runs.get(state.id);
        if (!latest || latest.status !== "failed" || this.executions.has(state.id)) return;
        void this.retry(state.id, { automatic: true }).catch((error: unknown) => {
          this.emit(
            latest,
            "run.auto-retry.failed",
            `Não foi possível reiniciar automaticamente: ${errorMessage(error)}`,
            "error",
          );
          this.publish(latest);
          this.scheduleAutoRetry(latest, "falha ao reiniciar");
        });
      };

      const pending = this.executions.get(state.id);
      if (pending) void pending.finally(attempt);
      else attempt();
    }, delay);
    timer.unref?.();
    this.retryTimers.set(state.id, timer);
  }

  private cancelAutoRetry(runId: string): void {
    const timer = this.retryTimers.get(runId);
    if (timer) clearTimeout(timer);
    this.retryTimers.delete(runId);
    const state = this.runs.get(runId);
    if (state) state.autoRetryAt = undefined;
  }

  private publish(state: RunState): void {
    this.refreshStats(state);

    for (const listener of this.listeners.get(state.id) ?? []) {
      try {
        listener(state);
      } catch {
        // um listener quebrado não derruba a missão
      }
    }

    const persisted = this.store.save(state);

    if (isTerminal(state.status)) {
      void persisted.then(() => {
        const waiters = this.waiters.get(state.id);
        if (waiters) {
          this.waiters.delete(state.id);
          for (const resolve of waiters) resolve(state);
        }
      });
    }
  }

  private refreshStats(state: RunState): void {
    state.stats.totalTasks = state.tasks.length;
    state.stats.doneTasks = state.tasks.filter((task) => task.status === "done").length;
    state.stats.failedTasks = state.tasks.filter((task) => task.status === "failed").length;
    state.stats.revisions = state.tasks.reduce((total, task) => total + task.attempts, 0);
  }

  private emit(
    state: RunState,
    type: string,
    message: string,
    level: RunEvent["level"] = "info",
    extra: { taskId?: string; agentId?: string } = {},
  ): void {
    state.events.push({
      id: uid("evt"),
      at: nowIso(),
      type,
      message,
      level,
      ...extra,
    });
    if (state.events.length > MAX_EVENTS) {
      state.events.splice(0, state.events.length - MAX_EVENTS);
    }
  }

  /** Esforço efetivo de uma tarefa, com fallback para missões antigas. */
  private taskEffort(state: RunState, task: TaskState): EffortLevel {
    if (isEffortLevel(task.effort)) return task.effort;
    if (state.effort && state.effort !== "auto") return state.effort;
    return "medium";
  }

  /** Esforço de etapas que não pertencem a uma tarefa específica. */
  private missionEffort(state: RunState): EffortLevel {
    return state.effort && state.effort !== "auto" ? state.effort : "medium";
  }

  private agent(state: RunState, role: Role): AgentInfo {
    const agent = state.agents.find((candidate) => candidate.role === role);
    if (!agent) throw new Error(`Agente para o papel ${role} não encontrado.`);
    return agent;
  }

  private setAgent(agent: AgentInfo, status: AgentInfo["status"], taskId?: string): void {
    agent.status = status;
    if (taskId) agent.currentTaskId = taskId;
    else delete agent.currentTaskId;
  }

  private ensureActive(signal: AbortSignal): void {
    if (signal.aborted) throw new CancelledError();
  }

  private addUsage(state: RunState, result: CompletionResult): void {
    state.stats.inputTokens += result.usage.inputTokens;
    state.stats.outputTokens += result.usage.outputTokens;
  }

  private async execute(
    state: RunState,
    provider: Provider,
    controller: AbortController,
  ): Promise<void> {
    try {
      await this.planPhase(state, provider, controller.signal);
      await this.runTaskGraph(state, provider, controller.signal);
      this.ensureActive(controller.signal);

      if (state.tasks.some((task) => task.status === "failed")) {
        throw new Error("Uma ou mais tarefas não foram concluídas.");
      }

      await this.synthesisPhase(state, provider, controller.signal);
      this.ensureActive(controller.signal);
      this.completeRun(state);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        if (state.status !== "cancelled") this.markCancelled(state);
      } else {
        this.markFailed(state, errorMessage(error));
      }
    } finally {
      this.controllers.delete(state.id);
      this.publish(state);
      await this.store.flush(state.id);
      if (state.status === "failed") {
        this.scheduleAutoRetry(state, state.error ?? "falha na execução");
      }
    }
  }

  private async executeResume(
    state: RunState,
    provider: Provider,
    controller: AbortController,
  ): Promise<void> {
    try {
      this.emit(
        state,
        "run.resumed",
        "Retomando a missão a partir do estado salvo. O trabalho aprovado continua válido.",
        "info",
      );
      this.publish(state);

      if (state.tasks.length === 0) {
        await this.planPhase(state, provider, controller.signal);
      } else {
        await this.recoverArtifacts(state, provider, controller.signal);
      }

      this.ensureActive(controller.signal);

      if (state.tasks.some((task) => task.status === "failed")) {
        throw new Error("Uma ou mais tarefas não foram concluídas.");
      }

      await this.runTaskGraph(state, provider, controller.signal);
      this.ensureActive(controller.signal);

      if (state.tasks.some((task) => task.status === "failed")) {
        throw new Error("Uma ou mais tarefas não foram concluídas.");
      }

      await this.synthesisPhase(state, provider, controller.signal);
      this.ensureActive(controller.signal);
      this.completeRun(state);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        if (state.status !== "cancelled") this.markCancelled(state);
      } else {
        this.markFailed(state, errorMessage(error));
      }
    } finally {
      this.controllers.delete(state.id);
      this.publish(state);
      await this.store.flush(state.id);
      if (state.status === "failed") {
        this.scheduleAutoRetry(state, state.error ?? "falha na execução");
      }
    }
  }

  /**
   * Antes de gerar de novo, tenta aproveitar artefatos que já existem em disco.
   * Isso evita pagar outra geração quando a falha anterior foi de revisão ou de
   * infraestrutura, e mantém o trabalho já produzido.
   */
  private async recoverArtifacts(
    state: RunState,
    provider: Provider,
    signal: AbortSignal,
  ): Promise<void> {
    const candidates = state.tasks.filter(
      (task) => task.status !== "done" && Boolean(task.artifactId),
    );
    if (candidates.length === 0) return;

    this.emit(
      state,
      "run.recovery.started",
      `Reavaliando ${candidates.length} artefato(s) já produzido(s) antes de gerar novamente.`,
      "info",
    );
    this.publish(state);

    for (const task of candidates) {
      this.ensureActive(signal);

      const artifact = state.artifacts.find((candidate) => candidate.id === task.artifactId);
      if (!artifact) {
        task.artifactId = undefined;
        continue;
      }

      const content = await this.store.readArtifact(state.id, artifact.filename);
      if (!content) {
        task.artifactId = undefined;
        continue;
      }

      const review = await this.reviewTask(state, task, content, provider, signal);
      task.review = review;

      if (review.verdict === "approve") {
        task.status = "done";
        task.error = undefined;
        task.finishedAt = nowIso();
        const worker = this.agent(state, task.role);
        worker.completedTasks += 1;
        this.emit(
          state,
          "task.recovered",
          `O artefato existente de "${task.title}" foi reaproveitado e aprovado (${review.score}/100).`,
          "success",
          { taskId: task.id, agentId: worker.id },
        );
        this.publish(state);
        continue;
      }

      task.status = "pending";
      task.attempts = 1;
      task.error = undefined;
      task.finishedAt = undefined;
      this.emit(
        state,
        "task.recovery.revise",
        `O artefato existente de "${task.title}" precisa de ajustes. A próxima geração continua a partir dele.`,
        "warn",
        { taskId: task.id, agentId: this.agent(state, task.role).id },
      );
      this.publish(state);
    }
  }

  private async planPhase(state: RunState, provider: Provider, signal: AbortSignal): Promise<void> {
    const atlas = this.agent(state, "planner");
    this.setAgent(atlas, "working");
    state.status = "planning";
    this.emit(
      state,
      "planning.started",
      `${atlas.name} está lendo o briefing e estruturando o plano de trabalho.`,
      "info",
      { agentId: atlas.id },
    );
    this.publish(state);

    let plan = null as ReturnType<typeof normalizePlan>;
    let providerFailure: unknown = null;
    const documents = await this.documentsFor(state, "planner");
    const plannerEffort: EffortLevel = this.missionEffort(state);

    for (let attempt = 1; attempt <= 2 && !plan; attempt += 1) {
      this.ensureActive(signal);
      try {
        const prompt = plannerMessages(state.briefing, documents, state.effort);
        const result = await provider.complete({
          ...prompt,
          meta: { kind: "plan", goal: state.briefing.goal, effort: plannerEffort },
          signal,
        });
        this.addUsage(state, result);
        plan = normalizePlan(extractJson<unknown>(result.text), state.effort);

        if (!plan) {
          this.emit(
            state,
            "planning.invalid",
            attempt === 1
              ? "O plano veio em formato inválido. Atlas está tentando novamente."
              : "O plano continuou inválido; usando o plano de contingência da AgentHub.",
            "warn",
          );
          this.publish(state);
        }
      } catch (error) {
        if (signal.aborted || isAbortError(error)) throw new CancelledError();
        providerFailure = error;
        break;
      }
    }

    if (!plan) {
      if (providerFailure) {
        throw new Error(`Falha ao planejar a missão: ${errorMessage(providerFailure)}`);
      }
      plan = defaultPlan(state.briefing.goal, state.effort);
      this.emit(
        state,
        "planning.fallback",
        "Plano de contingência ativado. A missão segue com 6 frentes de trabalho.",
        "warn",
      );
    }

    state.tasks = plan.map((task) => ({
      ...task,
      status: "pending",
      attempts: 0,
      maxAttempts: MAX_REVIEW_ATTEMPTS,
    }));

    atlas.completedTasks += 1;
    this.setAgent(atlas, "done");

    const roots = state.tasks.filter((task) => task.dependsOn.length === 0).length;
    this.emit(
      state,
      "plan.created",
      `${atlas.name} criou um plano com ${state.tasks.length} tarefas e ${roots} frente(s) inicial(is).`,
      "success",
      { agentId: atlas.id },
    );
    this.publish(state);
  }

  private async runTaskGraph(
    state: RunState,
    provider: Provider,
    signal: AbortSignal,
  ): Promise<void> {
    state.status = "running";
    this.emit(
      state,
      "execution.started",
      "O time começou a executar as tarefas aprovadas no plano.",
      "info",
    );
    this.publish(state);

    const active = new Map<string, Promise<void>>();
    const busyRoles = new Set<WorkerRole>();

    while (true) {
      this.ensureActive(signal);

      for (const task of state.tasks) {
        if (task.status !== "pending") continue;

        const failedDependency = task.dependsOn.find((dependencyId) => {
          const dependency = state.tasks.find((candidate) => candidate.id === dependencyId);
          return dependency?.status === "failed";
        });

        if (failedDependency) {
          task.status = "failed";
          task.error = `Dependência ${failedDependency} não foi concluída.`;
          task.finishedAt = nowIso();
          this.emit(
            state,
            "task.blocked",
            `"${task.title}" foi bloqueada por uma dependência que falhou.`,
            "error",
            { taskId: task.id },
          );
        }
      }

      const limit = Math.min(state.concurrency, WORKER_ROLES.length);
      for (const task of state.tasks) {
        if (active.size >= limit) break;
        if (task.status !== "pending") continue;
        if (busyRoles.has(task.role)) continue;

        const dependenciesDone = task.dependsOn.every((dependencyId) => {
          const dependency = state.tasks.find((candidate) => candidate.id === dependencyId);
          return dependency?.status === "done";
        });
        if (!dependenciesDone) continue;

        busyRoles.add(task.role);
        const worker = this.agent(state, task.role);

        const promise = this.processTask(state, task, provider, signal)
          .catch((error: unknown) => {
            if (signal.aborted || isAbortError(error)) return;
            return this.failTask(state, task, errorMessage(error), worker);
          })
          .finally(() => {
            busyRoles.delete(task.role);
            active.delete(task.id);
          });

        active.set(task.id, promise);
      }

      if (active.size > 0) {
        await Promise.race([...active.values()]);
        continue;
      }

      const unresolved = state.tasks.filter((task) =>
        ["pending", "running", "reviewing", "revising"].includes(task.status),
      );
      if (unresolved.length === 0) break;

      for (const task of unresolved) {
        task.status = "failed";
        task.error = task.error ?? "Não foi possível satisfazer as dependências do plano.";
        task.finishedAt = nowIso();
        this.emit(
          state,
          "task.blocked",
          `"${task.title}" não pôde ser executada por dependências não resolvidas.`,
          "error",
          { taskId: task.id },
        );
      }
      break;
    }

    this.publish(state);
  }

  private async processTask(
    state: RunState,
    task: TaskState,
    provider: Provider,
    signal: AbortSignal,
  ): Promise<void> {
    const worker = this.agent(state, task.role);
    let feedback =
      task.review?.verdict === "revise" ? task.review.feedback : task.retryFeedback;

    try {
      const dependencies = await this.collectDependencies(state, task);
      const documents = await this.documentsFor(state, task.role);

      while (true) {
        this.ensureActive(signal);

        task.status = "running";
        task.startedAt ??= nowIso();
        task.error = undefined;
        this.setAgent(worker, "working", task.id);

        this.emit(
          state,
          "task.started",
          `${worker.name} começou "${task.title}" (esforço ${EFFORT_LABELS[this.taskEffort(state, task)].toLowerCase()}${task.attempts > 0 ? ` · revisão ${task.attempts + 1}/${task.maxAttempts}` : ""}).`,
          "info",
          { taskId: task.id, agentId: worker.id },
        );
        this.publish(state);

        const effort = this.taskEffort(state, task);
        const prompt = taskMessages(
          state.briefing,
          task,
          dependencies,
          feedback,
          documents,
          effort,
        );
        const result = await this.completeWithRetry(
          state,
          provider,
          prompt,
          {
            kind: "task",
            goal: state.briefing.goal,
            role: task.role,
            taskId: task.id,
            taskTitle: task.title,
            attempt: task.attempts + 1,
            feedback,
            effort,
          },
          signal,
          worker.name,
        );

        this.ensureActive(signal);

        const content = cleanMarkdown(result.text);
        const bytes = await this.store.writeArtifact(state.id, `${task.id}.md`, content);
        const existing = state.artifacts.find((artifact) => artifact.taskId === task.id);
        const artifact = this.upsertArtifact(state, {
          id: `art_${task.id}`,
          taskId: task.id,
          title: task.title,
          role: task.role,
          kind: "task",
          filename: `${task.id}.md`,
          bytes,
          version: (existing?.version ?? 0) + 1,
        });
        task.artifactId = artifact.id;

        this.emit(
          state,
          "artifact.created",
          `${worker.name} entregou "${task.title}" (${(bytes / 1024).toFixed(1)} KB).`,
          "info",
          { taskId: task.id, agentId: worker.id },
        );
        this.setAgent(worker, "idle");
        this.publish(state);

        const review = await this.reviewTask(state, task, content, provider, signal);
        task.review = review;

        if (review.verdict === "approve") {
          task.status = "done";
          task.finishedAt = nowIso();
          task.error = undefined;
          worker.completedTasks += 1;
          this.emit(
            state,
            "task.completed",
            `Vega aprovou "${task.title}" com nota ${review.score}/100.`,
            "success",
            { taskId: task.id, agentId: worker.id },
          );
          this.publish(state);
          return;
        }

        if (task.attempts + 1 >= task.maxAttempts) {
          task.retryFeedback = review.feedback;
          await this.failTask(
            state,
            task,
            `Não aprovada após ${task.maxAttempts} tentativas. Último retorno: ${truncate(review.feedback, 260)}`,
            worker,
          );
          return;
        }

        task.attempts += 1;
        task.status = "revising";
        feedback = review.feedback;
        this.emit(
          state,
          "task.revision",
          `Vega pediu ajustes em "${task.title}". ${worker.name} vai revisar (${task.attempts + 1}/${task.maxAttempts}).`,
          "warn",
          { taskId: task.id, agentId: worker.id },
        );
        this.publish(state);
      }
    } catch (error) {
      if (signal.aborted || isAbortError(error)) throw new CancelledError();
      await this.failTask(state, task, errorMessage(error), worker);
    } finally {
      if (worker.currentTaskId === task.id && worker.status !== "error") {
        this.setAgent(worker, "idle");
      }
    }
  }

  private async completeWithRetry(
    state: RunState,
    provider: Provider,
    prompt: PromptPair,
    meta: CompletionMeta,
    signal: AbortSignal,
    agentName: string,
  ): Promise<CompletionResult> {
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      this.ensureActive(signal);
      try {
        const result = await provider.complete({ ...prompt, meta, signal });
        this.addUsage(state, result);
        return result;
      } catch (error) {
        if (signal.aborted || isAbortError(error)) throw new CancelledError();
        lastError = error;
        if (attempt < 3) {
          this.emit(
            state,
            "provider.retry",
            `${agentName} teve uma falha de comunicação. Tentando novamente (${attempt}/3)…`,
            "warn",
          );
          this.publish(state);
          await sleep(350 * attempt);
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private async reviewTask(
    state: RunState,
    task: TaskState,
    artifact: string,
    provider: Provider,
    signal: AbortSignal,
  ): Promise<ReviewResult> {
    const reviewer = this.agent(state, "reviewer");
    this.setAgent(reviewer, "reviewing", task.id);
    this.emit(
      state,
      "task.review.started",
      `${reviewer.name} está avaliando "${task.title}" contra os critérios de aceite.`,
      "info",
      { taskId: task.id, agentId: reviewer.id },
    );
    this.publish(state);

    task.status = "reviewing";
    let review: ReviewResult | null = null;
    const documents = await this.documentsFor(state, "reviewer");
    const reviewEffort = this.missionEffort(state);

    for (let attempt = 1; attempt <= 2 && !review; attempt += 1) {
      this.ensureActive(signal);
      try {
        const prompt = reviewMessages(state.briefing, task, artifact, documents, reviewEffort);
        const result = await provider.complete({
          ...prompt,
          meta: {
            kind: "review",
            goal: state.briefing.goal,
            role: task.role,
            taskId: task.id,
            taskTitle: task.title,
            attempt: task.attempts + 1,
            effort: reviewEffort,
          },
          signal,
        });
        this.addUsage(state, result);

        const parsed = extractJson<{ verdict?: unknown; score?: unknown; feedback?: unknown }>(
          result.text,
        );
        const verdict =
          parsed?.verdict === "approve" || parsed?.verdict === "revise"
            ? parsed.verdict
            : null;

        if (!verdict) {
          this.emit(
            state,
            "review.invalid",
            "A revisão veio em formato inválido. Vega está tentando novamente.",
            "warn",
            { taskId: task.id },
          );
          this.publish(state);
          continue;
        }

        const numericScore = typeof parsed?.score === "number" ? parsed.score : Number(parsed?.score);
        review = {
          verdict,
          score: Math.max(0, Math.min(100, Number.isFinite(numericScore) ? numericScore : 75)),
          feedback:
            typeof parsed?.feedback === "string" && parsed.feedback.trim()
              ? truncate(parsed.feedback.trim(), 1200)
              : verdict === "approve"
                ? "Critérios essenciais atendidos."
                : "Refaça com mais especificidade e critérios verificáveis.",
          reviewedAt: nowIso(),
        };

        const gate = applyReviewGate(review, artifact);
        if (gate.blocked) {
          review = gate.review;
          this.emit(
            state,
            "review.gate",
            `O controle de qualidade bloqueou a aprovação de "${task.title}": ${truncate(gate.review.feedback, 240)}`,
            "warn",
            { taskId: task.id, agentId: reviewer.id },
          );
          this.publish(state);
        }
      } catch (error) {
        if (signal.aborted || isAbortError(error)) throw new CancelledError();
        if (attempt < 2) {
          this.emit(
            state,
            "review.retry",
            `${reviewer.name} não conseguiu concluir a revisão. Tentando novamente…`,
            "warn",
            { taskId: task.id },
          );
          this.publish(state);
          await sleep(300);
        }
      }
    }

    if (!review) {
      review = {
        verdict: "approve",
        score: 70,
        feedback:
          "Revisor indisponível. A entrega foi aprovada com ressalva e deve ser conferida no entregável final.",
        reviewedAt: nowIso(),
      };
      this.emit(
        state,
        "review.fallback",
        `Sem resposta de ${reviewer.name}; "${task.title}" seguiu com aprovação condicional.`,
        "warn",
        { taskId: task.id },
      );
    }

    reviewer.completedTasks += 1;
    if (reviewer.currentTaskId === task.id) this.setAgent(reviewer, "idle");
    this.publish(state);

    return review;
  }

  private async collectDependencies(
    state: RunState,
    task: TaskState,
  ): Promise<DependencyArtifact[]> {
    const dependencies: DependencyArtifact[] = [];

    for (const dependencyId of task.dependsOn) {
      const dependency = state.tasks.find((candidate) => candidate.id === dependencyId);
      if (!dependency?.artifactId) continue;

      const artifact = state.artifacts.find((candidate) => candidate.id === dependency.artifactId);
      if (!artifact) continue;

      const content = await this.store.readArtifact(state.id, artifact.filename);
      if (content) dependencies.push({ title: dependency.title, content });
    }

    return dependencies;
  }

  private async documentsFor(state: RunState, role: Role): Promise<SupportDocument[]> {
    const documents = (state.documents ?? []).filter(
      (document) => document.role === role || document.role === "all",
    );
    const result: SupportDocument[] = [];

    for (const document of documents) {
      const content = await this.store.readInput(state.id, document);
      if (content) result.push({ filename: document.filename, content });
    }

    return result;
  }

  private upsertArtifact(
    state: RunState,
    input: Omit<Artifact, "createdAt"> & { createdAt?: string },
  ): Artifact {
    const existing = state.artifacts.find((artifact) => artifact.id === input.id);
    const createdAt = nowIso();

    if (existing) {
      Object.assign(existing, { ...input, createdAt });
      return existing;
    }

    const artifact: Artifact = { ...input, createdAt };
    state.artifacts.push(artifact);
    return artifact;
  }

  private async failTask(
    state: RunState,
    task: TaskState,
    message: string,
    worker: AgentInfo,
  ): Promise<void> {
    if (task.status === "done" || task.status === "failed") return;

    task.status = "failed";
    task.error = truncate(message, 500);
    task.finishedAt = nowIso();
    this.setAgent(worker, "error");
    this.emit(
      state,
      "task.failed",
      `${worker.name} não conseguiu concluir "${task.title}": ${truncate(message, 180)}`,
      "error",
      { taskId: task.id, agentId: worker.id },
    );
    this.publish(state);
  }

  private async synthesisPhase(
    state: RunState,
    provider: Provider,
    signal: AbortSignal,
  ): Promise<void> {
    const orion = this.agent(state, "synthesizer");
    state.status = "synthesizing";
    this.setAgent(orion, "working");
    this.emit(
      state,
      "synthesis.started",
      `${orion.name} está consolidando as entregas aprovadas em um único documento.`,
      "info",
      { agentId: orion.id },
    );
    this.publish(state);

    const sections: StorySection[] = [];

    for (const task of state.tasks) {
      if (task.status !== "done" || !task.artifactId) continue;
      const artifact = state.artifacts.find((candidate) => candidate.id === task.artifactId);
      if (!artifact) continue;
      const content = await this.store.readArtifact(state.id, artifact.filename);
      if (content) sections.push({ title: task.title, role: task.role, content });
    }

    this.ensureActive(signal);

    let finalContent: string;
    const documents = await this.documentsFor(state, "synthesizer");
    const synthesisEffort = this.missionEffort(state);

    try {
      const prompt = synthesisMessages(state.briefing, sections, documents, synthesisEffort);
      const result = await this.completeWithRetry(
        state,
        provider,
        prompt,
        { kind: "synthesize", goal: state.briefing.goal, sections, effort: synthesisEffort },
        signal,
        orion.name,
      );
      finalContent = cleanMarkdown(result.text);
    } catch (error) {
      if (signal.aborted || isAbortError(error)) throw new CancelledError();
      finalContent = this.localSynthesis(state, sections);
      this.emit(
        state,
        "synthesis.fallback",
        "A consolidação via modelo falhou; o entregável foi montado localmente a partir das entregas aprovadas.",
        "warn",
      );
    }

    if (!finalContent.trim()) finalContent = this.localSynthesis(state, sections);

    const finalBytes = await this.store.writeArtifact(state.id, "final.md", finalContent);
    const previousFinal = state.artifacts.find((artifact) => artifact.kind === "final");
    const finalArtifact = this.upsertArtifact(state, {
      id: "art_final",
      title: "Entregável final",
      role: "synthesizer",
      kind: "final",
      filename: "final.md",
      bytes: finalBytes,
      version: (previousFinal?.version ?? 0) + 1,
    });
    state.finalArtifactId = finalArtifact.id;

    this.emit(
      state,
      "artifact.created",
      `${orion.name} publicou o entregável final (${(finalBytes / 1024).toFixed(1)} KB).`,
      "success",
      { agentId: orion.id },
    );

    const report = this.buildReport(state);
    const reportBytes = await this.store.writeArtifact(state.id, "report.md", report);
    const previousReport = state.artifacts.find((artifact) => artifact.kind === "report");
    this.upsertArtifact(state, {
      id: "art_report",
      title: "Relatório da missão",
      role: "synthesizer",
      kind: "report",
      filename: "report.md",
      bytes: reportBytes,
      version: (previousReport?.version ?? 0) + 1,
    });

    orion.completedTasks += 1;
    this.setAgent(orion, "done");
    this.emit(
      state,
      "artifact.created",
      "Relatório operacional da missão disponível.",
      "info",
      { agentId: orion.id },
    );
  }

  private localSynthesis(state: RunState, sections: StorySection[]): string {
    const body = sections
      .map((section) => `${section.content.trim()}`)
      .join("\n\n---\n\n");

    return `# ${state.briefing.goal}

> Este entregável foi consolidado localmente a partir das ${sections.length} entregas aprovadas pelo time, porque o sintetizador não conseguiu concluir a chamada ao modelo.

${body}`;
  }

  private completeRun(state: RunState): void {
    state.status = "completed";
    state.finishedAt = nowIso();
    state.error = undefined;

    for (const agent of state.agents) {
      this.setAgent(agent, "done");
    }

    const duration = state.finishedAt
      ? formatDuration(Date.parse(state.finishedAt) - Date.parse(state.startedAt))
      : "—";
    const revisionLabel = state.stats.revisions === 1 ? "revisão" : "revisões";

    this.emit(
      state,
      "run.completed",
      `Missão concluída em ${duration}: ${state.stats.doneTasks}/${state.stats.totalTasks} tarefas aprovadas, ${state.stats.revisions} ${revisionLabel}.`,
      "success",
    );
  }

  private markFailed(state: RunState, message: string): void {
    if (state.status === "cancelled") return;

    state.status = "failed";
    state.error = truncate(message, 800);
    state.finishedAt = nowIso();

    for (const task of state.tasks) {
      if (task.status === "done" || task.status === "failed") continue;
      task.status = "failed";
      task.error = task.error ?? truncate(message, 300);
      task.finishedAt = nowIso();
    }

    for (const agent of state.agents) {
      if (agent.status === "working" || agent.status === "reviewing") {
        this.setAgent(agent, "error");
      }
    }

    this.emit(
      state,
      "run.failed",
      `A missão falhou: ${truncate(message, 300)}`,
      "error",
    );
  }

  private markCancelled(state: RunState): void {
    if (state.status === "cancelled") return;

    state.status = "cancelled";
    state.error = "Missão cancelada pelo usuário.";
    state.finishedAt = nowIso();

    for (const task of state.tasks) {
      if (task.status === "done" || task.status === "failed") continue;
      task.status = "failed";
      task.error = "Cancelada pelo usuário.";
      task.finishedAt = nowIso();
    }

    for (const agent of state.agents) {
      if (agent.status === "working" || agent.status === "reviewing") {
        this.setAgent(agent, "idle");
      }
    }

    this.emit(state, "run.cancelled", "Missão cancelada. O trabalho produzido até aqui foi preservado.", "warn");
  }

  private buildReport(state: RunState): string {
    const duration = state.finishedAt
      ? formatDuration(Date.parse(state.finishedAt) - Date.parse(state.startedAt))
      : "—";

    const taskRows = state.tasks
      .map(
        (task) =>
          `| ${task.id} | ${task.title} | ${ROLE_LABELS[task.role]} | ${EFFORT_LABELS[task.effort ?? this.taskEffort(state, task)]} | ${task.status} | ${task.attempts + 1} | ${task.review?.score ?? "—"} |`,
      )
      .join("\n");

    const artifactRows = state.artifacts
      .map((artifact) => `| ${artifact.title} | ${artifact.filename} | ${(artifact.bytes / 1024).toFixed(1)} KB |`)
      .join("\n");

    const approval = state.tasks
      .map((task) => task.review?.feedback)
      .filter((feedback): feedback is string => Boolean(feedback))
      .slice(0, 6)
      .map((feedback) => `- ${truncate(feedback, 400)}`)
      .join("\n");

    return `# Relatório da missão

**Objetivo:** ${state.briefing.goal}

| Informação | Valor |
| --- | --- |
| Status | ${state.status} |
| Início | ${state.startedAt} |
| Duração | ${duration} |
| Reinícios | ${state.retryCount ?? 0} |
| Provider | ${state.provider} |
| Modelo | ${state.model} |
| Esforço | ${EFFORT_LABELS[state.effort ?? "auto"]} |
| Concorrência | ${state.concurrency} |
| Tarefas aprovadas | ${state.stats.doneTasks}/${state.stats.totalTasks} |
| Revisões | ${state.stats.revisions} |
| Tokens estimados | ${state.stats.inputTokens} entrada / ${state.stats.outputTokens} saída |

## Tarefas

| ID | Tarefa | Papel | Esforço | Estado | Tentativas | Nota |
| --- | --- | --- | --- | --- | --- | --- |
${taskRows}

## Artefatos

| Documento | Arquivo | Tamanho |
| --- | --- | --- |
${artifactRows}

## Retorno do revisor

${approval || "Nenhum retorno registrado."}

---

Gerado automaticamente pela AgentHub.`;
  }
}
