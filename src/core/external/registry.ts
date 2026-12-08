/**
 * External connector registry — verified adapters only. A connector appears
 * here after its API surface and access requirements are checked against the
 * vendor's documentation; nothing is registered speculatively.
 */

import { calendlyAdapter } from "./calendly";
import { sandboxAdapter } from "./sandbox";
import type { ExternalAdapter, ConnectorId } from "./types";

const REGISTRY: Record<ConnectorId, ExternalAdapter> = {
  calendly: calendlyAdapter,
  sandbox: sandboxAdapter,
};

export function getAdapter(id: string): ExternalAdapter | null {
  return (REGISTRY as Record<string, ExternalAdapter | undefined>)[id] ?? null;
}

export function listAdapters(): ExternalAdapter[] {
  return Object.values(REGISTRY);
}

export type { ConnectorId };
