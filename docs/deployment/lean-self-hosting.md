# Small-host deployment and measurements

See [ticket web performance](ticket-web-performance.md) for the follow-up Next.js benchmarks and builder cache settings.

Use a separate Linux amd64 builder with enough RAM for the production Next.js build. The 1 vCPU / 4 GiB target is a **runtime evaluation target**. Budget for PostgreSQL, Redis, the worker processes, file processing and the OS as well as the web server. A full-stack load test on a staging copy of the tenant is still required before a move.

## Build and stage a release

Start with the repository's prebuilt install configuration, secrets and persistent volumes for the chosen edition. Use a fresh checkout on the builder, or run the normal root npm install again after lockfile changes. The release helper installs dependencies when Nx is absent. It requires Node, npm and Docker with BuildKit and Compose 2.24.4 or later. Use the same edition and release tag on both machines.

```bash
export APP_ENV=production
export ALGA_SELF_HOST_IMAGE="local/alga:ce-$(git rev-parse --short=12 HEAD)"
# Set NEXT_PUBLIC_BASE_URL and other installation settings before building.
bash scripts/build-self-host-release.sh community
docker image save "$ALGA_SELF_HOST_IMAGE"{,-email,-workflow,-hocuspocus,-redis,-pgbouncer} |
  gzip -1 > alga-release.tar.gz
```

For Enterprise, pass `enterprise` and use an `ee-` tag. The helper produces six local images. It never pushes images or starts a deployment. The setup and volume-permissions jobs use the exact server image. The other services use suffixes on the same tag. PostgreSQL retains the pinned upstream image from the base stack.

To precompress JavaScript and CSS, install the repository's Rust 1.88 toolchain with Cargo and a linker on the builder. Set `ALGA_PRECOMPRESSED_ASSETS=true` when running `scripts/build-self-host-release.sh`. This step is opt-in so existing builders can keep using Node alone. The runtime image needs no Rust installation. See the [asset delivery measurements and reproduction steps](ticket-web-performance.md#precompressed-assets).

Transfer the archive to staging along with the matching checkout for the Compose files, bind mounts and entrypoints. Restore a backup in isolation and set the same environment values, including the **exact** image tag. Keep production email, integrations and outbound jobs isolated during testing.

```bash
docker image load -i alga-release.tar.gz
compose=(docker compose -f docker-compose.prebuilt.base.yaml
  -f docker-compose.prebuilt.ce.yaml -f docker-compose.lean.yaml)
"${compose[@]}" config --quiet
"${compose[@]}" up -d --no-build
"${compose[@]}" ps
docker stats --no-stream
```

Use the EE file for Enterprise. Check setup and migration logs before admitting traffic. Exercise ticket lists, search, edits, attachments, invoice PDFs, inbound email, scheduled work, retries and simultaneous user sessions. Measure response-time percentiles and memory during both normal traffic and bursts. Check for OOM kills, pool timeouts, event backlogs and delayed jobs. Size capacity from that evidence. Keep the old images and pre-migration backup. For rollback restore the previous tag and compatible schema, then recreate services without deleting volumes. Removing this overlay also changes image selection back to the upstream defaults.

### Tuning and fallback

- The overlay sets a 1,280 MiB V8 old-space target on the server. Native memory, young generation and subprocesses consume more. Override `ALGA_SERVER_NODE_OPTIONS` for a different heap or additional Node flags. The server tenant pool defaults to six connections here. Increase `ALGA_SERVER_POOL_MAX` if acquisitions time out.
- Direct Node startup removes the long-lived npm parents. The web container exits on a startup crash in this mode. The standard debug path is available by setting `ALGA_DIRECT_NODE_START` to `"false"` in a final override file.
- With direct startup the lean overlay uses the precompressed assets automatically when the image contains their index. Set `ALGA_PRECOMPRESSED_ASSETS=false` on the runtime host and recreate the server container to return to `next start` without rebuilding. Images without an index continue using `next start`.
- `ALGA_SHARED_JOB_POLLING` enables pg-boss readiness checks for the default pgboss schema. Workers retain a 60-second fallback poll during a database or dispatcher failure. Use the stock schedule if recovery must be faster. `ALGA_BLOCKING_EMAIL_QUEUE` enables isolated Redis BLMOVE waits. V2 rechecks delayed jobs at least once per second. Both switches default off outside this overlay.
- The build helper uses a serial server dependency pass. It skips development emulators and the separately built email service. Use the original production build script without `ALGA_SELF_HOST_BUILD` to use the normal Nx executor and its warm task cache. The serial path is intended for cold builds. Keep a persistent BuildKit cache for the Docker builders.

## Results

On Linux with Node 22.22.1, npm 10.9.11, PostgreSQL 17.12 and pg-boss 10.4.0, each measured workload ran pinned to one CPU with a 100% CPU quota, 4 GiB memory maximum and swap disabled. Other tasks ran on the host. These are component measurements. Timing and memory metrics describe the named workload only.

| Workload | Before | After |
| --- | ---: | ---: |
| Cold production dependency phase | 165.70 s | 64.26 s |
| Dependency phase peak cgroup memory | 1,443 MiB | 730 MiB |
| Format 10,000 calendar dates and amounts | 2,954 ms | 509 ms |
| Formatting process peak RSS | 101.0 MiB | 85.0 MiB |
| Validate and convert 10,000 amounts | 459 ms | 32.5 ms |
| Render five 100-row, 10-column tables | 1,067 ms | 519 ms |
| Rendering process peak RSS | 153.9 MiB | 135.0 MiB |
| HTML per 1,000-cell table, uncompressed | 994,112 bytes | 393,125 bytes |
| Job header query, 100k completed rows | 41.67 ms | 1.03 ms |
| Job header query, 1M completed rows | 409.80 ms | 0.82 ms |
| 100 idle job queues over 61 seconds | 3,047 SQL calls | 161 SQL calls |
| Idle polling CPU time, Node and PostgreSQL combined | 4.15 s | 0.36 s |
| Three minimal Node processes and launchers, total PSS | 127.0 MiB | 52.0 MiB |

Both one-core Community build attempts exhausted the 3,072 MiB JavaScript heap during webpack compilation. The original ran for 696 seconds and the tuned attempt for 560 seconds. Neither produced a release, so those durations cannot measure end-to-end build speed. Dependency timing excludes npm installation, assemblyscript, webpack and image assembly. The clean comparison used the same source tree and installed dependencies for both paths, cleared build outputs and Nx state between runs and disabled Nx task caching. Docker socket access was unavailable. The CE and EE Compose merges passed configuration validation, but image assembly, Docker layer reuse and live stack memory have not been verified.

The database benchmark uses a small active set and a growing completed history, with tenant, retirement and failure-window checks. It compares the original full aggregation to the indexed activity query. A tenant with many active or failed jobs will see different results. Both polling modes delivered a probe job within a second in this run. One probe per mode gives no latency distribution. The launch test isolates wrapper cost with three idle stand-in processes. The table fixture checks all cells, stubs translation and paging, and measures server rendering. Actual compressed network size, browser hydration and real-user latency still need measurement.

## Reproduce

Run from the root after installing dependencies. Pin to an available CPU and run each command in its own constrained scope. For example, on a systemd host with user cgroup delegation, prefix each command with `systemd-run --user --scope -p CPUQuota=100% -p MemoryMax=4G -p MemorySwapMax=0 taskset -c 1`. Put the test database in the same scope for combined CPU figures.

```bash
node scripts/benchmark-self-host.mjs d7a10e132d
node scripts/benchmark-self-host.mjs
node scripts/benchmark-node-launch.mjs

# Use an isolated test PostgreSQL cluster. The activity fixture creates a private schema.
# Set LEGACY_TRACKER_TEST_DATABASE_URL to the test database URL.
node_modules/.bin/vitest run --config scripts/vitest.job-activity.config.ts --maxWorkers=1

# Set PGHOST, PGPORT, PGUSER and credentials for a test role with CREATEDB.
# BENCHMARK_CPU_STAT optionally points to the enclosing cgroup's cpu.stat.
node scripts/benchmark-job-polling.mjs

# Use separate fresh copies with the same installed dependencies for these two commands.
env NODE_ENV=production NX_DAEMON=false NX_SKIP_NX_CACHE=true npx nx build-deps server
env NODE_ENV=production NX_DAEMON=false NX_SKIP_NX_CACHE=true node scripts/build-self-host-deps.mjs
```

Use the median of three fresh processes for formatting, rendering and launcher results. Compare the formatting digests across revisions. The job benchmark reports the median of 15 queries after a warmup. The polling and cold dependency measurements each use one run per mode.
