import { Logger } from '@nestjs/common';
import type ms from 'ms';

import { CACHE_KEY_PROTOCOL, createDefaultCacheKey } from './cache-key.ts';
import { CacheService } from './cache.service.ts';
import { copyMetadata } from './copy-metadata.ts';

export interface UseCacheOptions {
  getId: (...args: any[]) => string;
  filter: (...args: any[]) => boolean;
  ttl: ms.StringValue | number;
}

export function UseCache(options?: Partial<UseCacheOptions>) {
  const resolvedOptions = {
    getId: options?.getId,
    filter: options?.filter ?? (() => true),
    ttl: options?.ttl,
  };

  return (
    target: object,
    propertyKey: string | symbol,
    descriptor: TypedPropertyDescriptor<(...args: any[]) => Promise<any>>,
  ) => {
    const prefix = `${target.constructor.name}#${String(propertyKey)}`;
    let warnedAboutSampling = false;
    Logger.debug(`setup method cache for ${prefix}`, 'UseCache');

    const fn = descriptor.value!;
    descriptor.value = async function (...args) {
      if (!resolvedOptions.filter(...args)) {
        return fn.apply(this, args);
      }

      let key: string;
      if (resolvedOptions.getId) {
        key = `${prefix}:${resolvedOptions.getId(...args)}`;
      } else {
        const defaultKey = createDefaultCacheKey(prefix, args);
        key = defaultKey.key;
        if (defaultKey.sampled && !warnedAboutSampling) {
          warnedAboutSampling = true;
          Logger.warn(
            `Default cache key for ${prefix} exceeded ` +
              `${CACHE_KEY_PROTOCOL.budgets.exactBytes} canonical bytes and ` +
              'uses approximate sampling; changes outside sampled regions ' +
              'may share a key. Provide UseCache({ getId }) when exact ' +
              'identity is required.',
            'UseCache',
          );
        }
      }
      let result = await CacheService.cacheGet(key);
      if (result === null || result === undefined) {
        Logger.debug(`missing ${key}, calling method...`, 'UseCache');
        result = await fn.apply(this, args);
        await CacheService.cacheSet(key, result, resolvedOptions.ttl);
      }
      return result;
    };

    copyMetadata(fn, descriptor.value);
    return descriptor;
  };
}
