/**
 * Conversation brain providers — the AI receptionist's "thinking" layer.
 *
 * The brain NEVER touches the database directly. It proposes tool calls; the
 * platform independently validates arguments (zod), enforces tenant scope and
 * permissions, and executes the same services the staff UI uses
 * (src/core/ai/tools.ts → runToolSafe). The model cannot run SQL, shell, or
 * arbitrary code, and only receives the read-only tool set for simulated test
 * calls so "nothing is booked" stays true.
 *
 * Drivers:
 *  - deepseek — OpenAI-compatible tool-calling loop against the official
 *    DeepSeek API (api.deepseek.com), only when the CLINIC (or the location)
 *    has its own stored AND activated tenant credential (connection test
 *    passed). Credentials resolve per conversation via the tenant resolver —
 *    never platform rows, never env vars, never another clinic's key.
 *  - mock — deterministic scripted behavior, clearly labeled, no network.
 *
 * PHI RULE: prompts and transcripts must contain synthetic data in dev; live
 * telephony stays behind the voice-provider gate (no real caller audio reaches
 * the LLM until the operator enables live voice deliberately).
 */

import { z } from "zod";
import { resolveIntegrationCredentials } from "@/core/integrations/tenant-resolver";
import { setTenantRuntimeError } from "@/core/integrations/tenant-store";
import { redactSecrets } from "@/core/secrets/vault";
import { deepseekChatCompletion, type ChatMessage, type ToolSpec } from "@/core/integrations/providers/deepseek";
import { TOOLS, runToolSafe, type ToolContext, type ToolName } from "@/core/ai/tools";
import { hardLimitReached, recordUsage } from "@/core/usage/service";

export interface ConversationTurn {
  role: "caller" | "agent";
  text: string;
}

export interface ToolRunRecord {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DriveInput {
  clinicName: string;
  timezone: string;
  /** Merged behavior prompt from buildAgentPrompt(). */
  systemPrompt: string;
  greeting: string;
  /** Simulated caller utterances (test calls are scripted by design). */
  callerScript: string[];
  /** Tools the brain may call. Test calls pass read-only names only. */
  allowedTools: ToolName[];
  ctx: ToolContext;
}

export interface DriveResult {
  driver: "mock" | "deepseek";
  /** True when a real vendor API answered. */
  live: boolean;
  transcript: ConversationTurn[];
  toolRuns: ToolRunRecord[];
  outcome: string;
  error?: string;
}

export interface ConversationBrain {
  readonly name: "mock" | "deepseek";
  isConfigured(): boolean;
  drive(input: DriveInput): Promise<DriveResult>;
}

/** Read-only tools exposed to the brain in TEST calls (nothing can be booked). */
export const READ_ONLY_TOOLS: ToolName[] = [
  "get_available_slots",
  "find_earliest_appointment",
  "find_patient",
  "get_clinic_info",
  "list_appointments",
  "get_appointment",
];

// ── Mock brain ──────────────────────────────────────────────────────────

export class MockBrain implements ConversationBrain {
  readonly name = "mock" as const;

  isConfigured(): boolean {
    return true; // always available — the default testing brain
  }

  async drive(input: DriveInput): Promise<DriveResult> {
    const transcript: ConversationTurn[] = [{ role: "agent", text: input.greeting }];
    const toolRuns: ToolRunRecord[] = [];

    const info = await runToolSafe("get_clinic_info", { topic: "clinic" }, input.ctx);
    toolRuns.push(info);
    const types = await runToolSafe("get_clinic_info", { topic: "appointment_types" }, input.ctx);
    toolRuns.push(types);

    const firstCaller = input.callerScript[0] ?? "I'd like to book an appointment.";
    transcript.push({ role: "caller", text: firstCaller });

    const find = await runToolSafe("find_patient", { query: "test" }, input.ctx);
    toolRuns.push(find);

    let slotSummary = "no availability data";
    const typeRow = types.ok ? (safeJson(types.detail) as { appointment_types?: { id: string }[] }) : {};
    const typeId = typeRow.appointment_types?.[0]?.id;
    if (typeId && input.allowedTools.includes("get_available_slots")) {
      const slots = await runToolSafe(
        "get_available_slots",
        {
          date_from: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
          date_to: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
          appointment_type_id: typeId,
        },
        input.ctx,
      );
      toolRuns.push(slots);
      slotSummary = slots.ok ? "available times found" : `slot lookup failed (${slots.detail})`;
    }

    transcript.push({
      role: "agent",
      text: `(mock brain) I can help with that. I checked the schedule — ${slotSummary}. [tools: ${toolRuns.map((t) => t.name).join(", ")}]`,
    });
    for (const extra of input.callerScript.slice(1)) transcript.push({ role: "caller", text: extra });
    transcript.push({ role: "agent", text: "(mock brain) Thank you for calling — goodbye." });

    return {
      driver: "mock",
      live: false,
      transcript,
      toolRuns,
      outcome: "mock_brain_completed",
    };
  }
}

// ── DeepSeek brain ──────────────────────────────────────────────────────

const MAX_TOOL_ROUNDS = 12;

function toolSpecs(allowed: ToolName[]): ToolSpec[] {
  const specs: ToolSpec[] = [];
  for (const name of allowed) {
    const tool = (TOOLS as Record<string, { name: string; description: string; schema: z.ZodTypeAny }>)[name];
    if (!tool) continue;
    let parameters: Record<string, unknown> = { type: "object", properties: {}, additionalProperties: false };
    try {
      parameters = z.toJSONSchema(tool.schema, { target: "draft-7" }) as Record<string, unknown>;
    } catch {
      // Fall back to a permissive object schema rather than breaking the call.
    }
    specs.push({ type: "function", function: { name: tool.name, description: tool.description, parameters } });
  }
  return specs;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

export class DeepseekBrain implements ConversationBrain {
  readonly name = "deepseek" as const;

  /**
   * Tenant-aware: TRUE only when THIS clinic (or its location) has an ACTIVE
   * DeepSeek credential. There is no platform/env fallback — a clinic without
   * its own credentials uses the labeled mock brain.
   */
  isConfigured(clinicId?: string | null, locationId?: string | null): boolean {
    return resolveIntegrationCredentials(clinicId ?? null, locationId ?? null, "deepseek").ok;
  }

  async drive(input: DriveInput): Promise<DriveResult> {
    // Resolve THIS clinic's (location's) credentials — never platform rows,
    // never environment variables, never another clinic's key. The resolver
    // re-reads the credential row on every drive, so a rotation or revocation
    // takes effect immediately and no stale client survives across tenants.
    const resolved = resolveIntegrationCredentials(input.ctx.clinic.id, input.ctx.locationId ?? null, "deepseek");
    if (!resolved.ok) {
      return {
        driver: "mock",
        live: false,
        transcript: [],
        toolRuns: [],
        outcome: "not_configured",
        error: resolved.error,
      };
    }
    const apiKey = resolved.secrets.api_key ?? "";
    const model = typeof resolved.config.model === "string" && resolved.config.model ? resolved.config.model : "deepseek-chat";
    const tools = toolSpecs(input.allowedTools);
    const toolNameSet = new Set(input.allowedTools);

    // Safe degradation (spec §15): a clinic with a HARD usage limit on AI
    // completions gets an honest "budget exhausted" message and a staff
    // handoff — never a silently degraded answer, never silent over-spend.
    if (hardLimitReached(input.ctx.clinic.id, "chat_completion_input") || hardLimitReached(input.ctx.clinic.id, "chat_completion_output")) {
      return {
        driver: "deepseek",
        live: false,
        transcript: [{ role: "agent", text: "The AI assistant has reached its usage limit for this billing period. A staff member will follow up shortly — you can also call back to be transferred to the front desk." }],
        toolRuns: [],
        outcome: "ai_usage_limit_reached",
        error: "Hard usage limit reached for this clinic — AI completions paused. Contact the platform admin to raise the limit.",
      };
    }

    const system: ChatMessage = {
      role: "system",
      content:
        `${input.systemPrompt}\n\n` +
        `You are driving a LIVE SIMULATED phone call for testing (clinic: ${input.clinicName}, timezone ${input.timezone}). ` +
        `Call the provided tools to ground every answer in real data. Never invent availability, patients or appointments. ` +
        `Keep spoken-style, short replies. When the caller's request is resolved, say goodbye to end the call.`,
    };

    const messages: ChatMessage[] = [system];
    const transcript: ConversationTurn[] = [{ role: "agent", text: input.greeting }];
    messages.push({ role: "assistant", content: input.greeting });
    const toolRuns: ToolRunRecord[] = [];
    let rounds = 0;

    for (const caller of input.callerScript) {
      transcript.push({ role: "caller", text: caller });
      messages.push({ role: "user", content: caller });

      for (let hop = 0; hop < 4 && rounds < MAX_TOOL_ROUNDS; hop++) {
        const res = await deepseekChatCompletion(apiKey, {
          model,
          messages,
          tools: tools.length > 0 ? tools : undefined,
          tool_choice: "auto",
          temperature: 0.4,
          max_tokens: 500,
        });
        if (!res.ok || !res.message) {
          const error = redactSecrets(res.error ?? "DeepSeek request failed.");
          setTenantRuntimeError("clinic", { clinicId: input.ctx.clinic.id, locationId: input.ctx.locationId ?? null, provider: "deepseek" }, error);
          return { driver: "deepseek", live: true, transcript, toolRuns, outcome: "brain_error", error };
        }
        // Meter real token consumption (spec Part K). DeepSeek reports
        // prompt/completion tokens per request; separate rows let the admin
        // price input and output tokens at their real vendor rates.
        if (res.usage) {
          const tokensIn = res.usage.prompt_tokens ?? 0;
          const tokensOut = res.usage.completion_tokens ?? 0;
          if (tokensIn > 0) {
            recordUsage({
              clinicId: input.ctx.clinic.id,
              locationId: input.ctx.locationId ?? null,
              provider: "deepseek",
              service: "chat_completion_input",
              quantity: tokensIn,
              unit: "token",
              tokensIn,
              metadata: { model, credential_scope: resolved.scope },
            });
          }
          if (tokensOut > 0) {
            recordUsage({
              clinicId: input.ctx.clinic.id,
              locationId: input.ctx.locationId ?? null,
              provider: "deepseek",
              service: "chat_completion_output",
              quantity: tokensOut,
              unit: "token",
              tokensOut,
              metadata: { model, credential_scope: resolved.scope },
            });
          }
        }
        const msg = res.message;
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: msg.tool_calls });
          for (const call of msg.tool_calls) {
            rounds++;
            const fnName = call.function?.name ?? "";
            let args: unknown = {};
            try {
              args = JSON.parse(call.function?.arguments || "{}") as unknown;
            } catch {
              args = {};
            }
            if (!toolNameSet.has(fnName as ToolName)) {
              toolRuns.push({ name: fnName || "(none)", ok: false, detail: "Tool not allowed in this mode." });
              messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "Tool not allowed." }) });
              continue;
            }
            const run = await runToolSafe(fnName, args, input.ctx);
            toolRuns.push(run);
            messages.push({ role: "tool", tool_call_id: call.id, content: run.detail.slice(0, 2000) });
          }
          continue; // let the model respond to tool results
        }
        const text = (msg.content ?? "").trim();
        transcript.push({ role: "agent", text: text || "(no reply)" });
        messages.push({ role: "assistant", content: text });
        break;
      }
    }

    return {
      driver: "deepseek",
      live: true,
      transcript,
      toolRuns,
      outcome: "deepseek_completed",
    };
  }
}

export const mockBrain = new MockBrain();
export const deepseekBrain = new DeepseekBrain();

/**
 * Brain selection for one clinic: the DeepSeek brain only when THAT clinic
 * (or its location) has an ACTIVE tenant credential. Otherwise mock —
 * clearly labeled everywhere it appears. Platform or env credentials never
 * power a clinic's test call.
 */
export function brainForTest(clinicId?: string | null, locationId?: string | null): ConversationBrain {
  return deepseekBrain.isConfigured(clinicId, locationId) ? deepseekBrain : mockBrain;
}
