import type { Cache } from 'cache-manager';

export interface CacheDouble {
  cache: Cache;
  calls: {
    clear: number;
    del: string[];
    get: string[];
    set: Array<{ key: string; ttl: number | undefined; value: unknown }>;
  };
  values: Map<string, unknown>;
}

export function createCacheDouble(
  initialValues: ReadonlyMap<string, unknown> = new Map(),
): CacheDouble {
  const values = new Map(initialValues);
  const calls: CacheDouble['calls'] = {
    clear: 0,
    del: [],
    get: [],
    set: [],
  };

  const get = <T>(key: string) => {
    calls.get.push(key);
    return Promise.resolve(values.get(key) as T | undefined);
  };
  const cache = {
    clear() {
      calls.clear += 1;
      values.clear();
      return Promise.resolve(true);
    },
    del(key: string) {
      calls.del.push(key);
      return Promise.resolve(values.delete(key));
    },
    get,
    set(key: string, value: unknown, ttl?: number) {
      calls.set.push({ key, ttl, value });
      values.set(key, value);
      return Promise.resolve(value);
    },
    stores: [{ get }],
  } as unknown as Cache;

  return { cache, calls, values };
}

export function resetCacheService(cacheService: object): void {
  Reflect.set(cacheService, 'cache', undefined);
}
