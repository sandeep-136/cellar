/* Tests for Cellar's engine, against an in-memory storage adapter. */
import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "./engine.js";

function memoryStorage() {
  let saved = null;
  return {
    async save(state) { saved = JSON.parse(JSON.stringify(state)); },
    async load() { return saved ? JSON.parse(JSON.stringify(saved)) : null; },
    peek() { return saved; },
  };
}

async function fresh() {
  const storage = memoryStorage();
  const store = createStore(storage);
  await store.put("seed", "1");   // forces a load
  return { storage, store };
}

test("a value comes back after a put", async () => {
  const { store } = await fresh();
  await store.put("a", "hello");
  assert.equal(await store.get("a"), "hello");
});

test("a missing key is null", async () => {
  const { store } = await fresh();
  assert.equal(await store.get("nope"), null);
});

test("a later put wins", async () => {
  const { store } = await fresh();
  await store.put("a", "one");
  await store.put("a", "two");
  assert.equal(await store.get("a"), "two");
});

test("a delete hides the key", async () => {
  const { store } = await fresh();
  await store.put("a", "one");
  await store.del("a");
  assert.equal(await store.get("a"), null);
});

test("a put after a delete brings the key back", async () => {
  const { store } = await fresh();
  await store.put("a", "one");
  await store.del("a");
  await store.put("a", "three");
  assert.equal(await store.get("a"), "three");
});

test("scan is sorted and leaves tombstones out", async () => {
  const { store } = await fresh();
  await store.put("c", "3");
  await store.put("a", "1");
  await store.put("b", "2");
  await store.del("b");
  assert.deepEqual(await store.scan(), [["a", "1"], ["c", "3"], ["seed", "1"]]);
});

test("scan filters by prefix", async () => {
  const { store } = await fresh();
  await store.put("user:1", "ann");
  await store.put("user:2", "bob");
  await store.put("post:1", "hi");
  const rows = await store.scan("user:");
  assert.deepEqual(rows, [["user:1", "ann"], ["user:2", "bob"]]);
});

test("flush moves the memtable into a segment and empties the log", async () => {
  const { store } = await fresh();
  await store.put("a", "1");
  const before = store.stats();
  assert.equal(before.walEntries > 0, true);
  await store.flush();
  const after = store.stats();
  assert.equal(after.walEntries, 0);
  assert.equal(after.memtableKeys, 0);
  assert.equal(after.segments, 1);
  assert.equal(await store.get("a"), "1");
});

test("a read falls through to the newest segment", async () => {
  const { store } = await fresh();
  await store.put("a", "old");
  await store.flush();
  assert.equal(await store.get("a"), "old");
  await store.put("a", "new");
  await store.flush();
  assert.equal(await store.get("a"), "new");
});

test("the memtable shadows an older segment", async () => {
  const { store } = await fresh();
  await store.put("a", "on-disk");
  await store.flush();
  await store.put("a", "in-memory");
  assert.equal(await store.get("a"), "in-memory");
});

test("compaction keeps the newest value and drops tombstones", async () => {
  const { store } = await fresh();
  await store.put("a", "1");
  await store.put("b", "1");
  await store.flush();
  await store.put("a", "2");
  await store.del("b");
  await store.flush();
  const result = await store.compact();
  assert.equal(result.merged, 2);   // seed and a
  assert.equal(result.dropped, 3);  // the old a, the old b and b's tombstone
  const segments = await store.segments();
  assert.equal(segments.length, 1);
  assert.deepEqual(segments[0].entries.filter(([key]) => key !== "seed"), [["a", "2"]]);
  assert.equal(await store.get("b"), null);
  assert.equal(await store.get("a"), "2");
});

test("compaction needs at least two segments", async () => {
  const { store } = await fresh();
  await store.flush();
  const result = await store.compact();
  assert.equal(result.merged, 0);
});

test("a crash replays the log that was never flushed", async () => {
  const { store } = await fresh();
  await store.put("a", "logged");
  const after = await store.crash();
  assert.equal(await store.get("a"), "logged");
  assert.equal(after.memtableKeys > 0, true);
});

test("a crash keeps the segments on disk", async () => {
  const { store } = await fresh();
  await store.put("a", "flushed");
  await store.flush();
  await store.put("b", "in-the-log");
  await store.crash();
  assert.equal(await store.get("a"), "flushed");
  assert.equal(await store.get("b"), "in-the-log");
});

test("the state survives a reload from storage", async () => {
  const storage = memoryStorage();
  const first = createStore(storage);
  await first.put("k", "v");
  await first.flush();
  await first.put("k2", "v2");
  const second = createStore(storage);
  assert.equal(await second.get("k"), "v");
  assert.equal(await second.get("k2"), "v2");
});

test("stats count what is in the log and on disk", async () => {
  const { store } = await fresh();
  await store.put("a", "1");
  await store.flush();
  await store.put("b", "2");
  await store.put("b", null);          // a tombstone in the log
  const stats = store.stats();
  assert.equal(stats.segments, 1);
  assert.equal(stats.walEntries, 2);
  assert.equal(stats.liveKeys, 2);     // seed and a; b is deleted
});

test("an empty key is refused", async () => {
  const { store } = await fresh();
  await assert.rejects(() => store.put("", "x"), /a key is required/);
});
