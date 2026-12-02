import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AgentDocument, RunState, RunSummary } from "./types.js";

const SAFE_ID = /^[a-zA-Z0-9_-]+$/;

export class RunStore {
  readonly rootDir: string;
  private readonly saveQueues = new Map<string, Promise<void>>();

  constructor(dataDir: string) {
    this.rootDir = resolve(dataDir);
  }

  async init(): Promise<void> {
    await mkdir(join(this.rootDir, "runs"), { recursive: true });
  }

  runDirectory(runId: string): string {
    if (!SAFE_ID.test(runId)) throw new Error(`ID de missão inválido: ${runId}`);
    return join(this.rootDir, "runs", runId);
  }

  async save(state: RunState): Promise<void> {
    const payload = JSON.stringify(state, null, 2);
    const directory = this.runDirectory(state.id);
    const previous = this.saveQueues.get(state.id) ?? Promise.resolve();

    const next = previous
      .then(async () => {
        await mkdir(directory, { recursive: true });
        const file = join(directory, "state.json");
        const temporary = join(directory, `state.${process.pid}.${Date.now()}.tmp`);
        await writeFile(temporary, payload, "utf8");
        await rename(temporary, file);
      })
      .catch((error: unknown) => {
        console.error(`[agenthub] falha ao persistir ${state.id}:`, error);
      });

    this.saveQueues.set(state.id, next);
    await next;
  }

  async flush(runId: string): Promise<void> {
    await (this.saveQueues.get(runId) ?? Promise.resolve());
  }

  async load(runId: string): Promise<RunState | null> {
    try {
      const raw = await readFile(join(this.runDirectory(runId), "state.json"), "utf8");
      return JSON.parse(raw) as RunState;
    } catch {
      return null;
    }
  }

  async list(): Promise<RunSummary[]> {
    let entries;
    try {
      entries = await readdir(join(this.rootDir, "runs"), { withFileTypes: true });
    } catch {
      return [];
    }

    const summaries: RunSummary[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !SAFE_ID.test(entry.name)) continue;
      const state = await this.load(entry.name);
      if (!state) continue;
      summaries.push({
        id: state.id,
        goal: state.briefing.goal,
        status: state.status,
        provider: state.provider,
        model: state.model,
        effort: state.effort,
        startedAt: state.startedAt,
        finishedAt: state.finishedAt,
        tasksDone: state.tasks.filter((task) => task.status === "done").length,
        tasksTotal: state.tasks.length,
      });
    }

    return summaries.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async writeArtifact(runId: string, filename: string, content: string): Promise<number> {
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      throw new Error(`Nome de artefato inválido: ${filename}`);
    }
    const directory = join(this.runDirectory(runId), "artifacts");
    await mkdir(directory, { recursive: true });
    const file = join(directory, filename);
    await writeFile(file, content, "utf8");
    return Buffer.byteLength(content, "utf8");
  }

  async readArtifact(runId: string, filename: string): Promise<string | null> {
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return null;
    try {
      return await readFile(join(this.runDirectory(runId), "artifacts", filename), "utf8");
    } catch {
      return null;
    }
  }

  artifactPath(runId: string, filename: string): string {
    return join(this.runDirectory(runId), "artifacts", filename);
  }

  /** Documentos de apoio ficam em inputs/<papel>/<id>.md, fora do state.json. */
  async writeInput(runId: string, document: AgentDocument, content: string): Promise<number> {
    const directory = this.inputDirectory(runId, document.role);
    if (!SAFE_ID.test(document.id)) {
      throw new Error(`ID de documento inválido: ${document.id}`);
    }
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${document.id}.md`), content, "utf8");
    return Buffer.byteLength(content, "utf8");
  }

  async readInput(runId: string, document: AgentDocument): Promise<string | null> {
    if (!SAFE_ID.test(document.id)) return null;
    try {
      return await readFile(join(this.inputDirectory(runId, document.role), `${document.id}.md`), "utf8");
    } catch {
      return null;
    }
  }

  inputPath(runId: string, document: AgentDocument): string {
    return join(this.inputDirectory(runId, document.role), `${document.id}.md`);
  }

  private inputDirectory(runId: string, role: string): string {
    if (!/^[a-z]+$/.test(role)) {
      throw new Error(`Papel inválido para documento: ${role}`);
    }
    return join(this.runDirectory(runId), "inputs", role);
  }
}
