#!/usr/bin/env node
import { spawn } from "node:child_process";
import { loadConfig, type AppConfig } from "./config.js";
import { DEMO_BRIEFING } from "./demo.js";
import { Hub } from "./engine.js";
import { isSupportedProvider } from "./providers/index.js";
import { createAgentHubServer, type AgentHubServer } from "./server.js";
import { RunStore } from "./store.js";
import type { Briefing, EffortSetting, RunEvent, RunState } from "./types.js";
import { EFFORT_LABELS, isEffortSetting } from "./types.js";
import { VERSION } from "./version.js";

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Map<string, string | boolean>;
}

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

const paint = {
  dim: (text: string) => (useColor ? `\x1b[2m${text}\x1b[0m` : text),
  bold: (text: string) => (useColor ? `\x1b[1m${text}\x1b[0m` : text),
  cyan: (text: string) => (useColor ? `\x1b[36m${text}\x1b[0m` : text),
  green: (text: string) => (useColor ? `\x1b[32m${text}\x1b[0m` : text),
  yellow: (text: string) => (useColor ? `\x1b[33m${text}\x1b[0m` : text),
  red: (text: string) => (useColor ? `\x1b[31m${text}\x1b[0m` : text),
  magenta: (text: string) => (useColor ? `\x1b[35m${text}\x1b[0m` : text),
};

function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const command = args[0] ?? "help";
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let index = 1; index < args.length; index += 1) {
    const token = args[index];
    if (!token) continue;

    if (token === "--") {
      positionals.push(...args.slice(index + 1));
      break;
    }

    if (token.startsWith("--")) {
      const withoutDashes = token.slice(2);
      const separator = withoutDashes.indexOf("=");
      if (separator !== -1) {
        flags.set(withoutDashes.slice(0, separator), withoutDashes.slice(separator + 1));
        continue;
      }

      const next = args[index + 1];
      if (next && !next.startsWith("--")) {
        flags.set(withoutDashes, next);
        index += 1;
      } else {
        flags.set(withoutDashes, true);
      }
      continue;
    }

    positionals.push(token);
  }

  return { command, positionals, flags };
}

function flagString(flags: Map<string, string | boolean>, key: string): string | undefined {
  const value = flags.get(key);
  return typeof value === "string" ? value : undefined;
}

function flagNumber(flags: Map<string, string | boolean>, key: string): number | undefined {
  const value = flagString(flags, key);
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function flagBool(flags: Map<string, string | boolean>, key: string): boolean {
  return flags.get(key) === true || flags.get(key) === "true";
}

function flagEffort(flags: Map<string, string | boolean>): EffortSetting | undefined {
  const value = flagString(flags, "effort");
  if (!value) return undefined;
  if (!isEffortSetting(value)) {
    throw new Error('Esforço inválido em --effort. Use "auto", "low", "medium" ou "high".');
  }
  return value;
}

function applyOpenCodeFlags(flags: Map<string, string | boolean>): void {
  const agent = flagString(flags, "opencode-agent");
  if (agent) process.env.AGENTHUB_OPENCODE_AGENT = agent;

  const map = flagString(flags, "opencode-map");
  if (map) process.env.AGENTHUB_OPENCODE_AGENTS = map;

  const model = flagString(flags, "opencode-model");
  if (model) process.env.AGENTHUB_OPENCODE_MODEL = model;

  const bin = flagString(flags, "opencode-bin");
  if (bin) process.env.AGENTHUB_OPENCODE_BIN = bin;

  if (flagBool(flags, "opencode-tools")) process.env.AGENTHUB_OPENCODE_ALLOW_TOOLS = "true";
}

function configFromFlags(flags: Map<string, string | boolean>): AppConfig {
  const overrides: Partial<Omit<AppConfig, "autoRetry">> & {
    autoRetry?: Partial<AppConfig["autoRetry"]>;
  } = {
    openBrowser: !flagBool(flags, "no-open"),
  };
  const autoRetry: Partial<AppConfig["autoRetry"]> = {};
  if (flags.has("no-auto-retry")) autoRetry.enabled = false;
  else if (flags.has("auto-retry")) autoRetry.enabled = true;
  const retryMax = flagNumber(flags, "auto-retry-max");
  if (retryMax !== undefined) autoRetry.maxAttempts = retryMax;
  const retryDelay = flagNumber(flags, "auto-retry-delay");
  if (retryDelay !== undefined) autoRetry.baseDelayMs = retryDelay;
  if (Object.keys(autoRetry).length > 0) overrides.autoRetry = autoRetry;

  const port = flagNumber(flags, "port");
  if (port !== undefined) overrides.port = port;
  const provider = flagString(flags, "provider");
  if (provider) overrides.provider = provider;
  const model = flagString(flags, "model");
  if (model) overrides.model = model;
  const concurrency = flagNumber(flags, "concurrency");
  if (concurrency !== undefined) overrides.concurrency = concurrency;
  const effort = flagEffort(flags);
  if (effort) overrides.effort = effort;
  const dataDir = flagString(flags, "data-dir");
  if (dataDir) overrides.dataDir = dataDir;

  return loadConfig(overrides);
}

function openBrowser(url: string): void {
  try {
    const platform = process.platform;
    const command = platform === "win32" ? "cmd" : platform === "darwin" ? "open" : "xdg-open";
    const args = platform === "win32" ? ["/c", "start", "", url] : [url];
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {
    // abrir o navegador é opcional
  }
}

function banner(): void {
  console.log("");
  console.log(paint.magenta(paint.bold("  AGENTHUB")));
  console.log(paint.dim("  central de trabalho multiagente"));
  console.log("");
}

function printEvent(event: RunEvent): void {
  const time = new Date(event.at).toLocaleTimeString("pt-BR", { hour12: false });
  const icon =
    event.level === "success"
      ? paint.green("✓")
      : event.level === "warn"
        ? paint.yellow("!")
        : event.level === "error"
          ? paint.red("✕")
          : paint.cyan("›");
  console.log(`${paint.dim(time)} ${icon} ${event.message}`);
}

function printRunSummary(state: RunState, baseUrl: string): void {
  const done = state.stats.doneTasks;
  const total = state.stats.totalTasks;
  const status =
    state.status === "completed"
      ? paint.green("concluída")
      : state.status === "failed"
        ? paint.red("falhou")
        : paint.yellow(state.status);

  console.log("");
  console.log(paint.bold(`Missão ${status} — ${done}/${total} tarefas aprovadas`));
  if (state.error) console.log(paint.red(`  ${state.error}`));
  console.log(`  ${paint.dim("Dashboard:")} ${baseUrl}/r/${state.id}`);
  if (state.finalArtifactId) {
    console.log(`  ${paint.dim("Entregável:")} ${baseUrl}/api/runs/${state.id}/artifacts/art_final?download=1`);
  }
  console.log("");
}

async function monitorRun(hub: Hub, run: RunState, baseUrl: string): Promise<RunState> {
  let seen = 0;

  const printNew = (state: RunState): void => {
    if (seen > state.events.length) seen = 0;
    for (const event of state.events.slice(seen)) printEvent(event);
    seen = state.events.length;
  };

  printNew(run);
  const unsubscribe = hub.subscribe(run.id, printNew);
  const final = await hub.waitFor(run.id);
  printNew(final);
  unsubscribe();
  printRunSummary(final, baseUrl);
  return final;
}

async function setupServer(config: AppConfig): Promise<AgentHubServer> {
  try {
    return await createAgentHubServer(config);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("EADDRINUSE")) {
      throw new Error(
        `A porta ${config.port} já está em uso. Feche o outro processo ou use --port <outra-porta>.`,
      );
    }
    throw error;
  }
}

function keepAlive(app: AgentHubServer, code: number): void {
  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    console.log(paint.dim("\nEncerrando AgentHub…"));
    try {
      await app.close();
    } catch {
      // encerramento best-effort
    }
    process.exit(code);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

async function runMission(
  config: AppConfig,
  briefing: Briefing,
  options: { exitAfter?: boolean; demo?: boolean },
): Promise<void> {
  if (!isSupportedProvider(config.provider)) {
    throw new Error(`Provider inválido: "${config.provider}". Use "mock", "openai" ou "opencode".`);
  }

  banner();
  console.log(paint.dim("  Iniciando dashboard e o time de agentes…"));
  const app = await setupServer(config);
  const baseUrl = app.url;

  let run: RunState;
  try {
    run = await app.hub.startRun(briefing, {
      provider: config.provider,
      model: config.model,
      concurrency: config.concurrency,
      effort: config.effort,
    });
  } catch (error) {
    await app.close();
    throw error;
  }

  if (config.openBrowser) openBrowser(`${baseUrl}/r/${run.id}`);

  console.log("");
  console.log(`${paint.bold("Objetivo:")} ${briefing.goal}`);
  console.log(
    `${paint.dim("Provider:")} ${config.provider} ${paint.dim("· modelo:")} ${run.model} ${paint.dim("· concorrência:")} ${run.concurrency} ${paint.dim("· esforço:")} ${EFFORT_LABELS[run.effort ?? config.effort]}`,
  );
  console.log(`${paint.dim("Acompanhe ao vivo:")} ${baseUrl}/r/${run.id}`);
  console.log("");

  const final = await monitorRun(app.hub, run, baseUrl);

  if (options.exitAfter) {
    await app.close();
    process.exitCode = final.status === "completed" ? 0 : 1;
    return;
  }

  keepAlive(app, final.status === "completed" ? 0 : 1);
  console.log(paint.dim("Dashboard aberto. Pressione Ctrl+C para encerrar."));
}

async function serveOnly(config: AppConfig): Promise<void> {
  banner();
  const app = await setupServer(config);
  console.log(`  Dashboard: ${paint.cyan(app.url)}`);
  console.log(`  Dados:     ${paint.dim(config.dataDir)}`);
  console.log(`  Provider:  ${config.provider} ${paint.dim(`(${config.model})`)}`);
  console.log(`  Esforço:   ${EFFORT_LABELS[config.effort]}`);
  console.log(paint.dim("\n  Ctrl+C para encerrar.\n"));
  if (config.openBrowser) openBrowser(app.url);
  keepAlive(app, 0);
}

async function listRuns(config: AppConfig): Promise<void> {
  const store = new RunStore(config.dataDir);
  const runs = await store.list();

  if (runs.length === 0) {
    console.log("Nenhuma missão encontrada. Rode `npm run demo` ou `npm run mission -- \"seu objetivo\"`.");
    return;
  }

  console.log("");
  for (const run of runs) {
    const date = new Date(run.startedAt).toLocaleString("pt-BR");
    const status = run.status.padEnd(12);
    console.log(`${paint.cyan(run.id)}  ${status}  ${run.tasksDone}/${run.tasksTotal}  ${date}`);
    console.log(`  ${run.goal}`);
  }
  console.log("");
}

function help(): void {
  banner();
  console.log(`${paint.bold("Uso:")} agenthub <comando> [opções]`);
  console.log("");
  console.log(`${paint.bold("Comandos:")}`);
  console.log("  demo                         Executa uma missão de demonstração (modo simulação)");
  console.log('  run "objetivo"               Inicia uma nova missão com o objetivo informado');
  console.log("  serve                        Sobe apenas o dashboard");
  console.log("  list                         Lista as missões salvas");
  console.log("  version                      Mostra a versão instalada");
  console.log("");
  console.log(`${paint.bold("Opções:")}`);
  console.log("  --provider <nome>            mock, openai ou opencode (padrão: mock)");
  console.log("  --model <nome>               Modelo OpenAI/compatível (padrão: gpt-4.1-mini)");
  console.log("  --opencode-agent <id>        Um agente do OpenCode para todos os papéis");
  console.log("  --opencode-map <json>        Mapa papel → agente: '{\"planner\":\"plan\"}'");
  console.log("  --opencode-model <modelo>    Modelo do OpenCode (opcional; provider/modelo)");
  console.log("  --opencode-bin <caminho>     Executável do OpenCode (padrão: opencode)");
  console.log("  --opencode-tools             Permite ferramentas nos agentes do OpenCode");
  console.log("  --concurrency <1-6>          Tarefas simultâneas (padrão: 3)");
  console.log('  --effort <nível>             auto, low, medium ou high (padrão: auto)');
  console.log("  --no-auto-retry              Não reiniciar missões falhas automaticamente");
  console.log("  --auto-retry-max <n>         Reinícios automáticos por missão (padrão: 5)");
  console.log("  --auto-retry-delay <ms>      Espera inicial entre tentativas (padrão: 15000)");
  console.log("  --context <texto>            Contexto adicional para o briefing");
  console.log("  --port <porta>               Porta do dashboard (padrão: 4317)");
  console.log("  --data-dir <caminho>         Onde salvar missões (padrão: .agenthub)");
  console.log("  --no-open                    Não abrir o navegador");
  console.log("  --exit                       Encerrar ao fim da missão (comando run/demo)");
  console.log("");
  console.log(`${paint.bold("Exemplos:")}`);
  console.log("  npm run demo");
  console.log('  npm run mission -- "Criar o plano de lançamento de um SaaS de agenda"');
  console.log('  npm run mission -- "Plano de conteúdo para 30 dias" --provider openai');
  console.log('  npm run mission -- "Checklist rápido de lançamento" --effort low');
  console.log('  npm run mission -- "Plano de conteúdo para 30 dias" --provider opencode --opencode-agent plan');
  console.log("");
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv);
  applyOpenCodeFlags(parsed.flags);
  const config = configFromFlags(parsed.flags);

  switch (parsed.command) {
    case "demo": {
      const demoConfig: AppConfig = {
        ...config,
        provider: flagString(parsed.flags, "provider") ?? "mock",
      };
      await runMission(demoConfig, DEMO_BRIEFING, {
        exitAfter: flagBool(parsed.flags, "exit"),
        demo: true,
      });
      return;
    }

    case "run": {
      const goal = parsed.positionals.join(" ").trim();
      if (!goal) {
        console.error('Informe o objetivo: agenthub run "seu objetivo"');
        process.exitCode = 1;
        return;
      }

      const context = flagString(parsed.flags, "context");
      await runMission(
        config,
        {
          goal,
          context: context || undefined,
        },
        { exitAfter: flagBool(parsed.flags, "exit") },
      );
      return;
    }

    case "serve":
      await serveOnly(config);
      return;

    case "list":
      await listRuns(config);
      return;

    case "version":
    case "--version":
      console.log(`agenthub ${VERSION}`);
      return;

    case "help":
    case "--help":
    case "-h":
      help();
      return;

    default:
      console.error(`Comando desconhecido: ${parsed.command}`);
      help();
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(paint.red(`Erro: ${error instanceof Error ? error.message : String(error)}`));
  process.exitCode = 1;
});
