import { resolve } from "node:path";
import { normalizeEffortSetting, type EffortSetting } from "./types.js";

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  provider: string;
  model: string;
  concurrency: number;
  effort: EffortSetting;
  openBrowser: boolean;
  autoRetry: AutoRetryConfig;
}

export interface AutoRetryConfig {
  enabled: boolean;
  /** Quantos reinícios automáticos uma missão pode consumir. */
  maxAttempts: number;
  /** Espera base; cada nova tentativa dobra até o teto. */
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_PORT = 4317;
export const DEFAULT_MODEL = "gpt-4.1-mini";
export const DEFAULT_CONCURRENCY = 3;
export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 6;
export const DEFAULT_EFFORT: EffortSetting = "auto";

export const DEFAULT_AUTO_RETRY: AutoRetryConfig = {
  enabled: true,
  maxAttempts: 5,
  baseDelayMs: 15_000,
  maxDelayMs: 120_000,
};

function toNumber(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Aceita 0 para porta efêmera (usada em testes) e rejeita valores fora da faixa. */
function toPort(value: string | number | undefined, fallback: number): number {
  const parsed = typeof value === "number" ? value : toNumber(value);
  if (parsed === null) return fallback;
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) return fallback;
  return parsed;
}

function toConcurrency(value: string | number | undefined, fallback: number): number {
  const parsed = typeof value === "number" ? value : toNumber(value);
  if (parsed === null) return fallback;
  return Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, Math.round(parsed)));
}

function toBool(value: string | boolean | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on", "sim"].includes(normalized)) return true;
  if (["0", "false", "no", "off", "nao", "não"].includes(normalized)) return false;
  return fallback;
}

function toDelay(value: string | number | undefined, fallback: number): number {
  const parsed = typeof value === "number" ? value : toNumber(value);
  if (parsed === null) return fallback;
  return Math.max(1_000, Math.min(30 * 60_000, Math.round(parsed)));
}

function toAttempts(value: string | number | undefined, fallback: number): number {
  const parsed = typeof value === "number" ? value : toNumber(value);
  if (parsed === null) return fallback;
  return Math.max(0, Math.min(20, Math.round(parsed)));
}

function loadAutoRetry(overrides: Partial<AutoRetryConfig> = {}): AutoRetryConfig {
  return {
    enabled: toBool(
      overrides.enabled ?? process.env.AGENTHUB_AUTO_RETRY,
      DEFAULT_AUTO_RETRY.enabled,
    ),
    maxAttempts: toAttempts(
      overrides.maxAttempts ?? process.env.AGENTHUB_AUTO_RETRY_MAX,
      DEFAULT_AUTO_RETRY.maxAttempts,
    ),
    baseDelayMs: toDelay(
      overrides.baseDelayMs ?? process.env.AGENTHUB_AUTO_RETRY_DELAY_MS,
      DEFAULT_AUTO_RETRY.baseDelayMs,
    ),
    maxDelayMs: toDelay(
      overrides.maxDelayMs ?? process.env.AGENTHUB_AUTO_RETRY_MAX_DELAY_MS,
      DEFAULT_AUTO_RETRY.maxDelayMs,
    ),
  };
}

export function loadConfig(
  overrides: Partial<Omit<AppConfig, "autoRetry">> & { autoRetry?: Partial<AutoRetryConfig> } = {},
): AppConfig {
  const port = toPort(
    overrides.port ?? process.env.AGENTHUB_PORT,
    DEFAULT_PORT,
  );
  const concurrency = toConcurrency(
    overrides.concurrency ?? process.env.AGENTHUB_CONCURRENCY,
    DEFAULT_CONCURRENCY,
  );

  const host = (overrides.host ?? process.env.AGENTHUB_HOST ?? "127.0.0.1").trim();
  const provider = (overrides.provider ?? process.env.AGENTHUB_PROVIDER ?? "mock").trim();
  const model = (overrides.model ?? process.env.AGENTHUB_MODEL ?? DEFAULT_MODEL).trim();
  const effort = normalizeEffortSetting(
    overrides.effort ?? process.env.AGENTHUB_EFFORT,
    DEFAULT_EFFORT,
  );

  return {
    host: host || "127.0.0.1",
    port,
    dataDir: resolve(overrides.dataDir ?? process.env.AGENTHUB_DATA_DIR ?? ".agenthub"),
    provider: provider || "mock",
    model: model || DEFAULT_MODEL,
    concurrency,
    effort,
    openBrowser: overrides.openBrowser ?? true,
    autoRetry: loadAutoRetry(overrides.autoRetry),
  };
}
