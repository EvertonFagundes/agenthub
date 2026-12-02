import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MIN_APPROVAL_SCORE,
  PROMPT_LIMITS,
  effortDirective,
  plannerMessages,
  reviewEffortDirective,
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

test("cada prompt inclui os documentos de apoio do papel correto", () => {
  const documents = [
    { filename: "padrao-interno.md", content: "DOC-APOIO: siga o padrão editorial X." },
  ];

  const plan = plannerMessages(briefing, documents);
  assert.match(plan.user, /Documentos de apoio para Planejamento/);
  assert.match(plan.user, /DOC-APOIO/);

  const taskPrompt = taskMessages(briefing, task, [], undefined, documents);
  assert.match(taskPrompt.user, /Documentos de apoio para Pesquisa/);
  assert.match(taskPrompt.user, /padrao-interno\.md/);
  assert.match(taskPrompt.system, /Documentos de apoio/);

  const review = reviewMessages(briefing, task, "# Entrega", documents);
  assert.match(review.user, /Documentos de apoio para Revisão/);
  assert.match(review.user, /DOC-APOIO/);

  const synthesis = synthesisMessages(
    briefing,
    [{ title: "Pesquisa", role: "research", content: "# Entrega" }],
    documents,
  );
  assert.match(synthesis.user, /Documentos de apoio para Síntese/);
  assert.match(synthesis.user, /DOC-APOIO/);
});

test("documentos de apoio longos são truncados com aviso explícito", () => {
  const content = "d".repeat(PROMPT_LIMITS.document + 5_000);
  const prompt = taskMessages(briefing, task, [], undefined, [
    { filename: "longo.md", content },
  ]);

  assert.match(prompt.user, /Documento de apoio truncado pelo AgentHub/);
  assert.match(prompt.user, /não trate o corte como ausência de conteúdo/);
  assert.ok(prompt.user.length < PROMPT_LIMITS.documentsTotal + 2_000);
});

test("plannerMessages exige cobertura total e critérios testáveis", () => {
  const prompt = plannerMessages(briefing);

  assert.match(prompt.system, /de 1 a 7 tarefas/);
  assert.match(prompt.system, /não infle o plano/);
  assert.match(prompt.system, /critérios de aceite devem ser testáveis/i);
  assert.match(prompt.system, /seções obrigatórias/);
  assert.match(prompt.system, /rascunho/);
  assert.match(prompt.system, /cada restrição, entregável e critério de sucesso/);
});

test("taskMessages injeta o padrão de excelência do papel", () => {
  const research = taskMessages(briefing, task, []);
  assert.match(research.system, /Padrão de excelência para Pesquisa/);
  assert.match(research.system, /fonte, data ou origem/);
  assert.match(research.system, /autoavaliação silenciosa/);
  assert.match(research.system, /TODO, TBD, FIXME/);

  const analysis = taskMessages(briefing, { ...task, role: "analysis" }, []);
  assert.match(analysis.system, /Padrão de excelência para Análise/);
  assert.match(analysis.system, /critério de decisão/);
});

test("reviewMessages exige nota mínima e checklist completo", () => {
  const prompt = reviewMessages(briefing, task, "# Entrega");

  assert.match(prompt.system, /Checklist obrigatório/);
  assert.match(prompt.system, new RegExp(`nota mínima ${MIN_APPROVAL_SCORE}`));
  assert.match(prompt.system, /Cobertura/);
  assert.match(prompt.system, /TODO, TBD, FIXME/);
  assert.match(prompt.system, /2 a 5 correções/);
  assert.match(prompt.system, /peça revisão/i);
  assert.equal(MIN_APPROVAL_SCORE, 85);
});

test("prompts orientam geração de arquivos reais e seu registro", () => {
  const plan = plannerMessages(briefing);
  assert.match(plan.system, /\.agenthub\/workspace\//);

  const review = reviewMessages(briefing, task, "# Entrega");
  assert.match(review.system, /dimensões\/duração/);

  const synthesis = synthesisMessages(briefing, [
    { title: "Pesquisa", role: "research", content: "# Entrega" },
  ]);
  assert.match(synthesis.system, /Arquivos gerados/);
});

test("plannerMessages pede esforço por tarefa no modo automático", () => {
  const prompt = plannerMessages(briefing, [], "auto");

  assert.match(prompt.system, /Esforço por tarefa/);
  assert.match(prompt.system, /"effort": "medium"/);
  assert.match(prompt.system, /Não use "high" em tudo/);
});

test("plannerMessages fixa o esforço da missão quando escolhido", () => {
  const prompt = plannerMessages(briefing, [], "low");

  assert.match(prompt.system, /Esforço fixo da missão/);
  assert.match(prompt.system, /"effort": "low"/);
  assert.match(prompt.system, /Modo rápido/);
});

test("taskMessages e reviewMessages adaptam a diretiva ao esforço", () => {
  const lowTask = taskMessages(briefing, task, [], undefined, [], "low");
  assert.match(lowTask.system, /Nível de esforço: Baixo/);
  assert.match(lowTask.system, /Modo rápido/);

  const highTask = taskMessages(briefing, task, [], undefined, [], "high");
  assert.match(highTask.system, /Nível de esforço: Alto/);
  assert.match(highTask.system, /Modo profundo/);

  const lowReview = reviewMessages(briefing, task, "# Entrega", [], "low");
  assert.match(lowReview.system, /Verificação rápida/);
  assert.match(lowReview.system, /checklist obrigatório continua valendo/);

  assert.match(effortDirective("medium"), /Modo equilibrado/);
  assert.match(reviewEffortDirective("high"), /Verificação profunda/);
});
