import { createHash } from 'node:crypto';
import { types as nodeTypes } from 'node:util';

const KiB = 1024;
const MAX_PATH_KEY_CODE_UNITS = 80;

function deepFreeze<T extends Record<PropertyKey, unknown>>(
  value: T,
): Readonly<T> {
  for (const nested of Reflect.ownKeys(value).map((key) => value[key])) {
    if (nested !== null && typeof nested === 'object') {
      deepFreeze(nested as Record<PropertyKey, unknown>);
    }
  }
  return Object.freeze(value);
}

export const CACHE_KEY_PROTOCOL = deepFreeze(
  {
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
  } as const,
);

type ChunkWriter = (chunk: Uint8Array) => void;

// Segments expose canonical byte ranges lazily so sampled keys never allocate
// the complete encoding of large strings, binaries, or sparse structures.
interface Segment {
  readonly length: bigint;
  writeRange(offset: bigint, length: bigint, write: ChunkWriter): void;
}

class ByteSegment implements Segment {
  readonly length: bigint;

  constructor(private readonly bytes: Uint8Array) {
    this.length = BigInt(bytes.byteLength);
  }

  writeRange(offset: bigint, length: bigint, write: ChunkWriter): void {
    if (length === 0n) return;
    const start = Number(offset);
    write(this.bytes.subarray(start, start + Number(length)));
  }
}

class Utf16Segment implements Segment {
  readonly length: bigint;

  constructor(private readonly value: string) {
    this.length = BigInt(value.length) * 2n;
  }

  writeRange(offset: bigint, length: bigint, write: ChunkWriter): void {
    let position = Number(offset);
    let remaining = Number(length);

    while (remaining > 0) {
      const chunkLength = Math.min(remaining, 8192);
      const chunk = new Uint8Array(chunkLength);
      for (let index = 0; index < chunkLength; index += 1) {
        const bytePosition = position + index;
        const codeUnit = this.value.charCodeAt(Math.floor(bytePosition / 2));
        chunk[index] = bytePosition % 2 === 0 ? codeUnit >>> 8 : codeUnit;
      }
      write(chunk);
      position += chunkLength;
      remaining -= chunkLength;
    }
  }
}

class TypedArraySegment implements Segment {
  readonly length: bigint;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly elementBytes: number,
  ) {
    this.length = BigInt(bytes.byteLength);
  }

  writeRange(offset: bigint, length: bigint, write: ChunkWriter): void {
    if (length === 0n) return;
    if (this.elementBytes === 1 || !LITTLE_ENDIAN) {
      const start = Number(offset);
      write(this.bytes.subarray(start, start + Number(length)));
      return;
    }

    let position = Number(offset);
    let remaining = Number(length);
    while (remaining > 0) {
      const chunkLength = Math.min(remaining, 8192);
      const chunk = new Uint8Array(chunkLength);
      for (let index = 0; index < chunkLength; index += 1) {
        const canonicalPosition = position + index;
        const elementStart = canonicalPosition -
          (canonicalPosition % this.elementBytes);
        const byteInElement = canonicalPosition % this.elementBytes;
        chunk[index] = this.bytes[
          elementStart + this.elementBytes - byteInElement - 1
        ];
      }
      write(chunk);
      position += chunkLength;
      remaining -= chunkLength;
    }
  }
}

class CompositeSegment implements Segment {
  readonly length: bigint;
  private readonly ends: readonly bigint[];

  constructor(private readonly segments: readonly Segment[]) {
    const ends: bigint[] = [];
    let length = 0n;
    for (const segment of segments) {
      length += segment.length;
      ends.push(length);
    }
    this.length = length;
    this.ends = ends;
  }

  writeRange(offset: bigint, length: bigint, write: ChunkWriter): void {
    if (length === 0n) return;

    let index = this.findSegment(offset);
    let segmentStart = index === 0 ? 0n : this.ends[index - 1];
    let position = offset;
    let remaining = length;

    while (remaining > 0n) {
      const segment = this.segments[index];
      const localOffset = position - segmentStart;
      const available = segment.length - localOffset;
      const take = available < remaining ? available : remaining;
      segment.writeRange(localOffset, take, write);
      remaining -= take;
      position += take;
      index += 1;
      segmentStart += segment.length;
    }
  }

  private findSegment(offset: bigint): number {
    let low = 0;
    let high = this.ends.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.ends[middle] <= offset) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  }
}

interface PlanContext {
  readonly active: WeakSet<object>;
  readonly shape: number[];
  readonly shapeExtras: WeakMap<object, Segment>;
  workUnits: number;
}

interface ArgumentsPlan {
  readonly canonical: Segment;
  readonly shape: Uint8Array;
}

interface SampleRange {
  readonly offset: bigint;
  readonly length: bigint;
}

const EMPTY = new ByteSegment(new Uint8Array());
const LITTLE_ENDIAN = new Uint8Array(Uint16Array.of(0x0102).buffer)[0] === 0x02;
const MAP_SIZE_GETTER = Object.getOwnPropertyDescriptor(
  Map.prototype,
  'size',
)!.get!;
const MAP_ENTRIES = Map.prototype.entries;
const SET_SIZE_GETTER = Object.getOwnPropertyDescriptor(
  Set.prototype,
  'size',
)!.get!;
const SET_VALUES = Set.prototype.values;
const DATE_GET_TIME = Date.prototype.getTime;
const REGEXP_SOURCE_GETTER = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  'source',
)!.get!;
const REGEXP_FLAG_GETTERS = [
  [Object.getOwnPropertyDescriptor(RegExp.prototype, 'hasIndices')?.get, 'd'],
  [Object.getOwnPropertyDescriptor(RegExp.prototype, 'global')?.get, 'g'],
  [Object.getOwnPropertyDescriptor(RegExp.prototype, 'ignoreCase')?.get, 'i'],
  [Object.getOwnPropertyDescriptor(RegExp.prototype, 'multiline')?.get, 'm'],
  [Object.getOwnPropertyDescriptor(RegExp.prototype, 'dotAll')?.get, 's'],
  [Object.getOwnPropertyDescriptor(RegExp.prototype, 'unicode')?.get, 'u'],
  [Object.getOwnPropertyDescriptor(RegExp.prototype, 'unicodeSets')?.get, 'v'],
  [Object.getOwnPropertyDescriptor(RegExp.prototype, 'sticky')?.get, 'y'],
] as const;
const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype);
const TYPED_ARRAY_BUFFER_GETTER = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  'buffer',
)!.get!;
const TYPED_ARRAY_BYTE_OFFSET_GETTER = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  'byteOffset',
)!.get!;
const TYPED_ARRAY_BYTE_LENGTH_GETTER = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  'byteLength',
)!.get!;
const TYPED_ARRAY_LENGTH_GETTER = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  'length',
)!.get!;
const DATA_VIEW_BUFFER_GETTER = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  'buffer',
)!.get!;
const DATA_VIEW_BYTE_OFFSET_GETTER = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  'byteOffset',
)!.get!;
const DATA_VIEW_BYTE_LENGTH_GETTER = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  'byteLength',
)!.get!;

function bytes(...values: number[]): Segment {
  return new ByteSegment(Uint8Array.from(values));
}

function composite(segments: readonly Segment[]): Segment {
  const populated = segments.filter((segment) => segment.length !== 0n);
  if (populated.length === 0) return EMPTY;
  if (populated.length === 1) return populated[0];
  return new CompositeSegment(populated);
}

function encodeVarUint(value: bigint): Uint8Array {
  const encoded: number[] = [];
  let remaining = value;
  do {
    let byte = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining !== 0n) byte |= 0x80;
    encoded.push(byte);
  } while (remaining !== 0n);
  return Uint8Array.from(encoded);
}

function tlv(tag: number, payload: Segment = EMPTY): Segment {
  return composite([
    bytes(tag),
    new ByteSegment(encodeVarUint(payload.length)),
    payload,
  ]);
}

function scalar(tag: number): Segment {
  return tlv(tag);
}

function varUint(value: number | bigint): Segment {
  return new ByteSegment(encodeVarUint(BigInt(value)));
}

function utf16(tag: number, value: string): Segment {
  return tlv(tag, new Utf16Segment(value));
}

function numberPayload(value: number): Segment {
  const encoded = new Uint8Array(8);
  new DataView(encoded.buffer).setFloat64(0, value, false);
  return new ByteSegment(encoded);
}

function numberSegment(value: number): Segment {
  const { tags } = CACHE_KEY_PROTOCOL;
  if (Object.is(value, -0)) return scalar(tags.negativeZero);
  if (value === 0) return scalar(tags.zero);
  if (Number.isNaN(value)) return scalar(tags.nan);
  if (value === Number.POSITIVE_INFINITY) {
    return scalar(tags.positiveInfinity);
  }
  if (value === Number.NEGATIVE_INFINITY) {
    return scalar(tags.negativeInfinity);
  }
  return tlv(tags.number, numberPayload(value));
}

function fail(path: string, reason: string): never {
  throw new TypeError(
    `Cannot create a default cache key for ${path}: ${reason}. ` +
      'Provide UseCache({ getId }) to select a stable cache identity.',
  );
}

function charge(context: PlanContext, units: number, path: string): void {
  context.workUnits += units;
  if (context.workUnits > CACHE_KEY_PROTOCOL.limits.workUnits) {
    fail(
      path,
      `the value exceeds the ${CACHE_KEY_PROTOCOL.limits.workUnits}-unit ` +
        'complexity limit',
    );
  }
}

function propertyPath(path: string, key: string): string {
  if (
    key.length <= MAX_PATH_KEY_CODE_UNITS &&
    /^[A-Za-z_$][0-9A-Za-z_$]*$/.test(key)
  ) return `${path}.${key}`;

  let escaped = '';
  const displayedLength = Math.min(key.length, MAX_PATH_KEY_CODE_UNITS);
  for (let index = 0; index < displayedLength; index += 1) {
    const codeUnit = key.charCodeAt(index);
    if (codeUnit === 0x22 || codeUnit === 0x5c) {
      escaped += `\\${String.fromCharCode(codeUnit)}`;
    } else if (codeUnit >= 0x20 && codeUnit <= 0x7e) {
      escaped += String.fromCharCode(codeUnit);
    } else {
      escaped += `\\u${codeUnit.toString(16).padStart(4, '0')}`;
    }
  }
  if (displayedLength !== key.length) escaped += '...';
  return `${path}["${escaped}"]`;
}

function assertDepth(depth: number, path: string): void {
  if (depth > CACHE_KEY_PROTOCOL.limits.depth) {
    fail(path, `the value exceeds depth ${CACHE_KEY_PROTOCOL.limits.depth}`);
  }
}

function assertDataDescriptor(
  descriptor: PropertyDescriptor,
  path: string,
): asserts descriptor is PropertyDescriptor & { value: unknown } {
  if (!('value' in descriptor)) {
    fail(path, 'accessor properties are not supported');
  }
}

function assertNoCustomProperties(
  value: object,
  allowed: ReadonlySet<string>,
  path: string,
): void {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') {
      fail(path, 'symbol properties are not supported');
    }
    const currentPath = propertyPath(path, key);
    if (!allowed.has(key)) {
      fail(
        currentPath,
        'custom properties on built-in values are not supported',
      );
    }
    assertDataDescriptor(
      Object.getOwnPropertyDescriptor(value, key)!,
      currentPath,
    );
  }
}

function assertPrototype(
  value: object,
  expected: object,
  path: string,
): void {
  if (Object.getPrototypeOf(value) !== expected) {
    fail(path, 'custom class instances are not supported');
  }
}

function segmentTag(segment: Segment): number {
  let tag: number | undefined;
  segment.writeRange(0n, 1n, (chunk) => {
    tag = chunk[0];
  });
  if (tag === undefined) throw new TypeError('Invalid empty value segment');
  return tag;
}

function setShapeExtra(
  context: PlanContext,
  segment: Segment,
  extra: Segment,
): Segment {
  context.shapeExtras.set(segment, extra);
  return segment;
}

function recordShape(context: PlanContext, segment: Segment): Segment {
  // Sampled keys retain all structural lengths/counts even when value bytes fall
  // outside the selected canonical ranges.
  const extra = context.shapeExtras.get(segment) ?? EMPTY;
  context.shape.push(segmentTag(segment));
  appendShapeBytes(context, encodeVarUint(segment.length));
  appendShapeBytes(context, encodeVarUint(extra.length));
  extra.writeRange(
    0n,
    extra.length,
    (chunk) => appendShapeBytes(context, chunk),
  );
  return segment;
}

function appendShapeBytes(context: PlanContext, bytes: Uint8Array): void {
  for (const byte of bytes) context.shape.push(byte);
}

function arrayIndex(key: string): number | undefined {
  const index = Number(key);
  if (
    Number.isInteger(index) && index >= 0 && index < 0xffff_ffff &&
    String(index) === key
  ) {
    return index;
  }
  return undefined;
}

function assertIndexedProperties(
  value: ArrayBufferView,
  length: number,
  path: string,
): void {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') {
      fail(path, 'symbol properties are not supported');
    }
    const index = arrayIndex(key);
    if (index !== undefined && index < length) continue;

    const currentPath = propertyPath(path, key);
    assertDataDescriptor(
      Object.getOwnPropertyDescriptor(value, key)!,
      currentPath,
    );
    fail(
      currentPath,
      'custom properties on Buffer and typed arrays are not supported',
    );
  }
}

function planArray(
  value: unknown[],
  path: string,
  depth: number,
  context: PlanContext,
): Segment {
  const entries: Array<{
    descriptor: PropertyDescriptor & { value: unknown };
    index: number;
  }> = [];

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') {
      fail(path, 'symbol properties are not supported');
    }
    if (key === 'length') continue;
    const index = arrayIndex(key);
    const currentPath = index === undefined
      ? propertyPath(path, key)
      : `${path}[${index}]`;
    if (index === undefined) {
      fail(currentPath, 'custom Array properties are not supported');
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    assertDataDescriptor(descriptor, currentPath);
    entries.push({ descriptor, index });
  }

  charge(context, entries.length, path);
  entries.sort((left, right) => left.index - right.index);
  const payload: Segment[] = [
    varUint(value.length),
    varUint(entries.length),
  ];
  const shapeExtra: Segment[] = [
    varUint(value.length),
    varUint(entries.length),
  ];
  let position = 0;
  for (const entry of entries) {
    payload.push(
      tlv(CACHE_KEY_PROTOCOL.tags.hole, varUint(entry.index - position)),
    );
    shapeExtra.push(varUint(entry.index));
    payload.push(
      planValue(
        entry.descriptor.value,
        `${path}[${entry.index}]`,
        depth + 1,
        context,
      ),
    );
    position = entry.index + 1;
  }
  payload.push(
    tlv(CACHE_KEY_PROTOCOL.tags.hole, varUint(value.length - position)),
  );
  return setShapeExtra(
    context,
    tlv(CACHE_KEY_PROTOCOL.tags.array, composite(payload)),
    composite(shapeExtra),
  );
}

function planObject(
  value: Record<string, unknown>,
  path: string,
  depth: number,
  context: PlanContext,
): Segment {
  const keys = Reflect.ownKeys(value);
  for (const key of keys) {
    if (typeof key === 'symbol') {
      fail(path, 'symbol properties are not supported');
    }
  }
  if (keys.length > CACHE_KEY_PROTOCOL.limits.entries.object) {
    fail(
      path,
      `Object has more than ${CACHE_KEY_PROTOCOL.limits.entries.object} properties`,
    );
  }

  const stringKeys = keys as string[];
  charge(context, stringKeys.length, path);
  stringKeys.sort();
  const payload: Segment[] = [
    varUint(stringKeys.length),
  ];
  const shapeExtra: Segment[] = [varUint(stringKeys.length)];
  for (const key of stringKeys) {
    const currentPath = propertyPath(path, key);
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    assertDataDescriptor(descriptor, currentPath);
    payload.push(utf16(CACHE_KEY_PROTOCOL.tags.property, key));
    shapeExtra.push(varUint(key.length));
    payload.push(
      planValue(descriptor.value, currentPath, depth + 1, context),
    );
  }

  const tag = Object.getPrototypeOf(value) === null
    ? CACHE_KEY_PROTOCOL.tags.nullObject
    : CACHE_KEY_PROTOCOL.tags.object;
  return setShapeExtra(
    context,
    tlv(tag, composite(payload)),
    composite(shapeExtra),
  );
}

function mapSize(value: Map<unknown, unknown>): number {
  return Reflect.apply(MAP_SIZE_GETTER, value, []) as number;
}

function setSize(value: Set<unknown>): number {
  return Reflect.apply(SET_SIZE_GETTER, value, []) as number;
}

function planMap(
  value: Map<unknown, unknown>,
  path: string,
  depth: number,
  context: PlanContext,
): Segment {
  assertNoCustomProperties(value, new Set(), path);
  const size = mapSize(value);
  if (size > CACHE_KEY_PROTOCOL.limits.entries.map) {
    fail(
      path,
      `Map has more than ${CACHE_KEY_PROTOCOL.limits.entries.map} entries`,
    );
  }
  charge(context, size, path);

  const payload: Segment[] = [varUint(size)];
  let index = 0;
  for (const [key, item] of Reflect.apply(MAP_ENTRIES, value, [])) {
    payload.push(
      planValue(key, `${path}<map-key:${index}>`, depth + 1, context),
      planValue(item, `${path}<map-value:${index}>`, depth + 1, context),
    );
    index += 1;
  }
  return setShapeExtra(
    context,
    tlv(CACHE_KEY_PROTOCOL.tags.map, composite(payload)),
    varUint(size),
  );
}

function planSet(
  value: Set<unknown>,
  path: string,
  depth: number,
  context: PlanContext,
): Segment {
  assertNoCustomProperties(value, new Set(), path);
  const size = setSize(value);
  if (size > CACHE_KEY_PROTOCOL.limits.entries.set) {
    fail(
      path,
      `Set has more than ${CACHE_KEY_PROTOCOL.limits.entries.set} entries`,
    );
  }
  charge(context, size, path);

  const payload: Segment[] = [varUint(size)];
  let index = 0;
  for (const item of Reflect.apply(SET_VALUES, value, [])) {
    payload.push(planValue(item, `${path}<set:${index}>`, depth + 1, context));
    index += 1;
  }
  return setShapeExtra(
    context,
    tlv(CACHE_KEY_PROTOCOL.tags.set, composite(payload)),
    varUint(size),
  );
}

function regexpFlags(value: RegExp): string {
  let flags = '';
  for (const [getter, flag] of REGEXP_FLAG_GETTERS) {
    if (getter && Reflect.apply(getter, value, [])) flags += flag;
  }
  return flags;
}

function viewState(value: ArrayBufferView): {
  buffer: ArrayBufferLike;
  byteLength: number;
  byteOffset: number;
} {
  const dataView = nodeTypes.isDataView(value);
  const buffer = Reflect.apply(
    dataView ? DATA_VIEW_BUFFER_GETTER : TYPED_ARRAY_BUFFER_GETTER,
    value,
    [],
  ) as ArrayBufferLike;
  const byteOffset = Reflect.apply(
    dataView ? DATA_VIEW_BYTE_OFFSET_GETTER : TYPED_ARRAY_BYTE_OFFSET_GETTER,
    value,
    [],
  ) as number;
  const byteLength = Reflect.apply(
    dataView ? DATA_VIEW_BYTE_LENGTH_GETTER : TYPED_ARRAY_BYTE_LENGTH_GETTER,
    value,
    [],
  ) as number;
  return { buffer, byteLength, byteOffset };
}

function visibleBytes(value: ArrayBufferView, path: string): Uint8Array {
  const { buffer, byteLength, byteOffset } = viewState(value);
  if (nodeTypes.isSharedArrayBuffer(buffer)) {
    fail(path, 'SharedArrayBuffer-backed views are not supported');
  }
  return new Uint8Array(buffer, byteOffset, byteLength);
}

function typedArrayTag(value: NodeJS.TypedArray): number {
  const { tags } = CACHE_KEY_PROTOCOL;
  if (nodeTypes.isInt8Array(value)) return tags.int8Array;
  if (nodeTypes.isUint8ClampedArray(value)) return tags.uint8ClampedArray;
  if (nodeTypes.isUint8Array(value)) return tags.uint8Array;
  if (nodeTypes.isInt16Array(value)) return tags.int16Array;
  if (nodeTypes.isUint16Array(value)) return tags.uint16Array;
  if (nodeTypes.isInt32Array(value)) return tags.int32Array;
  if (nodeTypes.isUint32Array(value)) return tags.uint32Array;
  if (nodeTypes.isFloat32Array(value)) return tags.float32Array;
  if (nodeTypes.isFloat64Array(value)) return tags.float64Array;
  if (nodeTypes.isBigInt64Array(value)) return tags.bigint64Array;
  if (nodeTypes.isBigUint64Array(value)) return tags.biguint64Array;
  const isFloat16Array = (
    nodeTypes as typeof nodeTypes & {
      isFloat16Array?: (candidate: unknown) => boolean;
    }
  ).isFloat16Array;
  if (isFloat16Array?.(value)) return tags.float16Array;
  throw new TypeError('Unknown typed array');
}

function typedArrayLength(value: NodeJS.TypedArray): number {
  return Reflect.apply(TYPED_ARRAY_LENGTH_GETTER, value, []) as number;
}

function typedArrayPrototype(tag: number): object {
  const { tags } = CACHE_KEY_PROTOCOL;
  if (tag === tags.int8Array) return Int8Array.prototype;
  if (tag === tags.uint8Array) return Uint8Array.prototype;
  if (tag === tags.uint8ClampedArray) return Uint8ClampedArray.prototype;
  if (tag === tags.int16Array) return Int16Array.prototype;
  if (tag === tags.uint16Array) return Uint16Array.prototype;
  if (tag === tags.int32Array) return Int32Array.prototype;
  if (tag === tags.uint32Array) return Uint32Array.prototype;
  if (tag === tags.float32Array) return Float32Array.prototype;
  if (tag === tags.float64Array) return Float64Array.prototype;
  if (tag === tags.bigint64Array) return BigInt64Array.prototype;
  if (tag === tags.biguint64Array) return BigUint64Array.prototype;
  const Float16Array = Reflect.get(globalThis, 'Float16Array') as
    | { prototype: object }
    | undefined;
  if (tag === tags.float16Array && Float16Array) return Float16Array.prototype;
  throw new TypeError('Unknown typed array tag');
}

function typedArrayElementBytes(tag: number): number {
  const { tags } = CACHE_KEY_PROTOCOL;
  if (
    tag === tags.int8Array || tag === tags.uint8Array ||
    tag === tags.uint8ClampedArray
  ) return 1;
  if (
    tag === tags.int16Array || tag === tags.uint16Array ||
    tag === tags.float16Array
  ) return 2;
  if (
    tag === tags.int32Array || tag === tags.uint32Array ||
    tag === tags.float32Array
  ) return 4;
  if (
    tag === tags.float64Array || tag === tags.bigint64Array ||
    tag === tags.biguint64Array
  ) return 8;
  throw new TypeError('Unknown typed array tag');
}

function planObjectValue(
  value: object,
  path: string,
  depth: number,
  context: PlanContext,
): Segment {
  if (nodeTypes.isProxy(value)) fail(path, 'Proxy values are not supported');
  if (nodeTypes.isPromise(value)) {
    fail(path, 'Promise values are not supported');
  }
  if (nodeTypes.isWeakMap(value)) {
    fail(path, 'WeakMap values are not supported');
  }
  if (nodeTypes.isWeakSet(value)) {
    fail(path, 'WeakSet values are not supported');
  }
  if (nodeTypes.isSharedArrayBuffer(value)) {
    fail(path, 'SharedArrayBuffer values are not supported');
  }

  if (Array.isArray(value)) {
    assertPrototype(value, Array.prototype, path);
    return planArray(value, path, depth, context);
  }
  if (nodeTypes.isDate(value)) {
    assertPrototype(value, Date.prototype, path);
    assertNoCustomProperties(value, new Set(), path);
    const timestamp = Reflect.apply(DATE_GET_TIME, value, []) as number;
    return Number.isNaN(timestamp)
      ? scalar(CACHE_KEY_PROTOCOL.tags.invalidDate)
      : tlv(CACHE_KEY_PROTOCOL.tags.date, numberPayload(timestamp));
  }
  if (nodeTypes.isRegExp(value)) {
    assertPrototype(value, RegExp.prototype, path);
    assertNoCustomProperties(value, new Set(['lastIndex']), path);
    const source = Reflect.apply(REGEXP_SOURCE_GETTER, value, []) as string;
    const lastIndex =
      Object.getOwnPropertyDescriptor(value, 'lastIndex')!.value;
    return tlv(
      CACHE_KEY_PROTOCOL.tags.regexp,
      composite([
        utf16(CACHE_KEY_PROTOCOL.tags.string, source),
        utf16(CACHE_KEY_PROTOCOL.tags.string, regexpFlags(value)),
        planValue(lastIndex, `${path}.lastIndex`, depth + 1, context),
      ]),
    );
  }
  if (Buffer.isBuffer(value)) {
    assertPrototype(value, Buffer.prototype, path);
    const length = typedArrayLength(value);
    charge(context, length, path);
    assertIndexedProperties(value, length, path);
    return tlv(
      CACHE_KEY_PROTOCOL.tags.buffer,
      composite([
        varUint(length),
        new ByteSegment(visibleBytes(value, path)),
      ]),
    );
  }
  if (nodeTypes.isArrayBuffer(value)) {
    assertPrototype(value, ArrayBuffer.prototype, path);
    assertNoCustomProperties(value, new Set(), path);
    return tlv(
      CACHE_KEY_PROTOCOL.tags.arrayBuffer,
      new ByteSegment(new Uint8Array(value)),
    );
  }
  if (nodeTypes.isDataView(value)) {
    assertPrototype(value, DataView.prototype, path);
    assertNoCustomProperties(value, new Set(), path);
    const { byteLength } = viewState(value);
    return tlv(
      CACHE_KEY_PROTOCOL.tags.dataView,
      composite([
        varUint(byteLength),
        new ByteSegment(visibleBytes(value, path)),
      ]),
    );
  }
  if (nodeTypes.isTypedArray(value)) {
    const typed = value as NodeJS.TypedArray;
    const tag = typedArrayTag(typed);
    assertPrototype(typed, typedArrayPrototype(tag), path);
    const length = typedArrayLength(typed);
    charge(context, length, path);
    assertIndexedProperties(typed, length, path);
    const planned = tlv(
      tag,
      composite([
        varUint(length),
        new TypedArraySegment(
          visibleBytes(typed, path),
          typedArrayElementBytes(tag),
        ),
      ]),
    );
    return setShapeExtra(
      context,
      planned,
      varUint(length),
    );
  }
  if (nodeTypes.isMap(value)) {
    assertPrototype(value, Map.prototype, path);
    return planMap(value, path, depth, context);
  }
  if (nodeTypes.isSet(value)) {
    assertPrototype(value, Set.prototype, path);
    return planSet(value, path, depth, context);
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) {
    return planObject(
      value as Record<string, unknown>,
      path,
      depth,
      context,
    );
  }
  fail(path, 'custom class instances are not supported');
}

function planValue(
  value: unknown,
  path: string,
  depth: number,
  context: PlanContext,
): Segment {
  assertDepth(depth, path);
  charge(context, 1, path);
  const { tags } = CACHE_KEY_PROTOCOL;

  if (value === null) return recordShape(context, scalar(tags.null));
  switch (typeof value) {
    case 'undefined':
      return recordShape(context, scalar(tags.undefined));
    case 'boolean':
      return recordShape(context, scalar(value ? tags.true : tags.false));
    case 'number':
      return recordShape(context, numberSegment(value));
    case 'bigint':
      return recordShape(context, utf16(tags.bigint, value.toString(10)));
    case 'string':
      return recordShape(context, utf16(tags.string, value));
    case 'function':
      return fail(path, 'function values are not supported');
    case 'symbol':
      return fail(path, 'Symbol values are not supported');
    case 'object': {
      if (context.active.has(value)) {
        fail(path, 'cyclic references are not supported');
      }

      context.active.add(value);
      try {
        const planned = planObjectValue(value, path, depth, context);
        return recordShape(context, planned);
      } finally {
        context.active.delete(value);
      }
    }
  }
  throw new TypeError('Unknown JavaScript value type');
}

function planArguments(args: readonly unknown[]): ArgumentsPlan {
  const context: PlanContext = {
    active: new WeakSet(),
    shape: [],
    shapeExtras: new WeakMap(),
    workUnits: 0,
  };
  charge(context, 1 + args.length, 'args');
  const payload: Segment[] = [varUint(args.length)];
  for (let index = 0; index < args.length; index += 1) {
    payload.push(planValue(args[index], `args[${index}]`, 0, context));
  }
  const canonical = setShapeExtra(
    context,
    tlv(CACHE_KEY_PROTOCOL.tags.array, composite(payload)),
    varUint(args.length),
  );
  recordShape(context, canonical);
  return { canonical, shape: Uint8Array.from(context.shape) };
}

function nextXorshift32(state: number): number {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return state >>> 0;
}

function createSamplingRanges(totalLength: bigint): readonly SampleRange[] {
  const { headBytes, tailBytes, middle } = CACHE_KEY_PROTOCOL.budgets.sample;
  const headLength = BigInt(headBytes);
  const tailLength = BigInt(tailBytes);
  const middleStart = headLength;
  const middleEnd = totalLength - tailLength;
  const middleLength = middleEnd - middleStart;
  const strata = BigInt(middle.strata);
  const requestedWindowLength = BigInt(middle.bytesPerStratum);
  const ranges: SampleRange[] = [{ offset: 0n, length: headLength }];
  let state = CACHE_KEY_PROTOCOL.seed >>> 0;

  for (let index = 0n; index < strata; index += 1n) {
    state = nextXorshift32(state);
    const start = middleStart + (middleLength * index) / strata;
    const end = middleStart + (middleLength * (index + 1n)) / strata;
    const available = end - start;
    const length = available < requestedWindowLength
      ? available
      : requestedWindowLength;
    const slack = available - length;
    const offset = slack === 0n
      ? start
      : start + ((slack + 1n) * BigInt(state)) / 0x1_0000_0000n;
    ranges.push({ offset, length });
  }

  ranges.push({ offset: totalLength - tailLength, length: tailLength });
  return ranges;
}

function digestPlan(plan: ArgumentsPlan, sampled: boolean): string {
  const { canonical, shape } = plan;
  const hash = createHash(CACHE_KEY_PROTOCOL.digest.algorithm);
  hash.update(Uint8Array.of(
    sampled ? CACHE_KEY_PROTOCOL.tags.sampled : CACHE_KEY_PROTOCOL.tags.exact,
  ));
  hash.update(encodeVarUint(canonical.length));

  if (sampled) {
    hash.update(encodeVarUint(BigInt(shape.byteLength)));
    hash.update(shape);
    const ranges = createSamplingRanges(canonical.length);
    hash.update(encodeVarUint(BigInt(ranges.length)));
    for (const range of ranges) {
      hash.update(encodeVarUint(range.offset));
      hash.update(encodeVarUint(range.length));
      canonical.writeRange(
        range.offset,
        range.length,
        (chunk) => hash.update(chunk),
      );
    }
  } else {
    canonical.writeRange(0n, canonical.length, (chunk) => hash.update(chunk));
  }

  return hash.digest(CACHE_KEY_PROTOCOL.digest.encoding);
}

export function createDefaultCacheKey(
  prefix: string,
  args: readonly unknown[],
): { key: string; sampled: boolean } {
  const plan = planArguments(args);
  const sampled = plan.canonical.length >
    BigInt(CACHE_KEY_PROTOCOL.budgets.exactBytes);
  const digest = digestPlan(plan, sampled);
  return {
    key: `${prefix}:${CACHE_KEY_PROTOCOL.version}:${digest}`,
    sampled,
  };
}
