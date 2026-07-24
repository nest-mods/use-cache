import { assertEquals, assertRejects } from '@std/assert';
import { beforeEach, describe, it } from '@std/testing/bdd';
import { createCache } from 'cache-manager';
import { Keyv } from 'keyv';

import { CacheService } from '../../src/cache.service.ts';
import { createCacheDouble, resetCacheService } from './cache-double.ts';

describe('CacheService', () => {
  beforeEach(() => resetCacheService(CacheService));

  it('silently skips operations before Nest initializes the service', async () => {
    assertEquals(await CacheService.cacheGet('missing'), undefined);
    assertEquals(await CacheService.cacheSet('missing', 'value'), undefined);
    assertEquals(await CacheService.cacheDel('missing'), undefined);
    assertEquals(await CacheService.cacheReset(), undefined);
  });

  it('delegates get, set, delete, and clear to cache-manager', async () => {
    const double = createCacheDouble(new Map([['cached', 'value']]));
    new CacheService(double.cache);

    assertEquals(await CacheService.cacheGet('cached'), 'value');
    await CacheService.cacheSet('new', 'created', 250);
    await CacheService.cacheDel('cached');
    await CacheService.cacheReset();

    assertEquals(double.calls.get, ['cached']);
    assertEquals(double.calls.set, [{
      key: 'new',
      value: 'created',
      ttl: 250,
    }]);
    assertEquals(double.calls.del, ['cached']);
    assertEquals(double.calls.clear, 1);
  });

  it('converts string TTL values to milliseconds and preserves numbers', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);

    await CacheService.cacheSet('string', 'value', '2 seconds');
    await CacheService.cacheSet('number', 'value', 321);

    assertEquals(double.calls.set, [
      { key: 'string', value: 'value', ttl: 2_000 },
      { key: 'number', value: 'value', ttl: 321 },
    ]);
  });

  it('skips only null and undefined writes', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);

    await CacheService.cacheSet('null', null);
    await CacheService.cacheSet('undefined', undefined);
    await CacheService.cacheSet('false', false);
    await CacheService.cacheSet('zero', 0);
    await CacheService.cacheSet('empty', '');

    assertEquals(double.calls.set.map(({ key }) => key), [
      'false',
      'zero',
      'empty',
    ]);
  });

  it('propagates store read errors that cache-manager would swallow', async () => {
    const expected = new Error('store read failed');
    const store = new Keyv();
    store.throwOnErrors = true;
    store.store.get = () => Promise.reject(expected);
    new CacheService(createCache({ stores: [store] }));

    await assertRejects(
      () => CacheService.cacheGet('key'),
      Error,
      expected.message,
    );
  });
});
