import { ROLE_LABELS, type DocumentAudience, type Role } from "./types.js";

/** Limites de documentos de apoio por missão. */
export const DOCUMENT_LIMITS = {
  maxDocuments: 12,
  maxCharsPerDocument: 60_000,
  maxTotalChars: 240_000,
  maxFilenameLength: 160,
  maxTitleLength: 120,
} as const;

export interface NormalizedDocumentInput {
  role: DocumentAudience;
  filename: string;
  title: string;
  content: string;
  bytes: number;
}

export class DocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentError";
  }
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && Object.hasOwn(ROLE_LABELS, value);
}

/** Aceita um papel específico ou "all" para compartilhar com todo o time. */
export function isDocumentAudience(value: unknown): value is DocumentAudience {
  return value === "all" || isRole(value);
}

function cleanFilename(value: unknown): string {
  const raw = typeof value === "string" && value.trim() ? value.trim() : "documento.md";
  const base = raw.split(/[\\/]/).pop() ?? "documento.md";
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (clean || "documento.md").slice(0, DOCUMENT_LIMITS.maxFilenameLength);
}

function titleFromFilename(filename: string): string {
  const title = filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (title || filename).slice(0, DOCUMENT_LIMITS.maxTitleLength);
}

/**
 * Normaliza e valida documentos vindos da API ou da CLI. Conteúdo é tratado
 * como texto: binários com NUL são rejeitados e o tamanho é limitado para não
 * estourar o contexto dos prompts.
 */
export function normalizeDocumentInputs(value: unknown): NormalizedDocumentInput[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new DocumentError("O campo documents deve ser uma lista.");
  }
  if (value.length > DOCUMENT_LIMITS.maxDocuments) {
    throw new DocumentError(
      `Envie no máximo ${DOCUMENT_LIMITS.maxDocuments} documentos por missão.`,
    );
  }

  const documents: NormalizedDocumentInput[] = [];
  let totalChars = 0;

  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new DocumentError(`O documento ${index + 1} é inválido.`);
    }

    const input = item as Record<string, unknown>;
    if (!isDocumentAudience(input.role)) {
      throw new DocumentError(
        `O documento ${index + 1} tem um destino inválido. Use all para todos os agentes ou um papel: planner, research, analysis, writing, build, design, reviewer ou synthesizer.`,
      );
    }
    if (typeof input.content !== "string" || !input.content.trim()) {
      throw new DocumentError(`O documento ${index + 1} está vazio ou sem conteúdo de texto.`);
    }
    if (input.content.includes("\u0000")) {
      throw new DocumentError(
        `O documento ${index + 1} parece ser binário. Envie apenas arquivos de texto.`,
      );
    }

    const content = input.content.replace(/^\uFEFF/, "").trim();
    if (content.length > DOCUMENT_LIMITS.maxCharsPerDocument) {
      throw new DocumentError(
        `O documento ${index + 1} tem ${content.length.toLocaleString("pt-BR")} caracteres; o limite por documento é ${DOCUMENT_LIMITS.maxCharsPerDocument.toLocaleString("pt-BR")}.`,
      );
    }

    totalChars += content.length;
    if (totalChars > DOCUMENT_LIMITS.maxTotalChars) {
      throw new DocumentError(
        `O total de documentos ultrapassa ${DOCUMENT_LIMITS.maxTotalChars.toLocaleString("pt-BR")} caracteres. Remova ou divida algum arquivo.`,
      );
    }

    const filename = cleanFilename(input.filename);
    documents.push({
      role: input.role,
      filename,
      title: titleFromFilename(filename),
      content,
      bytes: Buffer.byteLength(content, "utf8"),
    });
  }

  return documents;
}
