import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { OpenAIProvider } from "../src/providers/openai.js";

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

test("OpenAIProvider chama /chat/completions e interpreta a resposta", async (t) => {
  let requestUrl = "";
  let authorization = "";
  let requestBody: Record<string, unknown> = {};

  const server = createServer(async (req, res) => {
    requestUrl = req.url ?? "";
    authorization = String(req.headers.authorization ?? "");

    let body = "";
    for await (const chunk of req) body += chunk;
    requestBody = JSON.parse(body) as Record<string, unknown>;

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "resposta do modelo" } }],
        usage: { prompt_tokens: 7, completion_tokens: 11 },
      }),
    );
  });

  const port = await listen(server);
  t.after(() => close(server));

  const provider = new OpenAIProvider({
    apiKey: "secret-test-key",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: "test-model",
  });

  const result = await provider.complete({
    system: "sistema",
    user: "usuário",
    meta: { kind: "task" },
  });

  assert.equal(result.text, "resposta do modelo");
  assert.deepEqual(result.usage, { inputTokens: 7, outputTokens: 11 });
  assert.equal(requestUrl, "/v1/chat/completions");
  assert.equal(authorization, "Bearer secret-test-key");
  assert.equal(requestBody.model, "test-model");

  const messages = requestBody.messages as Array<{ role: string; content: string }>;
  assert.equal(messages[0]?.role, "system");
  assert.equal(messages[0]?.content, "sistema");
  assert.equal(messages[1]?.role, "user");
});

test("OpenAIProvider expõe erros da API com contexto", async (t) => {
  const server = createServer((_req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "chave inválida" } }));
  });

  const port = await listen(server);
  t.after(() => close(server));

  const provider = new OpenAIProvider({
    apiKey: "bad-key",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: "test-model",
  });

  await assert.rejects(
    provider.complete({ system: "s", user: "u", meta: { kind: "plan" } }),
    /401: chave inválida/,
  );
});
