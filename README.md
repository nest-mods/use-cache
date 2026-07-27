# @nest-mods/use-cache

[![npm version](https://img.shields.io/npm/v/%40nest-mods%2Fuse-cache.svg)](https://www.npmjs.com/package/@nest-mods/use-cache)

Method-result caching for NestJS 11, built on
[`@nestjs/cache-manager`](https://github.com/nestjs/cache-manager).

It provides:

- a global, Redis-backed cache module with synchronous and asynchronous
  registration;
- a `UseCache()` method decorator with configurable keys, filters, and TTLs;
- direct cache access and invalidation through `CacheService`;
- readable TTL values such as `'5 seconds'`, with numeric TTLs in milliseconds;
- native ESM and CommonJS package entry points.

## Requirements

- Node.js 24 or newer
- NestJS 11
- `@nestjs/cache-manager` 3
- `cache-manager` 7
- a reachable Redis server

## Installation

```bash
npm install @nest-mods/use-cache
```

The package installs `@nestjs/cache-manager`, `cache-manager`, and its Redis
adapter directly. Nest applications normally already provide the peer
dependencies: `@nestjs/common`, `@nestjs/core`, and `reflect-metadata`.

## Configuration

Import `UseCacheModule` once in the root application module and give its Redis
keys a non-empty namespace:

```ts
import { Module } from '@nestjs/common';
import { UseCacheModule } from '@nest-mods/use-cache';

@Module({
  imports: [UseCacheModule.forRoot({ namespace: 'my-api:cache' })],
})
export class AppModule {}
```

The package creates and owns one Redis store. Applications configure only the
connection and cache namespace:

```ts
import { Module } from '@nestjs/common';
import { UseCacheModule } from '@nest-mods/use-cache';

@Module({
  imports: [
    UseCacheModule.forRoot({
      host: process.env.REDIS_HOST,
      port: Number(process.env.REDIS_PORT ?? 6379),
      namespace: 'my-api:cache',
      ttl: '30 seconds',
    }),
  ],
})
export class AppModule {}
```

`namespace` is required. Blank values and Redis glob metacharacters (`*`, `?`,
`[`, `]`, and `\`) are rejected so namespace-scoped resets cannot match
neighboring prefixes. `host` defaults to `127.0.0.1`, `port` defaults to `6379`,
and `ttl` defaults to `5 seconds`. Numeric TTL values are milliseconds.
`@UseCache()` and `CacheService.cacheSet()` inherit this TTL when they do not
provide an override.

`UseCacheModule` is always global. Store construction, the `':'` key prefix
separator, and unlink-based deletion are internal details and are not public
configuration options.

Closing the Nest application with `await app.close()` disconnects stores owned
by the underlying Nest cache module. Enabling process signal hooks remains the
responsibility of the consuming application.

### Asynchronous registration

`forRootAsync()` accepts Nest `imports` and `inject`, while its factory returns
the same simplified Redis options. This example uses `@nestjs/config`, but this
package does not depend on it or assume a specific configuration key:

```ts
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { UseCacheModule } from '@nest-mods/use-cache';

@Module({
  imports: [
    ConfigModule.forRoot(),
    UseCacheModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        host: config.get<string>('REDIS_HOST', '127.0.0.1'),
        port: config.get<number>('REDIS_PORT', 6379),
        namespace: config.getOrThrow<string>('CACHE_NAMESPACE'),
        ttl: config.get<number>('CACHE_TTL_MS', 5_000),
      }),
    }),
  ],
})
export class AppModule {}
```

The factory may return the options directly or return a promise.

## Usage

### Cache a method result

`UseCache()` decorates asynchronous methods:

```ts
import { Injectable } from '@nestjs/common';
import { UseCache } from '@nest-mods/use-cache';

@Injectable()
export class CatalogService {
  @UseCache()
  async findOne(id: string): Promise<Product> {
    return this.products.findById(id);
  }
}
```

The default key is:

```text
ClassName#methodName:v1:<22-character Base64URL digest>
```

The digest is computed from a typed, length-delimited canonical encoding of the
arguments. It keeps argument text out of Redis keys, sorts plain-object keys,
preserves Array/Map/Set order, distinguishes sparse array holes from explicit
`undefined`, and retains exact UTF-16 code units (including lone surrogates).
The v1 encoder supports:

- `null`, `undefined`, booleans, strings, numbers (including `-0`, `NaN`, and
  both infinities), and bigint;
- Arrays and plain data objects with `Object.prototype` or a null prototype;
- Date, RegExp (including `lastIndex`), Buffer, ArrayBuffer, DataView, and all
  typed-array kinds available in Node.js 24;
- Map and Set, with insertion order participating in the key.

Functions, Symbols and symbol properties, accessors, Promise, WeakMap, WeakSet,
SharedArrayBuffer and its views, Proxy, custom class instances/subclasses,
cycles, and unsupported custom properties throw a path-aware `TypeError` before
the cache or decorated method is called. Use `getId` to select a stable business
identity for those values. Supported objects and built-ins must come from the
current JavaScript realm; cross-realm instances also require `getId`. Non-cyclic
shared references are encoded by value.

The v1 complexity limits are depth 64, 4096 properties/entries per Object, Map,
or Set, and 32768 work units across the complete argument graph. These limits
make the worst supported input deterministic. Work counts the argument root,
each value, each container entry or present Array index, and each indexed Buffer
or typed-array element. Exceeding a limit requires a custom `getId`; large
random-access binary inputs can use ArrayBuffer or DataView without per-byte
work charges.

Canonical encodings up to 64 KiB fully participate in the digest. Larger
encodings use a deterministic projection containing a 16 KiB head, 16 KiB tail,
and 32 seeded 1 KiB samples from consecutive middle strata, together with the
original lengths, collection shape, and sample positions. The decorator warns
once per method per process when this happens, without logging argument values.
Sampling is approximate: arguments that differ only outside sampled regions can
intentionally share a key. Use `getId` whenever exact identity or
argument-specific invalidation is required.

v1 compresses the canonical encoding with MD5 and Base64URL. Random collisions
are sufficiently unlikely for ordinary cache identities, but MD5 does not resist
an attacker deliberately constructing collisions. The digest is also not
encryption; low-entropy inputs may still be guessable. Applications with
adversarial key inputs must use a suitable custom `getId` strategy.

This format replaces the former `JSON.stringify(arguments)` key directly. The
decorator does not read or migrate old keys, so deployments get a cold cache and
old entries expire under their existing TTLs. After v1 is released, any change
to canonical encoding, type tags, sampling, or identity-affecting limits must
use a new protocol version.

The readable `ClassName#methodName` prefix is unchanged. Two decorated methods
with the same class and method names in one Redis namespace can still collide;
include an application discriminator in a custom `getId` when that situation is
possible.

`@UseCache()` inherits the module TTL, which defaults to `5 seconds`. A cached
value is reused unless it is `null` or `undefined`; values such as `false`, `0`,
and `''` are valid cache hits. Results that are `null` or `undefined` are not
written to the cache.

### Configure the TTL

String TTLs use `ms` syntax. Numeric TTLs are always milliseconds, matching
`cache-manager` and Keyv. A decorator TTL overrides the module TTL for that
method:

```ts
export class CatalogService {
  @UseCache({ ttl: '30 seconds' })
  async findFeatured(): Promise<Product[]> {
    return this.products.findFeatured();
  }

  @UseCache({ ttl: 250 })
  async findFastChanging(): Promise<Product[]> {
    return this.products.findFastChanging();
  }
}
```

### Customize the key

`getId` receives the original method arguments and produces the suffix after
`ClassName#methodName:`:

```ts
export class CatalogService {
  @UseCache({ getId: (id: string) => id })
  async findOne(id: string): Promise<Product> {
    return this.products.findById(id);
  }
}
```

For this example, `findOne('sku-1')` uses the key
`CatalogService#findOne:sku-1`.

Custom IDs completely bypass v1 encoding and hashing. Their suffix is written to
Redis unchanged, so the application is responsible for determinism, length, and
avoiding sensitive plaintext. A custom ID is the supported way to reproduce a
key for precise `CacheService.cacheDel()` invalidation.

### Bypass caching conditionally

When `filter` returns `false`, the decorator calls the original method without a
cache read or write:

```ts
export class CatalogService {
  @UseCache({ filter: (_id: string, refresh: boolean) => !refresh })
  async findOne(id: string, _refresh = false): Promise<Product> {
    return this.products.findById(id);
  }
}
```

Cache backend errors and decorated method errors are propagated to the caller.
Concurrent misses are not coalesced; each miss keeps the historical behavior of
calling the decorated method independently.

### Read, write, and invalidate directly

`CacheService` keeps the existing static API:

```ts
import { CacheService } from '@nest-mods/use-cache';

const key = 'CatalogService#findOne:sku-1';

await CacheService.cacheSet(key, product, '30 seconds');
const cached = await CacheService.cacheGet<Product>(key);
await CacheService.cacheDel(key);
await CacheService.cacheReset();
```

Calling these methods before Nest initializes `UseCacheModule` is a no-op and
returns `undefined`. `cacheReset()` clears entries in the configured Redis
namespace.

## Public API

The package root exports:

- `UseCacheModule`
- `UseCacheModuleOptions`
- `UseCacheModuleAsyncOptions`
- `CacheService`
- `UseCache`
- `UseCacheOptions`

No internal subpaths are exported.

## Development and build

Deno 2.9.3 manages dependency installation, tasks, formatting, linting, type
checking, and BDD tests. TypeScript 5.9.3 `tsc` is used only to compile the Node
package:

```bash
deno install --frozen
deno fmt --check
deno lint --quiet
deno task check
deno task build
deno task test:unit
deno task test:integration
deno task performance
```

The integration suite expects Redis at `redis://127.0.0.1:6379`. `REDIS_URL` may
override the URL only with another loopback host; the repository does not start
Redis locally.

`deno task performance` builds the package and then runs the cache-key harness
under normal Node.js 24 JIT settings. It warms each maximum-complexity exact and
sampled fixture three times, measures 20 serial runs, reports p50/p95, targets a
100 ms p50, and fails when either p95 exceeds 200 ms. Pull requests and main
pushes run the same gate in the dedicated cache-key performance workflow.

TypeScript 7 is not part of the initial build. The published package is pinned
to the verified TypeScript 5.9 dual-output path until a later ESM-first or new
dual-output design is validated.

## Module formats

The package provides conditional exports for native ESM and CommonJS, with
matching TypeScript declarations, source maps, and declaration maps for each
branch. On Node.js 24, the CommonJS entry synchronously reuses the ESM
implementation so mixed-format module graphs receive identical Nest class tokens
and share `CacheService` state.

## License

MIT
