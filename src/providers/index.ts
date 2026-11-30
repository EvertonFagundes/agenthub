import { MockProvider } from "./mock.js";
import { OpenAIProvider } from "./openai.js";
import { OpenCodeProvider, type AgentMap } from "./opencode.js";
import type { Provider } from "./types.js";

export type { Provider, CompletionMeta, CompletionRequest, CompletionResult } from "./types.js";
export { MockProvider, OpenAIProvider, OpenCodeProvider };
export type { AgentMap };

export interface ProviderFactoryOptions {
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  mockDelayMs?: number | [number, number];
  opencodeAgents?: AgentMap;
  opencodeAgent?: string;
  opencodeBin?: string;
  opencodeModel?: string;
}

export function isSupportedProvider(kind: string): boolean {
  return ["mock", "openai", "opencode"].includes(kind.trim().toLowerCase());
}

export function createProvider(kind: string, options: ProviderFactoryOptions = {}): Provider {
  const normalized = kind.trim().toLowerCase();

  if (normalized === "mock") {
    const envDelay = Number(process.env.AGENTHUB_MOCK_DELAY_MS);
    const mockDelayMs =
      options.mockDelayMs ??
      (Number.isFinite(envDelay) && process.env.AGENTHUB_MOCK_DELAY_MS ? envDelay : undefined);
    return new MockProvider({ delayMs: mockDelayMs });
  }

  if (normalized === "openai") {
    const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY ?? "";
    if (!apiKey.trim()) {
      throw new Error(
        "O provider openai precisa de uma chave. Defina OPENAI_API_KEY no ambiente ou use --provider mock.",
      );
    }

    return new OpenAIProvider({
      apiKey,
      baseUrl: options.baseUrl ?? process.env.OPENAI_BASE_URL,
      model: options.model ?? process.env.AGENTHUB_MODEL ?? "gpt-4.1-mini",
    });
  }

  if (normalized === "opencode") {
    return new OpenCodeProvider({
      agents: options.opencodeAgents,
      defaultAgent: options.opencodeAgent,
      bin: options.opencodeBin,
      model: options.opencodeModel,
    });
  }

  throw new Error(`Provider desconhecido: "${kind}". Use "mock", "openai" ou "opencode".`);
}

export function providerAvailability(): { mock: boolean; openai: boolean; opencode: boolean } {
  let opencode = false;
  const configured =
    (process.env.AGENTHUB_OPENCODE_AGENT ?? "").trim() ||
    (process.env.AGENTHUB_OPENCODE_AGENTS ?? "").trim();
  if (configured) {
    try {
      new OpenCodeProvider();
      opencode = true;
    } catch {
      opencode = false;
    }
  }

  return {
    mock: true,
    openai: Boolean((process.env.OPENAI_API_KEY ?? "").trim()),
    opencode,
  };
}
