import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(currentDir, "../../data");
const storeFile = path.join(dataDir, "store.json");
const emptyStore = { farms: [], readings: [] };

async function ensureStore() {
  await fs.mkdir(dataDir, { recursive: true });
  try {
    await fs.access(storeFile);
  } catch {
    await fs.writeFile(storeFile, JSON.stringify(emptyStore, null, 2), "utf8");
  }
}

export async function readStore() {
  await ensureStore();
  try {
    return { ...emptyStore, ...JSON.parse(await fs.readFile(storeFile, "utf8")) };
  } catch {
    return { ...emptyStore };
  }
}

export async function writeStore(data) {
  await ensureStore();
  await fs.writeFile(storeFile, JSON.stringify(data, null, 2), "utf8");
}

export function makeId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}
