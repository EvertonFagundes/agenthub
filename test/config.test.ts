import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  DEFAULT_PORT,
  loadConfig,
} from "../src/config.js";

const KEYS = [
  "AGENTHUB_HOST",
  "AGENTHUB_PORT",
  "AGENTHUB_PROVIDER",
  "AGENTHUB_MODEL",
  "AGENTHUB_CONCURRENCY",
  "AGENTHUB_EFFORT",
  "AGENTHUB_DATA_DIR",
] as const;

function withCleanEnv(run: () => void): void {
  const snapshot = new Map<string, string | undefined>();
  for (const key of KEYS) {
    snapshot.set(key, process.env[key]);
    delete process.env[key];
  }

  try {
    run();
  } finally {
    for (const [key, value] of snapshot) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("loadConfig usa padrões seguros quando nada está definido", () => {
  withCleanEnv(() => {
    const config = loadConfig();
    assert.equal(config.host, "127.0.0.1");
    assert.equal(config.port, DEFAULT_PORT);
    assert.equal(config.provider, "mock");
    assert.equal(config.model, DEFAULT_MODEL);
    assert.equal(config.concurrency, DEFAULT_CONCURRENCY);
    assert.equal(config.effort, DEFAULT_EFFORT);
    assert.equal(config.openBrowser, true);
  });
});

test("loadConfig normaliza variáveis inválidas sem quebrar a missão", () => {
  withCleanEnv(() => {
    process.env.AGENTHUB_PORT = "não-é-porta";
    process.env.AGENTHUB_CONCURRENCY = "99";
    process.env.AGENTHUB_HOST = "  ";
    process.env.AGENTHUB_MODEL = "  ";
    process.env.AGENTHUB_PROVIDER = "  ";

    const config = loadConfig();
    assert.equal(config.port, DEFAULT_PORT);
    assert.equal(config.concurrency, 6);
    assert.equal(config.host, "127.0.0.1");
    assert.equal(config.model, DEFAULT_MODEL);
    assert.equal(config.provider, "mock");
  });
});

test("loadConfig limita concorrência entre 1 e 6 e aceita porta efêmera", () => {
  withCleanEnv(() => {
    process.env.AGENTHUB_CONCURRENCY = "-3";
    assert.equal(loadConfig().concurrency, 1);

    process.env.AGENTHUB_CONCURRENCY = "3.7";
    assert.equal(loadConfig().concurrency, 4);
  });

  assert.equal(loadConfig({ port: 0 }).port, 0);
  assert.equal(loadConfig({ port: 70_000 }).port, DEFAULT_PORT);
  assert.equal(loadConfig({ port: -1 }).port, DEFAULT_PORT);
  assert.equal(loadConfig({ concurrency: 0 }).concurrency, 1);
  assert.equal(loadConfig({ host: "", model: "", provider: "" }).host, "127.0.0.1");
});

test("loadConfig aceita esforço válido e ignora valor desconhecido", () => {
  withCleanEnv(() => {
    process.env.AGENTHUB_EFFORT = "LOW";
    assert.equal(loadConfig().effort, "low");

    process.env.AGENTHUB_EFFORT = "turbo";
    assert.equal(loadConfig().effort, DEFAULT_EFFORT);

    assert.equal(loadConfig({ effort: "high" }).effort, "high");
    assert.equal(loadConfig({ effort: "auto" }).effort, "auto");
  });
});
