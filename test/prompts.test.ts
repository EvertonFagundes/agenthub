import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PROMPT_LIMITS,
  reviewMessages,
  synthesisMessages,
  taskMessages,
} from "../src/prompts.js";
import type { Briefing, TaskDefinition } from "../src/types.js";

const briefing: Briefing = {
  goal: "Criar uma pesquisa de mercado para um app Android",
  successCriteria: ["Separar fatos de suposições"],
};

const task: TaskDefinition = {
  id: "t1",
  title: "Pesquisa de público e concorrência",
  description: "Investigar público, concorrentes e canais.",
  role: "research",
  dependsOn: [],
  acceptanceCriteria: ["Listar ao menos 5 concorrentes diretos"],
};

test("reviewMessages inclui artefatos longos sem cortar antes do limite", () => {
  const artifact = `# Pesquisa\n\n${"conteúdo relevante ".repeat(2200)}`;
  assert.ok(artifact.length > 40_000);
  assert.ok(artifact.length < PROMPT_LIMITS.reviewArtifact);

  const prompt = reviewMessages(briefing, task, artifact);
  assert.ok(prompt.user.includes(artifact));
  assert.doesNotMatch(prompt.user, /truncado pelo AgentHub/);
});

test("reviewMessages sinaliza truncamento em vez de fingir que o artefato acabou", () => {
  const artifact = "x".repeat(PROMPT_LIMITS.reviewArtifact + 10_000);
  const prompt = reviewMessages(briefing, task, artifact);

  assert.match(prompt.user, /Artefato para revisão truncado pelo AgentHub/);
  assert.match(prompt.user, /não trate o corte como ausência de conteúdo/);
  assert.ok(prompt.user.length < PROMPT_LIMITS.reviewArtifact + 2_000);
  assert.match(prompt.system, /Nunca reprove uma entrega apenas porque o texto termina/);
});

test("taskMessages inclui dependências de ~42 KB sem cortar", () => {
  const dependency = "contexto ".repeat(4_700);
  assert.ok(dependency.length > 40_000);
  assert.ok(dependency.length < PROMPT_LIMITS.dependency);

  const prompt = taskMessages(briefing, task, [{ title: "Pesquisa anterior", content: dependency }]);
  assert.ok(prompt.user.includes(dependency));
  assert.doesNotMatch(prompt.user, /truncado pelo AgentHub/);
});

test("taskMessages avisa quando o artefato de dependência foi cortado", () => {
  const dependency = "y".repeat(PROMPT_LIMITS.dependency + 5_000);
  const prompt = taskMessages(briefing, task, [{ title: "Pesquisa anterior", content: dependency }]);

  assert.match(prompt.user, /Artefato de dependência truncado pelo AgentHub/);
  assert.match(prompt.system, /não invente o restante/);
});

test("synthesisMessages avisa quando um material aprovado foi cortado", () => {
  const content = "z".repeat(PROMPT_LIMITS.synthesisSection + 5_000);
  const prompt = synthesisMessages(briefing, [{ title: "Pesquisa", role: "research", content }]);

  assert.match(prompt.user, /Material aprovado truncado pelo AgentHub/);
  assert.match(prompt.system, /não invente o restante/);
});

test("synthesisMessages distribui o orçamento entre muitos materiais", () => {
  const content = "w".repeat(PROMPT_LIMITS.synthesisSection);
  const sections = Array.from({ length: 6 }, (_, index) => ({
    title: `Material ${index + 1}`,
    role: "research" as const,
    content,
  }));

  const prompt = synthesisMessages(briefing, sections);
  const markers = prompt.user.match(/Material aprovado truncado pelo AgentHub/g) ?? [];
  assert.equal(markers.length, 6);
  assert.ok(prompt.user.length < PROMPT_LIMITS.synthesisTotal + 10_000);
});
