// Packaging: both tarballs install into a directory outside the repository, the
// application type-checks, and it runs against the API.
import assert from "node:assert/strict";
import { lstat } from "node:fs/promises";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { consumerEnv, createConsumer, show, succeed } from "./packaging-support.js";
import { done, startApi } from "./support.js";

const api = await startApi();
const consumer = await createConsumer("install");
try {
  show(await succeed(consumer.install()), /added/);
  for (const name of ["payment-sdk", "@mini/sdk-runtime", "zod"]) {
    // Real directories: no workspace links back into the repository.
    assert.ok((await lstat(join(consumer.dir, "node_modules", name))).isDirectory(), `${name} must be installed, not linked`);
  }
  await succeed(consumer.tsc("-p", "."));
  console.log("tsc: no errors, including the packages' declaration files");

  const result = await succeed(consumer.node(["dist/index.js"], consumerEnv(api.baseUrl)));
  show(result, /./);
  assert.match(result.output, /packed consumer: ok/);
  const installed = `${pathToFileURL(consumer.dir).href}${sep}node_modules`;
  const resolved = result.output.split("\n").flatMap((line) => / -> (file:\S+)/.exec(line)?.[1] ?? []);
  assert.equal(resolved.length, 3);
  for (const url of resolved) assert.ok(url.startsWith(installed), `resolved outside the consumer: ${url}`);
  done();
} finally {
  await consumer.remove();
  await api.close();
}
