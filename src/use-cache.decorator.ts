import { Logger } from '@nestjs/common';
import type ms from 'ms';

import { tryCreateDefaultCacheKey } from './cache-key.ts';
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
    if (typeof propertyKey === 'symbol') {
      throw new TypeError('UseCache does not support symbol-named methods');
    }
    const ownerName = typeof target === 'function'
      ? target.name
      : target.constructor.name;
    const prefix = `${ownerName}#${propertyKey}`;
    Logger.debug(`setup method cache for ${prefix}`, 'UseCache');

    const fn = descriptor.value!;
    descriptor.value = async function (...args) {
      if (!resolvedOptions.filter(...args)) {
        return fn.apply(this, args);
      }

      const key = resolvedOptions.getId
        ? `${prefix}:${resolvedOptions.getId(...args)}`
        : tryCreateDefaultCacheKey(prefix, args);
      if (key === undefined) {
        return fn.apply(this, args);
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
