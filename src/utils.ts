import { randomUUID } from "node:crypto";

export function nowIso(): string {
  return new Date().toISOString();
}

export function uid(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Hash determinístico (FNV-1a) — usado pelo provider de simulação. */
export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return "…";

  const slice = text.slice(0, maxChars - 1);
  const boundary = Math.max(slice.lastIndexOf(" "), slice.lastIndexOf("\n"));
  const cut = boundary >= Math.floor(maxChars * 0.55) ? slice.slice(0, boundary) : slice;
  return `${cut.trimEnd()}…`;
}

/**
 * Corta um texto para caber no orçamento de um prompt, mas deixa explícito
 * para o modelo que o conteúdo original continua maior. Sem esse aviso, um
 * revisor pode interpretar o corte como se o artefato estivesse incompleto.
 */
export function truncateWithNotice(
  text: string,
  maxChars: number,
  label = "conteúdo",
): string {
  if (text.length <= maxChars) return text;

  const notice =
    `\n\n> [${label} truncado pelo AgentHub: o original tem ` +
    `${text.length.toLocaleString("pt-BR")} caracteres e apenas os primeiros ` +
    `${maxChars.toLocaleString("pt-BR")} foram incluídos. ` +
    "Avalie somente o trecho visível e não trate o corte como ausência de conteúdo.]";
  const budget = Math.max(1, maxChars - notice.length);
  return `${truncate(text, budget).trimEnd()}${notice}`;
}

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}m ${rest}s`;
}

export function safeFilePart(value: string): string {
  return (
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "arquivo"
  );
}

/** Remove cercas de código que envolvem um documento Markdown inteiro. */
export function cleanMarkdown(raw: string): string {
  const text = raw.trim();
  const match = text.match(/^```(?:markdown|md|text)?\s*\n([\s\S]*?)\n```$/i);
  return (match?.[1] ?? text).trim();
}

function parseFirstJsonObject<T>(text: string): T | null {
  const start = text.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const char = text[i];

    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1)) as T;
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

/**
 * Extrai JSON de uma resposta de LLM, mesmo quando vem com texto ou cercas.
 */
export function extractJson<T>(raw: string): T | null {
  const fenced = [...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map(
    (match) => match[1] ?? "",
  );

  for (const candidate of [...fenced, raw]) {
    const parsed = parseFirstJsonObject<T>(candidate);
    if (parsed !== null) return parsed;
  }

  return null;
}
