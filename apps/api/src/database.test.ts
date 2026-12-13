import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./database.js";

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
    db.close();
  });
});
