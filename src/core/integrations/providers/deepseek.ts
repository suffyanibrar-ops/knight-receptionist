/**
 * DeepSeek adapter — conversation brain provider.
 *
 * Official API (api-docs.deepseek.com):
 * - POST https://api.deepseek.com/chat/completions  (OpenAI-compatible,
 *   supports tool calling)
 * - GET  https://api.deepseek.com/models            (safe connection test)
 * - Bearer authentication with the API key.
 *
 * The fixed base URL is intentional: user-supplied endpoints would create an
 * SSRF vector. Model ids are restricted to the documented set.
 */

const BASE = "https://api.deepseek.com";

export const DEEPSEEK_MODELS = ["deepseek-chat", "deepseek-reasoner"] as const;
export type DeepseekModel = (typeof DEEPSEEK_MODELS)[number];

export interface DeepseekTestResult {
  ok: boolean;
  error?: string;
  /** Model ids the account can currently see. */
  models?: string[];
}

/** Read-only models listing — the safe connection test (no tokens billed). */
export async function deepseekTestConnection(apiKey: string): Promise<DeepseekTestResult> {
  try {
    const res = await fetch(`${BASE}/models`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { ok: false, error: `DeepSeek rejected the API key (HTTP ${res.status}).${body ? " " + body.slice(0, 200) : ""}` };
    }
    const json = (await res.json()) as { data?: { id?: string }[] };
    return { ok: true, models: (json.data ?? []).map((m) => String(m.id)).filter(Boolean) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "DeepSeek connection test failed." };
  }
}

// ── Tool-calling chat loop primitives (OpenAI-compatible wire format) ───────

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export interface ToolSpec {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatCompletionResult {
  ok: boolean;
  error?: string;
  message?: ChatMessage;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

/**
 * One chat-completions call. `tools` may be omitted; when the model answers
 * with tool_calls the caller executes them server-side and loops.
 */
export async function deepseekChatCompletion(
  apiKey: string,
  body: {
    model: string;
    messages: ChatMessage[];
    tools?: ToolSpec[];
    tool_choice?: "auto" | "none" | { type: "function"; function: { name: string } };
    temperature?: number;
    max_tokens?: number;
    stream?: false;
  },
): Promise<ChatCompletionResult> {
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      choices?: { message?: ChatMessage }[];
      usage?: ChatCompletionResult["usage"];
      error?: { message?: string };
    };
    if (!res.ok) {
      const msg = json.error?.message ?? `DeepSeek request failed (HTTP ${res.status}).`;
      return { ok: false, error: msg };
    }
    const message = json.choices?.[0]?.message;
    if (!message) return { ok: false, error: "DeepSeek returned no message." };
    return { ok: true, message, usage: json.usage };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "DeepSeek request failed." };
  }
}
