import { assertEquals, assertNotEquals, assertThrows } from '@std/assert';
import { describe, it } from '@std/testing/bdd';

import {
  CACHE_KEY_PROTOCOL,
  createDefaultCacheKey,
} from '../../src/cache-key.ts';
import * as PublicApi from '../../src/index.ts';

const KiB = 1024;

function buildKey(...args: readonly unknown[]) {
  return createDefaultCacheKey('Subject#load', args);
}

function nestedArray(depth: number): unknown {
  let value: unknown = 'leaf';
  for (let index = 0; index < depth; index += 1) {
    value = [value];
  }
  return value;
}

function assertUnsupported(value: unknown, path: string): void {
  const error = assertThrows(() => buildKey(value), TypeError, path);
  assertEquals(error.message.includes('UseCache({ getId })'), true);
}

function varUintLength(value: bigint): bigint {
  let remaining = value;
  let length = 1n;
  while (remaining >= 0x80n) {
    remaining >>= 7n;
    length += 1n;
  }
  return length;
}

function singleArrayBufferCanonicalLength(byteLength: number): bigint {
  const binaryPayloadLength = BigInt(byteLength);
  const binaryLength = 1n + varUintLength(binaryPayloadLength) +
    binaryPayloadLength;
  const argumentsPayloadLength = 1n + binaryLength;
  return 1n + varUintLength(argumentsPayloadLength) +
    argumentsPayloadLength;
}

interface SampleRange {
  offset: bigint;
  length: bigint;
}

function samplingRanges(totalLength: bigint): SampleRange[] {
  const { headBytes, tailBytes, middle } = CACHE_KEY_PROTOCOL.budgets.sample;
  const headLength = BigInt(headBytes);
  const tailLength = BigInt(tailBytes);
  const middleStart = headLength;
  const middleEnd = totalLength - tailLength;
  const middleLength = middleEnd - middleStart;
  const strata = BigInt(middle.strata);
  const windowLength = BigInt(middle.bytesPerStratum);
  const ranges: SampleRange[] = [{ offset: 0n, length: headLength }];
  let state = CACHE_KEY_PROTOCOL.seed >>> 0;

  for (let index = 0n; index < strata; index += 1n) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;

    const start = middleStart + (middleLength * index) / strata;
    const end = middleStart + (middleLength * (index + 1n)) / strata;
    const available = end - start;
    const length = available < windowLength ? available : windowLength;
    const slack = available - length;
    const offset = slack === 0n
      ? start
      : start + ((slack + 1n) * BigInt(state)) / 0x1_0000_0000n;
    ranges.push({ offset, length });
  }

  ranges.push({ offset: totalLength - tailLength, length: tailLength });
  return ranges;
}

describe('createDefaultCacheKey', () => {
  it('locks the deeply frozen v1 protocol configuration', () => {
    assertEquals(CACHE_KEY_PROTOCOL, {
      version: 'v1',
      digest: { algorithm: 'md5', encoding: 'base64url' },
      budgets: {
        exactBytes: 64 * KiB,
        sample: {
          headBytes: 16 * KiB,
          tailBytes: 16 * KiB,
          middle: { strata: 32, bytesPerStratum: 1 * KiB },
        },
      },
      seed: 0x9e3779b9,
      limits: {
        depth: 64,
        workUnits: 32_768,
        entries: { object: 4096, map: 4096, set: 4096 },
      },
      tags: {
        exact: 1,
        sampled: 2,
        null: 16,
        undefined: 17,
        false: 18,
        true: 19,
        number: 20,
        zero: 21,
        negativeZero: 22,
        nan: 23,
        positiveInfinity: 24,
        negativeInfinity: 25,
        bigint: 26,
        string: 27,
        array: 32,
        hole: 33,
        object: 34,
        nullObject: 35,
        property: 36,
        date: 40,
        invalidDate: 41,
        regexp: 42,
        buffer: 48,
        arrayBuffer: 49,
        dataView: 50,
        int8Array: 51,
        uint8Array: 52,
        uint8ClampedArray: 53,
        int16Array: 54,
        uint16Array: 55,
        int32Array: 56,
        uint32Array: 57,
        float32Array: 58,
        float64Array: 59,
        bigint64Array: 60,
        biguint64Array: 61,
        float16Array: 62,
        map: 64,
        set: 65,
      },
    });

    assertEquals(Object.isFrozen(CACHE_KEY_PROTOCOL), true);
    assertEquals(Object.isFrozen(CACHE_KEY_PROTOCOL.budgets), true);
    assertEquals(Object.isFrozen(CACHE_KEY_PROTOCOL.budgets.sample), true);
    assertEquals(Object.isFrozen(CACHE_KEY_PROTOCOL.tags), true);
    assertEquals(Object.hasOwn(PublicApi, 'createDefaultCacheKey'), false);
    assertEquals(Object.hasOwn(PublicApi, 'CACHE_KEY_PROTOCOL'), false);
  });

  it('locks a stable v1 golden key without exposing argument text', () => {
    const result = buildKey('secret@example.com', 42, { active: true });

    assertEquals(
      result,
      {
        key: 'Subject#load:v1:3FatOHU-v7vAD6g2c9xoag',
        sampled: false,
      },
    );
    assertEquals(result.key.includes('secret@example.com'), false);
  });

  it('separates primitive types and special number values', () => {
    const values = [
      null,
      undefined,
      false,
      true,
      0,
      -0,
      1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1n,
      '1',
    ];
    const keys = values.map((value) => buildKey(value).key);

    assertEquals(new Set(keys).size, values.length);
  });

  it('sorts object keys while preserving Array, Map, and Set order', () => {
    assertEquals(
      buildKey({ first: 1, second: 2 }).key,
      buildKey({ second: 2, first: 1 }).key,
    );
    assertNotEquals(buildKey([1, 2]).key, buildKey([2, 1]).key);
    assertNotEquals(
      buildKey(new Map([['a', 1], ['b', 2]])).key,
      buildKey(new Map([['b', 2], ['a', 1]])).key,
    );
    assertNotEquals(
      buildKey(new Set(['a', 'b'])).key,
      buildKey(new Set(['b', 'a'])).key,
    );
  });

  it('encodes shared non-cyclic references by value', () => {
    const shared = { payload: 'x'.repeat(40 * KiB) };

    assertEquals(
      buildKey(shared, shared),
      buildKey(
        { payload: 'x'.repeat(40 * KiB) },
        { payload: 'x'.repeat(40 * KiB) },
      ),
    );
  });

  it('preserves Unicode code units and null-object identity', () => {
    const loneHighSurrogate = '\ud800';
    const replacementCharacter = '\ufffd';
    const nullObject = Object.create(null) as Record<string, unknown>;
    nullObject.value = loneHighSurrogate;

    assertEquals(buildKey(loneHighSurrogate).sampled, false);
    assertNotEquals(
      buildKey(loneHighSurrogate).key,
      buildKey(replacementCharacter).key,
    );
    assertNotEquals(
      buildKey(nullObject).key,
      buildKey({
        value: loneHighSurrogate,
      }).key,
    );
  });

  it('distinguishes sparse holes, explicit undefined, and supported built-ins', () => {
    const sparse = new Array(1);
    const regexp = /cache/giu;
    regexp.lastIndex = 3;
    const arrayBuffer = Uint8Array.from([1, 2, 3]).buffer;
    const view = new DataView(arrayBuffer);

    assertNotEquals(buildKey(sparse).key, buildKey([undefined]).key);
    assertNotEquals(
      buildKey(new Date('2026-01-01T00:00:00.000Z')).key,
      buildKey('2026-01-01T00:00:00.000Z').key,
    );
    assertNotEquals(
      buildKey(new Date(Number.NaN)).key,
      buildKey(Number.NaN).key,
    );
    assertNotEquals(buildKey(regexp).key, buildKey(/cache/giu).key);
    assertNotEquals(
      buildKey(Buffer.from([1, 2, 3])).key,
      buildKey(
        new Uint8Array([1, 2, 3]),
      ).key,
    );
    assertNotEquals(buildKey(arrayBuffer).key, buildKey(view).key);
    assertNotEquals(
      buildKey(new Uint16Array([1, 2])).key,
      buildKey(new Int16Array([1, 2])).key,
    );
  });

  it('keeps every container and binary-view type tag isolated', () => {
    const binaryValues: unknown[] = [
      Buffer.alloc(8),
      new ArrayBuffer(8),
      new DataView(new ArrayBuffer(8)),
      new Int8Array(8),
      new Uint8Array(8),
      new Uint8ClampedArray(8),
      new Int16Array(4),
      new Uint16Array(4),
      new Int32Array(2),
      new Uint32Array(2),
      new Float32Array(2),
      new Float64Array(1),
      new BigInt64Array(1),
      new BigUint64Array(1),
    ];
    const Float16Array = Reflect.get(globalThis, 'Float16Array') as
      | (new (length: number) => ArrayBufferView)
      | undefined;
    if (Float16Array) binaryValues.push(new Float16Array(4));

    assertEquals(
      new Set(binaryValues.map((value) => buildKey(value).key)).size,
      binaryValues.length,
    );

    const containers = [[], {}, new Map(), new Set()];
    assertEquals(
      new Set(containers.map((value) => buildKey(value).key)).size,
      containers.length,
    );
  });

  it('sorts Unicode property names by their original UTF-16 code units', () => {
    const loneSurrogate = '\ud800';
    const replacement = '\ufffd';
    const astral = '\ud83d\ude00';
    const first = Object.fromEntries([
      [loneSurrogate, 1],
      [replacement, 2],
      [astral, 3],
    ]);
    const second = Object.fromEntries([
      [astral, 3],
      [replacement, 2],
      [loneSurrogate, 1],
    ]);

    assertEquals(buildKey(first).key, buildKey(second).key);
    assertNotEquals(
      buildKey(first).key,
      buildKey(Object.fromEntries([
        [loneSurrogate, 2],
        [replacement, 1],
        [astral, 3],
      ])).key,
    );
  });

  it('never invokes getters, setters, or toJSON', () => {
    let calls = 0;
    const accessor = Object.defineProperty({}, 'secret', {
      enumerable: true,
      get() {
        calls += 1;
        return 'leaked';
      },
      set(_value: string) {
        calls += 1;
      },
    });
    const withToJSON = {
      toJSON() {
        calls += 1;
        return 'leaked';
      },
    };

    assertUnsupported(accessor, 'args[0].secret');
    assertUnsupported(withToJSON, 'args[0].toJSON');
    assertEquals(calls, 0);
  });

  it('rejects custom Buffer and typed-array properties without reading them', () => {
    let calls = 0;
    const typed = new Uint8Array([1]);
    Object.defineProperty(typed, 'secret', {
      enumerable: true,
      get() {
        calls += 1;
        return 'not-read';
      },
    });
    const buffer = Buffer.from([1]);
    Object.defineProperty(buffer, Symbol('secret'), { value: true });

    assertUnsupported(typed, 'args[0].secret');
    assertUnsupported(buffer, 'args[0]');
    assertEquals(calls, 0);
  });

  it('rejects unsupported values with their argument path and getId advice', () => {
    class CustomClass {}

    assertUnsupported(() => undefined, 'args[0]');
    assertUnsupported(Symbol('value'), 'args[0]');
    assertUnsupported(Promise.resolve(), 'args[0]');
    assertUnsupported(new WeakMap(), 'args[0]');
    assertUnsupported(new WeakSet(), 'args[0]');
    assertUnsupported(new CustomClass(), 'args[0]');

    if (typeof SharedArrayBuffer !== 'undefined') {
      assertUnsupported(new SharedArrayBuffer(1), 'args[0]');
      assertUnsupported(
        new Uint8Array(new SharedArrayBuffer(1)),
        'args[0]',
      );
    }

    const symbolKey = { supported: true };
    Object.defineProperty(symbolKey, Symbol('secret'), { value: true });
    assertUnsupported(symbolKey, 'args[0]');

    const nested = new Map<unknown, unknown>([[
      'key',
      { value: Promise.resolve() },
    ]]);
    assertUnsupported(nested, 'args[0]<map-value:0>.value');
  });

  it('rejects proxies and built-in subclasses without invoking proxy traps', () => {
    let traps = 0;
    const proxy = new Proxy({}, {
      getPrototypeOf() {
        traps += 1;
        return Object.prototype;
      },
      ownKeys() {
        traps += 1;
        return [];
      },
    });
    class CustomArray<T> extends Array<T> {}
    class CustomMap<K, V> extends Map<K, V> {}
    class CustomBytes extends Uint8Array {}

    assertUnsupported(proxy, 'args[0]');
    assertEquals(traps, 0);
    assertUnsupported(new CustomArray(), 'args[0]');
    assertUnsupported(new CustomMap(), 'args[0]');
    assertUnsupported(new CustomBytes(), 'args[0]');
  });

  it('rejects cycles and values beyond the configured depth', () => {
    const cycle: unknown[] = [];
    cycle.push(cycle);

    assertUnsupported(cycle, 'args[0][0]');
    assertEquals(
      buildKey(nestedArray(CACHE_KEY_PROTOCOL.limits.depth)).sampled,
      false,
    );
    assertUnsupported(
      nestedArray(CACHE_KEY_PROTOCOL.limits.depth + 1),
      'args[0][0]',
    );
  });

  it('accepts the Object, Map, and Set entry limits and rejects one more', () => {
    const limit = CACHE_KEY_PROTOCOL.limits.entries.object;
    const objectAtLimit = Object.fromEntries(
      Array.from({ length: limit }, (_, index) => [`k${index}`, index]),
    );
    const mapAtLimit = new Map(
      Array.from({ length: limit }, (_, index) => [index, index]),
    );
    const setAtLimit = new Set(
      Array.from({ length: limit }, (_, index) => index),
    );

    assertEquals(buildKey(objectAtLimit).sampled, true);
    assertEquals(buildKey(mapAtLimit).sampled, true);
    assertEquals(buildKey(setAtLimit).sampled, false);

    Reflect.set(objectAtLimit, `k${limit}`, limit);
    mapAtLimit.set(limit, limit);
    setAtLimit.add(limit);
    assertUnsupported(objectAtLimit, 'args[0]');
    assertUnsupported(mapAtLimit, 'args[0]');
    assertUnsupported(setAtLimit, 'args[0]');
  });

  it('bounds total planning work across otherwise-valid containers', () => {
    const accepted = Array.from({ length: 16_382 }, () => null);
    const rejected = Array.from({ length: 16_383 }, () => null);

    assertEquals(buildKey(accepted).sampled, true);
    assertUnsupported(rejected, 'args[0][16382]');

    assertEquals(
      buildKey(new Uint8Array(CACHE_KEY_PROTOCOL.limits.workUnits - 3))
        .sampled,
      false,
    );
    assertUnsupported(
      new Uint8Array(CACHE_KEY_PROTOCOL.limits.workUnits - 2),
      'args[0]',
    );
  });

  it('switches to sampling immediately above the exact encoding budget', () => {
    const exactPayloadBytes = CACHE_KEY_PROTOCOL.budgets.exactBytes - 9;
    const exact = new ArrayBuffer(exactPayloadBytes);
    const oversized = new ArrayBuffer(exactPayloadBytes + 1);

    assertEquals(
      singleArrayBufferCanonicalLength(exact.byteLength),
      BigInt(CACHE_KEY_PROTOCOL.budgets.exactBytes),
    );
    assertEquals(buildKey(exact).sampled, false);
    assertEquals(buildKey(oversized), {
      key: 'Subject#load:v1:A9mgRzb7GBR1aDUHk7lLhg',
      sampled: true,
    });
  });

  it('samples deterministic head, tail, and seeded middle windows', () => {
    const bytes = new Uint8Array(8 * 1024 * 1024);
    const baseline = buildKey(bytes.buffer);
    const totalLength = singleArrayBufferCanonicalLength(bytes.byteLength);
    const payloadStart = totalLength - BigInt(bytes.byteLength);
    const ranges = samplingRanges(totalLength);

    assertEquals(baseline, {
      key: 'Subject#load:v1:PL0j8OXMzufp6VlBZWv_YA',
      sampled: true,
    });
    assertEquals(buildKey(bytes.buffer), baseline);
    assertEquals(ranges.length, 34);

    for (const range of ranges) {
      const globalPosition = range.offset < payloadStart
        ? payloadStart
        : range.offset;
      const index = Number(globalPosition - payloadStart);
      bytes[index] = 1;
      assertNotEquals(buildKey(bytes.buffer).key, baseline.key);
      bytes[index] = 0;
    }

    let unsampledIndex = -1;
    for (let index = 0; index < bytes.byteLength; index += 1) {
      const position = payloadStart + BigInt(index);
      if (
        ranges.every((range) =>
          position < range.offset || position >= range.offset + range.length
        )
      ) {
        unsampledIndex = index;
        break;
      }
    }
    assertNotEquals(unsampledIndex, -1);
    bytes[unsampledIndex] = 1;
    assertEquals(buildKey(bytes.buffer).key, baseline.key);
  });

  it('includes source length and sample positions in sampled identities', () => {
    const first = new ArrayBuffer(8 * 1024 * 1024);
    const second = new ArrayBuffer(first.byteLength + 1);

    assertNotEquals(buildKey(first).key, buildKey(second).key);
    assertEquals(buildKey(first), buildKey(first));
  });
});
