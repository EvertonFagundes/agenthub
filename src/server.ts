import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AppConfig } from "./config.js";
import { DEMO_BRIEFING } from "./demo.js";
import { Hub } from "./engine.js";
import { providerAvailability, isSupportedProvider } from "./providers/index.js";
import { RunStore } from "./store.js";
import { nowIso } from "./utils.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const MAX_BODY_BYTES = 1_000_000;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function securityHeaders(): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  };
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    ...securityHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Corpo da requisição grande demais.");
    chunks.push(buffer);
  }

  if (size === 0) return {};

  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("objeto esperado");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "JSON inválido no corpo da requisição.");
  }
}

function stringList(value: unknown, maxItems = 8): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, maxItems);
  return items.length > 0 ? items : undefined;
}

async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (req.method !== "GET" && req.method !== "HEAD") return false;

  let relative: string;

  if (pathname === "/" || pathname === "/index.html" || pathname.startsWith("/r/")) {
    relative = "index.html";
  } else {
    relative = pathname.replace(/^\/+/, "");
    if (!relative || relative.includes("..") || !/^[a-zA-Z0-9._/-]+$/.test(relative)) return false;
  }

  const absolute = resolve(PUBLIC_DIR, relative);
  if (!absolute.startsWith(PUBLIC_DIR)) return false;

  try {
    const data = await readFile(absolute);
    res.writeHead(200, {
      ...securityHeaders(),
      "Content-Type": MIME[extname(absolute).toLowerCase()] ?? "application/octet-stream",
      "Cache-Control":
        relative === "index.html" || /\.(?:js|css)$/i.test(relative)
          ? "no-cache"
          : "public, max-age=3600",
    });
    res.end(req.method === "HEAD" ? undefined : data);
    return true;
  } catch {
    return false;
  }
}

export interface AgentHubServer {
  server: Server;
  hub: Hub;
  url: string;
  close: () => Promise<void>;
}

export async function createAgentHubServer(config: AppConfig): Promise<AgentHubServer> {
  const store = new RunStore(config.dataDir);
  const hub = new Hub(store);
  await hub.init();

  const server = createServer((req, res) => {
    void handleRequest(req, res, hub, config).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message });
        return;
      }
      console.error("[agenthub] erro no servidor:", error);
      sendJson(res, 500, { error: "Erro interno do servidor." });
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(config.port, config.host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo;
  const url = `http://${config.host}:${address.port}`;

  return {
    server,
    hub,
    url,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((error) => {
          if (error) rejectClose(error);
          else resolveClose();
        });
      }),
  };
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  hub: Hub,
  config: AppConfig,
): Promise<void> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const pathname = decodeURIComponent(url.pathname);

  if (method === "GET" && pathname === "/api/health") {
    sendJson(res, 200, {
      ok: true,
      name: "agenthub",
      version: "0.1.0",
      time: nowIso(),
      providers: providerAvailability(),
      defaults: {
        provider: config.provider,
        model: config.model,
        concurrency: config.concurrency,
      },
    });
    return;
  }

  if (method === "GET" && pathname === "/api/runs") {
    sendJson(res, 200, { runs: hub.summaries() });
    return;
  }

  if (method === "POST" && pathname === "/api/runs") {
    const body = await readJson(req);

    if (body.demo === true) {
      const demoConcurrency =
        typeof body.concurrency === "number" && Number.isFinite(body.concurrency)
          ? Math.max(1, Math.min(6, Math.round(body.concurrency)))
          : config.concurrency;
      const run = await hub.startRun(DEMO_BRIEFING, {
        provider: "mock",
        model: "simulação local",
        concurrency: demoConcurrency,
      });
      sendJson(res, 201, { run });
      return;
    }

    const goal = typeof body.goal === "string" ? body.goal.trim() : "";
    if (goal.length < 3) throw new HttpError(400, "Informe um objetivo com pelo menos 3 caracteres.");
    if (goal.length > 4000) throw new HttpError(400, "O objetivo é longo demais (máximo 4.000 caracteres).");

    const provider = typeof body.provider === "string" ? body.provider.trim().toLowerCase() : config.provider;
    if (!isSupportedProvider(provider)) {
      throw new HttpError(400, 'Provider inválido. Use "mock", "openai" ou "opencode".');
    }
    if (provider === "openai" && !providerAvailability().openai) {
      throw new HttpError(
        400,
        "OPENAI_API_KEY não configurada. Defina a variável no servidor ou use o modo simulação.",
      );
    }
    if (provider === "opencode" && !providerAvailability().opencode) {
      throw new HttpError(
        400,
        "OpenCode sem agentes configurados. Defina AGENTHUB_OPENCODE_AGENT ou AGENTHUB_OPENCODE_AGENTS no servidor.",
      );
    }

    const model =
      typeof body.model === "string" && body.model.trim()
        ? body.model.trim().slice(0, 120)
        : config.model;
    const concurrency =
      typeof body.concurrency === "number" && Number.isFinite(body.concurrency)
        ? Math.max(1, Math.min(6, Math.round(body.concurrency)))
        : config.concurrency;
    const context =
      typeof body.context === "string" ? body.context.trim().slice(0, 8000) : undefined;

    const run = await hub.startRun(
      {
        goal,
        context: context || undefined,
        constraints: stringList(body.constraints),
        deliverables: stringList(body.deliverables),
        successCriteria: stringList(body.successCriteria),
      },
      { provider, model, concurrency },
    );

    sendJson(res, 201, { run });
    return;
  }

  const runMatch = pathname.match(/^\/api\/runs\/([^/]+)(?:\/(.*))?$/);
  if (runMatch) {
    const runId = runMatch[1];
    const rest = runMatch[2] ?? "";
    if (!runId) throw new HttpError(404, "Missão não encontrada.");

    const state = hub.get(runId);
    if (!state) throw new HttpError(404, "Missão não encontrada.");

    if (method === "GET" && rest === "") {
      sendJson(res, 200, { run: state });
      return;
    }

    if (method === "POST" && rest === "cancel") {
      const cancelled = await hub.cancel(runId);
      sendJson(res, 200, { run: cancelled });
      return;
    }

    if (method === "POST" && rest === "retry") {
      try {
        const retried = await hub.retry(runId);
        sendJson(res, 200, { run: retried });
      } catch (error) {
        throw new HttpError(
          409,
          error instanceof Error ? error.message : "Não foi possível reiniciar a missão.",
        );
      }
      return;
    }

    if (method === "GET" && rest === "events") {
      res.writeHead(200, {
        ...securityHeaders(),
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write("retry: 2000\n\n");

      const send = (event: string, payload: unknown): void => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      };

      send("state", state);
      const unsubscribe = hub.subscribe(runId, (updated) => send("state", updated));
      const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000);

      req.on("close", () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
      return;
    }

    const artifactMatch = rest.match(/^artifacts\/([^/]+)$/);
    if (method === "GET" && artifactMatch?.[1]) {
      const artifact = state.artifacts.find((candidate) => candidate.id === artifactMatch[1]);
      if (!artifact) throw new HttpError(404, "Artefato não encontrado.");

      const content = await hub.store.readArtifact(runId, artifact.filename);
      if (content === null) throw new HttpError(404, "Arquivo do artefato não encontrado.");

      const download = url.searchParams.get("download") === "1";
      res.writeHead(200, {
        ...securityHeaders(),
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${artifact.filename}"`,
        "Cache-Control": "no-store",
      });
      res.end(content);
      return;
    }
  }

  if (pathname.startsWith("/api/")) {
    throw new HttpError(404, "Rota de API não encontrada.");
  }

  if (await serveStatic(req, res, pathname)) return;

  res.writeHead(404, {
    ...securityHeaders(),
    "Content-Type": "text/plain; charset=utf-8",
  });
  res.end("Não encontrado");
}
