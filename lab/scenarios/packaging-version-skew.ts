// Packaging: the application and the SDK disagree about the runtime version. Three ways
// it can go, using altered copies of the runtime tarball.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { consumerEnv, createConsumer, run, show, succeed } from "./packaging-support.js";
import { done, startApi } from "./support.js";

type Consumer = Awaited<ReturnType<typeof createConsumer>>;
const RUNTIME = "@mini/sdk-runtime";

/** Repacks the runtime under another version, optionally editing its files first. */
async function variantRuntime(consumer: Consumer, version: string, edit: Record<string, (text: string) => string> = {}) {
  const work = join(consumer.dir, `runtime-${version}`);
  await mkdir(work);
  await succeed(run(work, "tar", ["-xzf", join(consumer.tarballs, "runtime.tgz")]));
  const files: Record<string, (text: string) => string> = {
    ...edit,
    "package.json": (text) => JSON.stringify({ ...JSON.parse(text), version }, null, 2),
  };
  for (const [name, change] of Object.entries(files)) {
    const path = join(work, "package", name);
    const before = await readFile(path, "utf8");
    const after = change(before);
    assert.notEqual(after, before, `${name} was not changed`);
    await writeFile(path, after);
  }
  await succeed(run(join(work, "package"), "npm", ["pack", "--pack-destination", consumer.tarballs]));
  return `file:./tarballs/mini-sdk-runtime-${version}.tgz`;
}

const api = await startApi();
const consumers: Consumer[] = [];
const consumerFor = async (label: string) => {
  const consumer = await createConsumer(label);
  consumers.push(consumer);
  return consumer;
};

try {
  console.log("--- 1. the application upgrades the runtime on its own ---");
  const upgraded = await consumerFor("skew-upgrade");
  const newer = await variantRuntime(upgraded, "0.2.0");
  await upgraded.editManifest((manifest) => (manifest.dependencies[RUNTIME] = newer));
  const refused = await upgraded.install();
  show(refused, /ECONNREFUSED|requiredBy|sdk-runtime/, 4);
  // The SDK pins 0.1.0 exactly, so npm goes looking for it, and the registry is blocked.
  assert.notEqual(refused.code, 0);
  assert.match(refused.output, /requiredBy: 'node_modules\/payment-sdk'/);

  console.log("\n--- 2. two copies of the runtime in one application ---");
  const doubled = await consumerFor("skew-duplicate");
  const second = await variantRuntime(doubled, "0.2.0");
  await doubled.editManifest((manifest) => {
    manifest.dependencies[RUNTIME] = second;
    manifest.overrides = { "payment-sdk": { [RUNTIME]: "file:./tarballs/runtime.tgz" } };
  });
  await succeed(doubled.install());
  show(await succeed(run(doubled.dir, "npm", ["ls", RUNTIME])), /sdk-runtime@/);
  await doubled.write(
    "instanceof.mjs",
    `import { PaymentClient, NotFoundError as FromSdk } from "payment-sdk";
import { NotFoundError as FromRuntime } from "@mini/sdk-runtime";
const { BASE_URL: baseUrl, CLIENT_ID: clientId, CLIENT_SECRET: clientSecret } = process.env;
const client = new PaymentClient({ baseUrl, auth: { oauth2: { clientId, clientSecret } } });
const error = await client.payments.getPayment("00000000-0000-4000-8000-000000000000").catch((caught) => caught);
console.log("error.name:", error.name, error.statusCode);
console.log("instanceof NotFoundError from payment-sdk:", error instanceof FromSdk);
console.log("instanceof NotFoundError from @mini/sdk-runtime:", error instanceof FromRuntime);
`,
  );
  const identity = await succeed(doubled.node(["instanceof.mjs"], consumerEnv(api.baseUrl)));
  show(identity, /error|instanceof/);
  assert.match(identity.output, /from payment-sdk: true/);
  assert.match(identity.output, /from @mini\/sdk-runtime: false/);

  console.log("\n--- 3. the SDK is forced onto an incompatible runtime ---");
  const forced = await consumerFor("skew-forced");
  const rename = (text: string) => text.replace("function schemaFactory", "function lazySchema");
  const breaking = await variantRuntime(forced, "0.3.0", { "dist/schema.js": rename, "dist/schema.d.ts": rename });
  await forced.editManifest((manifest) => {
    manifest.dependencies[RUNTIME] = breaking;
    manifest.overrides = { [RUNTIME]: `$${RUNTIME}` };
  });
  await succeed(forced.install());
  console.log("npm install: succeeded");
  // The SDK ships declarations, which do not mention the helpers its compiled code imports.
  await succeed(forced.tsc("-p", "."));
  console.log("tsc: no errors");
  const crash = await forced.node(["dist/index.js"], consumerEnv(api.baseUrl));
  show(crash, /SyntaxError|import \{/);
  assert.match(crash.output, /does not provide an export named 'schemaFactory'/);
  done();
} finally {
  await Promise.all(consumers.map((consumer) => consumer.remove()));
  await api.close();
}
