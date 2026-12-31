// @vitest-environment node
// jsdom's Blob has no stream(), which saving pipes from.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredDatabaseTable, StoredDataset } from "./stored-datasets";

/** Just enough of the Origin Private File System: directories of files held in memory. */
class FakeDirectory {
  readonly entries = new Map<string, FakeDirectory | Blob>();

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    if (!this.entries.has(name) && options?.create) this.entries.set(name, new FakeDirectory());
    const entry = this.entries.get(name);
    if (!(entry instanceof FakeDirectory)) throw new DOMException(name, "NotFoundError");
    return entry;
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.entries.has(name)) {
      if (!options?.create) throw new DOMException(name, "NotFoundError");
      this.entries.set(name, new Blob());
    }
    return {
      getFile: async () => new File([this.entries.get(name) as Blob], name),
      createWritable: async () => {
        const parts: BlobPart[] = [];
        const writable = new WritableStream<BlobPart>({
          write: (chunk) => {
            parts.push(chunk);
          },
          close: () => {
            this.entries.set(name, new Blob(parts));
          },
        });
        // Like a FileSystemWritableFileStream, it can be piped to or written to directly.
        return Object.assign(writable, {
          write: async (chunk: BlobPart) => {
            parts.push(chunk);
          },
          close: async () => {
            this.entries.set(name, new Blob(parts));
          },
        });
      },
    };
  }

  async removeEntry(name: string) {
    if (!this.entries.delete(name)) throw new DOMException(name, "NotFoundError");
  }
}

const meta = (name: string, savedAt = 1): StoredDataset => ({
  name,
  fileName: `${name}.csv`,
  format: "csv",
  size: 6,
  savedAt,
});

let root: FakeDirectory;
let persist: ReturnType<typeof vi.fn>;

async function load() {
  vi.resetModules();
  return import("./stored-datasets");
}

describe("stored datasets", () => {
  beforeEach(() => {
    root = new FakeDirectory();
    persist = vi.fn(async () => true);
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => root, persist } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("stores a file and lists it after a reload", async () => {
    const before = await load();
    await before.saveDataset(meta("orders"), new Blob(["a,b\n1,2"]));

    const after = await load();
    expect(await after.listDatasets()).toEqual([meta("orders")]);
    expect(await (await after.loadDataset("orders")).text()).toBe("a,b\n1,2");
  });

  it("reports skipped writes and lets the next save retry", async () => {
    vi.resetModules();
    const guard = await import("@/lib/device-storage");
    const write = vi.spyOn(guard, "writeDeviceStorage").mockResolvedValueOnce(undefined);
    try {
      const { saveDataset, listDatasets } = await import("./stored-datasets");
      const file = new Blob(["a,b\n1,2"]);
      await expect(saveDataset(meta("orders"), file)).rejects.toThrow("couldn't verify access");
      expect(root.entries.size).toBe(0);

      await saveDataset(meta("orders"), file);
      expect(await listDatasets()).toEqual([meta("orders")]);
    } finally {
      write.mockRestore();
    }
  });

  it("keeps the filesystem empty after reading from empty storage", async () => {
    const { listDatasets, loadDataset } = await load();

    expect(await listDatasets()).toEqual([]);
    await expect(loadDataset("orders")).rejects.toMatchObject({ name: "NotFoundError" });
    expect(root.entries.size).toBe(0);
  });

  it("reads the old manifest and updates only the database's table metadata", async () => {
    const old = { ...meta("shop.duckdb"), fileName: "Shop.duckdb", format: "duckdb" as const };
    const copy = new Blob(["database bytes"]);
    const dir = await root.getDirectoryHandle("datasets", { create: true });
    dir.entries.set("manifest.json", new Blob([JSON.stringify([old, meta("orders", 2)])]));
    dir.entries.set(old.name, copy);
    const storage = await load();
    expect(await storage.listDatasets()).toEqual([old, meta("orders", 2)]);

    const tables: StoredDatabaseTable[] = [{ name: "customers_2", from: ["main", "Customers"] }];
    await storage.updateDatasetTables(old.name, () => tables);

    const reloaded = await load();
    expect(await reloaded.listDatasets()).toEqual([{ ...old, tables }, meta("orders", 2)]);
    expect(dir.entries.get(old.name)).toBe(copy);
  });

  it("keeps every dataset when several are saved at once", async () => {
    const { saveDataset, listDatasets } = await load();
    await Promise.all(
      ["a", "b", "c"].map((name, index) => saveDataset(meta(name, index), new Blob([name]))),
    );

    expect((await listDatasets()).map((dataset) => dataset.name)).toEqual(["a", "b", "c"]);
  });

  it.each([2, 3])("merges forget actions from two windows with %i tables", async (count) => {
    // Each window has its own module queue, but the browser shares locks and files by origin.
    const locks = new Map<string, Promise<unknown>>();
    vi.stubGlobal("navigator", {
      storage: navigator.storage,
      locks: {
        request<T>(name: string, work: () => Promise<T>): Promise<T> {
          const next = (locks.get(name) ?? Promise.resolve()).then(work);
          locks.set(
            name,
            next.catch(() => {}),
          );
          return next;
        },
      },
    });
    const tables: StoredDatabaseTable[] = ["orders", "customers", "suppliers"]
      .slice(0, count)
      .map((name) => ({ name, from: ["main", name] }));
    const database: StoredDataset = {
      ...meta("shop.duckdb"),
      fileName: "Shop.duckdb",
      format: "duckdb",
      tables,
    };
    const first = await load();
    await first.saveDataset(database, new Blob(["database bytes"]));
    const second = await load();
    const forget = (name: string) => (previous: StoredDatabaseTable[] | undefined) =>
      (previous ?? []).filter((table) => table.name !== name);

    await Promise.all([
      first.updateDatasetTables(database.name, forget("orders")),
      second.updateDatasetTables(database.name, forget("customers")),
    ]);

    const remaining = tables.slice(2);
    expect(await first.listDatasets()).toEqual(
      remaining.length ? [{ ...database, tables: remaining }] : [],
    );
    if (remaining.length) {
      expect(await (await first.loadDataset(database.name)).text()).toBe("database bytes");
    } else {
      await expect(first.loadDataset(database.name)).rejects.toMatchObject({
        name: "NotFoundError",
      });
    }
  });

  it("replaces a dataset saved again under the same name", async () => {
    const { saveDataset, listDatasets, loadDataset } = await load();
    await saveDataset(meta("orders", 1), new Blob(["old"]));
    await saveDataset({ ...meta("orders", 2), format: "parquet" }, new Blob(["new"]));

    expect(await listDatasets()).toEqual([{ ...meta("orders", 2), format: "parquet" }]);
    expect(await (await loadDataset("orders")).text()).toBe("new");
  });

  it("keeps the earlier copy when replacing it fails, and leaves nothing behind for a new one", async () => {
    const { saveDataset, listDatasets, loadDataset } = await load();
    const full = new DOMException("The disk is full", "QuotaExceededError");
    const unsaved = new Blob(["a\n2\n"]);
    unsaved.stream = () => new ReadableStream({ start: (controller) => controller.error(full) });
    await saveDataset(meta("orders"), new Blob(["a\n1\n"]));

    await expect(saveDataset(meta("orders", 2), unsaved)).rejects.toBe(full);
    await expect(saveDataset(meta("returns"), unsaved)).rejects.toBe(full);

    expect(await listDatasets()).toEqual([meta("orders")]);
    expect(await (await loadDataset("orders")).text()).toBe("a\n1\n");
    await expect(loadDataset("returns")).rejects.toThrow("returns");
  });

  it("asks for persistent storage once, on the first save", async () => {
    const { saveDataset } = await load();
    await saveDataset(meta("a"), new Blob(["a"]));
    await saveDataset(meta("b"), new Blob(["b"]));

    expect(persist).toHaveBeenCalledOnce();
  });

  it("removes a dataset and its file", async () => {
    const { saveDataset, removeDataset, listDatasets, loadDataset } = await load();
    await saveDataset(meta("orders"), new Blob(["a"]));
    await removeDataset("orders");

    expect(await listDatasets()).toEqual([]);
    await expect(loadDataset("orders")).rejects.toThrow();
  });

  it("keeps the last DuckDB table's manifest entry when file deletion fails and can retry", async () => {
    const database: StoredDataset = {
      ...meta("shop.duckdb"),
      fileName: "Shop.duckdb",
      format: "duckdb",
      tables: [{ name: "orders", from: ["main", "orders"] }],
    };
    const storage = await load();
    await storage.saveDataset(database, new Blob(["database bytes"]));
    const dir = await root.getDirectoryHandle("datasets");
    vi.spyOn(dir, "removeEntry").mockRejectedValueOnce(
      new DOMException("File deletion was denied", "NotAllowedError"),
    );

    await expect(storage.removeDataset(database.name)).rejects.toThrow("File deletion was denied");
    expect(await storage.listDatasets()).toEqual([database]);
    expect(await (await storage.loadDataset(database.name)).text()).toBe("database bytes");

    await storage.removeDataset(database.name);
    expect(await storage.listDatasets()).toEqual([]);
    await expect(storage.loadDataset(database.name)).rejects.toMatchObject({
      name: "NotFoundError",
    });
  });

  it("stores nothing, and lists nothing, where the browser has no file system", async () => {
    vi.stubGlobal("navigator", {});
    const { saveDataset, listDatasets } = await load();

    await expect(saveDataset(meta("orders"), new Blob(["a"]))).rejects.toThrow();
    expect(await listDatasets()).toEqual([]);
  });
});
