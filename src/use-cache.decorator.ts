import { Logger } from '@nestjs/common';
import type ms from 'ms';

import { CacheService } from './cache.service.ts';
import { copyMetadata } from './copy-metadata.ts';

export interface UseCacheOptions {
  getId: (...args: any[]) => string;
  filter: (...args: any[]) => boolean;
  ttl: ms.StringValue | number;
}

export function UseCache(options?: Partial<UseCacheOptions>) {
  const resolvedOptions: UseCacheOptions = {
    getId: options?.getId ?? ((...args) => JSON.stringify(args)),
    filter: options?.filter ?? (() => true),
    ttl: options?.ttl ?? '5 seconds',
  };

  return (
    target: object,
    propertyKey: string | symbol,
    descriptor: TypedPropertyDescriptor<(...args: any[]) => Promise<any>>,
  ) => {
    const prefix = `${target.constructor.name}#${String(propertyKey)}`;
    Logger.debug(`setup method cache for ${prefix}`, 'UseCache');

    const fn = descriptor.value!;
    descriptor.value = async function (...args) {
      if (!resolvedOptions.filter(...args)) {
        return fn.apply(this, args);
      }

      const key = `${prefix}:${resolvedOptions.getId(...args)}`;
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
