import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { MAX_IMAGE_BYTES } from "./image-processing.js";

export type SupportedImageMime = "image/png" | "image/jpeg";

export interface StoredImageObject {
  storageKey: string;
  sha256: string;
  byteLength: number;
  mimeType: SupportedImageMime;
}

export interface ImageStorage {
  store(
    bytes: Uint8Array,
    mimeType: SupportedImageMime,
    expectedSha256: string,
  ): Promise<StoredImageObject>;
  read(storageKey: string, expectedSha256: string): Promise<Buffer>;
  remove(storageKey: string): Promise<void>;
  cleanupOrphans(referencedKeys: string[]): Promise<number>;
}

export class FilesystemImageStorage implements ImageStorage {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  async store(
    bytes: Uint8Array,
    mimeType: SupportedImageMime,
    expectedSha256: string,
  ): Promise<StoredImageObject> {
    if (bytes.byteLength < 1 || bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new Error("IMAGE_STORAGE_SIZE_INVALID");
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== expectedSha256) throw new Error("IMAGE_HASH_MISMATCH");
    const extension = mimeType === "image/png" ? "png" : "jpg";
    const id = randomUUID();
    const storageKey = `${id}.${extension}`;
    const target = this.resolveKey(storageKey);
    const temporary = this.resolveKey(`${id}.tmp`);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    try {
      await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
    return { storageKey, sha256, byteLength: bytes.byteLength, mimeType };
  }

  async read(storageKey: string, expectedSha256: string) {
    const bytes = await readFile(this.resolveKey(storageKey));
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== expectedSha256) throw new Error("IMAGE_HASH_MISMATCH");
    return bytes;
  }

  async remove(storageKey: string) {
    await rm(this.resolveKey(storageKey), { force: true });
  }

  async cleanupOrphans(referencedKeys: string[]) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const referenced = new Set(referencedKeys);
    const entries = await readdir(this.root, { withFileTypes: true });
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.endsWith(".tmp")) {
        await rm(this.resolveKey(entry.name), { force: true });
        removed++;
      } else if (this.isStorageKey(entry.name) && !referenced.has(entry.name)) {
        await rm(this.resolveKey(entry.name), { force: true });
        removed++;
      }
    }
    return removed;
  }

  private isStorageKey(key: string) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg)$/.test(
      key,
    );
  }

  private resolveKey(key: string) {
    if (!this.isStorageKey(key) && !/^[0-9a-f-]{36}\.tmp$/.test(key)) {
      throw new Error("INVALID_IMAGE_STORAGE_KEY");
    }
    const result = resolve(this.root, key);
    if (dirname(result) !== this.root)
      throw new Error("INVALID_IMAGE_STORAGE_KEY");
    return result;
  }
}
