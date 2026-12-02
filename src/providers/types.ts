import type { EffortLevel, Role } from "../types.js";

export interface StorySection {
  title: string;
  role: Role;
  content: string;
}

export interface CompletionMeta {
  kind: "plan" | "task" | "review" | "synthesize";
  goal?: string;
  role?: Role;
  taskId?: string;
  taskTitle?: string;
  attempt?: number;
  feedback?: string;
  /** Nível de esforço efetivo desta chamada, usado por providers que suportam o controle. */
  effort?: EffortLevel;
  sections?: StorySection[];
}

export interface CompletionRequest {
  system: string;
  user: string;
  meta: CompletionMeta;
  signal?: AbortSignal;
}

export interface CompletionUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface CompletionResult {
  text: string;
  usage: CompletionUsage;
}

export interface Provider {
  readonly kind: string;
  readonly model: string;
  complete(request: CompletionRequest): Promise<CompletionResult>;
}
