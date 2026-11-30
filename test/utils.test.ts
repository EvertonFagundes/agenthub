import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanMarkdown, extractJson, formatDuration, safeFilePart, truncateWithNotice } from "../src/utils.js";

test("extractJson lê JSON puro", () => {
  const parsed = extractJson<{ ok: boolean }>('{"ok":true}');
  assert.deepEqual(parsed, { ok: true });
});

test("extractJson ignora cercas e texto ao redor", () => {
  const raw = 'Claro! Aqui está:\n```json\n{"plan":[{"id":"t1"}]}\n```\nEspero ajudar.';
  const parsed = extractJson<{ plan: Array<{ id: string }> }>(raw);
  assert.equal(parsed?.plan[0]?.id, "t1");
});

test("extractJson lida com chaves dentro de strings", () => {
  const raw = 'prefixo {"feedback":"use {chaves} e \\"aspas\\""} sufixo';
  const parsed = extractJson<{ feedback: string }>(raw);
  assert.equal(parsed?.feedback, 'use {chaves} e "aspas"');
});

test("extractJson retorna null quando não há objeto", () => {
  assert.equal(extractJson("sem json por aqui"), null);
});

test("cleanMarkdown remove cerca que envolve o documento", () => {
  assert.equal(cleanMarkdown("```markdown\n# Título\n\nTexto\n```"), "# Título\n\nTexto");
  assert.equal(cleanMarkdown("# Título\n\nTexto"), "# Título\n\nTexto");
});

test("safeFilePart normaliza nomes", () => {
  assert.equal(safeFilePart("Pesquisa & Diagnóstico 2026!"), "pesquisa-diagnostico-2026");
});

test("formatDuration é legível", () => {
  assert.equal(formatDuration(450), "450 ms");
  assert.match(formatDuration(12_400), /12\.4 s/);
  assert.match(formatDuration(65_000), /1m 5s/);
});

test("truncateWithNotice preserva textos curtos e avisa quando corta", () => {
  assert.equal(truncateWithNotice("texto curto", 100), "texto curto");

  const long = "a".repeat(500);
  const result = truncateWithNotice(long, 200, "Artefato");
  assert.ok(result.length <= 200);
  assert.match(result, /Artefato truncado pelo AgentHub/);
  assert.match(result, /500 caracteres/);
  assert.match(result, /não trate o corte como ausência/);
});
