import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Hub } from "../src/engine.js";
import { MockProvider } from "../src/providers/mock.js";
import type {
  CompletionRequest,
  CompletionResult,
  Provider,
} from "../src/providers/types.js";
import { RunStore } from "../src/store.js";
import { BRIEFING_LIMITS } from "../src/types.js";

async function makeStore(context: { after: (fn: () => Promise<void>) => void }): Promise<RunStore> {
  const directory = await mkdtemp(join(tmpdir(), "agenthub-test-"));
  context.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return new RunStore(directory);
}

const usage = { inputTokens: 12, outputTokens: 24 };

test("startRun rejeita objetivo e contexto acima dos limites", async (t) => {
  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => new MockProvider() });
  await hub.init();

  await assert.rejects(
    hub.startRun(
      { goal: "x".repeat(BRIEFING_LIMITS.goal + 1) },
      { provider: "mock", model: "limites", concurrency: 1 },
    ),
    /objetivo da missão é longo demais/,
  );

  await assert.rejects(
    hub.startRun(
      { goal: "Objetivo válido", context: "y".repeat(BRIEFING_LIMITS.context + 1) },
      { provider: "mock", model: "limites", concurrency: 1 },
    ),
    /contexto da missão é longo demais/,
  );

  hub.dispose();
});

test("missão completa passa por plano, revisão, correção e síntese", async (t) => {
  const store = await makeStore(t);
  const hub = new Hub(store, {
    providerFactory: () => new MockProvider({ delayMs: 0 }),
  });
  await hub.init();

  const run = await hub.startRun(
    {
      goal: "Criar o plano de lançamento de um app de finanças pessoais",
      context: "Equipe enxuta, seis semanas, público jovem.",
    },
    { provider: "mock", model: "simulação", concurrency: 4 },
  );

  const final = await hub.waitFor(run.id);

  assert.equal(final.status, "completed");
  assert.equal(final.tasks.length, 6);
  assert.equal(final.stats.doneTasks, 6);
  assert.equal(final.stats.failedTasks, 0);
  assert.ok(final.stats.revisions >= 1);
  assert.ok(final.stats.inputTokens > 0);
  assert.ok(final.finalArtifactId);
  assert.ok(final.artifacts.some((artifact) => artifact.kind === "final"));
  assert.ok(final.artifacts.some((artifact) => artifact.kind === "report"));
  assert.ok(final.events.some((event) => event.type === "task.revision"));
  assert.ok(final.events.some((event) => event.type === "run.completed"));

  const revised = final.tasks.find((task) => task.id === "t6");
  assert.ok((revised?.attempts ?? 0) >= 1);
  assert.equal(revised?.review?.verdict, "approve");
  assert.equal(final.agents.every((agent) => agent.completedTasks > 0), true);

  const finalContent = await store.readArtifact(run.id, "final.md");
  assert.ok(finalContent);
  assert.match(finalContent, /finanças pessoais/);
  assert.match(finalContent, /Resumo executivo/);

  const report = await store.readArtifact(run.id, "report.md");
  assert.match(report ?? "", /Relatório da missão/);

  const persisted = await store.load(run.id);
  assert.equal(persisted?.status, "completed");
  assert.equal(persisted?.tasks.filter((task) => task.status === "done").length, 6);

  const summaries = await store.list();
  assert.equal(summaries[0]?.id, run.id);
  assert.equal(summaries[0]?.tasksDone, 6);
});

test("tarefas independentes rodam em paralelo respeitando a concorrência", async (t) => {
  let activeTasks = 0;
  let maxActiveTasks = 0;

  const provider: Provider = {
    kind: "test",
    model: "test-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      const { meta } = request;

      if (meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Pesquisa",
                description: "Levantar contexto",
                role: "research",
                dependsOn: [],
                acceptanceCriteria: ["ok"],
              },
              {
                id: "t2",
                title: "Conteúdo",
                description: "Escrever narrativa",
                role: "writing",
                dependsOn: [],
                acceptanceCriteria: ["ok"],
              },
            ],
          }),
          usage,
        };
      }

      if (meta.kind === "review") {
        return {
          text: JSON.stringify({ verdict: "approve", score: 92, feedback: "Aprovado." }),
          usage,
        };
      }

      if (meta.kind === "synthesize") {
        return { text: "# Resultado final\n\nConteúdo consolidado.", usage };
      }

      activeTasks += 1;
      maxActiveTasks = Math.max(maxActiveTasks, activeTasks);
      try {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return {
          text: `# ${meta.taskTitle}\n\nEntrega de teste com conteúdo suficiente para revisão.`,
          usage,
        };
      } finally {
        activeTasks -= 1;
      }
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar execução paralela do time" },
    { provider: "test", model: "test-model", concurrency: 2 },
  );

  const final = await hub.waitFor(run.id);
  assert.equal(final.status, "completed");
  assert.equal(final.stats.doneTasks, 2);
  assert.equal(maxActiveTasks, 2);
});

test("retry retoma uma missão falha preservando tarefas aprovadas", async (t) => {
  let failSecondTask = true;
  let taskCalls = 0;

  const provider: Provider = {
    kind: "retry",
    model: "retry-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      const { meta } = request;

      if (meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Pesquisa preservada",
                description: "Primeira tarefa",
                role: "research",
                dependsOn: [],
                acceptanceCriteria: ["ok"],
              },
              {
                id: "t2",
                title: "Tarefa que falha",
                description: "Segunda tarefa",
                role: "writing",
                dependsOn: [],
                acceptanceCriteria: ["ok"],
              },
            ],
          }),
          usage,
        };
      }

      if (meta.kind === "review") {
        return {
          text: JSON.stringify({ verdict: "approve", score: 91, feedback: "Aprovado." }),
          usage,
        };
      }

      if (meta.kind === "synthesize") {
        return { text: "# Resultado retomado\n\nConteúdo final.", usage };
      }

      taskCalls += 1;
      if (meta.taskId === "t2" && failSecondTask) {
        throw new Error("falha simulada na segunda tarefa");
      }

      return {
        text: `# ${meta.taskTitle}\n\nEntrega de teste com conteúdo suficiente.`,
        usage,
      };
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar retomada de uma missão que falhou" },
    { provider: "retry", model: "retry-model", concurrency: 1 },
  );

  const failed = await hub.waitFor(run.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.tasks.find((task) => task.id === "t1")?.status, "done");
  assert.equal(failed.tasks.find((task) => task.id === "t2")?.status, "failed");
  const t1Artifact = failed.artifacts.find((artifact) => artifact.taskId === "t1");
  assert.ok(t1Artifact);
  const t1Version = t1Artifact.version;
  const t1CallsBeforeRetry = taskCalls;

  failSecondTask = false;
  const resumed = await hub.retry(run.id);
  assert.equal(resumed.status, "running");
  assert.equal(resumed.retryCount, 1);

  const final = await hub.waitFor(run.id);
  assert.equal(final.status, "completed");
  assert.equal(final.stats.doneTasks, 2);
  assert.equal(final.retryCount, 1);
  assert.equal(final.tasks.find((task) => task.id === "t1")?.status, "done");
  assert.equal(final.tasks.find((task) => task.id === "t2")?.status, "done");
  assert.equal(final.artifacts.find((artifact) => artifact.taskId === "t1")?.version, t1Version);
  assert.equal(taskCalls, t1CallsBeforeRetry + 1);
  assert.ok(final.events.some((event) => event.type === "run.retrying"));
  assert.ok(final.events.some((event) => event.type === "run.resumed"));

  const persisted = await store.load(run.id);
  assert.equal(persisted?.status, "completed");
  assert.equal(persisted?.retryCount, 1);
});

test("retry reaproveita artefato existente sem gerar a tarefa novamente", async (t) => {
  let taskCalls = 0;
  let reviewCalls = 0;

  const provider: Provider = {
    kind: "recover",
    model: "recover-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      const { meta } = request;

      if (meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Pesquisa já produzida",
                description: "Tarefa única",
                role: "research",
                dependsOn: [],
                acceptanceCriteria: ["ok"],
              },
            ],
          }),
          usage,
        };
      }

      if (meta.kind === "review") {
        reviewCalls += 1;
        return {
          text: JSON.stringify({ verdict: "approve", score: 94, feedback: "Aprovado." }),
          usage,
        };
      }

      if (meta.kind === "synthesize") {
        return { text: "# Final\n\nConteúdo consolidado.", usage };
      }

      taskCalls += 1;
      return { text: "# Pesquisa\n\nConteúdo já produzido e salvo em disco.", usage };
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar reaproveitamento de artefato" },
    { provider: "recover", model: "recover-model", concurrency: 1 },
  );

  const completed = await hub.waitFor(run.id);
  assert.equal(completed.status, "completed");
  assert.equal(taskCalls, 1);
  assert.equal(reviewCalls, 1);

  const task = completed.tasks[0];
  assert.ok(task);
  const artifact = completed.artifacts.find((candidate) => candidate.taskId === task.id);
  assert.ok(artifact);
  const artifactVersion = artifact.version;

  completed.status = "failed";
  completed.error = "falha simulada após a conclusão";
  completed.finishedAt = new Date().toISOString();
  completed.finalArtifactId = undefined;
  task.status = "failed";
  task.review = {
    verdict: "revise",
    score: 40,
    feedback: "Revisão antiga.",
    reviewedAt: new Date().toISOString(),
  };
  task.finishedAt = undefined;
  await store.save(completed);

  const resumed = await hub.retry(run.id);
  assert.equal(resumed.status, "running");
  assert.equal(resumed.retryCount, 1);

  const final = await hub.waitFor(run.id);
  assert.equal(final.status, "completed");
  assert.equal(taskCalls, 1);
  assert.equal(reviewCalls, 2);
  assert.equal(final.tasks[0]?.status, "done");
  assert.equal(final.tasks[0]?.review?.verdict, "approve");
  assert.equal(final.artifacts.find((candidate) => candidate.taskId === task.id)?.version, artifactVersion);
  assert.ok(final.events.some((event) => event.type === "task.recovered"));
});

test("retry recusa missão concluída e missão em execução", async (t) => {
  const store = await makeStore(t);
  const hub = new Hub(store, {
    providerFactory: () => new MockProvider({ delayMs: 0 }),
  });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar regras de reinício" },
    { provider: "mock", model: "simulação", concurrency: 1 },
  );
  const completed = await hub.waitFor(run.id);
  assert.equal(completed.status, "completed");

  await assert.rejects(hub.retry(run.id), /já foi concluída/);
});

test("cancelamento interrompe a missão e preserva o estado", async (t) => {  const provider: Provider = {
    kind: "slow",
    model: "slow-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      if (request.meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Tarefa longa",
                description: "Demora para concluir",
                role: "research",
                dependsOn: [],
                acceptanceCriteria: ["ok"],
              },
            ],
          }),
          usage,
        };
      }

      if (request.meta.kind === "review") {
        return {
          text: JSON.stringify({ verdict: "approve", score: 90, feedback: "ok" }),
          usage,
        };
      }

      if (request.meta.kind === "synthesize") {
        return { text: "# final", usage };
      }

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 5000);
        request.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            const error = new Error("abortado");
            error.name = "AbortError";
            reject(error);
          },
          { once: true },
        );
      });

      return { text: "# Tarefa\n\nEntrega.", usage };
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Testar cancelamento de uma missão em andamento" },
    { provider: "slow", model: "slow-model", concurrency: 1 },
  );

  await new Promise((resolve) => setTimeout(resolve, 40));
  const cancelled = await hub.cancel(run.id);
  assert.equal(cancelled.status, "cancelled");
  assert.ok(cancelled.tasks.every((task) => task.status === "failed"));

  const final = await hub.waitFor(run.id);
  assert.equal(final.status, "cancelled");

  const persisted = await store.load(run.id);
  assert.equal(persisted?.status, "cancelled");
  assert.ok(persisted?.events.some((event) => event.type === "run.cancelled"));
});

test("documentos de apoio chegam ao papel escolhido e os compartilhados a todos", async (t) => {
  const requests: Array<{
    meta: CompletionRequest["meta"];
    system: string;
    user: string;
  }> = [];

  const provider: Provider = {
    kind: "docs",
    model: "docs-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      requests.push({ meta: request.meta, system: request.system, user: request.user });

      if (request.meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Pesquisa com fontes",
                description: "Levantar dados primários",
                role: "research",
                dependsOn: [],
                acceptanceCriteria: ["Citar as fontes"],
              },
              {
                id: "t2",
                title: "Narrativa",
                description: "Escrever o texto final",
                role: "writing",
                dependsOn: [],
                acceptanceCriteria: ["Texto pronto"],
              },
            ],
          }),
          usage,
        };
      }

      if (request.meta.kind === "review") {
        return {
          text: JSON.stringify({ verdict: "approve", score: 93, feedback: "Aprovado." }),
          usage,
        };
      }

      if (request.meta.kind === "synthesize") {
        return { text: "# Resultado final\n\nConteúdo consolidado.", usage };
      }

      return {
        text: `# ${request.meta.taskTitle}\n\nEntrega de teste com conteúdo suficiente.`,
        usage,
      };
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar documentos de apoio por agente" },
    { provider: "docs", model: "docs-model", concurrency: 2 },
    [
      { role: "all", filename: "guia.md", content: "DOC-COMPARTILHADO: vale para o time inteiro." },
      { role: "planner", filename: "plano.md", content: "DOC-PLANEJADOR: priorize clareza." },
      { role: "research", filename: "pesquisa.md", content: "DOC-PESQUISA: use dados primários." },
      { role: "reviewer", filename: "revisao.md", content: "DOC-REVISOR: exija fontes." },
      { role: "synthesizer", filename: "sintese.md", content: "DOC-SINTESE: tom direto." },
    ],
  );

  const final = await hub.waitFor(run.id);
  assert.equal(final.status, "completed");
  assert.equal(final.documents.length, 5);
  assert.ok(final.documents.every((document) => !("content" in document)));
  assert.ok(final.events.some((event) => event.type === "run.documents"));
  assert.match(
    final.events.find((event) => event.type === "run.documents")?.message ?? "",
    /compartilhado\(s\) com todos/,
  );

  const stored = final.documents.find((document) => document.role === "research");
  assert.ok(stored);
  assert.equal(await store.readInput(run.id, stored), "DOC-PESQUISA: use dados primários.");

  const shared = final.documents.find((document) => document.role === "all");
  assert.ok(shared);
  assert.equal(await store.readInput(run.id, shared), "DOC-COMPARTILHADO: vale para o time inteiro.");

  const planRequest = requests.find((request) => request.meta.kind === "plan");
  assert.match(planRequest?.user ?? "", /DOC-PLANEJADOR/);
  assert.match(planRequest?.user ?? "", /DOC-COMPARTILHADO/);

  const researchRequest = requests.find(
    (request) => request.meta.kind === "task" && request.meta.role === "research",
  );
  assert.match(researchRequest?.user ?? "", /DOC-PESQUISA/);
  assert.match(researchRequest?.user ?? "", /DOC-COMPARTILHADO/);
  assert.doesNotMatch(researchRequest?.user ?? "", /DOC-REVISOR/);

  const writingRequest = requests.find(
    (request) => request.meta.kind === "task" && request.meta.role === "writing",
  );
  assert.doesNotMatch(writingRequest?.user ?? "", /DOC-PESQUISA/);
  assert.match(writingRequest?.user ?? "", /DOC-COMPARTILHADO/);

  const reviewRequest = requests.find((request) => request.meta.kind === "review");
  assert.match(reviewRequest?.user ?? "", /DOC-REVISOR/);
  assert.match(reviewRequest?.user ?? "", /DOC-COMPARTILHADO/);

  const synthesisRequest = requests.find((request) => request.meta.kind === "synthesize");
  assert.match(synthesisRequest?.user ?? "", /DOC-SINTESE/);
  assert.match(synthesisRequest?.user ?? "", /DOC-COMPARTILHADO/);
});

function singleTaskProvider(options: {
  taskText: (attempt: number) => string;
  review: (attempt: number) => { verdict: "approve" | "revise"; score: number; feedback: string };
}): { provider: Provider; taskCalls: () => number; reviewCalls: () => number } {
  let tasks = 0;
  let reviews = 0;

  const provider: Provider = {
    kind: "quality",
    model: "quality-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      if (request.meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Entrega avaliada",
                description: "Produzir uma entrega completa, específica e verificável.",
                role: "research",
                dependsOn: [],
                acceptanceCriteria: ["Conteúdo completo e verificável"],
              },
            ],
          }),
          usage,
        };
      }

      if (request.meta.kind === "review") {
        reviews += 1;
        return { text: JSON.stringify(options.review(reviews)), usage };
      }

      if (request.meta.kind === "synthesize") {
        return { text: "# Resultado final\n\nEntrega consolidada e aprovada.", usage };
      }

      tasks += 1;
      return { text: options.taskText(tasks), usage };
    },
  };

  return { provider, taskCalls: () => tasks, reviewCalls: () => reviews };
}

test("aprovação com nota abaixo de 85 é convertida em retrabalho", async (t) => {
  const prompts: string[] = [];
  const underlying = singleTaskProvider({
    taskText: (attempt) => `# Entrega\n\nVersão ${attempt} com conteúdo específico e verificável.`,
    review: (attempt) =>
      attempt === 1
        ? { verdict: "approve", score: 70, feedback: "Útil, mas ainda raso." }
        : { verdict: "approve", score: 92, feedback: "Atende ao padrão." },
  });

  const provider: Provider = {
    ...underlying.provider,
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      if (request.meta.kind === "task") prompts.push(`${request.system}\n${request.user}`);
      return underlying.provider.complete(request);
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar o portão de nota mínima" },
    { provider: "quality", model: "quality-model", concurrency: 1 },
  );

  const final = await hub.waitFor(run.id);
  assert.equal(final.status, "completed");
  assert.equal(final.tasks[0]?.attempts, 1);
  assert.equal(final.tasks[0]?.review?.verdict, "approve");
  assert.equal(final.tasks[0]?.review?.score, 92);
  assert.ok(final.events.some((event) => event.type === "review.gate"));
  assert.equal(underlying.reviewCalls(), 2);
  assert.equal(underlying.taskCalls(), 2);
  assert.match(prompts[1] ?? "", /controle de qualidade/i);
});

test("placeholder bloqueia aprovação mesmo com nota alta", async (t) => {
  const underlying = singleTaskProvider({
    taskText: (attempt) =>
      attempt === 1
        ? "# Entrega\n\nTODO: completar a análise de mercado."
        : "# Entrega\n\nAnálise completa, com fontes e próximos passos.",
    review: () => ({ verdict: "approve", score: 94, feedback: "Ótimo conteúdo." }),
  });

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => underlying.provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar bloqueio de placeholder" },
    { provider: "quality", model: "quality-model", concurrency: 1 },
  );

  const final = await hub.waitFor(run.id);
  assert.equal(final.status, "completed");
  assert.equal(final.tasks[0]?.attempts, 1);
  assert.ok(final.events.some((event) => event.type === "review.gate"));

  const artifact = await store.readArtifact(run.id, "t1.md");
  assert.match(artifact ?? "", /Análise completa/);
  assert.doesNotMatch(artifact ?? "", /\bTODO\b/);
});

test("fallback de revisor indisponível não é bloqueado pelo portão", async (t) => {
  let reviews = 0;

  const provider: Provider = {
    kind: "fallback",
    model: "fallback-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      if (request.meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Entrega sem revisor",
                description: "Produzir conteúdo para a missão.",
                role: "research",
                dependsOn: [],
                acceptanceCriteria: ["Conteúdo utilizável"],
              },
            ],
          }),
          usage,
        };
      }

      if (request.meta.kind === "review") {
        reviews += 1;
        throw new Error("revisor indisponível");
      }

      if (request.meta.kind === "synthesize") {
        return { text: "# Resultado final\n\nConteúdo consolidado.", usage };
      }

      return { text: "# Entrega\n\nConteúdo utilizável produzido.", usage };
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar fallback do revisor" },
    { provider: "fallback", model: "fallback-model", concurrency: 1 },
  );

  const final = await hub.waitFor(run.id);
  assert.equal(final.status, "completed");
  assert.equal(reviews, 2);
  assert.equal(final.tasks[0]?.review?.verdict, "approve");
  assert.equal(final.tasks[0]?.review?.score, 70);
  assert.ok(final.events.some((event) => event.type === "review.fallback"));
  assert.ok(!final.events.some((event) => event.type === "review.gate"));
});

async function waitForStatus(
  hub: Hub,
  runId: string,
  predicate: (state: NonNullable<ReturnType<Hub["get"]>>) => boolean,
  timeoutMs = 5_000,
): Promise<NonNullable<ReturnType<Hub["get"]>>> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const state = hub.get(runId);
    if (state && predicate(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("tempo esgotado esperando o estado da missão");
}

test("lacuna declarada com 3 opções não é bloqueada pelo portão", async (t) => {
  const underlying = singleTaskProvider({
    taskText: () =>
      "# Entrega\n\n## Lacunas declaradas\n\n- Preço do plano: não informado no briefing.\n  - Opção A: R$ 19/mês\n  - Opção B: R$ 29/mês\n  - Opção C: R$ 39/mês",
    review: () => ({ verdict: "approve", score: 94, feedback: "Lacuna bem declarada." }),
  });

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => underlying.provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar lacunas declaradas" },
    { provider: "quality", model: "quality-model", concurrency: 1 },
  );

  const final = await hub.waitFor(run.id);
  assert.equal(final.status, "completed");
  assert.equal(final.tasks[0]?.attempts, 0);
  assert.ok(!final.events.some((event) => event.type === "review.gate"));

  const artifact = await store.readArtifact(run.id, "t1.md");
  assert.match(artifact ?? "", /Opção C/);
});

test("reinício manual preserva o retorno do revisor para a próxima versão", async (t) => {
  const prompts: string[] = [];
  let approve = false;

  const provider: Provider = {
    kind: "quality",
    model: "quality-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      if (request.meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Entrega avaliada",
                description: "Produzir uma entrega completa e verificável.",
                role: "research",
                dependsOn: [],
                acceptanceCriteria: ["Conteúdo completo"],
              },
            ],
          }),
          usage,
        };
      }

      if (request.meta.kind === "review") {
        return {
          text: JSON.stringify(
            approve
              ? { verdict: "approve", score: 93, feedback: "Atende ao padrão." }
              : { verdict: "revise", score: 60, feedback: "Incluir a fonte dos números citados." },
          ),
          usage,
        };
      }

      if (request.meta.kind === "synthesize") {
        return { text: "# Resultado final\n\nEntrega aprovada.", usage };
      }

      prompts.push(request.user);
      return { text: "# Entrega\n\nConteúdo específico.", usage };
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar preservação de feedback" },
    { provider: "quality", model: "quality-model", concurrency: 1 },
  );

  const failed = await hub.waitFor(run.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.tasks[0]?.attempts, 2);

  approve = true;
  const resumed = await hub.retry(run.id);
  const final = await hub.waitFor(resumed.id);
  assert.equal(final.status, "completed");

  const retryPrompt = prompts[prompts.length - 1] ?? "";
  assert.match(retryPrompt, /Incluir a fonte dos números citados/);
});

test("reinício automático retoma a missão após falha de conexão", async (t) => {
  let plans = 0;

  const provider: Provider = {
    kind: "flaky",
    model: "flaky-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      if (request.meta.kind === "plan") {
        plans += 1;
        if (plans === 1) throw new Error("conexão recusada pelo provedor");
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Entrega",
                description: "Produzir conteúdo verificável.",
                role: "research",
                dependsOn: [],
                acceptanceCriteria: ["Conteúdo completo"],
              },
            ],
          }),
          usage,
        };
      }

      if (request.meta.kind === "review") {
        return {
          text: JSON.stringify({ verdict: "approve", score: 95, feedback: "Aprovado." }),
          usage,
        };
      }

      if (request.meta.kind === "synthesize") {
        return { text: "# Resultado final\n\nConteúdo consolidado.", usage };
      }

      return { text: "# Entrega\n\nConteúdo verificável.", usage };
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, {
    providerFactory: () => provider,
    autoRetry: { enabled: true, maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 20 },
  });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar reinício automático" },
    { provider: "flaky", model: "flaky-model", concurrency: 1 },
  );

  const final = await waitForStatus(hub, run.id, (state) => state.status === "completed");
  assert.equal(final.retryCount, 1);
  assert.equal(final.autoRetryCount, 1);
  assert.ok(final.events.some((event) => event.type === "run.auto-retry"));
  assert.ok(final.events.some((event) => event.type === "run.completed"));

  hub.dispose();
  await store.flush(run.id);
});

test("esforço fixo da missão chega ao plano, às tarefas, à revisão e à síntese", async (t) => {
  const calls: Array<{ kind: string; effort?: string; taskId?: string }> = [];

  const provider: Provider = {
    kind: "effort",
    model: "effort-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      const { meta } = request;
      calls.push({ kind: meta.kind, effort: meta.effort, taskId: meta.taskId });

      if (meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Tarefa curta",
                description: "Fazer algo simples.",
                role: "writing",
                dependsOn: [],
                acceptanceCriteria: ["ok"],
              },
              {
                id: "t2",
                title: "Tarefa seguinte",
                description: "Fazer outra coisa.",
                role: "analysis",
                dependsOn: ["t1"],
                acceptanceCriteria: ["ok"],
              },
            ],
          }),
          usage,
        };
      }

      if (meta.kind === "review") {
        return {
          text: JSON.stringify({ verdict: "approve", score: 90, feedback: "Aprovado." }),
          usage,
        };
      }

      if (meta.kind === "synthesize") {
        return { text: "# Final\n\nConteúdo consolidado.", usage };
      }

      return {
        text: `# ${meta.taskTitle}\n\nEntrega suficiente para a revisão.`,
        usage,
      };
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar esforço fixo" },
    { provider: "effort", model: "effort-model", concurrency: 1, effort: "low" },
  );
  const final = await hub.waitFor(run.id);

  assert.equal(final.status, "completed");
  assert.equal(final.effort, "low");
  assert.ok(final.tasks.every((task) => task.effort === "low"));
  assert.ok(final.events.some((event) => event.type === "run.effort"));

  const taskCalls = calls.filter((call) => call.kind === "task");
  assert.deepEqual(taskCalls.map((call) => call.effort), ["low", "low"]);
  assert.equal(calls.find((call) => call.kind === "plan")?.effort, "low");
  assert.ok(calls.filter((call) => call.kind === "review").every((call) => call.effort === "low"));
  assert.equal(calls.find((call) => call.kind === "synthesize")?.effort, "low");
});

test("esforço automático respeita o nível escolhido pelo planejador por tarefa", async (t) => {
  const calls: Array<{ kind: string; effort?: string; taskId?: string }> = [];

  const provider: Provider = {
    kind: "auto-effort",
    model: "auto-effort-model",
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      const { meta } = request;
      calls.push({ kind: meta.kind, effort: meta.effort, taskId: meta.taskId });

      if (meta.kind === "plan") {
        return {
          text: JSON.stringify({
            plan: [
              {
                id: "t1",
                title: "Tarefa simples",
                description: "Um ajuste pontual.",
                role: "writing",
                effort: "low",
                dependsOn: [],
                acceptanceCriteria: ["ok"],
              },
              {
                id: "t2",
                title: "Tarefa complexa",
                description: "Uma análise profunda.",
                role: "research",
                effort: "high",
                dependsOn: [],
                acceptanceCriteria: ["ok"],
              },
            ],
          }),
          usage,
        };
      }

      if (meta.kind === "review") {
        return {
          text: JSON.stringify({ verdict: "approve", score: 91, feedback: "Aprovado." }),
          usage,
        };
      }

      if (meta.kind === "synthesize") {
        return { text: "# Final\n\nConteúdo consolidado.", usage };
      }

      return {
        text: `# ${meta.taskTitle}\n\nEntrega suficiente para a revisão.`,
        usage,
      };
    },
  };

  const store = await makeStore(t);
  const hub = new Hub(store, { providerFactory: () => provider });
  await hub.init();

  const run = await hub.startRun(
    { goal: "Validar esforço automático" },
    { provider: "auto-effort", model: "auto-effort-model", concurrency: 1, effort: "auto" },
  );
  const final = await hub.waitFor(run.id);

  assert.equal(final.status, "completed");
  assert.equal(final.tasks.find((task) => task.id === "t1")?.effort, "low");
  assert.equal(final.tasks.find((task) => task.id === "t2")?.effort, "high");
  assert.equal(calls.find((call) => call.kind === "plan")?.effort, "medium");
  assert.equal(calls.find((call) => call.kind === "task" && call.taskId === "t1")?.effort, "low");
  assert.equal(calls.find((call) => call.kind === "task" && call.taskId === "t2")?.effort, "high");
  assert.ok(calls.filter((call) => call.kind === "review").every((call) => call.effort === "medium"));
  assert.equal(calls.find((call) => call.kind === "synthesize")?.effort, "medium");
});
