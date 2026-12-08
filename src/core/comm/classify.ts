/**
 * Message classification and provider eligibility (PHI safeguards).
 *
 * Resend does not publish a HIPAA Business Associate Agreement, so it is
 * classified NON-PHI: messages that identify a patient (reminders,
 * confirmations, recovery texts, patient-detail internal alerts) must NOT be
 * delivered through it. Twilio can carry PHI only when the platform owner has
 * explicitly attested a HIPAA BAA on the Twilio integration. The labeled mock
 * driver is always "eligible" because nothing leaves the server — that is not
 * a delivery claim, it is the absence of one.
 *
 * Enforcement lives in the delivery path (queue deliver()), not in the UI.
 * Held messages are recorded with status `held` and a clear reason so
 * administrators can see exactly what happened and why.
 */

export type MessageClassification = "phi" | "non_phi";

/** Template keys that are intrinsically patient-bound (name/time/number). */
const PHI_TEMPLATE_KEYS = new Set([
  "appointment_confirmation",
  "cancellation",
  "reminder_24h",
  "reminder_48h",
  "missed_call",
  "waitlist_offer",
]);

export interface ClassificationInput {
  channel: "email" | "sms";
  templateKey: string;
  /** Message targets a specific patient / references their appointment. */
  hasPatientRef: boolean;
  /** Internal clinic alert that chose to include patient-identifying details. */
  includesPatientDetails?: boolean;
}

/**
 * Classify a message. Patient-bound templates and any payload that references
 * a patient or their appointment are PHI by default — the safe direction.
 */
export function classifyMessage(input: ClassificationInput): MessageClassification {
  if (input.includesPatientDetails) return "phi";
  if (input.hasPatientRef) return "phi";
  if (PHI_TEMPLATE_KEYS.has(input.templateKey)) return "phi";
  return "non_phi";
}

export type EmailEligibility = "allowed" | "held_phi";

export interface EligibilityInput {
  classification: MessageClassification;
  channel: "email" | "sms";
  /** Actual provider that would transport the message (not "mock" default). */
  provider: "resend" | "twilio" | "mock" | "smtp";
  /** Twilio integration's explicit HIPAA BAA attestation (SMS only). */
  twilioBaaConfirmed?: boolean;
}

const HOLD_REASON_RESEND =
  "Held — this message identifies a patient (PHI). Resend does not provide a HIPAA BAA, so PHI-classified email cannot be delivered through it. Configure a HIPAA-eligible email provider, or send patient messages by SMS with a Twilio BAA.";

const HOLD_REASON_TWILIO =
  "Held — this message identifies a patient (PHI). SMS through Twilio requires the platform owner to confirm a HIPAA BAA on the Twilio integration before patient texts are delivered.";

/**
 * Provider eligibility decision made BEFORE any send attempt.
 * `held_phi` results in a recorded hold (message row + job) — never a silent
 * downgrade to a non-BAA provider.
 */
export function providerEligibility(input: EligibilityInput): EmailEligibility {
  if (input.classification === "non_phi") return "allowed";
  if (input.provider === "mock") return "allowed"; // nothing leaves the server; never labeled as delivery
  if (input.channel === "email") {
    // Only Resend transports email today; any non-BAA provider is held.
    return "held_phi";
  }
  // SMS: Twilio is HIPAA-eligible only with an explicit BAA attestation.
  if (input.provider === "twilio") {
    return input.twilioBaaConfirmed ? "allowed" : "held_phi";
  }
  return "held_phi";
}

/** The exact hold reason recorded on the message row for auditability. */
export function holdReason(input: EligibilityInput): string {
  if (input.channel === "email") return HOLD_REASON_RESEND;
  return HOLD_REASON_TWILIO;
}
