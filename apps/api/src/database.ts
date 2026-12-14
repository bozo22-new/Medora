import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

interface Migration {
  version: number;
  filename: string;
  sql: string;
  checksum: string;
}

function readMigrations(
  directoryUrl = new URL("../migrations/", import.meta.url),
): Migration[] {
  return readdirSync(directoryUrl)
    .map((filename) => {
      const match = /^(\d+)_.*\.sql$/.exec(filename);
      if (!match) return null;
      const sql = readFileSync(new URL(filename, directoryUrl), "utf8");
      return {
        version: Number(match[1]),
        filename,
        sql,
        checksum: createHash("sha256").update(sql).digest("hex"),
      };
    })
    .filter((migration): migration is Migration => migration !== null)
    .sort((a, b) => a.version - b.version);
}

function tableExists(db: DatabaseSync, tableName: string) {
  return Boolean(
    db
      .prepare(
        "SELECT 1 AS found FROM sqlite_schema WHERE type='table' AND name=?",
      )
      .get(tableName),
  );
}

function hasChecksumColumn(db: DatabaseSync) {
  return (
    db.prepare("PRAGMA table_info(schema_migrations)").all() as Array<{
      name: string;
    }>
  ).some((column) => column.name === "checksum");
}

export function applyMigrations(db: DatabaseSync, directoryUrl?: URL) {
  const migrations = readMigrations(directoryUrl);
  for (const migration of migrations) {
    if (tableExists(db, "schema_migrations")) {
      const applied = (
        hasChecksumColumn(db)
          ? db
              .prepare("SELECT checksum FROM schema_migrations WHERE version=?")
              .get(migration.version)
          : db
              .prepare("SELECT version FROM schema_migrations WHERE version=?")
              .get(migration.version)
      ) as { checksum?: string | null } | undefined;
      if (applied) {
        if (applied.checksum && applied.checksum !== migration.checksum) {
          throw new Error(
            `Applied migration checksum mismatch: ${migration.filename}`,
          );
        }
        continue;
      }
    }

    db.exec("BEGIN IMMEDIATE;");
    try {
      db.exec(migration.sql);
      if (!tableExists(db, "schema_migrations")) {
        throw new Error("Migration did not create schema_migrations");
      }
      if (hasChecksumColumn(db)) {
        db.prepare(
          "INSERT INTO schema_migrations(version, applied_at, checksum) VALUES (?, datetime('now'), ?)",
        ).run(migration.version, migration.checksum);
        for (const previous of migrations) {
          db.prepare(
            "UPDATE schema_migrations SET checksum=? WHERE version=? AND checksum IS NULL",
          ).run(previous.checksum, previous.version);
        }
      } else {
        db.prepare(
          "INSERT OR IGNORE INTO schema_migrations(version) VALUES (?)",
        ).run(migration.version);
      }
      db.exec("COMMIT;");
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Preserve the original migration error if SQLite already rolled back.
      }
      throw new Error(
        `Failed to apply migration ${migration.filename}; startup aborted.`,
        { cause: error },
      );
    }
  }
}

export function openDatabase(path: string, directoryUrl?: URL): DatabaseSync {
  const absolutePath = path === ":memory:" ? path : resolve(path);
  if (absolutePath !== ":memory:") {
    mkdirSync(dirname(absolutePath), { recursive: true });
  }
  const db = new DatabaseSync(absolutePath);
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 5000;");
    applyMigrations(db, directoryUrl);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
