import { createKeyv } from '@keyv/redis';
import { CacheModule } from '@nestjs/cache-manager';
import type {
  CacheModuleAsyncOptions,
  CacheModuleOptions,
} from '@nestjs/cache-manager';
import { Global, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import ms from 'ms';

import { CacheService } from './cache.service.ts';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 6379;
const DEFAULT_TTL: ms.StringValue = '5 seconds';

export interface UseCacheModuleOptions {
  host?: string;
  namespace: string;
  port?: number;
  ttl?: ms.StringValue | number;
}

export interface UseCacheModuleAsyncOptions
  extends Pick<CacheModuleAsyncOptions, 'imports' | 'inject'> {
  useFactory: (
    ...args: any[]
  ) => Promise<UseCacheModuleOptions> | UseCacheModuleOptions;
}

export function createCacheManagerOptions(
  options: UseCacheModuleOptions,
): CacheModuleOptions {
  if (!options.namespace.trim()) {
    throw new Error('Cache namespace must not be empty');
  }

  const host = options.host ?? DEFAULT_HOST;
  const port = options.port ?? DEFAULT_PORT;
  const ttl = options.ttl ?? DEFAULT_TTL;
  const store = createKeyv(`redis://${host}:${port}`, {
    keyPrefixSeparator: ':',
    namespace: options.namespace,
    throwOnConnectError: true,
    throwOnErrors: true,
    useUnlink: true,
  });

  return {
    stores: [store],
    ttl: typeof ttl === 'string' ? ms(ttl) : ttl,
  };
}

@Global()
@Module({})
export class UseCacheModule {
  static forRoot(options: UseCacheModuleOptions): DynamicModule {
    return {
      module: UseCacheModule,
      imports: [CacheModule.register(createCacheManagerOptions(options))],
      providers: [CacheService],
      exports: [CacheService],
    };
  }

  static forRootAsync(options: UseCacheModuleAsyncOptions): DynamicModule {
    return {
      module: UseCacheModule,
      imports: [
        CacheModule.registerAsync({
          imports: options.imports,
          inject: options.inject,
          useFactory: async (...args) =>
            createCacheManagerOptions(await options.useFactory(...args)),
        }),
      ],
      providers: [CacheService],
      exports: [CacheService],
    };
  }
}
