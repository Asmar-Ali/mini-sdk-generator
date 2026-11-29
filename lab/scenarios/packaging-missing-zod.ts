// Packaging: the SDK is installed but zod cannot be resolved, as after an aggressive
// prune of a container image or an incomplete bundle.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { consumerEnv, createConsumer, show, succeed } from "./packaging-support.js";
import { done } from "./support.js";

const consumer = await createConsumer("missing-zod");
try {
  await succeed(consumer.install());
  await rm(join(consumer.dir, "node_modules/zod"), { recursive: true });
  console.log("removed node_modules/zod");

  console.log("\ntsc with skipLibCheck off:");
  const strict = await consumer.tsc("-p", ".", "--noEmit");
  show(strict, /error TS/, 3);
  assert.match(strict.output, /TS2307: Cannot find module 'zod'/);

  console.log("\ntsc with skipLibCheck on, a very common setting:");
  const skipping = await consumer.tsc("-p", ".", "--skipLibCheck");
  show(skipping, /error TS/);
  assert.equal(skipping.code, 0, skipping.output);

  console.log("\nrunning the application:");
  // The address is never contacted: loading fails first.
  const result = await consumer.node(["dist/index.js"], consumerEnv("http://127.0.0.1:9"));
  show(result, /ERR_MODULE_NOT_FOUND|Cannot find package/, 3);
  assert.match(result.output, /ERR_MODULE_NOT_FOUND/);
  assert.match(result.output, /Cannot find package 'zod'/);
  done();
} finally {
  await consumer.remove();
}
