/**
 * Voice provider abstraction — the rest of the app never talks to a vendor
 * directly. Drivers: `mock` (default, clearly labeled testing) and `retell`
 * (env-gated; untested with real credentials until provided).
 */

export interface PushAgentInput {
  clinicId: string;
  agentName: string;
  greeting: string;
  voiceId: string;
  /** Full behavior instructions (rules merged into a prompt by the caller). */
  prompt: string;
  /** Public webhook URL for call events (Retell only). */
  webhookUrl?: string;
}

export interface PushAgentResult {
  agentId: string;
  llmId: string;
  driver: "mock" | "retell";
  /** True when the driver actually contacted a live vendor API. */
  live: boolean;
}

export interface VoiceDriver {
  readonly name: "mock" | "retell";
  /** Whether usable credentials are present in the environment. */
  isConfigured(): boolean;
  /** Create or update the vendor agent for this clinic's published config. */
  pushAgent(input: PushAgentInput): Promise<PushAgentResult>;
}
