import 'reflect-metadata';

import { Logger, SetMetadata } from '@nestjs/common';
import { assertEquals, assertRejects } from '@std/assert';
import { beforeEach, describe, it } from '@std/testing/bdd';

import { CacheService } from '../../src/cache.service.ts';
import { UseCache } from '../../src/use-cache.decorator.ts';
import { createCacheDouble, resetCacheService } from './cache-double.ts';

describe('UseCache', () => {
  beforeEach(() => resetCacheService(CacheService));

  it('uses the default key and defers TTL to the cache configuration', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);

    class Subject {
      calls = 0;

      @UseCache()
      load(value: string): Promise<string> {
        this.calls += 1;
        return Promise.resolve(`loaded:${value}`);
      }
    }

    const subject = new Subject();
    assertEquals(await subject.load('one'), 'loaded:one');
    assertEquals(subject.calls, 1);
    assertEquals(double.calls.get, [
      'Subject#load:v1:845qE85R0M3Yn97rPh2zFg',
    ]);
    assertEquals(double.calls.set, [{
      key: 'Subject#load:v1:845qE85R0M3Yn97rPh2zFg',
      value: 'loaded:one',
      ttl: undefined,
    }]);
  });

  it('treats false, zero, and the empty string as cache hits', async () => {
    for (const value of [false, 0, '']) {
      const key = 'Subject#load:v1:eXoCf5sntOt1nLqKz40q7w';
      const double = createCacheDouble(new Map([[key, value]]));
      new CacheService(double.cache);

      class Subject {
        calls = 0;

        @UseCache()
        load(): Promise<unknown> {
          this.calls += 1;
          return Promise.resolve('miss');
        }
      }

      const subject = new Subject();
      assertEquals(await subject.load(), value);
      assertEquals(subject.calls, 0);
      assertEquals(double.calls.set, []);
    }
  });

  it('bypasses cache get and set when the filter rejects the arguments', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);

    class Subject {
      @UseCache({ filter: () => false })
      load(_unsupported: unknown): Promise<string> {
        return Promise.resolve('fresh');
      }
    }

    assertEquals(await new Subject().load(Symbol('bypassed')), 'fresh');
    assertEquals(double.calls.get, []);
    assertEquals(double.calls.set, []);
  });

  it('uses a custom id while preserving this and method arguments', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);

    class Subject {
      constructor(private readonly prefix: string) {}

      @UseCache({ getId: (left, right) => `${left}:${right}`, ttl: 90 })
      combine(left: string, right: string): Promise<string> {
        return Promise.resolve(`${this.prefix}:${left}:${right}`);
      }
    }

    assertEquals(await new Subject('subject').combine('a', 'b'), 'subject:a:b');
    assertEquals(double.calls.get, ['Subject#combine:a:b']);
    assertEquals(double.calls.set, [{
      key: 'Subject#combine:a:b',
      value: 'subject:a:b',
      ttl: 90,
    }]);
  });

  it('lets a custom id completely bypass default-key validation', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);
    const unsupported = () => 'function argument';

    class Subject {
      @UseCache({ getId: () => 'manual-id' })
      load(value: unknown): Promise<unknown> {
        return Promise.resolve(value);
      }
    }

    assertEquals(await new Subject().load(unsupported), unsupported);
    assertEquals(double.calls.get, ['Subject#load:manual-id']);
    assertEquals(double.calls.set[0].key, 'Subject#load:manual-id');
  });

  it('does not touch cache or call the method when key building fails', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);

    class Subject {
      calls = 0;

      @UseCache()
      load(_unsupported: unknown): Promise<string> {
        this.calls += 1;
        return Promise.resolve('unexpected');
      }
    }

    const subject = new Subject();
    await assertRejects(
      () => subject.load(() => undefined),
      TypeError,
      'args[0]',
    );
    assertEquals(subject.calls, 0);
    assertEquals(double.calls.get, []);
    assertEquals(double.calls.set, []);
  });

  it('warns once per method when default-key sampling is approximate', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);
    const secret = `never-log-this-${'x'.repeat(40 * 1024)}`;
    const warnings: unknown[][] = [];
    const originalWarn = Logger.warn;
    Logger.warn = ((...args: unknown[]) => {
      warnings.push(args);
    }) as typeof Logger.warn;

    try {
      class Subject {
        @UseCache()
        load(value: string): Promise<number> {
          return Promise.resolve(value.length);
        }

        @UseCache()
        refresh(value: string): Promise<number> {
          return Promise.resolve(value.length);
        }

        @UseCache({ getId: () => 'manual-large-value' })
        manual(value: string): Promise<number> {
          return Promise.resolve(value.length);
        }
      }

      const subject = new Subject();
      await subject.load(secret);
      await subject.load(secret);
      await subject.refresh(secret);
      await subject.refresh(secret);
      await subject.manual(secret);

      assertEquals(warnings.length, 2);
      const warning = warnings.flat().join(' ');
      assertEquals(warning.includes('Subject#load'), true);
      assertEquals(warning.includes('Subject#refresh'), true);
      assertEquals(warning.includes('Subject#manual'), false);
      assertEquals(warning.includes('65536'), true);
      assertEquals(warning.includes('getId'), true);
      assertEquals(warning.includes('never-log-this'), false);
    } finally {
      Logger.warn = originalWarn;
    }
  });

  it('copies Reflect metadata to the wrapped method', () => {
    const metadataKey = Symbol('use-cache-test');

    class Subject {
      @UseCache()
      @SetMetadata(metadataKey, 'preserved')
      load(): Promise<string> {
        return Promise.resolve('value');
      }
    }

    assertEquals(
      Reflect.getMetadata(metadataKey, Subject.prototype.load),
      'preserved',
    );
  });

  it('propagates cache and method errors without writing a value', async () => {
    const cacheError = new Error('cache unavailable');
    const cacheFailure = createCacheDouble();
    Reflect.set(
      cacheFailure.cache.stores[0],
      'get',
      () => Promise.reject(cacheError),
    );
    new CacheService(cacheFailure.cache);

    class CacheFailureSubject {
      @UseCache()
      load(): Promise<string> {
        return Promise.resolve('never called');
      }
    }

    await assertRejects(
      () => new CacheFailureSubject().load(),
      Error,
      cacheError.message,
    );

    const methodFailure = createCacheDouble();
    new CacheService(methodFailure.cache);
    const methodError = new Error('method failed');

    class MethodFailureSubject {
      @UseCache()
      load(): Promise<string> {
        return Promise.reject(methodError);
      }
    }

    await assertRejects(
      () => new MethodFailureSubject().load(),
      Error,
      methodError.message,
    );
    assertEquals(methodFailure.calls.set, []);
  });
});
