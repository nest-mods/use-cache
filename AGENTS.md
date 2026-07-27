# Repository Guidelines

## Project scope

This repository publishes the Redis-backed NestJS 11 library
`@nest-mods/use-cache`. Keep changes focused on the library, its Deno BDD tests,
documentation, packaging, and release automation.

The main implementation areas are:

- `src/index.ts`: the public package entry point and export boundary;
- `src/use-cache.module.ts`: synchronous and asynchronous Nest registration;
- `src/cache.service.ts`: the historical static cache API;
- `src/cache-key.ts`: the internal versioned default-key protocol;
- `src/use-cache.decorator.ts`: method-result caching behavior;
- `test/unit/`: isolated service and decorator tests;
- `test/integration/`: real Nest and Redis integration tests.

## Toolchain and dependencies

- Use Node.js 24 or newer and Deno 2.9.3, matching the GitHub workflows.
- Deno owns dependency installation, tasks, formatting, linting, checking, and
  tests. TypeScript 5.9.3 `tsc` owns only the ESM/CommonJS package build.
- Prefer Deno task dependencies and quoted wildcard groups such as `build:*` and
  `test:*` over manually chaining related `deno task` invocations. Keep
  destructive prerequisites such as `clean` ordered before parallel work.
- `package.json` is the dependency manifest and `deno.lock` is the only root
  dependency lock file. Do not add npm, pnpm, or Yarn lock files.
- `@nestjs/cache-manager`, `cache-manager`, `@keyv/redis`, and `keyv` are
  runtime dependencies because the package owns cache and Redis store
  construction. Consumers must not need to install those implementation packages
  or construct a Keyv store themselves.
- Keep `@nestjs/common`, `@nestjs/core`, and version-agnostic `reflect-metadata`
  as peers. `rxjs` is needed only by the Nest development/test stack here and is
  not part of this package's peer contract.
- Restore dependencies with `deno install --frozen`. Do not use `npm install`
  for routine root-project setup.
- Keep npm and Deno on their default registries when resolving dependencies.
  Never commit mirror registry URLs to `deno.lock` or repository config.
- Preserve the TypeScript 5.9 dual-output build and Node.js 24 engine
  requirement. Do not add an experimental TypeScript 7 task without a separate
  compatibility decision.
- Production source may use npm bare specifiers. Keep JSR imports confined to
  tests and Deno-only tooling.

## Public API and behavior

- Keep public exports explicit in `src/index.ts`. Do not expose internal
  subpaths or the metadata-copy helper.
- The supported root exports are `UseCacheModule`, its two option types,
  `CacheService`, `UseCache`, and `UseCacheOptions`.
- Keep `UseCacheModule` Redis-only and global through `@Global()`; do not expose
  an `isGlobal` option.
- `UseCacheModuleOptions` exposes only optional `host`, optional `port`,
  required `namespace`, and optional `ttl`. Preserve defaults of `127.0.0.1`,
  `6379`, and `5 seconds`; reject blank namespaces and Redis glob metacharacters
  so namespace-scoped `SCAN` cannot cross prefixes.
- Construct exactly one `@keyv/redis` store internally. Keep
  `keyPrefixSeparator: ':'`, `useUnlink: true`, the five-second connection
  timeout, and fail-closed Redis/Keyv error handling internal rather than
  exposing Keyv or cache-manager store options.
- Preserve explicit error propagation workarounds for current upstream behavior:
  Redis clear errors must become rejections, and reads must use the single Keyv
  store because cache-manager otherwise converts read failures into misses.
- `forRootAsync()` may expose only Nest `imports`, `inject`, and a `useFactory`
  that returns the simplified Redis options. Do not depend on `@nestjs/config`
  or assume a configuration key.
- Preserve the static `CacheService.cacheGet`, `cacheSet`, `cacheDel`, and
  `cacheReset` methods, including their initialization-time no-op behavior.
- Preserve the versioned default decorator key protocol, the module-level
  default five-second TTL, decorator TTL override precedence, and numeric TTL
  values in milliseconds.
- Treat only `null` and `undefined` as misses or skipped writes. `false`, `0`,
  and the empty string are valid cache values.
- Keep `filter` as a complete cache bypass, preserve method `this` and
  arguments, and copy Reflect metadata to wrapped methods.
- Propagate backend and decorated-method failures. Do not silently introduce
  fail-open behavior or single-flight caching.
- Any public behavior change requires focused BDD coverage and a README update.
- Keep the default key as
  `ClassName#methodName:v1:<22-character Base64URL MD5 digest>`. Custom `getId`
  suffixes remain unhashed and bypass the internal builder completely.
- v1 uses typed, length-delimited canonical encoding with exact UTF-16 code
  units. Object keys sort by code unit; Array, Map, and Set order remains
  significant; sparse holes and explicit `undefined` remain distinct. Never call
  `JSON.stringify`, `toJSON`, getters, or setters to build a default key.
- Preserve v1's 64 KiB exact budget, 16 KiB head/tail, 32 seeded 1 KiB middle
  samples, depth 64, 4096 Object/Map/Set entry limits, and 32768 global
  work-unit limit. Sampling remains approximate and must warn once per decorated
  method without including argument data. Count value/container nodes, present
  entries, and indexed Buffer/typed-array elements; ArrayBuffer/DataView bytes
  remain random-access leaves.
- Reject unsupported or over-limit values with a path-aware `TypeError` that
  directs callers to `UseCache({ getId })`. Any post-v1 change to canonical
  bytes, type tags, sampling, or identity-affecting limits requires v2.

## Verification

Start with the smallest relevant BDD test, then run the complete suite before a
push or pull request:

```bash
deno install --frozen
deno fmt --check
deno lint --quiet
deno task check
deno task build
deno task test:unit
deno task test:integration
deno task performance
git diff --check
```

- Unit tests use `@std/testing` BDD, `@std/assert`, and standard Deno mock
  tools. Name test modules with the `*.test.ts` suffix; do not use `_test.ts`,
  Jest, ts-jest, or Jest compatibility layers.
- Integration tests use `@nestjs/testing`, the package's real internally
  constructed Redis store, and one random `use-cache:test:<uuid>` namespace per
  suite.
- Local integration tests default to `redis://127.0.0.1:6379`. A `REDIS_URL`
  override must remain restricted to loopback hosts.
- Reuse one Redis connection per suite. Clean only the suite namespace with the
  adapter's `SCAN`/`UNLINK` path, then disconnect it at suite teardown.
- Never use `KEYS`, `FLUSHDB`, or `FLUSHALL` in tests. The repository must not
  start, bundle, or otherwise manage a developer's local Redis instance.
- The Node.js performance harness loads `dist/esm/cache-key.js`, excludes
  fixture construction and warmup from timing, measures 20 serial runs per
  scenario, targets p50 at or below 100 ms, and rejects p95 above 200 ms.

## Package contents

- Published packages contain compiled output in `dist/` and production
  TypeScript sources in `src/`.
- `dist/esm` and `dist/cjs` must both include JavaScript, declarations, source
  maps, and declaration maps. `dist/cjs/package.json` must declare CommonJS.
- Keep `dist/cjs/cjs-entry.js` as the CommonJS package target that reuses the
  ESM implementation. This prevents mixed-format consumers from receiving
  different Nest class tokens or separate static `CacheService` state.
- Tests, coverage data, workflow files, repository guidance, Deno configuration,
  local tarballs, and temporary output must not be published. Keep
  `package.json#files` and `.npmignore` aligned.

## CI and releases

- `.github/workflows/ci.yml` is both the PR/main workflow and the reusable full
  verification workflow. It runs quality, unit, and Redis integration checks.
- `.github/workflows/performance.yml` runs the Node.js 24 cache-key performance
  gate for pull requests and main pushes only; it is not reusable by publishing.
- `.github/workflows/publish.yml` runs only for pushed `v*` tags. The tag name
  without `v` must equal `package.json#version`.
- Publishing reuses the complete CI workflow, then uses npm Trusted Publishing
  with GitHub Actions OIDC, public access, the official npm registry, and npm
  provenance. Do not add a long-lived npm token.
- A GitHub Release is created only after npm publishing succeeds.
- Keep Node.js and Deno versions aligned across local guidance and both
  workflows.
- Do not create or push a version tag, publish to npm, merge a pull request, or
  create a release unless the user explicitly requests that action.

## Repository hygiene

- Prefer targeted changes over broad refactors and do not modify unrelated files
  while completing a task.
- Do not commit generated `dist/`, coverage output, package tarballs, local IDE
  settings, or temporary files.
- Preserve existing user changes and inspect staged content before every logical
  commit.
