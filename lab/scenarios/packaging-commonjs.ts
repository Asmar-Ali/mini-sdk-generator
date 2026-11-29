// Packaging: a CommonJS consumer of an ESM-only SDK (D11). Whether it works depends on
// the Node version and on the TypeScript module setting.
import assert from "node:assert/strict";
import { createConsumer, show, succeed } from "./packaging-support.js";
import { done } from "./support.js";

const consumer = await createConsumer("commonjs");
try {
  await succeed(consumer.install());
  await consumer.write(
    "consumer.cjs",
    `const { PaymentClient } = require("payment-sdk");\nconsole.log("require() gave PaymentClient:", typeof PaymentClient);\n`,
  );
  await consumer.write(
    "dynamic.cjs",
    `import("payment-sdk").then(({ PaymentClient }) => console.log("import() gave PaymentClient:", typeof PaymentClient));\n`,
  );
  await consumer.write("consumer.cts", `import { PaymentClient } from "payment-sdk";\nconsole.log(typeof PaymentClient);\n`);

  console.log(`\nrequire() on Node ${process.versions.node}:`);
  const current = await consumer.node(["consumer.cjs"]);
  show(current, /PaymentClient|ERR_/);
  // Node can require() ES modules from 22.12 on, without a flag.
  if (process.features.require_module) assert.match(current.output, /require\(\) gave PaymentClient: function/);
  else assert.match(current.output, /ERR_REQUIRE_ESM/);

  console.log("\nrequire() with that feature off, as on Node 22.0 to 22.11:");
  const older = await consumer.node(["--no-experimental-require-module", "consumer.cjs"]);
  show(older, /ERR_REQUIRE_ESM/, 2);
  assert.match(older.output, /ERR_REQUIRE_ESM/);

  console.log("\nworkaround, dynamic import() with the feature still off:");
  const dynamic = await succeed(consumer.node(["--no-experimental-require-module", "dynamic.cjs"]));
  show(dynamic, /PaymentClient/);

  for (const [module, resolution, compiles] of [
    ["node16", "node16", false],
    ["node18", "node16", false],
    ["node20", "node16", true],
    ["nodenext", "nodenext", true],
  ] as const) {
    console.log(`\ntsc on a CommonJS file, --module ${module}:`);
    const result = await consumer.tsc(
      ...["--noEmit", "--strict", "--target", "es2023", "--types", "node"],
      ...["--module", module, "--moduleResolution", resolution, "consumer.cts"],
    );
    show(result, /error TS/, 2);
    if (compiles) assert.equal(result.code, 0, result.output);
    else assert.match(result.output, /TS1479/);
  }
  done();
} finally {
  await consumer.remove();
}
