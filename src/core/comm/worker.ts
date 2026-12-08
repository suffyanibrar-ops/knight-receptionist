/**
 * In-process job worker. Started once per server runtime from instrumentation.ts.
 * Polls the durable jobs table every 15s; safe to run in dev + prod (single process).
 */
import { runDueJobs, ensureRecurringJobs } from "@/core/comm/queue";

const INTERVAL_MS = 15_000;

interface WorkerGlobal {
  __knightWorkerStarted?: boolean;
}

export function startJobWorker(): void {
  const g = globalThis as WorkerGlobal;
  if (g.__knightWorkerStarted) return;
  g.__knightWorkerStarted = true;

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const res = await runDueJobs(10);
      if (res.ran > 0) console.log(`[jobs] ran=${res.ran} ok=${res.ok} failed=${res.failed}`);
      // Daily verified DB backup piggybacks on the same runtime that drives
      // reminders (self-healing schedule state lives in the backups table).
      const { backupIfDue } = await import("@/core/backups/service");
      await backupIfDue();
    } catch (err) {
      console.error("[jobs] worker tick failed:", err);
    } finally {
      running = false;
    }
  };

  // Seed recurring housekeeping jobs (retention sweep, external sync pull)
  // once per boot — idempotent via the jobs dedupe index.
  setTimeout(() => {
    ensureRecurringJobs().catch((err) =>
      console.error("[jobs] recurring seed failed:", err),
    );
  }, 5_000).unref?.();

  // First run shortly after boot, then on interval.
  const timer = setTimeout(tick, 3_000);
  const interval = setInterval(tick, INTERVAL_MS);
  // Do not keep the process alive solely for the worker in serverless-ish contexts.
  if (typeof timer.unref === "function") timer.unref();
  if (typeof interval.unref === "function") interval.unref();
  console.log("[jobs] worker started (interval 15s)");
}
