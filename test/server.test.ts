import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AppConfig } from "../src/config.js";
import { createAgentHubServer, type AgentHubServer } from "../src/server.js";
import type { AgentDocument } from "../src/types.js";
import { BRIEFING_LIMITS } from "../src/types.js";
import { VERSION } from "../src/version.js";

interface TestContext {
  after: (fn: () => Promise<void>) => void;
}

async function startServer(context: TestContext): Promise<AgentHubServer> {
  const dataDir = await mkdtemp(join(tmpdir(), "agenthub-server-"));
  const config: AppConfig = {
    host: "127.0.0.1",
    port: 0,
    dataDir,
    provider: "mock",
    model: "simulação",
    concurrency: 2,
    effort: "auto",
    openBrowser: false,
    autoRetry: {
      enabled: false,
      maxAttempts: 0,
      baseDelayMs: 1_000,
      maxDelayMs: 1_000,
    },
  };
  const app = await createAgentHubServer(config);

  context.after(async () => {
    try {
      await app.close();
    } catch {
      // o servidor pode já ter sido encerrado pelo próprio teste
    }
    await rm(dataDir, { recursive: true, force: true });
  });

  return app;
}

async function createDemoRun(app: AgentHubServer): Promise<{ id: string }> {
  const response = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ demo: true, concurrency: 2 }),
  });
  assert.equal(response.status, 201);
  const data = (await response.json()) as { run: { id: string } };
  return data.run;
}

function rawRequest(
  port: number,
  path: string,
  hostHeader: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, headers: { host: hostHeader } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("servidor expõe health, dashboard e cabeçalhos de segurança", async (t) => {
  const app = await startServer(t);

  const health = await fetch(`${app.url}/api/health`);
  assert.equal(health.status, 200);
  assert.match(health.headers.get("content-type") ?? "", /application\/json/);
  assert.match(
    health.headers.get("content-security-policy") ?? "",
    /default-src 'self'/,
  );
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");

  const payload = (await health.json()) as {
    ok: boolean;
    version: string;
    providers: { mock: boolean };
    defaults: { effort: string };
  };
  assert.equal(payload.ok, true);
  assert.equal(payload.version, VERSION);
  assert.equal(payload.providers.mock, true);
  assert.equal(payload.defaults.effort, "auto");

  const index = await fetch(`${app.url}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type") ?? "", /text\/html/);
  assert.match(await index.text(), /AgentHub/);

  const script = await fetch(`${app.url}/app.js`);
  assert.equal(script.status, 200);
  assert.equal(script.headers.get("cache-control"), "no-cache");
});

test("API valida briefing, rotas e caminhos estáticos", async (t) => {
  const app = await startServer(t);

  const tooShort = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ goal: "ab" }),
  });
  assert.equal(tooShort.status, 400);
  assert.match(((await tooShort.json()) as { error: string }).error, /pelo menos 3/);

  const tooLongGoal = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ goal: "g".repeat(BRIEFING_LIMITS.goal + 1) }),
  });
  assert.equal(tooLongGoal.status, 400);
  assert.match(((await tooLongGoal.json()) as { error: string }).error, /objetivo.*longo demais/);

  const tooLongContext = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      goal: "Objetivo válido",
      context: "c".repeat(BRIEFING_LIMITS.context + 1),
    }),
  });
  assert.equal(tooLongContext.status, 400);
  assert.match(((await tooLongContext.json()) as { error: string }).error, /contexto.*longo demais/);

  const invalidProvider = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ goal: "Objetivo válido", provider: "inexistente" }),
  });
  assert.equal(invalidProvider.status, 400);

  const invalidEffort = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ goal: "Objetivo válido", effort: "turbo" }),
  });
  assert.equal(invalidEffort.status, 400);
  assert.match(((await invalidEffort.json()) as { error: string }).error, /Esforço inválido/);

  const lowEffort = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ goal: "Missão rápida de teste", effort: "low" }),
  });
  assert.equal(lowEffort.status, 201);
  const lowRun = (await lowEffort.json()) as { run: { id: string; effort: string } };
  assert.equal(lowRun.run.effort, "low");
  await fetch(`${app.url}/api/runs/${lowRun.run.id}/cancel`, { method: "POST" });

  const missing = await fetch(`${app.url}/api/nao-existe`);
  assert.equal(missing.status, 404);

  const traversal = await fetch(`${app.url}/%2e%2e%2fpackage.json`);
  assert.equal(traversal.status, 404);

  const malformed = await fetch(`${app.url}/%`);
  assert.equal(malformed.status, 400);

  const port = Number(new URL(app.url).port);
  const blockedHost = await rawRequest(port, "/api/health", "evil.example");
  assert.equal(blockedHost.status, 403);
  assert.match(blockedHost.body, /Host não permitido/);

  const localHost = await rawRequest(port, "/api/health", `localhost:${port}`);
  assert.equal(localHost.status, 200);
});

test("missão de demonstração conclui e expõe artefatos para download", async (t) => {
  const previousDelay = process.env.AGENTHUB_MOCK_DELAY_MS;
  process.env.AGENTHUB_MOCK_DELAY_MS = "0";
  t.after(() => {
    if (previousDelay === undefined) delete process.env.AGENTHUB_MOCK_DELAY_MS;
    else process.env.AGENTHUB_MOCK_DELAY_MS = previousDelay;
  });

  const app = await startServer(t);
  const run = await createDemoRun(app);

  const state = await app.hub.waitFor(run.id);
  assert.equal(state.status, "completed");
  assert.equal(state.stats.doneTasks, 6);

  const finalArtifact = state.artifacts.find((artifact) => artifact.kind === "final");
  assert.ok(finalArtifact);

  const content = await fetch(
    `${app.url}/api/runs/${run.id}/artifacts/${finalArtifact.id}?download=1`,
  );
  assert.equal(content.status, 200);
  assert.match(content.headers.get("content-type") ?? "", /text\/markdown/);
  assert.match(content.headers.get("content-disposition") ?? "", /attachment/);
  assert.match(await content.text(), /#/);

  const summaries = (await (await fetch(`${app.url}/api/runs`)).json()) as {
    runs: Array<{ id: string; tasksDone: number }>;
  };
  assert.equal(summaries.runs[0]?.id, run.id);
  assert.equal(summaries.runs[0]?.tasksDone, 6);

  const retry = await fetch(`${app.url}/api/runs/${run.id}/retry`, { method: "POST" });
  assert.equal(retry.status, 409);
});

test("API aceita documentos por agente e compartilhados", async (t) => {
  const app = await startServer(t);

  const response = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      goal: "Missão com documentos de apoio",
      documents: [
        {
          role: "research",
          filename: "briefing.md",
          content: "# Contexto\n\nFoque em dados primários.",
        },
        { role: "all", filename: "guia.md", content: "Padrão válido para todo o time." },
        { role: "writing", filename: "../tom.txt", content: "Tom direto." },
      ],
    }),
  });
  assert.equal(response.status, 201);

  const { run } = (await response.json()) as {
    run: {
      id: string;
      documents: AgentDocument[];
    };
  };
  assert.equal(run.documents.length, 3);
  assert.equal(run.documents[0]?.filename, "briefing.md");
  assert.equal(run.documents[1]?.role, "all");
  assert.equal(run.documents[1]?.filename, "guia.md");
  assert.equal(run.documents[2]?.filename, "tom.txt");
  assert.equal("content" in (run.documents[0] ?? {}), false);

  const document = run.documents[0];
  assert.ok(document);
  const stored = await app.hub.store.readInput(run.id, document);
  assert.match(stored ?? "", /dados primários/);

  const invalidRole = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      goal: "Documento com papel inválido",
      documents: [{ role: "hacker", content: "x" }],
    }),
  });
  assert.equal(invalidRole.status, 400);

  const empty = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      goal: "Documento vazio",
      documents: [{ role: "research", content: "   " }],
    }),
  });
  assert.equal(empty.status, 400);

  const tooMany = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      goal: "Documentos demais",
      documents: Array.from({ length: 13 }, () => ({ role: "research", content: "x" })),
    }),
  });
  assert.equal(tooMany.status, 400);

  await fetch(`${app.url}/api/runs/${run.id}/cancel`, { method: "POST" });
});

test("close encerra conexões SSE abertas sem travar o processo", async (t) => {
  const app = await startServer(t);
  const run = await createDemoRun(app);

  const cancel = await fetch(`${app.url}/api/runs/${run.id}/cancel`, { method: "POST" });
  assert.equal(cancel.status, 200);

  const controller = new AbortController();
  const events = await fetch(`${app.url}/api/runs/${run.id}/events`, {
    signal: controller.signal,
  });
  assert.equal(events.status, 200);
  assert.match(events.headers.get("content-type") ?? "", /text\/event-stream/);

  const reader = events.body?.getReader();
  assert.ok(reader);
  await reader.read();

  const started = Date.now();
  await app.close();
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 3_000, `close levou ${elapsed}ms com SSE aberto`);
  controller.abort();
  await reader.cancel().catch(() => undefined);
});
