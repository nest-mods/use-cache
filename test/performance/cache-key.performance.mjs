import { performance } from 'node:perf_hooks';

import {
  CACHE_KEY_PROTOCOL,
  createDefaultCacheKey,
} from '../../dist/esm/cache-key.js';

const KiB = 1024;
const MiB = 1024 * KiB;
const PREFIX = 'PerformanceSubject#load';
const WARMUP_RUNS = 3;
const MEASURED_RUNS = 20;
const P50_TARGET_MS = 100;
const P95_LIMIT_MS = 200;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function nestedArray(depth) {
  let value = 'leaf';
  for (let index = 0; index < depth; index += 1) value = [value];
  return value;
}

function supportedTypedArrays() {
  const values = [
    new Int8Array([-1, 1]),
    new Uint8Array([0, 255]),
    new Uint8ClampedArray([-1, 256]),
    new Int16Array([-32768, 32767]),
    new Uint16Array([0, 65535]),
    new Int32Array([-2147483648, 2147483647]),
    new Uint32Array([0, 4294967295]),
    new Float32Array([Math.PI, Number.NaN]),
    new Float64Array([Number.NEGATIVE_INFINITY, Math.PI]),
    new BigInt64Array([-1n, 1n]),
    new BigUint64Array([0n, 1n]),
  ];
  if (typeof globalThis.Float16Array === 'function') {
    values.push(new globalThis.Float16Array([1.5, Number.NaN]));
  }
  return values;
}

function maxExactBase() {
  const nullObject = Object.assign(Object.create(null), { stable: 'value' });
  const regexp = /cache-key/dgimsuy;
  regexp.lastIndex = 7;
  const viewBuffer = Uint8Array.from([9, 8, 7, 6]).buffer;

  return {
    arrays: [[undefined], new Array(1)],
    binary: [
      Buffer.from([1, 2, 3]),
      Uint8Array.from([4, 5, 6]).buffer,
      new DataView(viewBuffer, 1, 2),
      ...supportedTypedArrays(),
    ],
    collections: [
      new Map([['first', 1], ['second', 2]]),
      new Set(['first', 'second']),
    ],
    dates: [new Date('2026-01-01T00:00:00.000Z'), new Date(Number.NaN)],
    nullObject,
    numbers: [0, -0, Number.NaN, Infinity, -Infinity, Math.PI],
    primitives: [null, undefined, false, true, 1n, 'text', '\ud800'],
    regexp,
  };
}

function createMaxExactFixture() {
  const deep = nestedArray(CACHE_KEY_PROTOCOL.limits.depth);
  const allTypes = maxExactBase();
  let low = 0;
  let high = CACHE_KEY_PROTOCOL.budgets.exactBytes;
  let best = -1;

  while (low <= high) {
    const middle = (low + high) >>> 1;
    const result = createDefaultCacheKey(PREFIX, [
      deep,
      allTypes,
      new ArrayBuffer(middle),
    ]);
    if (result.sampled) {
      high = middle - 1;
    } else {
      best = middle;
      low = middle + 1;
    }
  }

  assert(best >= 0, 'maxExact base unexpectedly exceeds the exact budget');
  const args = [deep, allTypes, new ArrayBuffer(best)];
  assert(
    createDefaultCacheKey(PREFIX, args).sampled === false,
    'maxExact must remain fully encoded',
  );
  assert(
    createDefaultCacheKey(PREFIX, [
      deep,
      allTypes,
      new ArrayBuffer(best + 1),
    ]).sampled === true,
    'maxExact must end immediately below the sampling boundary',
  );
  return args;
}

function createSparseArray(presentEntries) {
  const value = new Array(0xffff_ffff);
  const maximumIndex = 0xffff_fffe;
  for (let index = 0; index < presentEntries; index += 1) {
    const position = Math.floor(
      (maximumIndex * index) / Math.max(1, presentEntries - 1),
    );
    value[position] = index;
  }
  return value;
}

function createMaxSampledFixture() {
  const entryLimit = CACHE_KEY_PROTOCOL.limits.entries.object;
  const sparseEntries = 1976;
  const expectedWorkUnits = 8 + (1 + 2 * entryLimit) +
    (1 + 3 * entryLimit) + (1 + 2 * entryLimit) + 129 + 1 + 1 +
    (1 + 2 * sparseEntries);
  assert(
    expectedWorkUnits === 32_767 &&
      CACHE_KEY_PROTOCOL.limits.workUnits - expectedWorkUnits === 1,
    'maxSampled must use the largest representable work budget',
  );
  const object = Object.fromEntries(
    Array.from({ length: entryLimit }, (_, index) => [
      `property-${String(index).padStart(4, '0')}`,
      index,
    ]),
  );
  const map = new Map(
    Array.from({ length: entryLimit }, (_, index) => [
      `map-key-${index}`,
      index,
    ]),
  );
  const set = new Set(Array.from({ length: entryLimit }, (_, index) => index));
  const largeString = 'cache-key-sample'.repeat(
    Math.ceil((8 * MiB) / 'cache-key-sample'.length),
  ).slice(0, 8 * MiB);
  const binary = new ArrayBuffer(8 * MiB);
  const binaryBytes = new Uint8Array(binary);
  for (let offset = 0; offset < binaryBytes.length; offset += KiB) {
    binaryBytes[offset] = (offset / KiB) & 0xff;
  }

  const args = [
    object,
    map,
    set,
    nestedArray(CACHE_KEY_PROTOCOL.limits.depth),
    largeString,
    binary,
    createSparseArray(sparseEntries),
  ];
  assert(
    createDefaultCacheKey(PREFIX, args).sampled === true,
    'maxSampled must exercise approximate sampling',
  );

  const overflowArgs = args.slice();
  overflowArgs[6] = createSparseArray(sparseEntries + 1);
  let rejected = false;
  try {
    createDefaultCacheKey(PREFIX, overflowArgs);
  } catch (error) {
    rejected = error instanceof TypeError &&
      error.message.includes('complexity limit');
  }
  assert(rejected, 'maxSampled must sit immediately below the work budget');
  return args;
}

function percentile(sorted, proportion) {
  return sorted[Math.ceil(sorted.length * proportion) - 1];
}

function measure(name, args) {
  for (let index = 0; index < WARMUP_RUNS; index += 1) {
    createDefaultCacheKey(PREFIX, args);
  }

  const durations = [];
  let checksum = 0;
  for (let index = 0; index < MEASURED_RUNS; index += 1) {
    const startedAt = performance.now();
    const result = createDefaultCacheKey(PREFIX, args);
    durations.push(performance.now() - startedAt);
    checksum ^= result.key.charCodeAt(result.key.length - 1);
  }
  assert(Number.isInteger(checksum), `${name} result was not consumed`);

  durations.sort((left, right) => left - right);
  const p50 = percentile(durations, 0.5);
  const p95 = percentile(durations, 0.95);
  const target = p50 <= P50_TARGET_MS ? 'met' : 'missed';
  console.log(
    `${name}: p50=${p50.toFixed(2)}ms (${P50_TARGET_MS}ms target ${target}), ` +
      `p95=${p95.toFixed(2)}ms (${P95_LIMIT_MS}ms limit)`,
  );
  assert(
    p95 <= P95_LIMIT_MS,
    `${name} p95 ${p95.toFixed(2)}ms exceeds ${P95_LIMIT_MS}ms`,
  );
}

const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
assert(
  nodeMajor >= 24,
  `Node.js 24+ is required, found ${process.versions.node}`,
);

const maxExact = createMaxExactFixture();
const maxSampled = createMaxSampledFixture();
measure('maxExact', maxExact);
measure('maxSampled', maxSampled);
