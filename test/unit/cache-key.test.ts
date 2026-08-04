import {
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertThrows,
} from '@std/assert';
import { describe, it } from '@std/testing/bdd';

import {
  CACHE_KEY_LIMITS,
  createDefaultCacheKey,
} from '../../src/cache-key.ts';
import * as PublicApi from '../../src/index.ts';

const PREFIX = 'Subject#load';

function key(...args: unknown[]): string {
  return createDefaultCacheKey(PREFIX, args);
}

function assertKeyError(run: () => unknown, path: string): TypeError {
  const error = assertThrows(run, TypeError, path);
  assertMatch(error.message, /UseCache\(\{ getId \}\)/);
  return error;
}

function wrapInArrays(value: unknown, levels: number): unknown {
  for (let index = 0; index < levels; index += 1) value = [value];
  return value;
}

class DataQuery {
  constructor(
    readonly page: number,
    readonly size: number,
    readonly tags: string[],
  ) {}

  normalize(): void {
    throw new Error('prototype methods must not participate in cache identity');
  }
}

describe('createDefaultCacheKey', () => {
  it('remains internal to the package root', () => {
    assertEquals('createDefaultCacheKey' in PublicApi, false);
    assertEquals('tryCreateDefaultCacheKey' in PublicApi, false);
    assertEquals('CACHE_KEY_LIMITS' in PublicApi, false);
  });

  it('locks a representative v1 encoding to one golden key', () => {
    const result = key(
      'item-1',
      2,
      true,
      new Date('2026-08-04T01:02:03.456Z'),
      new DataQuery(0, 20, ['new']),
      ['a', null],
      { enabled: true },
    );

    assertEquals(
      result,
      'Subject#load:v1:v5fHoS0E6dQOomkCEILR-aXs9mt7Ro1DS6rkWGHWBMk',
    );
  });

  it('keeps primitive values and exact UTF-16 strings distinct', () => {
    const values = [
      null,
      undefined,
      false,
      true,
      0,
      -0,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '0',
      '\ud800',
      '\ufffd',
    ];

    assertEquals(
      new Set(values.map((value) => key(value))).size,
      values.length,
    );
  });

  it('preserves Array order and distinguishes holes from undefined', () => {
    assertNotEquals(key(['left', 'right']), key(['right', 'left']));
    assertNotEquals(key(new Array(1)), key([undefined]));
  });

  it('preserves object own-key order and distinguishes null prototypes', () => {
    const insertionOrder = { first: 1, second: 2 };
    const reverseOrder = { second: 2, first: 1 };
    const nullPrototype = Object.assign(Object.create(null), insertionOrder);

    assertNotEquals(key(insertionOrder), key(reverseOrder));
    assertNotEquals(key(insertionOrder), key(nullPrototype));
  });

  it('encodes data-class fields without invoking prototype methods', () => {
    const first = new DataQuery(0, 20, ['new']);
    const equivalent = new DataQuery(0, 20, ['new']);
    const changed = new DataQuery(1, 20, ['new']);

    assertEquals(key(first), key(equivalent));
    assertEquals(
      key(first),
      key({ page: 0, size: 20, tags: ['new'] }),
    );
    assertNotEquals(key(first), key(changed));
  });

  it('encodes valid Dates by time value without conflating strings', () => {
    const instant = '2026-08-04T01:02:03.456Z';
    let serializationCalls = 0;
    const overridden = new Date(instant);
    overridden.toJSON = () => {
      serializationCalls += 1;
      throw new Error('Date serialization hooks must not run');
    };

    assertEquals(key(new Date(instant)), key(new Date(instant)));
    assertEquals(key(overridden), key(new Date(instant)));
    assertNotEquals(
      key(new Date(instant)),
      key(new Date('2026-08-05T01:02:03.456Z')),
    );
    assertNotEquals(key(new Date(instant)), key(instant));
    assertEquals(serializationCalls, 0);
  });

  it('accepts exactly 64 KiB of canonical bytes and rejects more', () => {
    const maximum = 'x'.repeat(32_763);

    assertEquals(CACHE_KEY_LIMITS, {
      canonicalBytes: 65_536,
      depth: 64,
      entries: 4096,
    });
    assertEquals(
      key(maximum),
      'Subject#load:v1:_fV8nfdNawQENVAiAnhNe70b_G7pgv3kALJe-Vu5lUU',
    );
    assertKeyError(() => key(`${maximum}x`), 'args[0]');
  });

  it('enforces depth and collection-entry limits at their boundaries', () => {
    key(wrapInArrays('leaf', CACHE_KEY_LIMITS.depth));
    assertKeyError(
      () => key(wrapInArrays([], CACHE_KEY_LIMITS.depth)),
      'args[0]',
    );
    assertKeyError(
      () => key(wrapInArrays({}, CACHE_KEY_LIMITS.depth)),
      'args[0]',
    );

    key(new Array(CACHE_KEY_LIMITS.entries));
    assertKeyError(
      () => key(new Array(CACHE_KEY_LIMITS.entries + 1)),
      'args[0]',
    );

    const maximumObject = Object.fromEntries(
      Array.from(
        { length: CACHE_KEY_LIMITS.entries },
        (_, index) => [String(index), undefined],
      ),
    );
    key(maximumObject);
    maximumObject[String(CACHE_KEY_LIMITS.entries)] = undefined;
    assertKeyError(() => key(maximumObject), 'args[0]');

    createDefaultCacheKey(PREFIX, new Array(CACHE_KEY_LIMITS.entries));
    assertKeyError(
      () =>
        createDefaultCacheKey(
          PREFIX,
          new Array(CACHE_KEY_LIMITS.entries + 1),
        ),
      'args',
    );
  });

  it('rejects unsupported primitives and built-ins', () => {
    const unsupported = [
      1n,
      Symbol('value'),
      () => 'value',
      new Date(Number.NaN),
      /value/,
      new Map(),
      new Set(),
      new ArrayBuffer(1),
      new DataView(new ArrayBuffer(1)),
      new Uint8Array(1),
      Object.assign(Object(1), { label: 'boxed' }),
      Object.assign(Object(false), { label: 'boxed' }),
    ];

    for (const value of unsupported) {
      assertKeyError(() => key(value), 'args[0]');
    }
  });

  it('rejects proxies without executing their traps', () => {
    let trapCalls = 0;
    const value = new Proxy({}, {
      getPrototypeOf() {
        trapCalls += 1;
        throw new Error('proxy trap must not run');
      },
      ownKeys() {
        trapCalls += 1;
        throw new Error('proxy trap must not run');
      },
    });

    assertKeyError(() => key(value), 'args[0]');
    assertEquals(trapCalls, 0);
  });

  it('rejects accessors and toJSON methods without invoking them', () => {
    let calls = 0;
    const accessor = {};
    Object.defineProperty(accessor, 'secret', {
      configurable: true,
      enumerable: true,
      get() {
        calls += 1;
        return 'secret';
      },
    });
    const serializable = {
      toJSON() {
        calls += 1;
        return 'serialized';
      },
    };
    const customBrand = {};
    Object.defineProperty(customBrand, Symbol.toStringTag, {
      get() {
        calls += 1;
        return 'Custom';
      },
    });

    assertKeyError(() => key(accessor), 'args[0].secret');
    assertKeyError(() => key(serializable), 'args[0].toJSON');
    assertKeyError(() => key(customBrand), 'args[0]');
    assertEquals(calls, 0);
  });

  it('rejects symbol keys', () => {
    const symbolKey = { value: 1, [Symbol('private')]: 2 };

    assertKeyError(() => key(symbolKey), 'args[0]');
  });

  it('accepts immutable data and repeated acyclic references', () => {
    const frozen = Object.freeze({ value: 1 });
    const shared = { value: 1 };

    assertEquals(key(frozen), key({ value: 1 }));
    assertEquals(key(Object.freeze([1])), key([1]));
    assertEquals(key(shared, shared), key({ value: 1 }, { value: 1 }));
  });

  it('rejects cycles', () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    assertKeyError(() => key(cyclic), 'args[0][0]');
  });

  it('bounds error paths without exposing long numeric property keys', () => {
    const marker = '31415926535897932384';
    const propertyKey = `${marker}${'1'.repeat(100_000)}`;
    const value = { [propertyKey]: Symbol('unsupported') };

    const error = assertKeyError(
      () => key(value),
      'args[0][property 0]',
    );
    assertEquals(error.message.includes(marker), false);
    assertEquals(error.message.length < 300, true);
  });
});
