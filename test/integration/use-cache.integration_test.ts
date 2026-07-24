import 'reflect-metadata';

import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Injectable, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { assertEquals, assertThrows } from '@std/assert';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  it,
} from '@std/testing/bdd';
import type { Cache } from 'cache-manager';

import { CacheService, UseCache, UseCacheModule } from '../../src/index.ts';
import { createRedisTestStore, resolveRedisUrl } from './redis-test-context.ts';

describe('UseCacheModule Redis integration', () => {
  const redisUrl = resolveRedisUrl(Deno.env.get('REDIS_URL'));
  const namespace = `use-cache:test:${crypto.randomUUID()}`;
  const redisStore = createRedisTestStore(redisUrl, namespace);

  let asyncFactoryCalls = 0;
  let asyncModule: TestingModule;
  let syncModule: TestingModule;

  @Injectable()
  class SyncConsumer {
    constructor(readonly cacheService: CacheService) {}
  }

  @Module({
    imports: [UseCacheModule.forRoot()],
    providers: [SyncConsumer],
  })
  class SyncAppModule {}

  @Module({
    imports: [
      UseCacheModule.forRootAsync({
        useFactory: () => {
          asyncFactoryCalls += 1;
          return { stores: [redisStore] };
        },
      }),
    ],
  })
  class AsyncAppModule {}

  beforeAll(async () => {
    syncModule = await Test.createTestingModule({
      imports: [SyncAppModule],
    }).compile();
    asyncModule = await Test.createTestingModule({
      imports: [AsyncAppModule],
    }).compile();
  });

  beforeEach(async () => {
    await redisStore.clear();
  });

  afterAll(async () => {
    await redisStore.clear();
    const redisClient = await redisStore.store.getClient();
    await syncModule.close();
    await asyncModule.close();

    assertEquals(redisClient.isOpen, false);
  });

  it('registers and exports CacheService with forRoot', async () => {
    const consumer = syncModule.get(SyncConsumer);
    const cache = syncModule.get<Cache>(CACHE_MANAGER);

    await cache.set('sync-key', 'sync-value');

    assertEquals(consumer.cacheService instanceof CacheService, true);
    assertEquals(await cache.get('sync-key'), 'sync-value');
  });

  it('initializes Redis through forRootAsync', async () => {
    assertEquals(asyncFactoryCalls, 1);
    assertEquals(asyncModule.get(CacheService) instanceof CacheService, true);

    await CacheService.cacheSet('async-key', 'async-value');
    assertEquals(await CacheService.cacheGet('async-key'), 'async-value');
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
  });

  it('deletes one cached value', async () => {
    await CacheService.cacheSet('delete-key', 'value');
    await CacheService.cacheDel('delete-key');

    assertEquals(await CacheService.cacheGet('delete-key'), undefined);
  });

  it('resets only the suite namespace', async () => {
    await CacheService.cacheSet('reset-one', 'one');
    await CacheService.cacheSet('reset-two', 'two');
    await CacheService.cacheReset();

    assertEquals(await CacheService.cacheGet('reset-one'), undefined);
    assertEquals(await CacheService.cacheGet('reset-two'), undefined);
  });
});

describe('resolveRedisUrl', () => {
  it('accepts loopback Redis URLs', () => {
    assertEquals(resolveRedisUrl(), 'redis://127.0.0.1:6379');
    assertEquals(
      resolveRedisUrl('rediss://localhost:6380'),
      'rediss://localhost:6380',
    );
  });

  it('rejects non-loopback hosts before opening a connection', () => {
    assertThrows(
      () => resolveRedisUrl('redis://cache.example.com:6379'),
      Error,
      'only accept loopback hosts',
    );
  });
});
