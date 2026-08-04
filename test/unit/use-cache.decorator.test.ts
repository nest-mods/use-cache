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
      'Subject#load:v1:xsPQS_PPiq1g-nLLKTu3cYonwG34KA7nfqGQPzRPIJg',
    ]);
    assertEquals(double.calls.set, [{
      key: 'Subject#load:v1:xsPQS_PPiq1g-nLLKTu3cYonwG34KA7nfqGQPzRPIJg',
      value: 'loaded:one',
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

  it('does not access the cache or method when default key creation fails', async () => {
    const double = createCacheDouble();
    new CacheService(double.cache);

    class Subject {
      calls = 0;

      @UseCache()
      load(_unsupported: symbol): Promise<string> {
        this.calls += 1;
        return Promise.resolve('fresh');
      }
    }

    const subject = new Subject();
    await assertRejects(
      () => subject.load(Symbol('unsupported')),
      TypeError,
      'UseCache({ getId })',
    );
    assertEquals(subject.calls, 0);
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
