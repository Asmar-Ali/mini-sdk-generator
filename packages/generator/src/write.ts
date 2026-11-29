import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";

/** Lists the files the previous run generated, so stale ones can be removed safely. */
export const MANIFEST = ".mini-sdk-gen.json";
/** Tool output that may legitimately exist before the first generation. */
const IGNORABLE = new Set(["node_modules", "dist", ".DS_Store"]);

export class OutputDirectoryError extends Error {}

/** Writes the SDK. Only ever deletes files that an earlier run recorded in its manifest. */
export async function writeSdk(outputDir: string, files: Map<string, string>): Promise<void> {
  const previous = await readManifest(outputDir);
  if (previous === undefined) {
    const existing = (await readdirIfExists(outputDir)).filter((name) => !IGNORABLE.has(name));
    if (existing.length > 0) {
      throw new OutputDirectoryError(
        `${outputDir} is not empty and was not created by mini-sdk-gen. Choose an empty or new directory.`,
      );
    }
  }
  for (const stale of previous ?? []) {
    if (!files.has(stale) && isInside(stale)) await rm(join(outputDir, stale), { force: true });
  }
  // The manifest goes first, so an interrupted run can be repeated.
  await mkdir(outputDir, { recursive: true });
  const names = [...new Set([...files.keys()])].sort();
  await writeFile(join(outputDir, MANIFEST), `${JSON.stringify({ files: names }, null, 2)}\n`);
  for (const [name, content] of files) {
    await mkdir(dirname(join(outputDir, name)), { recursive: true });
    await writeFile(join(outputDir, name), content);
  }
}

function isInside(relativePath: string): boolean {
  const path = normalize(relativePath);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

async function readManifest(outputDir: string): Promise<string[] | undefined> {
  let text: string;
  try {
    text = await readFile(join(outputDir, MANIFEST), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const files = (JSON.parse(text) as { files?: unknown }).files;
  if (!Array.isArray(files) || !files.every((file) => typeof file === "string")) {
    throw new OutputDirectoryError(`${join(outputDir, MANIFEST)} is corrupt. Delete the output directory and generate again.`);
  }
  return files;
}

async function readdirIfExists(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
