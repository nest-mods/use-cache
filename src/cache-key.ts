import { createHash, type Hash } from 'node:crypto';
import { types as nodeTypes } from 'node:util';

const CACHE_KEY_VERSION = 'v1';
const STRING_CHUNK_CODE_UNITS = 4096;

export const CACHE_KEY_LIMITS = Object.freeze(
  {
    canonicalBytes: 64 * 1024,
    depth: 64,
    entries: 4096,
  } as const,
);

const enum Tag {
  Null = 0,
  Undefined = 1,
  False = 2,
  True = 3,
  Number = 4,
  String = 5,
  Array = 6,
  Hole = 7,
  Object = 8,
  NullObject = 9,
}

function fail(path: string, reason: string): never {
  throw new TypeError(
    `Cannot create a default cache key for ${path}: ${reason}. ` +
      'Provide UseCache({ getId }) for this method.',
  );
}

class CanonicalHashWriter {
  private readonly hash: Hash = createHash('sha256');
  private byteLength = 0;

  writeByte(value: number, path: string): void {
    this.write(Uint8Array.of(value), path);
  }

  writeUint32(value: number, path: string): void {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value, false);
    this.write(bytes, path);
  }

  writeNumber(value: number, path: string): void {
    const bytes = new Uint8Array(8);
    const view = new DataView(bytes.buffer);
    if (Number.isNaN(value)) {
      view.setUint32(0, 0x7ff8_0000, false);
      view.setUint32(4, 0, false);
    } else {
      view.setFloat64(0, value, false);
    }
    this.write(bytes, path);
  }

  writeUtf16(value: string, path: string): void {
    const byteLength = value.length * 2;
    this.reserve(byteLength, path);

    for (let offset = 0; offset < value.length;) {
      const chunkLength = Math.min(
        STRING_CHUNK_CODE_UNITS,
        value.length - offset,
      );
      const chunk = new Uint8Array(chunkLength * 2);
      const view = new DataView(chunk.buffer);
      for (let index = 0; index < chunkLength; index += 1) {
        view.setUint16(index * 2, value.charCodeAt(offset + index), false);
      }
      this.hash.update(chunk);
      offset += chunkLength;
    }

    this.byteLength += byteLength;
  }

  digest(): string {
    return this.hash.digest('base64url');
  }

  private write(bytes: Uint8Array, path: string): void {
    this.reserve(bytes.byteLength, path);
    this.hash.update(bytes);
    this.byteLength += bytes.byteLength;
  }

  private reserve(byteLength: number, path: string): void {
    if (this.byteLength + byteLength > CACHE_KEY_LIMITS.canonicalBytes) {
      fail(
        path,
        `canonical form exceeds ${CACHE_KEY_LIMITS.canonicalBytes} bytes`,
      );
    }
  }
}

interface EncodingContext {
  readonly seen: WeakMap<object, string>;
  readonly writer: CanonicalHashWriter;
}

function propertyPath(parent: string, key: string, index: number): string {
  if (key.length <= 80) {
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) return `${parent}.${key}`;
    if (/^(0|[1-9][0-9]*)$/.test(key)) return `${parent}[${key}]`;
  }
  return `${parent}[property ${index}]`;
}

function assertNewReference(
  value: object,
  path: string,
  context: EncodingContext,
): void {
  const firstPath = context.seen.get(value);
  if (firstPath !== undefined) {
    fail(path, `reference was already encountered at ${firstPath}`);
  }
  context.seen.set(value, path);
}

function assertStandardDataDescriptor(
  descriptor: PropertyDescriptor | undefined,
  path: string,
): asserts descriptor is PropertyDescriptor & { value: unknown } {
  if (descriptor === undefined || !('value' in descriptor)) {
    fail(path, 'accessor properties are not supported');
  }
  if (
    descriptor.configurable !== true || descriptor.enumerable !== true ||
    descriptor.writable !== true
  ) {
    fail(path, 'non-standard property descriptors are not supported');
  }
}

function encodeString(
  value: string,
  path: string,
  writer: CanonicalHashWriter,
): void {
  writer.writeByte(Tag.String, path);
  writer.writeUint32(value.length, path);
  writer.writeUtf16(value, path);
}

function encodeArray(
  value: unknown[],
  path: string,
  depth: number,
  context: EncodingContext,
): void {
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    fail(path, 'Array subclasses are not supported');
  }
  if (!Object.isExtensible(value)) {
    fail(path, 'non-extensible Arrays are not supported');
  }

  assertNewReference(value, path, context);
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  const length = lengthDescriptor?.value;
  if (
    lengthDescriptor?.configurable !== false ||
    lengthDescriptor.enumerable !== false ||
    lengthDescriptor.writable !== true ||
    typeof length !== 'number'
  ) {
    fail(path, 'non-standard Array length is not supported');
  }
  if (length > CACHE_KEY_LIMITS.entries) {
    fail(path, `collection exceeds ${CACHE_KEY_LIMITS.entries} entries`);
  }

  const keys = Reflect.ownKeys(value);
  for (const key of keys) {
    if (key === 'length') continue;
    if (typeof key === 'symbol') {
      fail(path, 'symbol keys are not supported');
    }
    const index = Number(key);
    if (
      !Number.isInteger(index) || index < 0 || index >= length ||
      String(index) !== key
    ) {
      fail(path, 'custom Array properties are not supported');
    }
    assertStandardDataDescriptor(
      Object.getOwnPropertyDescriptor(value, key),
      `${path}[${key}]`,
    );
  }

  context.writer.writeByte(Tag.Array, path);
  context.writer.writeUint32(length, path);
  for (let index = 0; index < length; index += 1) {
    const elementPath = `${path}[${index}]`;
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined) {
      context.writer.writeByte(Tag.Hole, elementPath);
      continue;
    }
    assertStandardDataDescriptor(descriptor, elementPath);
    encodeValue(descriptor.value, elementPath, depth + 1, context);
  }
}

function encodeObject(
  value: object,
  path: string,
  depth: number,
  context: EncodingContext,
): void {
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail(path, 'only plain data objects are supported');
  }
  if (!Object.isExtensible(value)) {
    fail(path, 'non-extensible objects are not supported');
  }

  assertNewReference(value, path, context);
  const keys = Reflect.ownKeys(value);
  if (keys.length > CACHE_KEY_LIMITS.entries) {
    fail(path, `collection exceeds ${CACHE_KEY_LIMITS.entries} entries`);
  }
  for (const key of keys) {
    if (typeof key === 'symbol') {
      fail(path, 'symbol keys are not supported');
    }
  }

  context.writer.writeByte(
    prototype === null ? Tag.NullObject : Tag.Object,
    path,
  );
  context.writer.writeUint32(keys.length, path);
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index] as string;
    const childPath = propertyPath(path, key, index);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    assertStandardDataDescriptor(descriptor, childPath);
    encodeString(key, childPath, context.writer);
    encodeValue(descriptor.value, childPath, depth + 1, context);
  }
}

function encodeValue(
  value: unknown,
  path: string,
  depth: number,
  context: EncodingContext,
): void {
  if (depth > CACHE_KEY_LIMITS.depth) {
    fail(path, `nesting exceeds depth ${CACHE_KEY_LIMITS.depth}`);
  }

  if (value === null) {
    context.writer.writeByte(Tag.Null, path);
    return;
  }

  switch (typeof value) {
    case 'undefined':
      context.writer.writeByte(Tag.Undefined, path);
      return;
    case 'boolean':
      context.writer.writeByte(value ? Tag.True : Tag.False, path);
      return;
    case 'number':
      context.writer.writeByte(Tag.Number, path);
      context.writer.writeNumber(value, path);
      return;
    case 'string':
      encodeString(value, path, context.writer);
      return;
    case 'bigint':
    case 'function':
    case 'symbol':
      return fail(path, `${typeof value} values are not supported`);
    case 'object':
      break;
  }

  if (depth >= CACHE_KEY_LIMITS.depth) {
    fail(path, `nesting exceeds depth ${CACHE_KEY_LIMITS.depth}`);
  }
  if (nodeTypes.isProxy(value)) {
    fail(path, 'Proxy values are not supported');
  }
  if (Array.isArray(value)) {
    encodeArray(value, path, depth, context);
    return;
  }
  encodeObject(value, path, depth, context);
}

export function createDefaultCacheKey(
  prefix: string,
  args: readonly unknown[],
): string {
  if (args.length > CACHE_KEY_LIMITS.entries) {
    fail('args', `collection exceeds ${CACHE_KEY_LIMITS.entries} entries`);
  }

  const context: EncodingContext = {
    seen: new WeakMap(),
    writer: new CanonicalHashWriter(),
  };
  context.writer.writeByte(Tag.Array, 'args');
  context.writer.writeUint32(args.length, 'args');
  for (let index = 0; index < args.length; index += 1) {
    encodeValue(args[index], `args[${index}]`, 0, context);
  }

  return `${prefix}:${CACHE_KEY_VERSION}:${context.writer.digest()}`;
}
