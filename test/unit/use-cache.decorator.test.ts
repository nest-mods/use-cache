import 'reflect-metadata';

import { SetMetadata } from '@nestjs/common';
import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import { beforeEach, describe, it } from '@std/testing/bdd';

import { CacheService } from '../../src/cache.service.ts';
import { UseCache } from '../../src/use-cache.decorator.ts';
import { createCacheDouble, resetCacheService } from './cache-double.ts';

describe('UseCache', () => {
  beforeEach(() => resetCacheService(CacheService));

  it('uses the default key and defers TTL to the cache configuration', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);

    class DataQuery {
      constructor(
        readonly page: number,
        readonly tags: string[],
      ) {}

      normalize(): void {
        throw new Error(
          'prototype methods must not participate in cache identity',
        );
      }
    }

    class Subject {
      calls = 0;

      @UseCache()
      load(query: DataQuery, at: Date): Promise<string> {
        this.calls += 1;
        return Promise.resolve(`loaded:${query.page}:${at.toISOString()}`);
      }
    }

    const subject = new Subject();
    const first = await subject.load(
      new DataQuery(1, ['new']),
      new Date('2026-08-04T01:02:03.456Z'),
    );
    const cached = await subject.load(
      new DataQuery(1, ['new']),
      new Date('2026-08-04T01:02:03.456Z'),
    );

    assertEquals(first, 'loaded:1:2026-08-04T01:02:03.456Z');
    assertEquals(cached, first);
    assertEquals(subject.calls, 1);
    assertEquals(double.calls.get.length, 2);
    assertEquals(double.calls.get[0], double.calls.get[1]);
    assertEquals(double.calls.set, [{
      key: double.calls.get[0],
      value: first,
      ttl: undefined,
    }]);
  });

  it('treats false, zero, and the empty string as cache hits', async () => {
    for (const value of [false, 0, '']) {
      const key = 'Subject#load:v1:tFSCIktDmj1UjGU3iSm33MFqQiiFMLeyDVyBA8yHnRA';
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
    const unsupported = Symbol('refresh');

    class Subject {
      @UseCache({ filter: (value) => value !== unsupported })
      load(_value: symbol): Promise<string> {
        return Promise.resolve('fresh');
      }
    }

    assertEquals(await new Subject().load(unsupported), 'fresh');
    assertEquals(double.calls.get, []);
    assertEquals(double.calls.set, []);
  });

  it('uses a custom id while preserving this and method arguments', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);
    const unsupported = new Map([['id', 'a']]);

    class Subject {
      constructor(private readonly prefix: string) {}

      @UseCache({
        getId: (value: Map<string, string>, right: string) =>
          `${value.get('id')}:${right}`,
        ttl: 90,
      })
      combine(value: Map<string, string>, right: string): Promise<string> {
        return Promise.resolve(`${this.prefix}:${value.get('id')}:${right}`);
      }
    }

    assertEquals(
      await new Subject('subject').combine(unsupported, 'b'),
      'subject:a:b',
    );
    assertEquals(double.calls.get, ['Subject#combine:a:b']);
    assertEquals(double.calls.set, [{
      key: 'Subject#combine:a:b',
      value: 'subject:a:b',
      ttl: 90,
    }]);
  });

  it('uses the declaring class name for static methods', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);

    class Alpha {
      @UseCache()
      static load(value: string): Promise<string> {
        return Promise.resolve(`alpha:${value}`);
      }
    }

    class Beta {
      @UseCache()
      static load(value: string): Promise<string> {
        return Promise.resolve(`beta:${value}`);
      }
    }

    assertEquals(await Alpha.load('x'), 'alpha:x');
    assertEquals(await Beta.load('x'), 'beta:x');
    assertEquals(double.calls.get, [
      'Alpha#load:v1:MT_BQc81xFTftFNPVTBMeZAx0Vr7xpGlTcRkgO1BJmY',
      'Beta#load:v1:MT_BQc81xFTftFNPVTBMeZAx0Vr7xpGlTcRkgO1BJmY',
    ]);
  });

  it('rejects symbol-named methods because they lack a stable prefix', () => {
    const methodName = Symbol('load');

    assertThrows(
      () => {
        class Subject {
          @UseCache()
          [methodName](): Promise<string> {
            return Promise.resolve('value');
          }
        }
        return Subject;
      },
      TypeError,
      'symbol-named methods',
    );
  });

  it('bypasses cache for unsafe default-key inputs without invoking hooks', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);
    let serializationCalls = 0;

    class ModelLike {
      constructor(readonly id: string) {}

      toJSON(): never {
        serializationCalls += 1;
        throw new Error('unsafe serialization hook must not run');
      }
    }

    class Subject {
      calls = 0;

      @UseCache()
      load(_input: unknown): Promise<string> {
        this.calls += 1;
        return Promise.resolve(`fresh:${this.calls}`);
      }
    }

    const subject = new Subject();
    const symbolKeyed = { value: 1, [Symbol('condition')]: 2 };

    assertEquals(await subject.load(new ModelLike('user-1')), 'fresh:1');
    assertEquals(await subject.load(symbolKeyed), 'fresh:2');
    assertEquals(serializationCalls, 0);
    assertEquals(subject.calls, 2);
    assertEquals(double.calls.get, []);
    assertEquals(double.calls.set, []);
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
