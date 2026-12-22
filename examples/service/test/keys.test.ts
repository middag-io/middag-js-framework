/**
 * The comparison of a key. The time it takes is not something a test can see; what it
 * answers is, and these are the answers a careless comparison gets wrong.
 */
import { expect, test } from "vitest";
import { sameKey } from "../src/app.js";

const KEY = "test-key-SECRET-1";

test("the same key is the same key", async () => {
  await expect(sameKey(KEY, KEY)).resolves.toBe(true);
  await expect(sameKey("", "")).resolves.toBe(true);
});

test("what is nearly the key is not the key", async () => {
  const wrong = [
    // A prefix: a comparison written with `startsWith` would say yes.
    KEY.slice(0, KEY.length - 1),
    // The key and something after it.
    `${KEY}-other`,
    // The same length, one character apart, at the end.
    `${KEY.slice(0, -1)}2`,
    // The same length, one character apart, at the start.
    `X${KEY.slice(1)}`,
    "",
    " ",
    KEY.toUpperCase(),
  ];
  for (const sent of wrong) {
    await expect(sameKey(sent, KEY), sent).resolves.toBe(false);
  }
});

test("a key of a very different length is answered the same way", async () => {
  // Through the digest, both comparisons are of 32 bytes, whatever came in.
  await expect(sameKey("a", KEY)).resolves.toBe(false);
  await expect(sameKey("a".repeat(10_000), KEY)).resolves.toBe(false);
});
