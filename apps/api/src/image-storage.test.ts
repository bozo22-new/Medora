import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FilesystemImageStorage } from "./image-storage.js";

const roots: string[] = [];
afterEach(async () =>
  Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  ),
);
async function storage() {
  const root = await mkdtemp(join(tmpdir(), "medora-image-storage-"));
  roots.push(root);
  return { root, store: new FilesystemImageStorage(root) };
}

describe("controlled original image storage", () => {
  it("preserves bytes, verifies SHA-256, and returns opaque keys", async () => {
    const { root, store } = await storage();
    const bytes = Buffer.from([0, 1, 2, 3, 4, 255]);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const asset = await store.store(bytes, "image/png", digest);
    expect(asset.storageKey).toMatch(/^[a-f0-9-]{36}\.png$/);
    expect(asset.storageKey).not.toContain("patient");
    expect(await store.read(asset.storageKey, digest)).toEqual(bytes);
    expect(await readFile(join(root, asset.storageKey))).toEqual(bytes);
    await expect(
      store.store(bytes, "image/png", "0".repeat(64)),
    ).rejects.toThrow("IMAGE_HASH_MISMATCH");
  });

  it("rejects traversal and corrupt bytes, handles missing images, and cleans orphans", async () => {
    const { root, store } = await storage();
    await expect(store.read("..\\outside.png", "0".repeat(64))).rejects.toThrow(
      /invalid.*key/i,
    );
    const bytes = Buffer.from("synthetic image bytes");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const asset = await store.store(bytes, "image/jpeg", digest);
    await writeFile(join(root, asset.storageKey), "tampered");
    await expect(store.read(asset.storageKey, digest)).rejects.toThrow(
      "IMAGE_HASH_MISMATCH",
    );
    await store.remove(asset.storageKey);
    await expect(store.read(asset.storageKey, digest)).rejects.toThrow();
    const orphan = await store.store(bytes, "image/jpeg", digest);
    expect(await store.cleanupOrphans([])).toBe(1);
    await expect(store.read(orphan.storageKey, digest)).rejects.toThrow();
  });
});
