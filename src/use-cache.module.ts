import KeyvRedis from '@keyv/redis';
import { CacheModule } from '@nestjs/cache-manager';
import type { CacheModuleOptions } from '@nestjs/cache-manager';
import { Global, Module } from '@nestjs/common';
import type {
  DynamicModule,
  FactoryProvider,
  ModuleMetadata,
} from '@nestjs/common';
import { Keyv } from 'keyv';
import ms from 'ms';

import { CacheService } from './cache.service.ts';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 6379;
const DEFAULT_TTL: ms.StringValue = '5 seconds';
const REDIS_CONNECTION_TIMEOUT = 5_000;
const REDIS_GLOB_METACHARACTERS = ['*', '?', '[', ']', '\\'];

function formatRedisHost(host: string): string {
  return host.includes(':') && !(host.startsWith('[') && host.endsWith(']'))
    ? `[${host}]`
    : host;
}

class FailClosedKeyvRedis extends KeyvRedis<unknown> {
  override async clear(): Promise<void> {
    let clearError: unknown;
    let clearFailed = false;
    const captureError = (error: unknown) => {
      if (!clearFailed) {
        clearError = error;
        clearFailed = true;
      }
    };

    // KeyvRedis emits clear failures instead of throwing them.
    this.on('error', captureError);
    try {
      await super.clear();
    } finally {
      this.off('error', captureError);
    }

    if (clearFailed) {
      throw clearError;
    }
  }
}

export interface UseCacheModuleOptions {
  host?: string;
  namespace: string;
  port?: number;
  ttl?: ms.StringValue | number;
}

export interface UseCacheModuleAsyncOptions
  extends Pick<ModuleMetadata, 'imports'>, Pick<FactoryProvider, 'inject'> {
  useFactory: (
    ...args: any[]
  ) => Promise<UseCacheModuleOptions> | UseCacheModuleOptions;
}

function createCacheManagerOptions(
  options: UseCacheModuleOptions,
): CacheModuleOptions {
  if (!options.namespace.trim()) {
    throw new Error('Cache namespace must not be empty');
  }
  if (
    REDIS_GLOB_METACHARACTERS.some((character) =>
      options.namespace.includes(character)
    )
  ) {
    throw new Error(
      'Cache namespace must not contain Redis glob metacharacters',
    );
  }

  const host = options.host ?? DEFAULT_HOST;
  const port = options.port ?? DEFAULT_PORT;
  const ttl = options.ttl ?? DEFAULT_TTL;
  const adapter = new FailClosedKeyvRedis(
    `redis://${formatRedisHost(host)}:${port}`,
    {
      connectionTimeout: REDIS_CONNECTION_TIMEOUT,
      keyPrefixSeparator: ':',
      namespace: options.namespace,
      throwOnConnectError: true,
      throwOnErrors: true,
      useUnlink: true,
    },
  );
  const store = new Keyv(adapter, {
    namespace: options.namespace,
    throwOnErrors: true,
    useKeyPrefix: false,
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
