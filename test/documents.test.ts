import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DOCUMENT_LIMITS,
  DocumentError,
  normalizeDocumentInputs,
} from "../src/documents.js";

test("normalizeDocumentInputs retorna lista vazia sem documentos", () => {
  assert.deepEqual(normalizeDocumentInputs(undefined), []);
  assert.deepEqual(normalizeDocumentInputs(null), []);
  assert.deepEqual(normalizeDocumentInputs([]), []);
});

test("normalizeDocumentInputs deriva nome, título e tamanho", () => {
  const [document] = normalizeDocumentInputs([
    {
      role: "research",
      filename: "../briefing_mercado.md",
      content: "\uFEFF# Contexto\n\nFoque em dados primários.",
    },
  ]);

  assert.ok(document);
  assert.equal(document.role, "research");
  assert.equal(document.filename, "briefing_mercado.md");
  assert.equal(document.title, "briefing mercado");
  assert.match(document.content, /^# Contexto/);
  assert.equal(document.bytes, Buffer.byteLength(document.content, "utf8"));
});

test("normalizeDocumentInputs aceita documentos compartilhados com todos", () => {
  const [document, specific] = normalizeDocumentInputs([
    { role: "all", filename: "guia-do-time.md", content: "# Guia\n\nVale para todos." },
    { role: "reviewer", filename: "checklist.md", content: "Checklist." },
  ]);

  assert.ok(document);
  assert.equal(document.role, "all");
  assert.equal(document.filename, "guia-do-time.md");
  assert.equal(document.title, "guia do time");
  assert.equal(specific?.role, "reviewer");
});

test("normalizeDocumentInputs rejeita papel, conteúdo e formato inválidos", () => {
  assert.throws(
    () => normalizeDocumentInputs([{ role: "hacker", content: "x" }]),
    (error: unknown) => error instanceof DocumentError && /destino inválido/.test(error.message),
  );
  assert.throws(
    () => normalizeDocumentInputs([{ role: "research", content: "   " }]),
    /vazio ou sem conteúdo/,
  );
  assert.throws(
    () => normalizeDocumentInputs([{ role: "research", content: "a\u0000b" }]),
    /binário/,
  );
  assert.throws(
    () => normalizeDocumentInputs({ role: "research", content: "x" }),
    /deve ser uma lista/,
  );
});

test("normalizeDocumentInputs respeita os limites por documento e por missão", () => {
  const tooLarge = "x".repeat(DOCUMENT_LIMITS.maxCharsPerDocument + 1);
  assert.throws(
    () => normalizeDocumentInputs([{ role: "research", content: tooLarge }]),
    /limite por documento/,
  );

  const many = Array.from({ length: DOCUMENT_LIMITS.maxDocuments + 1 }, () => ({
    role: "research",
    content: "curto",
  }));
  assert.throws(() => normalizeDocumentInputs(many), /no máximo/);

  const total = Array.from({ length: 5 }, () => ({
    role: "research",
    content: "y".repeat(DOCUMENT_LIMITS.maxCharsPerDocument),
  }));
  assert.throws(() => normalizeDocumentInputs(total), /total de documentos/);
});
