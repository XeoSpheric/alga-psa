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

## Precompressed assets

The [lean release helper](lean-self-hosting.md) supports an optional Rust step after webpack. With `ALGA_PRECOMPRESSED_ASSETS=true` on the builder, it writes gzip and Brotli copies of compressible, content-hashed JavaScript and CSS to `server/.next/alga-static`. Package the index, compressed files and original Next build together. Only run the generator offline on the builder.

The lean production entrypoint uses a small Node HTTP handler in front of Next in the same process. It checks the build ID, looks up immutable assets by exact URL and keeps up to 4 MiB of compressed bodies per process. It prefers Brotli when the client gives both encodings equal weight. Missing or truncated files, ranges, identity requests and all application routes pass through to Next. Set `ALGA_PRECOMPRESSED_ASSETS=false` in the runtime Compose environment to disable the handler. Ordinary development and `next start` are unchanged.

### Single CPU results

The same local Community 2.1.1 ticket build supplied all 35 client scripts in each test. The host ran Node 22.22.1 and Next.js 16.4.6. The Rust 1.88 release binary took 7.12 seconds in one run to prepare 267 assets across the build, adding 5,552,387 bytes of compressed bodies plus a 17,671-byte index. This excludes Cargo compilation. All 534 copies decoded to the original file bytes.

| Metric for 35 scripts | Stock Next.js | Prebuilt gzip | Prebuilt Brotli |
| --- | ---: | ---: | ---: |
| First batch per process | 166.1 ms | 55.3 ms | 57.5 ms |
| Warm batch | 119.0 ms | 25.8 ms | 26.7 ms |
| Warm server CPU per batch | 99.3 ms | 11.3 ms | 11.3 ms |
| Response body bytes | 571,628 | 572,399 | 498,401 |
| Startup through first Next manifest response | 1.74 s | 1.65 s | 1.76 s |

The client and server shared one logical CPU on Linux over loopback. Each column shows medians across three fresh processes. Each process served a startup probe, a first batch with an empty application cache and 15 warm batches in groups of four requests. The OS file cache could already be warm. Batch times use the median and CPU uses the mean of the 15 warm samples from process user and system ticks. The first batch is decoded and verified after timing. Stock Next served gzip and some small uncompressed scripts. Prebuilt gzip cost 771 extra bytes. Brotli saved 12.8% of the body bytes.

This measures the combined effect of moving compression to the builder, bypassing Next static routing on hits and caching compressed files. It does not isolate the choice of compression language. The earlier asset benchmark used a different client and timed decompression. Repeat both modes with this script for a direct comparison. The test skips PSA initialization. It cannot predict authenticated page load time, browser rendering, or savings behind a warm CDN.

### Reproduce on an existing Community production build

Run from the repository root with Cargo and a system linker available. Change CPU 1 if needed. Repeat the three benchmark commands in order three times.

```bash
cargo test --locked --manifest-path tools/next-assets/Cargo.toml
node --test scripts/precompressed-assets.test.mjs
cargo run --release --locked --manifest-path tools/next-assets/Cargo.toml -- server/.next

taskset -c 1 env ALGA_PRECOMPRESSED_ASSETS=false BENCHMARK_ACCEPT_ENCODING='gzip, deflate, br' node scripts/benchmark-ticket-assets.mjs
taskset -c 1 env ALGA_PRECOMPRESSED_ASSETS=true BENCHMARK_ACCEPT_ENCODING=gzip node scripts/benchmark-ticket-assets.mjs
taskset -c 1 env ALGA_PRECOMPRESSED_ASSETS=true BENCHMARK_ACCEPT_ENCODING='gzip, deflate, br' node scripts/benchmark-ticket-assets.mjs
```

## Server rendering and ticket data transformation

These changes run in the shared TypeScript code and need no deployment flag. The measurements compare `a6eea590da` with this pass using Node 22.22.1 on Linux, pinned to one logical CPU. They measure separate operations. The timings overlap and should not be added together.

| Workload | Before | After |
| --- | ---: | ---: |
| Render five 100-row tables with 10 text columns | 374 ms | 226 ms |
| Render five 25-row pages from 5,000 local rows, 10 text columns | 752 ms | 148 ms |
| Peak process RSS in that paged test | 234 MiB | 111 MiB |
| Build ticket columns and call six cell renderers for 100 tickets, five times | 183 ms | 57 ms |
| Render those five ticket tables to HTML, including cell renderers | 584 ms | 366 ms |
| Format 10,000 timestamps across six locales | 1,433 ms | 189 ms |
| Mount a plain 100 × 10 table in Chromium | 126 ms | 86 ms |

The Node figures are medians of three fresh processes. Production React rendered static markup with translation and pagination controls stubbed. The paged case selects page 80 without a client sort. The ticket case uses 1,000 categories and the real title, status, priority, board, created and last activity columns. Each render starts after a microtask boundary. The timestamp test uses a single synchronous batch with UTC as the host zone. HTML and formatting digests matched across revisions. Chromium 161 measured synchronous mount and forced layout over five fresh pages. The browser fixture has no UI reflection provider.

The table computes widths and styles once per visible column. When rows are already in display order it constructs only the visible page. Local sorting still uses the full TanStack row model. Server rendering skips per-cell registration hooks. Hydration attaches the browser registrations to the same markup. Ticket columns index the category list once, and local timestamp formatters expire at the next microtask so a long-lived page can pick up a timezone change.

### Restricted ticket lists

The table below times just the response projection of 100 synthetic, already authorized rows with identical restrictions. Each figure is the median of three batches, with a fresh dependency cache per batch. The output digests matched.

| Restricted fields | Before | After |
| --- | ---: | ---: |
| None | 0.18 ms | 0.17 ms |
| `attributes.department` | 331 ms | 15 ms |
| `client_name` and `assigned_to` | 1,379 ms | 17 ms |
| `users.first_name` | 2,337 ms | 45 ms |

Each ticket still has its own authorization decision, resource check and attribute mask. Rows with exactly the same restriction paths reuse the set of dependent fields within that list response. Pages with many distinct policies will save less. The fixture excludes SQL, permission evaluation, React streaming and network time. Authenticated end-to-end latency remains unmeasured.

### Reproduce the component measurements

Run the current scripts from the repository root with the same dependencies for both revisions. Set `CHROMIUM_PATH` if Playwright needs a different Chromium executable.

```bash
for script in benchmark-self-host benchmark-ticket-redaction benchmark-table-browser; do
  taskset -c 1 node "scripts/$script.mjs" a6eea590da
  taskset -c 1 node "scripts/$script.mjs"
done
```
