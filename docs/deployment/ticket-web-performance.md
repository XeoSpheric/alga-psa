# Ticket list performance on a small host

These measurements compare the Community web application at `ca9dbde73d` with the next pass on `feature/lean-self-hosting`. They isolate parts of opening and using the ticket list. They do not establish authenticated page latency, capacity for concurrent technicians or total RAM for a running PSA. Docker was unavailable on the benchmark machine.

## Results

The single-core runs used a Linux cgroup limited to one logical CPU, 4 GiB of memory and no swap. The browser, database and web server ran in separate tests. Other work on the machine can affect filesystem and CPU timings.

| Operation | Before | After |
| --- | ---: | ---: |
| Render 100 rows × 10 text columns in Chromium | 172.2 ms | 127.9 ms |
| Re-render with unchanged data | 13.7 ms | 4.6 ms |
| Change one cell | 15.1 ms | 7.2 ms |
| Construct and serialize ticket props in the tag fixture | 79.55 ms | 0.20 ms |
| Initial JSON in that fixture | 2,240,534 B | 3,859 B |
| Five reference tables on local PostgreSQL | 2.91 ms | 2.78 ms |
| Rebuild 25 production dependencies, warm checkout | 31.83 s | 17.04 s |

- **Browser** — Chromium 161, production React, median of 15 fresh pages per revision across three runs. Each page timed synchronous rendering and forced layout for 15 pairs of updates. Translation and pagination were stubbed. A custom renderer returning new elements still gets fresh props.
- **Tag fixture** — 25 visible tickets, 20 tag definitions, one visible assignment and 10,000 assignments in PostgreSQL 17. The old all-tags action used a real temporary-table join. Other actions used the page's test doubles. The median of 11 iterations after warm-up includes JSON serialization. JSON omits the contents of promises, which travel later in the real React stream. This explains why these bytes cannot predict the complete network response.
- **Reference reads** — median of 31 iterations after warm-up. Five temporary tables with 100 rows each, one connection. The warm path checks row versions in one query and clones the result. The local saving was small. Real costs depend on database distance and table size.
- **Dependency build** — mean of two warm runs in each configuration, with Nx graph data available. The old runner took 33.66 and 30.00 s. Reusing a single compiler with no package stamps took 23.13 s. With 19 verified packages reused, the runs took 17.38 and 16.69 s. All 1,921 files under the measured output directories matched by SHA-256.

## Production build and delivery

Next.js 16.4.6 used webpack, two cores, a 6 GiB cgroup with swap disabled and a 4,608 MiB V8 heap. Each variant built only the Community ticket route in a new directory. The setup excluded package builds and dependency installation. Each production build ran once, so the figures include host and filesystem variation.

| Metric | Before | After |
| --- | ---: | ---: |
| Complete route build | 6 min 6.37 s | 5 min 16.18 s |
| Webpack compilation reported by Next | 4.1 min | 4.7 min |
| Largest process RSS during build | 4.48 GiB | 4.29 GiB |
| Ticket client JavaScript chunks | 47 | 37 |
| Ticket client JavaScript, gzip | 1,085,950 B | 671,754 B |
| Route and layout JavaScript, gzip | 1,380,534 B | 1,026,017 B |
| Route CSS, gzip | 125,925 B | 89,866 B |
| Fonts listed for preload | 392,644 B | 352,240 B |
| Next.js process ready | 532 ms | 532 ms |
| Serve ticket client JavaScript locally | 296.68 ms | 196.00 ms |
| Web server RSS before asset requests | 148.57 MiB | 148.84 MiB |
| Web server RSS after asset requests | 240.82 MiB | 198.66 MiB |

The shorter build came from overlapping dependency tracing with the client build. Webpack compilation alone slowed down. An intermediate run with sequential tracing, before moving the last two filter lookups into the stream, took 6 min 37.53 s. Parallel traces now default on for multi-core Community self-host builds. Set `NEXT_PARALLEL_SERVER_BUILD_TRACES=0` to disable them if a larger build runs out of memory. The flag remains opt-in for Enterprise and single-core builders.

The asset figures come from unique files in the client-reference manifest, compressed individually. The route and layout total includes the ticket client. These totals overlap. Deferred chunks still download on first use.

The last four rows use one core and 4 GiB. The server served all ticket client scripts in batches of four over loopback with gzip. Results use the median of three process launches per version, each with one warm-up and five measured batches. Readiness is measured from spawning Node to Next's ready message. The server used the test switch to skip PSA initialization. RSS is a process snapshot, not a peak or a full-stack measurement. Idle memory was essentially unchanged.

## Operating the changes

- Keep building releases on a separate builder. The [deployment guide](lean-self-hosting.md) documents earlier full builds that exhausted a 3 GiB heap. The small-host runtime needs a separate staging test with PostgreSQL, Redis, workers and a representative tenant.
- The ticket page reads only the visible ticket mappings, batches preferences and passes the server's current form options directly to the dashboard. The row picker requests authorized tag definitions on first use. Locations and contact groups stream separately from board counts and identities. Drawers, bulk actions and printing load when opened. A first open may require downloading code.
- The lean overlay enables `ALGA_TICKET_REFERENCE_CACHE=true` for standalone PostgreSQL. Set it to `false` for distributed databases, or to compare against uncached reads. Authorization, users, ticket rows and tags stay live. The process keeps at most 64 entries of up to 256 KiB each by serialized size. Filter data expires in five minutes and tenant display settings in ten. The lookup checks visible PostgreSQL row versions on each read, including edits from other processes. Filter entries are separated by tenant and readable board set. The cache does not need Redis.
- Public fonts and images may stay fresh for one day and revalidate in the background for seven more. Use a new URL for an urgent replacement. Next serves gzip when requested. The optional monospace face loads when needed.
- Retain the builder's package output directories and `.nx/self-host/packages` between builds. The shared unbundled preset verifies source, compiler settings, lockfile, runtime, edition and outputs before reuse. Removing the stamp directory forces a rebuild. Other package configurations still use separate processes.

## Reproduce

Use the same Node 22 installation, locked dependencies and edition on both revisions. Build the invoice templates and production dependencies before running the targeted Next build. Set build-only secrets and the edition as in `scripts/build-production-server.sh`. Run the following from the repository root. Change the CPU number if CPU 1 is unavailable.

```bash
run_limited() {
  systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 -p CPUQuota=100% \
    taskset -c 1 /usr/bin/time -v "$@"
}
run_limited node scripts/benchmark-table-browser.mjs ca9dbde73d
run_limited node scripts/benchmark-table-browser.mjs
node --test scripts/self-host-package-cache.test.mjs
run_limited env NODE_ENV=production EDITION=ce NEXT_PUBLIC_EDITION=community \
  node scripts/build-self-host-deps.mjs

(cd server && systemd-run --user --scope -q -p MemoryMax=6G -p MemorySwapMax=0 -p CPUQuota=200% \
  taskset -c 2,3 /usr/bin/time -v env USE_PREBUILT=true NEXT_BUILD_CPUS=2 MALLOC_ARENA_MAX=2 \
  ALGA_SELF_HOST_BUILD=1 NODE_OPTIONS=--max-old-space-size=4608 NEXT_TELEMETRY_DISABLED=1 \
  ../node_modules/.bin/next build --webpack --debug-build-paths app/msp/tickets/page.tsx)
node scripts/measure-ticket-build.mjs server/.next
run_limited node scripts/benchmark-ticket-assets.mjs
```

The browser script accepts `CHROMIUM_PATH`. The asset script accepts a checkout path and uses localhost port 17836 by default. Use `BENCHMARK_PORT` to change the port. It sets `E2E_SKIP_APP_INIT=true` and a 1,280 MiB Node heap for this isolated test only.

The original baseline used the default sequential traces. To repeat it with the current configuration, add `NEXT_PARALLEL_SERVER_BUILD_TRACES=0`.

For the opt-in fixtures, set `PGHOST`, `PGPORT`, `PGUSER` and `PGDATABASE` for disposable PostgreSQL. The benchmark used a local socket and no parallel query workers. The fixtures create temporary tables. For a historical comparison transplant the benchmark test block to the old page test, retaining the old action mocks.

```bash
export BENCHMARK_TICKET_PAGE=1
(cd packages/tickets && run_limited ../../node_modules/.bin/vitest run ticketReferenceCache --maxWorkers=1)
(cd server && run_limited ../node_modules/.bin/vitest run src/test/unit/app/msp/tickets/page.initialBoard.test.tsx --maxWorkers=1)
```
