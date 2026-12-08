/** Centralized, validated environment access. Server-only values must never be inlined into client bundles. */

export const env = {
  get appUrl() {
    return process.env.APP_URL ?? "http://localhost:3000";
  },
  /**
   * Embedded SQLite database file. Defaults to ./data/knight.db — backup is a
   * single-file copy. Use ":memory:" for ephemeral/test runs.
   */
  get dbPath() {
    return process.env.KNIGHT_DB_PATH?.trim() || undefined;
  },
  get cronSecret() {
    return process.env.CRON_SECRET?.trim() || "";
  },
};
