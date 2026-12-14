import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations, openDatabase } from "./database.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("SQLite foundation", () => {
  it("applies the initial schema migration", () => {
    const directory = mkdtempSync(join(tmpdir(), "medora-test-"));
    temporaryDirectories.push(directory);

    const db = openDatabase(join(directory, "test.sqlite"));
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .all() as Array<{ name: string }>;

    expect(tables.map(({ name }) => name)).toContain("prescriptions");
    expect(tables.map(({ name }) => name)).toContain("schema_migrations");
    expect(tables.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "prescription_images",
        "prescription_versions",
        "processing_attempts",
        "audit_events",
      ]),
    );
    expect(() => applyMigrations(db)).not.toThrow();
    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
    ]);
    db.prepare(
      "UPDATE schema_migrations SET checksum='bad' WHERE version=2",
    ).run();
    expect(() => applyMigrations(db)).toThrow(/checksum mismatch/i);
    db.close();
  });

  it("rolls back a failed migration and enables foreign-key enforcement", () => {
    const directory = mkdtempSync(join(tmpdir(), "medora-migration-rollback-"));
    temporaryDirectories.push(directory);
    mkdirSync(join(directory, "migrations"));
    writeFileSync(
      join(directory, "migrations", "001_base.sql"),
      "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT 'now'); CREATE TABLE base(id TEXT PRIMARY KEY);",
    );
    writeFileSync(
      join(directory, "migrations", "002_broken.sql"),
      "CREATE TABLE should_rollback(id INTEGER); CREATE TABLE base(id TEXT);",
    );
    const db = new DatabaseSync(join(directory, "test.sqlite"));
    try {
      const migrationUrl = pathToFileURL(`${join(directory, "migrations")}/`);
      expect(() => applyMigrations(db, migrationUrl)).toThrow(
        /startup aborted/i,
      );
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name='should_rollback'",
          )
          .get(),
      ).toBeUndefined();
      expect(db.prepare("SELECT version FROM schema_migrations").all()).toEqual(
        [{ version: 1 }],
      );
    } finally {
      db.close();
    }
    const configured = openDatabase(":memory:");
    expect(configured.prepare("PRAGMA foreign_keys").get()).toEqual({
      foreign_keys: 1,
    });
    configured.close();
  });
});
