import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import ms from 'ms';

@Injectable()
export class CacheService {
  private static cache: Cache | undefined;

  constructor(@Inject(CACHE_MANAGER) cache: Cache) {
    CacheService.cache = cache;
  }

  static async cacheGet<T>(key: string): Promise<T | undefined> {
    if (this.cache) {
      Logger.debug(`cache get ${key}`, 'CacheService.cacheGet');
      const result = await this.cache.stores[0].get<T>(key);
      return result;
    }
  }

  static async cacheSet(
    key: string,
    value: unknown,
    ttl?: number | ms.StringValue,
  ): Promise<unknown | undefined> {
    if (this.cache) {
      Logger.debug(
        `cache set ${key} ${String(value)} ${String(ttl)}`,
        'CacheService.cacheSet',
      );

      if (value === null || value === undefined) {
        Logger.debug('skip null values', 'CacheService.cacheSet');
        return;
      }

      const result = await this.cache.set(
        key,
        value,
        typeof ttl === 'string' ? ms(ttl) : ttl,
      );
      return result;
    }
  }

  static async cacheDel(key: string): Promise<boolean | undefined> {
    if (this.cache) {
      Logger.debug(`cache del ${key}`, 'CacheService.cacheDel');
      const result = await this.cache.del(key);
      return result;
    }
  }

  static async cacheReset(): Promise<boolean | undefined> {
    if (this.cache) {
      Logger.debug('cache reset', 'CacheService.cacheReset');
      const result = await this.cache.clear();
      return result;
    }
  }
}
