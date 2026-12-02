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
  /**
   * Envia `reasoning_effort` para modelos de raciocínio.
   * "auto" detecta pelo nome do modelo; "always" força em qualquer modelo.
   */
  reasoningEffort?: "auto" | "always" | "never";
}

/** Modelos que aceitam o parâmetro reasoning_effort na API compatível. */
export function supportsReasoningEffort(model: string): boolean {
  return /^(o[1-9](?:-|$)|gpt-5(?:[.-]|$)|gpt-6(?:[.-]|$))/i.test(model.trim());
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
  private readonly reasoningEffort: "auto" | "always" | "never";

  constructor(options: OpenAIProviderOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? 180_000;

    const configured = (process.env.AGENTHUB_OPENAI_REASONING_EFFORT ?? "").trim().toLowerCase();
    this.reasoningEffort =
      options.reasoningEffort ??
      (configured === "always" || configured === "never" ? configured : "auto");

    const baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    this.endpoint = baseUrl.endsWith("/chat/completions")
      ? baseUrl
      : `${baseUrl}/chat/completions`;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const temperature =
      request.meta.kind === "plan" || request.meta.kind === "review" ? 0.3 : 0.65;

    const isReasoningModel = supportsReasoningEffort(this.model);
    const effort =
      request.meta.effort &&
      (this.reasoningEffort === "always" ||
        (this.reasoningEffort === "auto" && isReasoningModel))
        ? request.meta.effort
        : undefined;

    const body: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
    };
    if (effort) body.reasoning_effort = effort;
    else if (!isReasoningModel) body.temperature = temperature;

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
        body: JSON.stringify(body),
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
