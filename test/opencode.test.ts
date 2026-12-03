import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  actingRole,
  buildOpenCodeArgs,
  buildOpenCodePrompt,
  OpenCodeProvider,
  parseAgentMap,
  parseEffortModelMap,
  parseOpenCodeOutput,
} from "../src/providers/opencode.js";

function jsonLine(value: unknown): string {
  return JSON.stringify(value);
}

async function createFakeLauncher(directory: string, scriptContent: string): Promise<string> {
  const script = join(directory, "fake-opencode.mjs");
  await writeFile(script, scriptContent, "utf8");

  const launcher = join(directory, process.platform === "win32" ? "opencode.cmd" : "opencode");
  if (process.platform === "win32") {
    await writeFile(
      launcher,
      `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
      "utf8",
    );
  } else {
    await writeFile(launcher, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, "utf8");
    await chmod(launcher, 0o755);
  }

  return launcher;
}

test("parseOpenCodeOutput extrai texto, tokens e custo dos eventos NDJSON", () => {
  const output = [
    jsonLine({
      type: "step_start",
      sessionID: "ses_test",
      part: { type: "step-start" },
    }),
    jsonLine({
      type: "text",
      part: { id: "p1", type: "text", text: "primeira parte" },
    }),
    jsonLine({
      type: "step_finish",
      part: {
        tokens: { input: 100, output: 20, reasoning: 4, cache: { read: 30 } },
        cost: 0.001,
      },
    }),
    jsonLine({
      type: "text",
      part: { id: "p2", type: "text", text: "segunda parte" },
    }),
    jsonLine({
      type: "step_finish",
      part: { tokens: { input: 50, output: 10 }, cost: 0.002 },
    }),
  ].join("\n");

  const parsed = parseOpenCodeOutput(output, "prompt");

  assert.equal(parsed.text, "primeira parte\n\nsegunda parte");
  assert.deepEqual(parsed.usage, { inputTokens: 150, outputTokens: 30 });
  assert.ok(Math.abs(parsed.cost - 0.003) < 1e-9);
  assert.equal(parsed.sessionID, "ses_test");
});

test("parseOpenCodeOutput aceita objeto JSON único e texto puro", () => {
  const single = parseOpenCodeOutput(
    JSON.stringify({
      type: "text",
      part: { id: "p1", type: "text", text: "resposta única" },
    }),
    "prompt curto",
  );
  assert.equal(single.text, "resposta única");
  assert.ok(single.usage.inputTokens > 0);
  assert.ok(single.usage.outputTokens > 0);

  const plain = parseOpenCodeOutput("texto sem JSON", "um prompt maior");
  assert.equal(plain.text, "texto sem JSON");
  assert.ok(plain.usage.outputTokens > 0);
});

test("parseOpenCodeOutput reporta erros do OpenCode e saída vazia", () => {
  assert.throws(
    () =>
      parseOpenCodeOutput(
        jsonLine({
          type: "error",
          error: { name: "UnknownError", data: { message: "agente não encontrado" } },
        }),
      ),
    /agente não encontrado/,
  );

  assert.throws(() => parseOpenCodeOutput("   "), /nenhuma saída/);
  assert.throws(() => parseOpenCodeOutput(jsonLine({ type: "step_start" })), /não retornou texto/);
});

test("actingRole escolhe o agente certo para plano, tarefa, revisão e síntese", () => {
  assert.equal(actingRole({ kind: "plan" }), "planner");
  assert.equal(actingRole({ kind: "task", role: "build" }), "build");
  assert.equal(actingRole({ kind: "review", role: "research" }), "reviewer");
  assert.equal(actingRole({ kind: "synthesize" }), "synthesizer");
  assert.equal(actingRole({ kind: "task" }), "research");
});

test("parseAgentMap valida papéis, agentes e JSON", () => {
  assert.deepEqual(parseAgentMap('{"planner":"plan","reviewer":"agenthub/reviewer"}'), {
    planner: "plan",
    reviewer: "agenthub/reviewer",
  });
  assert.deepEqual(parseAgentMap(undefined), {});

  assert.throws(() => parseAgentMap("{"), /JSON válido/);
  assert.throws(() => parseAgentMap('{"unknown":"plan"}'), /Papel desconhecido/);
  assert.throws(() => parseAgentMap('{"planner":""}'), /não pode ficar vazio/);
  assert.throws(() => parseAgentMap('{"planner":"agente com espaço"}'), /inválido/);
  assert.throws(() => parseAgentMap("{}"), /nenhum papel/);
});

test("parseEffortModelMap valida esforço e formato do modelo", () => {
  assert.deepEqual(parseEffortModelMap(undefined), {});
  assert.deepEqual(
    parseEffortModelMap('{"low":"opencode/modelo#low","high":"opencode/modelo#high"}'),
    { low: "opencode/modelo#low", high: "opencode/modelo#high" },
  );

  assert.throws(() => parseEffortModelMap("{"), /JSON válido/);
  assert.throws(() => parseEffortModelMap('{"turbo":"modelo"}'), /Esforço desconhecido/);
  assert.throws(() => parseEffortModelMap('{"low":""}'), /string não vazia/);
  assert.throws(() => parseEffortModelMap('{"low":"modelo com espaço"}'), /Modelo inválido/);
});

test("buildOpenCodeArgs monta os flags do CLI sem aceitar injeção", () => {
  const args = buildOpenCodeArgs({
    agent: "plan",
    model: "openai/gpt-4.1-mini",
    auto: true,
    standalone: true,
  });

  assert.deepEqual(args, [
    "run",
    "--format",
    "json",
    "--agent",
    "plan",
    "--model",
    "openai/gpt-4.1-mini",
    "--auto",
    "--standalone",
  ]);

  const simple = buildOpenCodeArgs({ agent: "build" });
  assert.deepEqual(simple, ["run", "--format", "json", "--agent", "build"]);

  assert.throws(() => buildOpenCodeArgs({ agent: "plan; rm -rf /" }), /inválido/);
  assert.throws(
    () => buildOpenCodeArgs({ agent: "plan", model: "modelo com espaço" }),
    /Modelo do OpenCode inválido/,
  );
});

test("buildOpenCodePrompt separa instruções, entrada e regra de ferramentas", () => {
  const prompt = buildOpenCodePrompt({ system: "SISTEMA", user: "USUÁRIO" });
  assert.match(prompt, /# Instruções do papel\n\nSISTEMA/);
  assert.match(prompt, /# Entrada da missão\n\nUSUÁRIO/);
  assert.match(prompt, /Não use ferramentas/);

  const withTools = buildOpenCodePrompt({ system: "S", user: "U" }, true);
  assert.match(withTools, /Use ferramentas apenas quando forem indispensáveis/);
});

test("OpenCodeProvider exige pelo menos um agente configurado", () => {
  assert.throws(() => new OpenCodeProvider({ env: {} }), /sem agentes/);
});

test("OpenCodeProvider executa o CLI, envia o prompt por stdin e interpreta a saída", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "agenthub-opencode-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const launcher = await createFakeLauncher(
    directory,
    `let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const index = process.argv.indexOf("--agent");
  const agent = index >= 0 ? process.argv[index + 1] : "missing";
  const text = "agent=" + agent + ";chars=" + input.length;
  console.log(JSON.stringify({ type: "text", part: { id: "p1", type: "text", text } }));
  console.log(JSON.stringify({ type: "step_finish", part: { tokens: { input: 11, output: 7 }, cost: 0 } }));
});
`,
  );

  const provider = new OpenCodeProvider({
    bin: launcher,
    agents: { planner: "plan" },
    cwd: directory,
    env: {},
    timeoutMs: 15_000,
  });

  const result = await provider.complete({
    system: "sistema de teste",
    user: "usuário de teste",
    meta: { kind: "plan" },
  });

  assert.match(result.text, /agent=plan/);
  assert.match(result.text, /chars=[1-9]\d*/);
  assert.deepEqual(result.usage, { inputTokens: 11, outputTokens: 7 });
});

test("OpenCodeProvider usa o modelo da variante de esforço quando configurado", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "agenthub-opencode-effort-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const launcher = await createFakeLauncher(
    directory,
    `const index = process.argv.indexOf("--model");
const model = index >= 0 ? process.argv[index + 1] : "missing";
console.log(JSON.stringify({ type: "text", part: { id: "p1", type: "text", text: "model=" + model } }));
`,
  );

  const provider = new OpenCodeProvider({
    bin: launcher,
    agents: { research: "agenthub-nova" },
    cwd: directory,
    env: {},
    timeoutMs: 15_000,
    effortModels: {
      low: "opencode/modelo#low",
      high: "opencode/modelo#high",
    },
  });

  const low = await provider.complete({
    system: "s",
    user: "u",
    meta: { kind: "task", role: "research", effort: "low" },
  });
  assert.match(low.text, /model=opencode\/modelo#low/);

  const high = await provider.complete({
    system: "s",
    user: "u",
    meta: { kind: "task", role: "research", effort: "high" },
  });
  assert.match(high.text, /model=opencode\/modelo#high/);
});

test("OpenCodeProvider extrai a mensagem de erro quando o CLI sai com código 1", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "agenthub-opencode-error-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const launcher = await createFakeLauncher(
    directory,
    `console.log(JSON.stringify({ type: "error", error: { name: "UnknownError", data: { message: "modelo indisponível" } } }));
process.exit(1);
`,
  );

  const provider = new OpenCodeProvider({
    bin: launcher,
    agents: { planner: "plan" },
    cwd: directory,
    env: {},
    timeoutMs: 15_000,
  });

  await assert.rejects(
    provider.complete({
      system: "sistema",
      user: "usuário",
      meta: { kind: "plan" },
    }),
    /modelo indisponível/,
  );
});

test("perfil Python habilita ferramentas e restringe escrita à workspace", async () => {
  const agent = await readFile(
    new URL("../.opencode/agents/agenthub-python.md", import.meta.url),
    "utf8",
  );
  assert.match(agent, /mode: primary/);
  assert.match(agent, /resource: "\.agenthub\/workspace\/\*"/);
  assert.match(agent, /resource: "python\*"/);
  assert.match(agent, /resource: "ffmpeg\*"/);
  assert.match(agent, /\.agenthub\/workspace\//);

  const profile = await readFile(new URL("../.env.opencode-python", import.meta.url), "utf8");
  assert.match(profile, /AGENTHUB_OPENCODE_ALLOW_TOOLS=true/);
  assert.match(profile, /"build":"agenthub-python"/);
  assert.match(profile, /AGENTHUB_CONCURRENCY=1/);
});

test("perfil terminal habilita shell amplo e mantém escrita na workspace", async () => {
  const agent = await readFile(
    new URL("../.opencode/agents/agenthub-terminal.md", import.meta.url),
    "utf8",
  );
  assert.match(agent, /mode: primary/);
  assert.match(agent, /action: shell[\s\S]*?resource: "\*"[\s\S]*?effect: allow/);
  assert.match(agent, /resource: "\.agenthub\/workspace\/\*"/);
  assert.match(agent, /\.agenthub\/workspace\//);

  const profile = await readFile(new URL("../.env.opencode-terminal", import.meta.url), "utf8");
  assert.match(profile, /AGENTHUB_OPENCODE_ALLOW_TOOLS=true/);
  assert.match(profile, /AGENTHUB_OPENCODE_AUTO=true/);
  assert.match(profile, /AGENTHUB_CONCURRENCY=1/);
  assert.match(profile, /"build":"agenthub-terminal"/);
  assert.match(profile, /"writing":"agenthub-terminal"/);

  const defaultProfile = await readFile(new URL("../.env.opencode", import.meta.url), "utf8");
  assert.match(defaultProfile, /"build":"agenthub-terminal"/);
  assert.match(defaultProfile, /AGENTHUB_OPENCODE_ALLOW_TOOLS=true/);
  assert.match(defaultProfile, /AGENTHUB_OPENCODE_AUTO=true/);

  const pkg = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as { scripts: Record<string, string> };
  assert.match(pkg.scripts["serve:terminal"] ?? "", /\.env\.opencode-terminal/);
  assert.match(pkg.scripts["mission:terminal"] ?? "", /\.env\.opencode-terminal/);
});
