import assert from "node:assert/strict";
import test from "node:test";

import { BrowserIdleLifecycle } from "../src/browser/idle-lifecycle.js";

const delay = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

test("closes the browser after the configured idle interval", async () => {
  let closeCount = 0;
  const lifecycle = new BrowserIdleLifecycle(10, async () => {
    closeCount += 1;
  });

  const value = await lifecycle.run(async () => "done");
  assert.equal(value, "done");
  assert.equal(closeCount, 0);

  await delay(30);
  assert.equal(closeCount, 1);
});

test("does not close while a browser operation is active", async () => {
  let closeCount = 0;
  let finishOperation: (() => void) | undefined;
  const lifecycle = new BrowserIdleLifecycle(10, async () => {
    closeCount += 1;
  });

  const operation = lifecycle.run(
    () =>
      new Promise<void>((resolve) => {
        finishOperation = resolve;
      }),
  );

  await delay(25);
  assert.equal(closeCount, 0);
  finishOperation?.();
  await operation;
  await delay(25);
  assert.equal(closeCount, 1);
});

test("a new operation waits for an in-progress idle close", async () => {
  let finishClose: (() => void) | undefined;
  const events: string[] = [];
  const lifecycle = new BrowserIdleLifecycle(
    5,
    () =>
      new Promise<void>((resolve) => {
        events.push("close-start");
        finishClose = () => {
          events.push("close-end");
          resolve();
        };
      }),
  );

  await lifecycle.run(async () => undefined);
  await delay(15);
  assert.deepEqual(events, ["close-start"]);

  const next = lifecycle.run(async () => {
    events.push("operation");
  });
  await delay(5);
  assert.deepEqual(events, ["close-start"]);
  finishClose?.();
  await next;
  assert.deepEqual(events, ["close-start", "close-end", "operation"]);
});
