import { performance } from 'node:perf_hooks';

import {
  CACHE_KEY_LIMITS,
  createDefaultCacheKey,
} from '../../dist/esm/cache-key.js';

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

function maximizePayload(args, setPayload) {
  let low = 0;
  let high = CACHE_KEY_LIMITS.canonicalBytes;
  let maximum = -1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    setPayload('x'.repeat(middle));
    try {
      createDefaultCacheKey(PREFIX, args);
      maximum = middle;
      low = middle + 1;
    } catch (error) {
      assert(
        error instanceof TypeError && error.message.includes('canonical form'),
        `unexpected boundary error: ${String(error)}`,
      );
      high = middle - 1;
    }
  }

  assert(maximum >= 0, 'boundary fixture has no valid payload size');
  setPayload('x'.repeat(maximum));
  const expected = createDefaultCacheKey(PREFIX, args);
  setPayload('x'.repeat(maximum + 1));
  let overflowRejected = false;
  try {
    createDefaultCacheKey(PREFIX, args);
  } catch (error) {
    overflowRejected = error instanceof TypeError &&
      error.message.includes('canonical form');
  }
  assert(overflowRejected, 'one more UTF-16 code unit must exceed the budget');
  setPayload('x'.repeat(maximum));
  return { args, expected };
}

function createObjectBoundaryFixture() {
  const value = Object.fromEntries(
    Array.from(
      { length: CACHE_KEY_LIMITS.entries - 2 },
      (_, index) => [String(index), undefined],
    ),
  );
  value.nested = nestedArray(CACHE_KEY_LIMITS.depth - 1);
  value.payload = '';
  return maximizePayload([value], (payload) => value.payload = payload);
}

function createDenseArrayBoundaryFixture() {
  // Fifteen full children maximize descriptor work within the byte budget.
  const value = Array.from(
    { length: 15 },
    () => new Array(CACHE_KEY_LIMITS.entries).fill(undefined),
  );
  value.push(nestedArray(CACHE_KEY_LIMITS.depth - 1), '');
  const payloadIndex = value.length - 1;
  return maximizePayload(
    [value],
    (payload) => value[payloadIndex] = payload,
  );
}

function percentile(sorted, proportion) {
  return sorted[Math.ceil(sorted.length * proportion) - 1];
}

function measure(name, args, expected) {
  for (let index = 0; index < WARMUP_RUNS; index += 1) {
    assert(
      createDefaultCacheKey(PREFIX, args) === expected,
      'warmup key changed',
    );
  }

  const durations = [];
  for (let index = 0; index < MEASURED_RUNS; index += 1) {
    const startedAt = performance.now();
    const result = createDefaultCacheKey(PREFIX, args);
    durations.push(performance.now() - startedAt);
    assert(result === expected, 'measured key changed');
  }

  durations.sort((left, right) => left - right);
  const p50 = percentile(durations, 0.5);
  const p95 = percentile(durations, 0.95);
  const p50Result = p50 <= P50_TARGET_MS ? 'met' : 'missed';
  console.log(
    `${name}: p50=${
      p50.toFixed(2)
    }ms (${P50_TARGET_MS}ms target ${p50Result}), ` +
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

const objectBoundary = createObjectBoundaryFixture();
const denseArrayBoundary = createDenseArrayBoundaryFixture();
measure('objectBoundary', objectBoundary.args, objectBoundary.expected);
measure(
  'denseArrayBoundary',
  denseArrayBoundary.args,
  denseArrayBoundary.expected,
);
