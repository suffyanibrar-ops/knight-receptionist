/**
 * Fish Audio adapter — voice synthesis (TTS) and speech recognition (ASR).
 *
 * Official API (docs.fish.audio):
 * - POST https://api.fish.audio/v1/tts  — JSON body, Bearer auth; the selected
 *   model goes in the `model` request header. Returns the audio stream.
 * - POST https://api.fish.audio/v1/asr  — multipart/form-data (audio file),
 *   Bearer auth; returns a JSON transcription.
 * - GET  https://api.fish.audio/wallet   — read-only balance endpoint used as
 *   the safe connection test (no audio processed, no charge).
 *
 * USAGE METERING (spec Part K): every successful TTS/ASR call is metered via
 * recordUsage (best-effort, never throws). Audio is NEVER persisted in the
 * database — call sites own object-storage handling; only request metadata
 * (bytes, chars, duration) is metered.
 *
 * PHI RULE: no real patient audio or transcripts are sent to Fish Audio until
 * its contractual/privacy requirements are verified. Callers must pass
 * synthetic data only during development.
 */

import { recordUsage } from "@/core/usage/service";

const BASE = "https://api.fish.audio";

export interface FishTestResult {
  ok: boolean;
  error?: string;
  /** Wallet balance in credits when the API reports it. */
  balance?: number;
}

/** Read-only wallet fetch — the safe connection test. */
export async function fishAudioTestConnection(apiKey: string): Promise<FishTestResult> {
  try {
    const res = await fetch(`${BASE}/wallet`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { ok: false, error: `Fish Audio rejected the API key (HTTP ${res.status}).${body ? " " + body.slice(0, 200) : ""}` };
    }
    const json = (await res.json().catch(() => ({}))) as { balance?: number };
    return { ok: true, balance: typeof json.balance === "number" ? json.balance : undefined };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Fish Audio connection test failed." };
  }
}

export interface TtsResult {
  ok: boolean;
  /** Synthesized audio bytes in the requested format. */
  audio?: ArrayBuffer;
  error?: string;
}

/**
 * Text-to-speech. `text` must be synthetic/dev content unless the provider's
 * privacy requirements have been verified by the operator.
 */
export async function fishAudioTts(
  apiKey: string,
  input: { text: string; referenceId?: string; format?: "mp3" | "wav" | "opus"; model?: string; clinicId?: string | null },
): Promise<TtsResult> {
  try {
    const res = await fetch(`${BASE}/v1/tts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "audio/*",
        model: input.model ?? "s1",
      },
      body: JSON.stringify({
        text: input.text,
        ...(input.referenceId ? { reference_id: input.referenceId } : {}),
        format: input.format ?? "mp3",
        normalize: true,
        latency: "normal",
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { ok: false, error: `Fish Audio TTS failed (HTTP ${res.status}).${body ? " " + body.slice(0, 200) : ""}` };
    }
    const audio = await res.arrayBuffer();
    if (!audio || audio.byteLength === 0) return { ok: false, error: "Fish Audio returned empty audio." };
    recordUsage({
      clinicId: input.clinicId ?? null,
      provider: "fish_audio",
      service: "tts",
      quantity: 1,
      unit: "request",
      refId: input.referenceId ?? null,
      metadata: { chars: input.text.length, audio_bytes: audio.byteLength, format: input.format ?? "mp3", model: input.model ?? "s1" },
    });
    return { ok: true, audio };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Fish Audio TTS failed." };
  }
}

export interface SttResult {
  ok: boolean;
  /** Transcribed text. */
  text?: string;
  /** Detected/selected language code, when returned. */
  language?: string;
  error?: string;
}

/** Speech-to-text over the /v1/asr multipart endpoint. */
export async function fishAudioStt(
  apiKey: string,
  input: { audio: ArrayBuffer; filename?: string; language?: string; clinicId?: string | null },
): Promise<SttResult> {
  try {
    const form = new FormData();
    form.append("audio", new Blob([input.audio], { type: "application/octet-stream" }), input.filename ?? "audio.wav");
    if (input.language) form.append("language", input.language);
    const res = await fetch(`${BASE}/v1/asr`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    const json = (await res.json().catch(() => ({}))) as { text?: string; language?: string; message?: string };
    if (!res.ok) return { ok: false, error: json.message ?? `Fish Audio ASR failed (HTTP ${res.status}).` };
    recordUsage({
      clinicId: input.clinicId ?? null,
      provider: "fish_audio",
      service: "asr",
      quantity: 1,
      unit: "request",
      metadata: { audio_bytes: input.audio.byteLength, language: json.language ?? input.language ?? null },
    });
    return { ok: true, text: json.text, language: json.language };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Fish Audio ASR failed." };
  }
}
