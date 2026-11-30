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

async function makeStore(context: { after: (fn: () => Promise<void>) => void }): Promise<RunStore> {
  const directory = await mkdtemp(join(tmpdir(), "agenthub-test-"));
  context.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return new RunStore(directory);
}

const usage = { inputTokens: 12, outputTokens: 24 };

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

test("cancelamento interrompe a missão e preserva o estado", async (t) => {
  const provider: Provider = {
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
