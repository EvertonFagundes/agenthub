import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultPlan, normalizePlan } from "../src/plan.js";
import { WORKER_ROLES } from "../src/types.js";

test("defaultPlan gera um plano válido e sem ciclos", () => {
  const plan = defaultPlan("Lançar um produto de finanças pessoais");
  assert.equal(plan.length, 6);
  assert.equal(normalizePlan(plan)?.length, 6);

  const ids = new Set(plan.map((task) => task.id));
  for (const task of plan) {
    assert.ok(WORKER_ROLES.includes(task.role));
    for (const dependency of task.dependsOn) assert.ok(ids.has(dependency));
  }

  assert.deepEqual(plan.filter((task) => task.dependsOn.length === 0).map((task) => task.id), [
    "t1",
  ]);
});

test("normalizePlan aceita o formato devolvido pelo planejador", () => {
  const plan = normalizePlan({
    plan: [
      {
        id: "t1",
        title: "Pesquisar",
        description: "Levantar contexto",
        role: "research",
        dependsOn: [],
        acceptanceCriteria: ["Cobrir público e concorrência"],
      },
      {
        id: "t2",
        title: "Escrever",
        description: "Produzir narrativa",
        role: "writing",
        dependsOn: ["t1", "inexistente"],
        acceptanceCriteria: ["Ter headline e CTA"],
      },
    ],
  });

  assert.ok(plan);
  assert.equal(plan?.length, 2);
  assert.deepEqual(plan?.[1]?.dependsOn, ["t1"]);
});

test("normalizePlan normaliza papel desconhecido e critérios vazios", () => {
  const plan = normalizePlan([
    {
      id: "a",
      title: "Tarefa",
      description: "",
      role: "arquiteto-do-universo",
      dependsOn: [],
      acceptanceCriteria: [],
    },
  ]);

  assert.equal(plan?.[0]?.role, "analysis");
  assert.equal(plan?.[0]?.acceptanceCriteria.length, 1);
});

test("normalizePlan rejeita plano vazio", () => {
  assert.equal(normalizePlan({ plan: [] }), null);
  assert.equal(normalizePlan({}), null);
  assert.equal(normalizePlan("texto"), null);
});

test("normalizePlan rejeita ciclos", () => {
  const plan = normalizePlan({
    plan: [
      { id: "t1", title: "A", role: "research", dependsOn: ["t2"], acceptanceCriteria: ["x"] },
      { id: "t2", title: "B", role: "writing", dependsOn: ["t1"], acceptanceCriteria: ["y"] },
    ],
  });
  assert.equal(plan, null);
});

test("normalizePlan limita o plano a 8 tarefas", () => {
  const tasks = Array.from({ length: 12 }, (_, index) => ({
    id: `t${index + 1}`,
    title: `Tarefa ${index + 1}`,
    role: "analysis",
    dependsOn: [],
    acceptanceCriteria: ["ok"],
  }));

  assert.equal(normalizePlan({ plan: tasks })?.length, 8);
});
