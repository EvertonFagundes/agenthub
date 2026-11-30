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
