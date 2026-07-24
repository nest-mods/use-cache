import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import { describe, it } from '@std/testing/bdd';
import {
  CACHE_MODULE_OPTIONS,
  type CacheModuleOptions,
} from '@nestjs/cache-manager';
import type { DynamicModule, ValueProvider } from '@nestjs/common';
import type { Keyv } from 'keyv';

import { UseCacheModule } from '../../src/use-cache.module.ts';

interface RedisAdapterView {
  client: { options: { url: string } };
  connectionTimeout: number | undefined;
  getMasterNodes: () => Promise<unknown[]>;
  keyPrefixSeparator: string;
  namespace: string;
  throwOnConnectError: boolean;
  throwOnErrors: boolean;
  useUnlink: boolean;
}

function onlyStore(options: CacheModuleOptions): Keyv {
  if (!Array.isArray(options.stores)) {
    throw new Error('Expected cache-manager stores to be an array');
  }

  assertEquals(options.stores.length, 1);
  return options.stores[0] as Keyv;
}

function adapterView(store: Keyv): RedisAdapterView {
  return store.store as unknown as RedisAdapterView;
}

function cacheManagerOptions(registration: DynamicModule): CacheModuleOptions {
  const cacheModule = registration.imports?.[0] as DynamicModule;
  const optionsProvider = cacheModule.providers?.find((provider) =>
    typeof provider === 'object' &&
    'provide' in provider &&
    provider.provide === CACHE_MODULE_OPTIONS
  ) as ValueProvider<CacheModuleOptions> | undefined;

  if (!optionsProvider) {
    throw new Error('Expected CacheModule options provider');
  }

  return optionsProvider.useValue;
}

function createCacheManagerOptions(
  options: Parameters<typeof UseCacheModule.forRoot>[0],
): CacheModuleOptions {
  return cacheManagerOptions(UseCacheModule.forRoot(options));
}

describe('UseCacheModule.forRoot', () => {
  it('rejects an empty namespace before creating a Redis store', () => {
    assertThrows(
      () => createCacheManagerOptions({ namespace: '  ' }),
      Error,
      'namespace must not be empty',
    );
  });

  it('rejects Redis glob metacharacters in the namespace', () => {
    for (
      const namespace of [
        'tenant:*',
        'tenant:?',
        'tenant:[ab]',
        'tenant:\\escaped',
      ]
    ) {
      assertThrows(
        () => createCacheManagerOptions({ namespace }),
        Error,
        'namespace must not contain Redis glob metacharacters',
      );
    }
  });

  it('creates one Redis store with hidden defaults', async () => {
    const options = createCacheManagerOptions({ namespace: 'default-cache' });
    const store = onlyStore(options);

    try {
      const adapter = adapterView(store);

      assertEquals(options.ttl, 5_000);
      assertEquals(adapter.client.options.url, 'redis://127.0.0.1:6379');
      assertEquals(adapter.connectionTimeout, 5_000);
      assertEquals(adapter.namespace, 'default-cache');
      assertEquals(adapter.keyPrefixSeparator, ':');
      assertEquals(store.throwOnErrors, true);
      assertEquals(adapter.throwOnConnectError, true);
      assertEquals(adapter.throwOnErrors, true);
      assertEquals(adapter.useUnlink, true);
    } finally {
      await store.disconnect();
    }
  });

  it('uses the configured host, port, namespace, and TTL', async () => {
    const options = createCacheManagerOptions({
      host: 'cache.internal',
      namespace: 'custom-cache',
      port: 6380,
      ttl: '2 minutes',
    });
    const store = onlyStore(options);

    try {
      const adapter = adapterView(store);

      assertEquals(options.ttl, 120_000);
      assertEquals(adapter.client.options.url, 'redis://cache.internal:6380');
      assertEquals(adapter.namespace, 'custom-cache');
      assertEquals(adapter.keyPrefixSeparator, ':');
    } finally {
      await store.disconnect();
    }
  });

  it('accepts a bare IPv6 Redis host', async () => {
    const options = createCacheManagerOptions({
      host: '::1',
      namespace: 'ipv6-cache',
    });
    const store = onlyStore(options);

    try {
      assertEquals(
        adapterView(store).client.options.url,
        'redis://[::1]:6379',
      );
    } finally {
      await store.disconnect();
    }
  });

  it('propagates Redis errors raised while clearing the namespace', async () => {
    const options = createCacheManagerOptions({ namespace: 'failing-clear' });
    const store = onlyStore(options);
    const expected = new Error('Redis scan failed');
    const adapter = adapterView(store);
    adapter.getMasterNodes = () => Promise.reject(expected);

    try {
      await assertRejects(() => store.clear(), Error, expected.message);
    } finally {
      await store.disconnect();
    }
  });
});
