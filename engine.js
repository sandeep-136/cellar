/* Cellar: a small log-structured key-value store.
 *
 * Writes land in a write-ahead log. The log is replayed into a memtable, and
 * flushing turns the memtable into an immutable sorted segment on "disk".
 * Reads check the memtable first, then the newest segment back to the oldest.
 * Compaction merges segments, dropping superseded values and tombstones.
 *
 * Storage is injected, so the same engine runs against an in-memory adapter in
 * the tests and IndexedDB in the page.
 */

const TOMBSTONE = null;

export function createStore(storage, options = {}) {
  const state = { wal: [], segments: [], nextSegmentId: 1, ops: 0 };
  let memtable = new Map();
  let loaded = false;

  async function persist() {
    await storage.save(JSON.parse(JSON.stringify(state)));
  }

  function replayWal() {
    memtable = new Map();
    for (const entry of state.wal) memtable.set(entry.key, entry.value);
  }

  async function load() {
    const saved = await storage.load();
    if (saved) {
      state.wal = saved.wal || [];
      state.segments = saved.segments || [];
      state.nextSegmentId = saved.nextSegmentId || 1;
      state.ops = saved.ops || 0;
    }
    replayWal();
    loaded = true;
  }

  async function ready() {
    if (!loaded) await load();
  }

  function segmentLookup(key) {
    for (let index = state.segments.length - 1; index >= 0; index -= 1) {
      const segment = state.segments[index];
      const found = binarySearch(segment.entries, key);
      if (found !== -1) return segment.entries[found][1];
    }
    return undefined;
  }

  async function put(key, value) {
    await ready();
    if (!key) throw new Error("a key is required");
    state.wal.push({ key, value });
    state.ops += 1;
    memtable.set(key, value);
    await persist();
    return { key, value };
  }

  async function del(key) {
    await ready();
    state.wal.push({ key, value: TOMBSTONE });
    state.ops += 1;
    memtable.set(key, TOMBSTONE);
    await persist();
    return { key, deleted: true };
  }

  async function get(key) {
    await ready();
    if (memtable.has(key)) {
      const value = memtable.get(key);
      return value === TOMBSTONE ? null : value;
    }
    const found = segmentLookup(key);
    if (found === undefined || found === TOMBSTONE) return null;
    return found;
  }

  function mergedEntries() {
    const merged = new Map();
    for (const segment of state.segments) {
      for (const [key, value] of segment.entries) merged.set(key, value);
    }
    for (const [key, value] of memtable) merged.set(key, value);
    const out = [];
    for (const [key, value] of merged) {
      if (value !== TOMBSTONE) out.push([key, value]);
    }
    out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return out;
  }

  async function scan(prefix = "") {
    await ready();
    return mergedEntries().filter(([key]) => key.startsWith(prefix));
  }

  async function flush() {
    await ready();
    if (!memtable.size) return { flushed: 0 };
    const entries = [...memtable.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    state.segments.push({ id: state.nextSegmentId, entries, writtenAt: Date.now() });
    state.nextSegmentId += 1;
    state.wal = [];
    memtable = new Map();
    await persist();
    return { flushed: entries.length };
  }

  async function compact() {
    await ready();
    if (state.segments.length < 2) return { merged: 0 };
    const merged = new Map();
    for (const segment of state.segments) {
      for (const [key, value] of segment.entries) merged.set(key, value);
    }
    const entries = [...merged.entries()]
      .filter(([, value]) => value !== TOMBSTONE)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const dropped = state.segments.reduce((total, segment) => total + segment.entries.length, 0) - entries.length;
    state.segments = [{ id: state.nextSegmentId, entries, writtenAt: Date.now() }];
    state.nextSegmentId += 1;
    await persist();
    return { merged: entries.length, dropped };
  }

  /* Throw away everything in memory and read the persisted state back, which is
     what a process that died would do on the next start. */
  async function crash() {
    loaded = false;
    memtable = new Map();
    state.wal = [];
    state.segments = [];
    state.nextSegmentId = 1;
    state.ops = 0;
    await load();
    return stats();
  }

  function stats() {
    const segmentEntries = state.segments.reduce((total, segment) => total + segment.entries.length, 0);
    const tombstones = state.segments.reduce(
      (total, segment) => total + segment.entries.filter(([, value]) => value === TOMBSTONE).length, 0);
    return {
      walEntries: state.wal.length,
      memtableKeys: memtable.size,
      segments: state.segments.length,
      segmentEntries,
      tombstones,
      liveKeys: mergedEntries().length,
      ops: state.ops,
    };
  }

  return {
    put, del, get, scan, flush, compact, crash, stats,
    async segments() {
      await ready();
      return state.segments.map((segment) => ({
        id: segment.id, entries: segment.entries.map(([key, value]) => [key, value]), writtenAt: segment.writtenAt,
      }));
    },
    async wal() {
      await ready();
      return state.wal.map((entry) => ({ ...entry }));
    },
    async dump() {
      await ready();
      return JSON.parse(JSON.stringify(state));
    },
  };
}

function binarySearch(entries, key) {
  let low = 0;
  let high = entries.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const [midKey] = entries[mid];
    if (midKey === key) return mid;
    if (midKey < key) low = mid + 1;
    else high = mid - 1;
  }
  return -1;
}
