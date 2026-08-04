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

describe('createDefaultCacheKey', () => {
  it('remains internal to the package root', () => {
    assertEquals('createDefaultCacheKey' in PublicApi, false);
    assertEquals('CACHE_KEY_LIMITS' in PublicApi, false);
  });

  it('locks the complete supported v1 type protocol to one golden key', () => {
    const sparse: Array<string | undefined> = ['first'];
    sparse.length = 3;
    sparse[2] = undefined;
    const nullPrototype = Object.assign(Object.create(null), {
      value: 'null-prototype',
    });
    const result = key(
      null,
      undefined,
      false,
      true,
      0,
      -0,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      'text',
      sparse,
      { enabled: true },
      nullPrototype,
    );

    assertEquals(
      result,
      'Subject#load:v1:nof1eN2G_ZH-24PuLuUM7onoFCpBdxADj1RIS-gl0UY',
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

  it('rejects unsupported primitives, built-ins, and class instances', () => {
    class CustomValue {}

    const unsupported = [
      1n,
      Symbol('value'),
      () => 'value',
      new Date(0),
      /value/,
      new Map(),
      new Set(),
      new ArrayBuffer(1),
      new DataView(new ArrayBuffer(1)),
      new Uint8Array(1),
      new CustomValue(),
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

    assertKeyError(() => key(accessor), 'args[0].secret');
    assertKeyError(() => key(serializable), 'args[0].toJSON');
    assertEquals(calls, 0);
  });

  it('rejects symbol keys, integrity levels, and non-standard descriptors', () => {
    const symbolKey = { value: 1, [Symbol('private')]: 2 };
    const frozen = Object.freeze({ value: 1 });
    const nonExtensibleObject = Object.preventExtensions({});
    const nonExtensibleArray = Object.preventExtensions([1]);
    const readonlyProperty = {};
    Object.defineProperty(readonlyProperty, 'value', {
      configurable: true,
      enumerable: true,
      value: 1,
      writable: false,
    });

    assertKeyError(() => key(symbolKey), 'args[0]');
    assertKeyError(() => key(frozen), 'args[0]');
    assertKeyError(() => key(nonExtensibleObject), 'args[0]');
    assertKeyError(() => key(nonExtensibleArray), 'args[0]');
    assertKeyError(() => key(readonlyProperty), 'args[0].value');
  });

  it('rejects cycles and shared references instead of losing topology', () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    assertKeyError(() => key(cyclic), 'args[0][0]');

    const shared = { value: 1 };
    assertKeyError(() => key(shared, shared), 'args[1]');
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
