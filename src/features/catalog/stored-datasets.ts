// Copies of imported files kept in the browser's Origin Private File System, so their tables come
// back after a reload. Each file is stored under its table's name in a `datasets` directory, next
// to a manifest that says what it is.
import { writeDeviceStorage } from "@/lib/device-storage";
import type { FileFormat } from "./formats";

export type StoredDatabaseTable = {
  /** The view's name in Blinkql. */
  name: string;
  /** The schema and table or view name inside the database. */
  from: readonly [schema: string, table: string];
};

export type StoredDataset = {
  /** The stored file's name, which for a single table is also the table's name. */
  name: string;
  /** The name of the file the user imported. */
  fileName: string;
  format: FileFormat;
  /** In bytes. */
  size: number;
  /** In milliseconds since the epoch. */
  savedAt: number;
  /** The DuckDB tables still in the catalog. Older entries omit this list. */
  tables?: StoredDatabaseTable[];
};

const DIRECTORY = "datasets";
const MANIFEST = "manifest.json";
const LOCK = "blinkql-datasets";

let persistRequested = false;
/** The local queue also serializes writes where the browser has no Web Locks API. */
let manifestQueue: Promise<void> = Promise.resolve();

/** The datasets directory. Rejects where the browser has no Origin Private File System. */
async function directory(create = false): Promise<FileSystemDirectoryHandle> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    throw new Error("This browser can't store files");
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIRECTORY, { create });
}

async function readManifest(dir: FileSystemDirectoryHandle): Promise<StoredDataset[]> {
  try {
    const file = await (await dir.getFileHandle(MANIFEST)).getFile();
    const contents = await file.text();
    // An interrupted first write can leave an empty manifest.
    return contents ? (JSON.parse(contents) as StoredDataset[]) : [];
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") return [];
    throw error;
  }
}

function updateManifest(
  change: (dir: FileSystemDirectoryHandle, datasets: StoredDataset[]) => Promise<StoredDataset[]>,
): Promise<void> {
  const update = async () => {
    const dir = await directory(true);
    const previous = await readManifest(dir);
    const datasets = await change(dir, previous);
    if (datasets === previous) return;
    const writable = await (await dir.getFileHandle(MANIFEST, { create: true })).createWritable();
    await writable.write(JSON.stringify(datasets));
    await writable.close();
  };
  // Enter the device guard before taking the datasets lock and hold both through commit.
  const next = manifestQueue.then(async () => {
    let started = false;
    await writeDeviceStorage(() => {
      started = true;
      return globalThis.navigator?.locks?.request(LOCK, update) ?? update();
    });
    if (!started) throw new Error("Blinkql couldn't verify access to the stored files. Try again.");
  });
  manifestQueue = next.catch(() => {});
  return next;
}

/**
 * Stores `file` under `meta.name`, replacing any dataset of that name. The file is streamed to
 * disk, so it's never read into memory whole. Rejects if it can't be stored, e.g. over quota, and
 * then keeps the dataset that was there.
 */
export async function saveDataset(meta: StoredDataset, file: Blob): Promise<void> {
  await updateManifest(async (dir, datasets) => {
    if (!persistRequested) {
      persistRequested = true;
      // Asks the browser not to evict the files under storage pressure; it may say no.
      void navigator.storage.persist?.().catch(() => {});
    }
    const isNew = await dir.getFileHandle(meta.name).then(
      () => false,
      () => true,
    );
    const writable = await (await dir.getFileHandle(meta.name, { create: true })).createWritable();
    try {
      await file.stream().pipeTo(writable);
    } catch (error) {
      // An earlier copy is only replaced once the new one is complete, so it's still good.
      if (isNew) await dir.removeEntry(meta.name).catch(() => {});
      throw error;
    }
    return [...datasets.filter((dataset) => dataset.name !== meta.name), meta];
  });
}

/** The stored datasets, oldest first. Empty where nothing can be stored. */
export async function listDatasets(): Promise<StoredDataset[]> {
  try {
    await manifestQueue;
    const datasets = await readManifest(await directory());
    return datasets.sort((a, b) => a.savedAt - b.savedAt);
  } catch {
    return [];
  }
}

/** The stored copy of dataset `name`, read from disk on demand. */
export async function loadDataset(name: string): Promise<File> {
  return (await (await directory()).getFileHandle(name)).getFile();
}

/** Deletes the copy before dropping its manifest entry so a failure can be retried. */
async function removeDatasetFile(dir: FileSystemDirectoryHandle, name: string): Promise<void> {
  try {
    await dir.removeEntry(name);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
  }
}

/** Updates a kept DuckDB file's table list and removes the copy when the list runs out. */
export async function updateDatasetTables(
  name: string,
  change: (tables: StoredDatabaseTable[] | undefined) => StoredDatabaseTable[],
): Promise<void> {
  await updateManifest(async (dir, datasets) => {
    const dataset = datasets.find((other) => other.name === name && other.format === "duckdb");
    if (!dataset) return datasets;
    const tables = change(dataset.tables);
    if (tables.length === 0) {
      await removeDatasetFile(dir, name);
      return datasets.filter((other) => other !== dataset);
    }
    if (tables === dataset.tables) return datasets;
    return datasets.map((other) => (other === dataset ? { ...dataset, tables } : other));
  });
}

/** Deletes dataset `name`, if it's stored. */
export async function removeDataset(name: string): Promise<void> {
  await updateManifest(async (dir, datasets) => {
    await removeDatasetFile(dir, name);
    return datasets.filter((dataset) => dataset.name !== name);
  });
}

/** Deletes the whole dataset directory, including copies that are missing from the manifest. */
export async function clearStoredDatasets(): Promise<void> {
  if (!navigator.storage?.getDirectory) return;
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry(DIRECTORY, { recursive: true });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
  }
}
