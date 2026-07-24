import { CacheModule } from '@nestjs/cache-manager';
import type {
  CacheModuleAsyncOptions,
  CacheModuleOptions,
} from '@nestjs/cache-manager';
import { Global, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import { CacheService } from './cache.service.ts';

export type UseCacheModuleOptions<
  StoreConfig extends Record<any, any> = Record<string, any>,
> = CacheModuleOptions<StoreConfig>;

export type UseCacheModuleAsyncOptions<
  StoreConfig extends Record<any, any> = Record<string, any>,
> = CacheModuleAsyncOptions<StoreConfig>;

@Global()
@Module({})
export class UseCacheModule {
  static forRoot<
    StoreConfig extends Record<any, any> = Record<string, any>,
  >(options?: UseCacheModuleOptions<StoreConfig>): DynamicModule {
    return {
      module: UseCacheModule,
      imports: [CacheModule.register(options)],
      providers: [CacheService],
      exports: [CacheService],
    };
  }

  static forRootAsync<
    StoreConfig extends Record<any, any> = Record<string, any>,
  >(options: UseCacheModuleAsyncOptions<StoreConfig>): DynamicModule {
    return {
      module: UseCacheModule,
      imports: [CacheModule.registerAsync(options)],
      providers: [CacheService],
      exports: [CacheService],
    };
  }
}
