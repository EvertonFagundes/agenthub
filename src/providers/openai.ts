import type {
  CompletionRequest,
  CompletionResult,
  CompletionUsage,
  Provider,
} from "./types.js";
import { estimateTokens } from "../utils.js";

export interface OpenAIProviderOptions {
  apiKey: string;
  baseUrl?: string;
  model: string;
  timeoutMs?: number;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
  };
}

type ChatContent = string | Array<{ type?: string; text?: string }> | null | undefined;

function extractContent(content: ChatContent): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("")
      .trim();
    return text || null;
  }
  return null;
}

export class OpenAIProvider implements Provider {
  readonly kind = "openai";
  readonly model: string;
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;

  constructor(options: OpenAIProviderOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? 180_000;

    const baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    this.endpoint = baseUrl.endsWith("/chat/completions")
      ? baseUrl
      : `${baseUrl}/chat/completions`;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const temperature =
      request.meta.kind === "plan" || request.meta.kind === "review" ? 0.3 : 0.65;

    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;

    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          temperature,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user },
          ],
        }),
        signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        if (request.signal?.aborted) throw error;
        throw new Error(
          `A API não respondeu em ${Math.round(this.timeoutMs / 1000)}s. Verifique a conexão ou aumente o timeout.`,
        );
      }
      throw new Error(
        `Falha de rede ao chamar ${this.endpoint}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const raw = await response.text();
    if (!response.ok) {
      let detail = raw.slice(0, 500);
      try {
        const parsed = JSON.parse(raw) as { error?: { message?: string } };
        if (parsed.error?.message) detail = parsed.error.message;
      } catch {
        // mantém o texto original
      }
      throw new Error(`API respondeu ${response.status}: ${detail}`);
    }

    let data: ChatCompletionResponse;
    try {
      data = JSON.parse(raw) as ChatCompletionResponse;
    } catch {
      throw new Error("A API retornou uma resposta que não é JSON.");
    }

    const content = extractContent(data.choices?.[0]?.message?.content ?? null);
    if (!content) {
      throw new Error("A API retornou uma resposta vazia.");
    }

    const usage: CompletionUsage = {
      inputTokens:
        data.usage?.prompt_tokens ??
        data.usage?.input_tokens ??
        estimateTokens(`${request.system}\n${request.user}`),
      outputTokens:
        data.usage?.completion_tokens ?? data.usage?.output_tokens ?? estimateTokens(content),
    };

    return { text: content, usage };
  }
}
