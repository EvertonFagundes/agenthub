import { spawn, type ChildProcess } from "node:child_process";
import {
  EFFORT_LEVELS,
  ROLE_LABELS,
  WORKER_ROLES,
  type EffortLevel,
  type Role,
} from "../types.js";
import { estimateTokens, truncate } from "../utils.js";
import type {
  CompletionMeta,
  CompletionRequest,
  CompletionResult,
  CompletionUsage,
  Provider,
} from "./types.js";

const ALL_ROLES: Role[] = [
  "planner",
  "research",
  "analysis",
  "writing",
  "build",
  "design",
  "reviewer",
  "synthesizer",
];

const DEFAULT_TIMEOUT_MS = 600_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const AGENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@#-]*$/;

export type AgentMap = Partial<Record<Role, string>>;

/** Mapa esforço -> modelo do OpenCode, no formato provider/modelo#variante. */
export type EffortModelMap = Partial<Record<EffortLevel, string>>;

export interface OpenCodeProviderOptions {
  /** Mapa papel -> id do agente do OpenCode. */
  agents?: AgentMap;
  /** Agente usado quando o papel não tem mapeamento específico. */
  defaultAgent?: string;
  /** Executável do OpenCode (padrão: opencode). */
  bin?: string;
  /** Modelo opcional no formato provider/modelo. */
  model?: string;
  /** Modelos por esforço; use variantes reais do modelo, se existirem. */
  effortModels?: EffortModelMap;
  /** Diretório de trabalho passado ao processo. */
  cwd?: string;
  /** Timeout por chamada, em milissegundos. */
  timeoutMs?: number;
  /** Permite que o agente use ferramentas (padrão: false). */
  allowTools?: boolean;
  /** Passa --auto para o OpenCode (padrão: false). */
  auto?: boolean;
  /** Usa um servidor privado do OpenCode (--standalone). */
  standalone?: boolean;
  /** Ambiente do processo; útil em testes. */
  env?: NodeJS.ProcessEnv;
}

interface OpenCodeTokenUsage {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

interface OpenCodeEvent {
  type?: string;
  sessionID?: string;
  error?: unknown;
  part?: {
    id?: string;
    type?: string;
    text?: string;
    tokens?: OpenCodeTokenUsage;
    cost?: number;
    state?: {
      status?: string;
      error?: unknown;
    };
  };
}

export interface ParsedOpenCodeOutput {
  text: string;
  usage: CompletionUsage;
  cost: number;
  sessionID?: string;
}

function envFlag(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test((value ?? "").trim());
}

function envNumber(value: string | undefined, fallback: number): number {
  if (!value?.trim()) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function validateAgentId(value: string, source: string): string {
  const agent = value.trim();
  if (!agent) throw new Error(`${source} não pode ficar vazio.`);
  if (!AGENT_ID_PATTERN.test(agent)) {
    throw new Error(
      `${source} inválido: "${agent}". Use letras, números, ponto, hífen, sublinhado ou barra.`,
    );
  }
  return agent;
}

/**
 * Converte a variável AGENTHUB_OPENCODE_AGENTS em um mapa papel -> agente.
 * Aceita apenas papéis conhecidos para evitar erros silenciosos de configuração.
 */
export function parseAgentMap(raw: string | undefined): AgentMap {
  if (!raw?.trim()) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      'AGENTHUB_OPENCODE_AGENTS deve ser um JSON válido. Exemplo: {"planner":"plan","reviewer":"plan"}',
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AGENTHUB_OPENCODE_AGENTS deve ser um objeto JSON de papel para agente.");
  }

  const map: AgentMap = {};
  for (const [role, value] of Object.entries(parsed)) {
    if (!ALL_ROLES.includes(role as Role)) {
      throw new Error(
        `Papel desconhecido em AGENTHUB_OPENCODE_AGENTS: "${role}". Use: ${ALL_ROLES.join(", ")}.`,
      );
    }
    if (typeof value !== "string") {
      throw new Error(`O agente do papel "${role}" deve ser uma string.`);
    }
    map[role as Role] = validateAgentId(value, `Agente do papel "${role}"`);
  }

  if (Object.keys(map).length === 0) {
    throw new Error("AGENTHUB_OPENCODE_AGENTS não definiu nenhum papel.");
  }

  return map;
}

/**
 * Converte AGENTHUB_OPENCODE_EFFORT_MODELS em um mapa esforço -> modelo.
 * O valor precisa usar o formato aceito por `opencode run --model`, incluindo
 * uma variante existente quando o objetivo for controlar o esforço real.
 */
export function parseEffortModelMap(raw: string | undefined): EffortModelMap {
  if (!raw?.trim()) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      'AGENTHUB_OPENCODE_EFFORT_MODELS deve ser um JSON válido. Exemplo: {"low":"opencode/modelo#low","high":"opencode/modelo#high"}',
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AGENTHUB_OPENCODE_EFFORT_MODELS deve ser um objeto JSON de esforço para modelo.");
  }

  const map: EffortModelMap = {};
  for (const [level, value] of Object.entries(parsed)) {
    if (!(EFFORT_LEVELS as readonly string[]).includes(level)) {
      throw new Error(
        `Esforço desconhecido em AGENTHUB_OPENCODE_EFFORT_MODELS: "${level}". Use: ${EFFORT_LEVELS.join(", ")}.`,
      );
    }
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`O modelo do esforço "${level}" deve ser uma string não vazia.`);
    }
    const model = value.trim();
    if (!MODEL_ID_PATTERN.test(model)) {
      throw new Error(
        `Modelo inválido para o esforço "${level}": "${model}". Use o formato provider/modelo#variante, sem espaços.`,
      );
    }
    map[level as EffortLevel] = model;
  }

  return map;
}

/**
 * Descobre qual agente deve responder a uma chamada. O papel de revisão e de
 * síntese não vem em meta.role, então é derivado do tipo da chamada.
 */
export function actingRole(meta: CompletionMeta): Role {
  if (meta.kind === "plan") return "planner";
  if (meta.kind === "review") return "reviewer";
  if (meta.kind === "synthesize") return "synthesizer";
  if (meta.role && (WORKER_ROLES as readonly Role[]).includes(meta.role)) return meta.role;
  return "research";
}

export function buildOpenCodePrompt(
  request: Pick<CompletionRequest, "system" | "user">,
  allowTools = false,
): string {
  const toolRule = allowTools
    ? "Use ferramentas apenas quando forem indispensáveis. Não narre o processo; entregue o resultado final."
    : "Não use ferramentas, não edite arquivos, não execute comandos e não faça perguntas. Responda apenas com a entrega solicitada.";

  return `# Instruções do papel

${request.system.trim()}

# Entrada da missão

${request.user.trim()}

# Modo de execução

Você participa de uma etapa automatizada da AgentHub. As instruções do papel e o formato de saída pedido têm prioridade sobre o comportamento padrão do agente. ${toolRule}`;
}

export interface OpenCodeArgsOptions {
  agent: string;
  model?: string;
  auto?: boolean;
  standalone?: boolean;
}

export function buildOpenCodeArgs(options: OpenCodeArgsOptions): string[] {
  const args = ["run", "--format", "json", "--agent", validateAgentId(options.agent, "Agente")];

  if (options.model?.trim()) {
    const model = options.model.trim();
    if (!MODEL_ID_PATTERN.test(model)) {
      throw new Error(
        `Modelo do OpenCode inválido: "${model}". Use o formato provider/modelo, sem espaços.`,
      );
    }
    args.push("--model", model);
  }

  if (options.auto) args.push("--auto");
  if (options.standalone) args.push("--standalone");
  return args;
}

function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";

  const record = value as Record<string, unknown>;
  if (typeof record.message === "string") return record.message;
  if (typeof record.name === "string" && record.data === undefined) return record.name;

  if (record.data && typeof record.data === "object") {
    const data = record.data as Record<string, unknown>;
    if (typeof data.message === "string") return data.message;
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function addUsage(total: CompletionUsage, tokens: OpenCodeTokenUsage | undefined): void {
  if (!tokens) return;
  if (typeof tokens.input === "number" && Number.isFinite(tokens.input)) {
    total.inputTokens += Math.max(0, tokens.input);
  }
  if (typeof tokens.output === "number" && Number.isFinite(tokens.output)) {
    total.outputTokens += Math.max(0, tokens.output);
  }
}

/**
 * Lê a saída NDJSON de `opencode run --format json`. Também aceita um objeto
 * JSON único ou texto puro, para não quebrar com versões diferentes do CLI.
 */
export function parseOpenCodeOutput(stdout: string, prompt = ""): ParsedOpenCodeOutput {
  const raw = stdout.trim();
  if (!raw) throw new Error("O OpenCode não retornou nenhuma saída.");

  let events: OpenCodeEvent[] = [];
  let parsedAsJson = true;

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as OpenCodeEvent | OpenCodeEvent[];
      if (Array.isArray(parsed)) events.push(...parsed);
      else events.push(parsed);
    } catch {
      parsedAsJson = false;
      break;
    }
  }

  if (!parsedAsJson || events.length === 0) {
    try {
      const parsed = JSON.parse(raw) as OpenCodeEvent | OpenCodeEvent[];
      events = Array.isArray(parsed) ? parsed : [parsed];
      parsedAsJson = true;
    } catch {
      // Saída em texto puro: usa o conteúdo integral como entrega.
      const text = raw.trim();
      if (!text) throw new Error("O OpenCode não retornou nenhuma saída.");
      return {
        text,
        usage: {
          inputTokens: estimateTokens(prompt),
          outputTokens: estimateTokens(text),
        },
        cost: 0,
      };
    }
  }

  const parts: Array<{ id?: string; text: string }> = [];
  const usage: CompletionUsage = { inputTokens: 0, outputTokens: 0 };
  let cost = 0;
  let sessionID: string | undefined;
  let failure = "";

  for (const event of events) {
    if (event.sessionID && !sessionID) sessionID = event.sessionID;

    if (event.type === "text" && event.part?.type === "text") {
      const text = typeof event.part.text === "string" ? event.part.text.trim() : "";
      const partId = event.part.id;
      if (text) {
        const existing = partId ? parts.find((part) => part.id === partId) : null;
        if (existing) existing.text = text;
        else parts.push({ id: partId, text });
      }
    }

    if (event.type === "step_finish") {
      addUsage(usage, event.part?.tokens);
      if (typeof event.part?.cost === "number" && Number.isFinite(event.part.cost)) {
        cost += Math.max(0, event.part.cost);
      }
    }

    if (event.type === "error") {
      failure = errorText(event.error) || errorText(event.part?.state?.error);
    }

    if (event.part?.state?.status === "error") {
      failure = failure || errorText(event.part.state.error);
    }
  }

  const text = parts.map((part) => part.text).join("\n\n").trim();
  if (!text) {
    if (failure) throw new Error(`O OpenCode retornou um erro: ${truncate(failure, 700)}`);
    throw new Error(
      "O OpenCode não retornou texto. Verifique se o agente existe, se é um agente principal e se o modelo está configurado.",
    );
  }

  if (usage.inputTokens === 0) usage.inputTokens = estimateTokens(prompt);
  if (usage.outputTokens === 0) usage.outputTokens = estimateTokens(text);

  return { text, usage, cost, sessionID };
}

interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function abortError(): Error {
  const error = new Error("Execução cancelada");
  error.name = "AbortError";
  return error;
}

function terminate(child: ChildProcess): void {
  if (!child.pid) return;

  if (process.platform === "win32") {
    // O processo pode ter sido iniciado via shell; encerra a árvore inteira.
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => {
      // Se o taskkill falhar, tenta o encerramento direto.
      child.kill();
    });
    return;
  }

  child.kill("SIGTERM");
  const force = setTimeout(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  }, 2_000);
  force.unref();
}

function windowsArg(value: string): string {
  return /[\s"&|<>^()%!]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function spawnSpec(bin: string, args: string[]): {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
} {
  if (process.platform !== "win32") return { command: bin, args };

  // cmd.exe /s /c exige uma camada extra de aspas quando o comando tem espaços.
  const line = [bin, ...args].map(windowsArg).join(" ");
  return {
    command: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

function runOpenCode(
  bin: string,
  args: string[],
  prompt: string,
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    signal?: AbortSignal;
  },
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(abortError());
      return;
    }

    let child: ChildProcess;
    try {
      const spec = spawnSpec(bin, args);
      child = spawn(spec.command, spec.args, {
        cwd: options.cwd,
        env: options.env,
        windowsHide: true,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      reject(
        new Error(
          `Não foi possível iniciar o OpenCode (${bin}): ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    let interrupted: "abort" | "timeout" | "limit" | null = null;

    const cleanup = (): void => {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };

    const onAbort = (): void => {
      interrupted = "abort";
      terminate(child);
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    const timeout = setTimeout(() => {
      interrupted = "timeout";
      terminate(child);
    }, options.timeoutMs);

    child.on("error", (error) => {
      finish(() => {
        reject(
          new Error(
            `Não foi possível executar o OpenCode. Verifique se ele está instalado e no PATH. Detalhe: ${error.message}`,
          ),
        );
      });
    });

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > MAX_OUTPUT_BYTES && !interrupted) {
        interrupted = "limit";
        terminate(child);
      }
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-32_000);
    });

    child.on("close", (code) => {
      finish(() => {
        if (interrupted === "abort") {
          reject(abortError());
          return;
        }
        if (interrupted === "timeout") {
          reject(
            new Error(
              `O OpenCode não respondeu em ${Math.round(options.timeoutMs / 1000)}s. Aumente AGENTHUB_OPENCODE_TIMEOUT_MS se a tarefa for longa.`,
            ),
          );
          return;
        }
        if (interrupted === "limit") {
          reject(new Error("A saída do OpenCode excedeu o limite de 8 MB."));
          return;
        }
        resolve({ code, stdout, stderr });
      });
    });

    if (!child.stdin) {
      finish(() => reject(new Error("Não foi possível enviar o prompt ao OpenCode.")));
      terminate(child);
      return;
    }

    child.stdin.on("error", () => {
      // Se o processo morrer antes de ler o prompt, o erro real vem no close.
    });
    child.stdin.end(prompt, "utf8");
  });
}

export class OpenCodeProvider implements Provider {
  readonly kind = "opencode";
  readonly model: string;
  private readonly agents: AgentMap;
  private readonly defaultAgent?: string;
  private readonly bin: string;
  private readonly cliModel?: string;
  private readonly effortModels: EffortModelMap;
  private readonly cwd: string;
  private readonly timeoutMs: number;
  private readonly allowTools: boolean;
  private readonly auto: boolean;
  private readonly standalone: boolean;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: OpenCodeProviderOptions = {}) {
    const env = options.env ?? process.env;
    const agents = options.agents ?? parseAgentMap(env.AGENTHUB_OPENCODE_AGENTS);
    const defaultAgent = options.defaultAgent ?? env.AGENTHUB_OPENCODE_AGENT?.trim();

    if (Object.keys(agents).length === 0 && !defaultAgent) {
      throw new Error(
        'Provider opencode sem agentes. Defina AGENTHUB_OPENCODE_AGENT (um agente para todos os papéis) ou AGENTHUB_OPENCODE_AGENTS (mapa JSON).',
      );
    }

    this.agents = agents;
    this.defaultAgent = defaultAgent
      ? validateAgentId(defaultAgent, "AGENTHUB_OPENCODE_AGENT")
      : undefined;
    this.bin = options.bin?.trim() || env.AGENTHUB_OPENCODE_BIN?.trim() || "opencode";
    this.cliModel = (options.model ?? env.AGENTHUB_OPENCODE_MODEL)?.trim() || undefined;
    this.effortModels =
      options.effortModels ?? parseEffortModelMap(env.AGENTHUB_OPENCODE_EFFORT_MODELS);
    this.model = this.cliModel ?? "agentes do OpenCode";
    this.cwd = options.cwd ?? (env.AGENTHUB_OPENCODE_CWD?.trim() || process.cwd());
    this.timeoutMs =
      options.timeoutMs ?? envNumber(env.AGENTHUB_OPENCODE_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
    this.allowTools = options.allowTools ?? envFlag(env.AGENTHUB_OPENCODE_ALLOW_TOOLS);
    this.auto = options.auto ?? envFlag(env.AGENTHUB_OPENCODE_AUTO);
    this.standalone = options.standalone ?? envFlag(env.AGENTHUB_OPENCODE_STANDALONE);
    this.env = { ...process.env, ...env };
  }

  private agentFor(role: Role): string {
    const agent = this.agents[role] ?? this.defaultAgent;
    if (!agent) {
      throw new Error(
        `Nenhum agente do OpenCode mapeado para o papel "${ROLE_LABELS[role]}". Defina AGENTHUB_OPENCODE_AGENTS com a chave "${role}" ou use AGENTHUB_OPENCODE_AGENT.`,
      );
    }
    return agent;
  }

  /** Modelo específico do esforço, quando configurado; senão, o modelo padrão. */
  private modelFor(effort: EffortLevel | undefined): string | undefined {
    if (effort && this.effortModels[effort]) return this.effortModels[effort];
    return this.cliModel;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const role = actingRole(request.meta);
    const agent = this.agentFor(role);
    const prompt = buildOpenCodePrompt(request, this.allowTools);
    const args = buildOpenCodeArgs({
      agent,
      model: this.modelFor(request.meta.effort),
      auto: this.auto,
      standalone: this.standalone,
    });

    const result = await runOpenCode(this.bin, args, prompt, {
      cwd: this.cwd,
      env: this.env,
      timeoutMs: this.timeoutMs,
      signal: request.signal,
    });

    if (result.code !== 0) {
      let detail = result.stderr.trim();
      if (!detail) {
        try {
          parseOpenCodeOutput(result.stdout, prompt);
          detail = "o processo terminou depois de produzir uma resposta parcial.";
        } catch (error) {
          detail = error instanceof Error ? error.message : String(error);
        }
      }
      throw new Error(
        `OpenCode saiu com código ${result.code ?? "desconhecido"}${detail ? `: ${truncate(detail, 700)}` : "."}`,
      );
    }

    return parseOpenCodeOutput(result.stdout, prompt);
  }
}
