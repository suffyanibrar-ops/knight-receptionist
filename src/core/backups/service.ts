/**
 * Automated database backup & recovery.
 *
 * The embedded SQLite file IS the entire business — patients, appointments,
 * messages, audit trails. Losing it is unrecoverable, so backups are a
 * first-class platform feature, not an operator afterthought.
 *
 * Method: SQLite's Online Backup API via better-sqlite3's `db.backup()`.
 * This is the ONLY safe way to snapshot a live database — a plain file copy
 * (`cp` / `copyFileSync`) can exit 0 and still produce a corrupted,
 * half-updated copy if writes land mid-copy (see sqlite.org/backup.html).
 *
 * Every backup is verified with `PRAGMA quick_check` on the finished copy
 * before it is trusted, retained copies are pruned automatically, and the
 * daily schedule is self-healing: it runs from the same runtime that drives
 * reminders (demo worker tick / production cron endpoint), and the schedule
 * state lives in the `backups` table so restarts never lose it.
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { sqlite, dbFilePath } from "@/db/sqlite/connection";
import { nowIso } from "@/db/sqlite/query";

export type BackupTrigger = "auto" | "manual";
export type BackupIntegrity = "ok" | "failed" | "unknown";

export interface BackupRow {
  id: string;
  filename: string;
  size_bytes: number;
  trigger: BackupTrigger;
  integrity: BackupIntegrity;
  duration_ms: number;
  error: string | null;
  created_at: string;
}

/** Default retention: 14 daily backups (~2 weeks of recovery points). */
const DEFAULT_KEEP = 14;
/** A backup is "due" when the newest one is older than this. */
const BACKUP_INTERVAL_MS = 24 * 3600_000;
/** Health window: the newest backup should be no older than ~26h. */
const HEALTHY_WINDOW_MS = 26 * 3600_000;

const GUARD_KEY = Symbol.for("knight.backups.inflight");

interface GuardBox {
  inflight?: Promise<BackupRow>;
}

function guard(): GuardBox {
  const box = ((globalThis as Record<symbol, unknown>)[GUARD_KEY] ??= {}) as GuardBox;
  return box;
}

function envInt(name: string, fallback: number, min: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function retentionKeep(): number {
  return envInt("KNIGHT_BACKUP_KEEP", DEFAULT_KEEP, 3);
}

/** Backups directory: KNIGHT_BACKUP_DIR, else <db-dir>/backups. */
export function backupsDir(): string {
  const raw = process.env.KNIGHT_BACKUP_DIR?.trim();
  if (raw && raw.length > 0) return raw;
  const dbPath = dbFilePath();
  if (dbPath === ":memory:") return path.join(process.cwd(), "data", "backups");
  return path.join(path.dirname(dbPath), "backups");
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/** Verify a finished backup file is a well-formed SQLite database. */
function verifyBackup(file: string): { integrity: BackupIntegrity; detail?: string } {
  let check: Database.Database | undefined;
  try {
    check = new Database(file, { readonly: true, fileMustExist: true });
    const row = check.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;
    const result = row?.quick_check ?? "unknown";
    if (result === "ok") return { integrity: "ok" };
    return { integrity: "failed", detail: `quick_check: ${result}` };
  } catch (err) {
    return { integrity: "failed", detail: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      check?.close();
    } catch {
      /* ignore */
    }
  }
}

function insertRow(row: Omit<BackupRow, "id">): BackupRow {
  const id = randomUUID();
  sqlite()
    .prepare(
      `INSERT INTO backups (id, filename, size_bytes, trigger, integrity, duration_ms, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, row.filename, row.size_bytes, row.trigger, row.integrity, row.duration_ms, row.error, row.created_at);
  return { id, ...row };
}

/**
 * Remove the ledger row + file for a backup that never became valid
 * (failed quick_check, crashed copy, orphaned artifact).
 */
function discardBackup(id: string, filename: string, dir: string): void {
  try {
    fs.rmSync(path.join(dir, filename), { force: true });
  } catch {
    /* ignore */
  }
  try {
    sqlite().prepare("DELETE FROM backups WHERE id = ?").run(id);
  } catch {
    /* ignore */
  }
}

/** Enforce retention: keep the newest N backups, delete the rest. */
function pruneRetention(dir: string): void {
  const keep = retentionKeep();
  const rows = sqlite()
    .prepare("SELECT id, filename, created_at FROM backups ORDER BY created_at DESC")
    .all() as Array<{ id: string; filename: string; created_at: string }>;

  const stale = rows.slice(keep);
  for (const row of stale) {
    discardBackup(row.id, row.filename, dir);
  }

  // Self-heal: ledger rows whose file vanished on disk (manual cleanup,
  // restored volume) are removed so the UI never offers dead downloads.
  for (const row of rows.slice(0, keep)) {
    if (!fs.existsSync(path.join(dir, row.filename))) {
      discardBackup(row.id, row.filename, dir);
    }
  }
}

/**
 * Create a verified backup of the live database. Only one backup runs at a
 * time (per-process guard + SQLite's own single-backup-per-connection rule).
 */
export async function createBackup(trigger: BackupTrigger): Promise<BackupRow> {
  const g = guard();
  if (g.inflight) return g.inflight;

  const run = (async (): Promise<BackupRow> => {
    const dir = backupsDir();
    ensureDir(dir);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `knight-${stamp}-${randomUUID().slice(0, 4)}.db`;
    const dest = path.join(dir, filename);
    const started = Date.now();

    try {
      // Online Backup API — safe against concurrent writes, unlike file copy.
      await sqlite().backup(dest);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      insertRow({
        filename,
        size_bytes: 0,
        trigger,
        integrity: "failed",
        duration_ms: Date.now() - started,
        error: message.slice(0, 500),
        created_at: nowIso(),
      });
      discardBackup(randomUUID(), filename, dir);
      throw err;
    }

    const size = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
    const { integrity, detail } = verifyBackup(dest);
    const duration = Date.now() - started;
    const row = insertRow({
      filename,
      size_bytes: size,
      trigger,
      integrity,
      duration_ms: duration,
      error: integrity === "failed" ? (detail ?? "quick_check failed").slice(0, 500) : null,
      created_at: nowIso(),
    });

    if (integrity !== "ok") {
      // Never keep an untrusted copy as a recovery point.
      discardBackup(row.id, filename, dir);
      throw new Error(`Backup verification failed: ${detail ?? integrity}`);
    }

    pruneRetention(dir);
    console.log(
      `[backups] ${trigger} backup ok — ${(size / 1024).toFixed(0)}KB in ${duration}ms (${filename}, keep=${retentionKeep()})`,
    );
    return row;
  })();

  g.inflight = run;
  try {
    return await run;
  } finally {
    g.inflight = undefined;
  }
}

function rowToBackup(row: Record<string, unknown>): BackupRow {
  return {
    id: String(row.id),
    filename: String(row.filename),
    size_bytes: Number(row.size_bytes ?? 0),
    trigger: String(row.trigger) as BackupTrigger,
    integrity: String(row.integrity) as BackupIntegrity,
    duration_ms: Number(row.duration_ms ?? 0),
    error: (row.error as string | null) ?? null,
    created_at: String(row.created_at),
  };
}

/** Newest backup ledger row. */
export function latestBackup(): BackupRow | null {
  const row = sqlite().prepare("SELECT * FROM backups ORDER BY created_at DESC LIMIT 1").get() as
    | Record<string, unknown>
    | undefined;
  return row ? rowToBackup(row) : null;
}

export function getBackup(id: string): BackupRow | null {
  const row = sqlite().prepare("SELECT * FROM backups WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToBackup(row) : null;
}

export function listBackups(limit = 50): BackupRow[] {
  const rows = sqlite()
    .prepare("SELECT * FROM backups ORDER BY created_at DESC LIMIT ?")
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map(rowToBackup);
}

export interface BackupStatus {
  dir: string;
  keep: number;
  count: number;
  totalBytes: number;
  last: BackupRow | null;
  /** Hours since the last backup; null when none ever ran. */
  ageHours: number | null;
  /** True when the newest backup exists, passed verification and is fresh. */
  healthy: boolean;
  /** True when no fresh verified backup exists. */
  overdue: boolean;
  intervalHours: number;
}

export function backupStatus(): BackupStatus {
  const rows = sqlite().prepare("SELECT size_bytes FROM backups").all() as Array<{
    size_bytes: number;
  }>;
  const last = latestBackup();
  const ageHours = last ? (Date.now() - new Date(last.created_at).getTime()) / 3600_000 : null;
  const healthy =
    last !== null &&
    last.integrity === "ok" &&
    ageHours !== null &&
    ageHours * 3600_000 <= HEALTHY_WINDOW_MS;
  return {
    dir: backupsDir(),
    keep: retentionKeep(),
    count: rows.length,
    totalBytes: rows.reduce((sum, r) => sum + r.size_bytes, 0),
    last,
    ageHours,
    healthy,
    overdue: !healthy,
    intervalHours: BACKUP_INTERVAL_MS / 3600_000,
  };
}

/**
 * Scheduled backup driver — called from the demo worker tick and from the
 * production /api/v1/jobs/run endpoint (the same runtimes that drive
 * reminders). Runs at most one backup per interval; never throws.
 */
export async function backupIfDue(): Promise<{ ran: boolean; skipped?: "inflight" | "fresh" }> {
  const g = guard();
  if (g.inflight) return { ran: false, skipped: "inflight" };
  try {
    const last = latestBackup();
    if (last && Date.now() - new Date(last.created_at).getTime() < BACKUP_INTERVAL_MS) {
      return { ran: false, skipped: "fresh" };
    }
    await createBackup("auto");
    return { ran: true };
  } catch (err) {
    console.error("[backups] scheduled backup failed:", err);
    return { ran: false };
  }
}
