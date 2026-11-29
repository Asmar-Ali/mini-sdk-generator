import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MANIFEST, writeSdk } from "../src/write.js";
import { tempDir } from "./helpers.js";

describe("writeSdk", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await tempDir();
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));
  const read = (file: string) => readFile(join(dir, file), "utf8");

  it("refuses a non-empty directory it did not create", async () => {
    await writeFile(join(dir, "package.json"), "mine");
    await expect(writeSdk(dir, new Map([["package.json", "theirs"]]))).rejects.toThrow("not empty");
    expect(await read("package.json")).toBe("mine");
  });

  it("removes only files it generated earlier", async () => {
    await writeSdk(dir, new Map([["src/old.ts", "old"]]));
    await writeFile(join(dir, "src/custom.ts"), "mine");
    await writeSdk(dir, new Map([["src/new.ts", "new"]]));
    await expect(read("src/old.ts")).rejects.toThrow("ENOENT");
    expect(await read("src/custom.ts")).toBe("mine");
    expect(await read("src/new.ts")).toBe("new");
  });

  it("ignores manifest entries that point outside the output directory", async () => {
    const output = join(dir, "sdk");
    await mkdir(output);
    await writeFile(join(dir, "victim.txt"), "keep");
    await writeFile(join(output, MANIFEST), JSON.stringify({ files: ["../victim.txt"] }));
    await writeSdk(output, new Map([["a.ts", "a"]]));
    expect(await read("victim.txt")).toBe("keep");
  });
});
