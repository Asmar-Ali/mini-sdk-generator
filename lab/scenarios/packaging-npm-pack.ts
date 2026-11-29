// Packaging: why the tarballs are made with pnpm. `npm pack` copies "workspace:*" into
// the published manifest, and npm cannot install it.
import assert from "node:assert/strict";
import { mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { createConsumer, ROOT, run, show, succeed } from "./packaging-support.js";
import { done } from "./support.js";

const consumer = await createConsumer("npm-pack");
try {
  const out = join(consumer.dir, "npm-packed");
  await mkdir(out);
  await succeed(run(join(ROOT, "generated/payment-sdk"), "npm", ["pack", "--pack-destination", out]));
  const [file] = await readdir(out);
  await rename(join(out, file!), join(consumer.tarballs, "payment-sdk.tgz"));

  const manifest = await succeed(run(consumer.dir, "tar", ["-xzOf", "tarballs/payment-sdk.tgz", "package/package.json"]));
  show(manifest, /sdk-runtime/);
  assert.match(manifest.output, /"@mini\/sdk-runtime": "workspace:\*"/);

  console.log("\nnpm install of that tarball:");
  const install = await consumer.install();
  show(install, /EUNSUPPORTEDPROTOCOL|workspace:/);
  assert.notEqual(install.code, 0);
  assert.match(install.output, /EUNSUPPORTEDPROTOCOL/);
  done();
} finally {
  await consumer.remove();
}
