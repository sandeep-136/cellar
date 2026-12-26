/* Cellar's page: the same engine as the tests, with IndexedDB as its storage. */

import { createStore } from "./engine.js";

const view = document.getElementById("view");
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const events = [];
let store = null;
let busy = false;

function idbStorage() {
  let db = null;
  const open = () => new Promise((resolve, reject) => {
    const request = indexedDB.open("cellar", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("state");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = async (mode, run) => {
    db = db || await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("state", mode);
      const request = run(transaction.objectStore("state"));
      transaction.oncomplete = () => resolve(request && request.result);
      transaction.onerror = () => reject(transaction.error);
    });
  };
  return {
    save: (state) => tx("readwrite", (objectStore) => objectStore.put(state, "snapshot")),
    load: () => tx("readonly", (objectStore) => objectStore.get("snapshot")),
  };
}

function note(text, kind = "") {
  const at = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  events.unshift({ at, text, kind });
  if (events.length > 14) events.pop();
}

function playground() {
  return `<h1>A key-value store you can watch work</h1>
    <p class="lede">Every write goes to a log. Flushing turns the log into an immutable sorted segment. Compaction merges segments and drops what nothing needs any more. Crash it and the log is replayed on the way back up.</p>
    <div class="panel">
      <div class="row2">
        <div><label for="key">Key</label><input id="key" placeholder="user:1" autocomplete="off"></div>
        <div><label for="value">Value</label><input id="value" placeholder="ann" autocomplete="off"></div>
      </div>
      <div class="actions">
        <button id="put">Put</button>
        <button id="get" class="ghost">Get</button>
        <button id="del" class="ghost">Delete</button>
        <button id="clear-form" class="ghost">Clear</button>
      </div>
    </div>
    <div class="panel"><h3>What just happened</h3><ul class="log" id="events"></ul></div>
    <div class="panel"><h3>Live keys <span class="muted" id="count"></span></h3><div id="data"></div></div>
    <p class="stamp"><a href="#/internals">open the internals</a> &middot; <a href="#/method">how it works, and what it is not</a></p>`;
}

function internals(stats, segments, wal) {
  const segRows = segments.length
    ? segments.map((segment) => `<tr><td class="mono">#${segment.id}</td>
        <td class="mono">${segment.entries.length}</td>
        <td class="mono">${esc(segment.entries.slice(0, 6).map(([k, v]) => `${k}=${v === null ? "∅" : v}`).join(", "))}${segment.entries.length > 6 ? " …" : ""}</td></tr>`).join("")
    : `<tr><td colspan="3" class="muted">No segments yet. Flush the log to write one.</td></tr>`;
  const walRows = wal.length
    ? wal.slice(-12).map((entry) => `<tr><td class="mono">${esc(entry.key)}</td>
        <td class="mono">${entry.value === null ? '<span class="pill tomb">delete</span>' : esc(entry.value)}</td></tr>`).join("")
    : `<tr><td colspan="2" class="muted">The log is empty.</td></tr>`;
  return `<a class="back" href="#/">&larr; back to the store</a>
    <h1>Inside the store</h1>
    <p class="lede">The log is what survives a crash; segments are what survives a flush. Compaction is the only thing that ever removes data from disk.</p>
    <div class="grid">
      <div class="stat"><b>${stats.walEntries}</b><span>entries in the log</span></div>
      <div class="stat"><b>${stats.segments}</b><span>segments on disk</span></div>
      <div class="stat"><b>${stats.liveKeys}</b><span>live keys</span></div>
      <div class="stat"><b>${stats.segmentEntries}</b><span>entries on disk</span></div>
    </div>
    <div class="actions">
      <button id="flush">Flush the log</button>
      <button id="compact" class="ghost">Compact segments</button>
      <button id="crash" class="danger">Crash and recover</button>
    </div>
    <p class="stamp" id="op-note">${stats.tombstones} tombstone${stats.tombstones === 1 ? "" : "s"} on disk &middot; ${stats.ops} writes since this store was created</p>
    <div class="panel"><h3>Segments</h3>
      <table><thead><tr><th>segment</th><th>entries</th><th>contents</th></tr></thead><tbody>${segRows}</tbody></table>
    </div>
    <div class="panel"><h3>Write-ahead log (last 12)</h3>
      <table><thead><tr><th>key</th><th>value</th></tr></thead><tbody>${walRows}</tbody></table>
    </div>
    <div class="panel"><h3>What just happened</h3><ul class="log" id="events"></ul></div>
    <p class="stamp"><a href="#/method">how it works, and what it is not</a></p>`;
}

function method() {
  return `<a class="back" href="#/">&larr; back to the store</a>
    <h1>How it works, and what it is not</h1>
    <div class="method">
    <ul>
      <li><b>Write path</b>: a put appends to the write-ahead log and lands in an in-memory table. The log is saved on every write, so a process that dies with an unflushed table still has its writes.</li>
      <li><b>Flush</b>: the in-memory table is sorted by key and written as an immutable segment; the log is emptied. Segments are never edited in place.</li>
      <li><b>Read path</b>: the in-memory table first, then segments from newest to oldest, with a binary search inside each one.</li>
      <li><b>Delete</b>: a delete is a write of a tombstone, not a removal. The key stays hidden until compaction drops the tombstone and every value it shadows.</li>
      <li><b>Compaction</b>: every segment is merged into one, newest value wins per key, tombstones and shadowed values are dropped. This is a full merge, which is fine at this size and wrong at a large one.</li>
      <li><b>Crash</b>: the button throws away everything in memory and reads the persisted state back, which is what a restarted process does. Writes that reached the log come back; nothing else would have.</li>
    </ul>
    <p><b>What it is not.</b> It is single-process and single-tab: two tabs would overwrite each other's state. There is no fsync contract with the browser, no checksums, no compaction policy (you press the button), no range iterators or transactions, and no concurrency control. Reads are a linear pass over segments rather than a bloom filter plus a sparse index, which is the part a real engine would do first.</p>
    <p>17 tests run the engine against an in-memory adapter with no browser: put and get, overwrites, tombstones, prefix scans, flush and fall-through to segments, memtable shadowing, compaction keeping the newest value and dropping tombstones, crash replay of an unflushed log, reload from storage, stats, and an empty key being refused.</p>
    </div>`;
}

function renderEvents() {
  const list = document.getElementById("events");
  if (!list) return;
  list.innerHTML = events.length
    ? events.map((event) => `<li><time>${esc(event.at)}</time><span>${esc(event.text)}</span></li>`).join("")
    : `<li class="muted">Nothing yet. Put a key.</li>`;
}

async function renderData() {
  const rows = await store.scan();
  const box = document.getElementById("data");
  if (!box) return;
  document.getElementById("count").textContent = `(${rows.length})`;
  box.innerHTML = rows.length
    ? `<table><thead><tr><th>key</th><th>value</th></tr></thead><tbody>${rows.map(([k, v]) => `<tr><td class="mono">${esc(k)}</td><td class="mono">${esc(v)}</td></tr>`).join("")}</tbody></table>`
    : `<p class="muted">Nothing stored yet.</p>`;
}

async function paint() {
  const hash = location.hash.replace(/^#/, "") || "/";
  if (hash === "/internals") {
    document.title = "Inside the store · Cellar";
    const [stats, segments, wal] = [store.stats(), await store.segments(), await store.wal()];
    view.innerHTML = internals(stats, segments, wal);
    renderEvents();
    wireInternals();
  } else if (hash === "/method") {
    document.title = "How it works · Cellar";
    view.innerHTML = method();
  } else {
    document.title = "Cellar · a key-value store you can watch work";
    view.innerHTML = playground();
    renderEvents();
    wirePlayground();
    await renderData();
  }
  window.scrollTo(0, 0);
}

async function guard(action) {
  if (busy) return;
  busy = true;
  try {
    await action();
  } catch (error) {
    note(`error: ${error.message}`, "bad");
  } finally {
    busy = false;
  }
}

function wirePlayground() {
  const key = () => document.getElementById("key").value.trim();
  document.getElementById("put").addEventListener("click", () => guard(async () => {
    if (!key()) return note("a key is required");
    const value = document.getElementById("value").value;
    await store.put(key(), value);
    note(`put ${key()} = ${value} (logged, in memory)`);
    await renderData();
    renderEvents();
  }));
  document.getElementById("del").addEventListener("click", () => guard(async () => {
    if (!key()) return note("a key is required");
    await store.del(key());
    note(`delete ${key()} (a tombstone, written to the log)`);
    await renderData();
    renderEvents();
  }));
  document.getElementById("get").addEventListener("click", () => guard(async () => {
    const value = await store.get(key());
    note(value === null ? `${key()} is not there` : `${key()} = ${value}`);
    renderEvents();
  }));
  document.getElementById("clear-form").addEventListener("click", () => {
    document.getElementById("key").value = "";
    document.getElementById("value").value = "";
  });
}

function wireInternals() {
  document.getElementById("flush").addEventListener("click", () => guard(async () => {
    const result = await store.flush();
    note(result.flushed ? `flushed ${result.flushed} entries into a new segment` : "nothing in the log to flush");
    await paint();
  }));
  document.getElementById("compact").addEventListener("click", () => guard(async () => {
    const result = await store.compact();
    note(result.merged ? `compacted into ${result.merged} entries, dropped ${result.dropped}` : "one segment is not worth compacting");
    await paint();
  }));
  document.getElementById("crash").addEventListener("click", () => guard(async () => {
    const stats = await store.crash();
    note(`crashed and recovered: ${stats.walEntries} log entries replayed, ${stats.segments} segments read back`);
    await paint();
  }));
}

async function boot() {
  store = createStore(idbStorage());
  const stats = store.stats();
  note(`store opened with ${stats.liveKeys} live keys`);
  window.addEventListener("hashchange", paint);
  await paint();
}

boot();
