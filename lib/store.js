import fs from "node:fs/promises";
import path from "node:path";

const dataDir = path.join(process.cwd(), "data");
const storePath = path.join(dataDir, "store.json");
const emptyStore = { farms: [], readings: [] };

async function ensureStore() {
  await fs.mkdir(dataDir, { recursive: true });
  try { await fs.access(storePath); }
  catch { await fs.writeFile(storePath, JSON.stringify(emptyStore, null, 2), "utf8"); }
}
export async function readStore() {
  await ensureStore();
  try {
    const parsed = JSON.parse(await fs.readFile(storePath, "utf8"));
    return { ...emptyStore, ...parsed };
  } catch { return { ...emptyStore }; }
}
export async function writeStore(data) {
  await ensureStore();
  await fs.writeFile(storePath, JSON.stringify(data, null, 2), "utf8");
}
export function makeId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}