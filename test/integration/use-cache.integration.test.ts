import 'reflect-metadata';

import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Injectable, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { assertEquals } from '@std/assert';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  it,
} from '@std/testing/bdd';
import type { Cache } from 'cache-manager';
import type { Keyv } from 'keyv';

import { CacheService, UseCache, UseCacheModule } from '../../src/index.ts';
import { resolveRedisConnection } from './redis-test-context.ts';

function onlyStore(cache: Cache): Keyv {
  assertEquals(cache.stores.length, 1);
  return cache.stores[0];
}

describe('UseCacheModule.forRoot Redis integration', () => {
  const connection = resolveRedisConnection(Deno.env.get('REDIS_URL'));
  const moduleTtl = 30_000;
  const namespace = `use-cache:test:${crypto.randomUUID()}`;

  let cache: Cache;
  let module: TestingModule;
  let redisStore: Keyv;

  @Injectable()
  class Consumer {
    constructor(readonly cacheService: CacheService) {}
  }

  @Module({ providers: [Consumer] })
  class FeatureModule {}

  @Module({
    imports: [
      UseCacheModule.forRoot({ ...connection, namespace, ttl: moduleTtl }),
      FeatureModule,
    ],
  })
  class AppModule {}

  beforeAll(async () => {
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    cache = module.get(CACHE_MANAGER);
    redisStore = onlyStore(cache);
  });

  beforeEach(async () => {
    await redisStore.clear();
  });

  afterAll(async () => {
    await redisStore.clear();
    const redisClient = await redisStore.store.getClient();
    await module.close();

    assertEquals(redisClient.isOpen, false);
  });

  it('registers one Redis store and globally exports CacheService', async () => {
    const consumer = module.get(Consumer);

    await cache.set('sync-key', 'sync-value');

    assertEquals(consumer.cacheService instanceof CacheService, true);
    assertEquals(await cache.get('sync-key'), 'sync-value');
  });

  it('round-trips decorated method results through Redis', async () => {
    class Subject {
      calls = 0;

      @UseCache({ ttl: 1_000 })
      load(id: string): Promise<string> {
        this.calls += 1;
        return Promise.resolve(`redis:${id}:${this.calls}`);
      }
    }

    const subject = new Subject();

    assertEquals(await subject.load('one'), 'redis:one:1');
    assertEquals(await subject.load('one'), 'redis:one:1');
    assertEquals(subject.calls, 1);
    assertEquals(
      await cache.get('Subject#load:v1:845qE85R0M3Yn97rPh2zFg'),
      'redis:one:1',
    );
  });

  it('does not read the retired JSON.stringify key', async () => {
    class Subject {
      calls = 0;

      @UseCache()
      load(id: string): Promise<string> {
        this.calls += 1;
        return Promise.resolve(`redis:${id}:${this.calls}`);
      }
    }

    await cache.set('Subject#load:["legacy"]', 'retired-value');
    const subject = new Subject();

    assertEquals(await subject.load('legacy'), 'redis:legacy:1');
    assertEquals(subject.calls, 1);
    assertEquals(
      await cache.get('Subject#load:v1:zC3IIu4tnH3mlCrMOaAZEg'),
      'redis:legacy:1',
    );
    assertEquals(
      await cache.get('Subject#load:["legacy"]'),
      'retired-value',
    );
  });

  it('uses the module TTL when the decorator omits an override', async () => {
    class Subject {
      @UseCache()
      load(id: string): Promise<string> {
        return Promise.resolve(`redis:${id}`);
      }
    }

    const startedAt = Date.now();
    await new Subject().load('module-ttl');

    const expiresAt = await cache.ttl(
      'Subject#load:v1:k2gDruNjuPPfYrbtgYgXxg',
    );
    const finishedAt = Date.now();
    assertEquals(
      typeof expiresAt === 'number' &&
        expiresAt >= startedAt + moduleTtl &&
        expiresAt <= finishedAt + moduleTtl,
      true,
    );
  });

  it('deletes one cached value', async () => {
    await CacheService.cacheSet('delete-key', 'value');
    await CacheService.cacheDel('delete-key');

    assertEquals(await CacheService.cacheGet('delete-key'), undefined);
  });

  it('resets only the suite namespace', async () => {
    const redisClient = await redisStore.store.getClient();
    const siblingKey = `${namespace}-sibling:preserved`;

    try {
      await redisClient.set(siblingKey, 'preserved');
      await CacheService.cacheSet('reset-one', 'one');
      await CacheService.cacheSet('reset-two', 'two');
      await CacheService.cacheReset();

      assertEquals(await CacheService.cacheGet('reset-one'), undefined);
      assertEquals(await CacheService.cacheGet('reset-two'), undefined);
      assertEquals(await redisClient.get(siblingKey), 'preserved');
    } finally {
      await redisClient.unlink(siblingKey);
    }
  });
});

describe('UseCacheModule.forRootAsync Redis integration', () => {
  const connection = resolveRedisConnection(Deno.env.get('REDIS_URL'));
  const namespace = `use-cache:test:${crypto.randomUUID()}`;
  const optionsToken = Symbol('use-cache-options');

  let asyncFactoryCalls = 0;
  let module: TestingModule;
  let redisStore: Keyv;

  @Module({
    providers: [{ provide: optionsToken, useValue: connection }],
    exports: [optionsToken],
  })
  class ConfigModule {}

  @Module({
    imports: [
      UseCacheModule.forRootAsync({
        imports: [ConfigModule],
        inject: [optionsToken],
        useFactory: (injectedConnection: typeof connection) => {
          asyncFactoryCalls += 1;
          return { ...injectedConnection, namespace, ttl: '2 seconds' };
        },
      }),
    ],
  })
  class AppModule {}

  beforeAll(async () => {
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const cache = module.get<Cache>(CACHE_MANAGER);
    redisStore = onlyStore(cache);
  });

  beforeEach(async () => {
    await redisStore.clear();
  });

  afterAll(async () => {
    await redisStore.clear();
    const redisClient = await redisStore.store.getClient();
    await module.close();

    assertEquals(redisClient.isOpen, false);
  });

  it('resolves simplified options through dependency injection', async () => {
    assertEquals(asyncFactoryCalls, 1);
    assertEquals(module.get(CacheService) instanceof CacheService, true);

    await CacheService.cacheSet('async-key', 'async-value');
    assertEquals(await CacheService.cacheGet('async-key'), 'async-value');
  });
});
