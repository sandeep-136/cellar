# Cellar

A small log-structured key-value store that runs in your browser: write to a log, flush it to immutable sorted segments, compact them, and crash the store to watch the log replay. Live at **https://sandeep-136.github.io/cellar/**

## The design

- **Write path**: a put appends to a write-ahead log and lands in an in-memory table. The log is saved on every write, so a process that dies with an unflushed table still has its writes.
- **Flush**: the table is sorted by key and written as an immutable segment, and the log is emptied. Segments are never edited in place.
- **Read path**: the in-memory table first, then segments newest to oldest, each with a binary search inside it.
- **Delete**: a write of a tombstone, not a removal. The key stays hidden until compaction drops the tombstone and the values it shadows.
- **Compaction**: every segment merged into one, newest value per key, tombstones and shadowed values dropped.
- **Crash**: the page's crash button throws away everything in memory and reads the persisted state back, which is what a restarted process does.

The storage layer is injected, so the same engine runs against an in-memory adapter in the tests and IndexedDB in the page. `engine.js` has no DOM code and no dependencies.

## Tests

```
node --test test_engine.mjs
```

17 tests, no browser: put and get, missing keys, overwrites, tombstones, a put after a delete, sorted scans and prefix scans, flush emptying the log into a segment, reads falling through to the newest segment, the in-memory table shadowing an older segment, compaction keeping the newest value and dropping tombstones, compaction needing two segments, crash replay of an unflushed log, crash keeping flushed segments, reload from storage, the stats, and an empty key being refused.

## What it is not

Single-process and single-tab: two tabs would overwrite each other's state. There is no fsync contract with the browser, no checksums, no compaction policy (you press the button), no range iterators or transactions, and no concurrency control. Reads are a linear pass over segments rather than a bloom filter plus a sparse index, which is the first thing a real engine would add.

A project by Sandeep Sagar
