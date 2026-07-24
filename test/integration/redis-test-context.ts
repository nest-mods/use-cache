import { createKeyv, type Keyv } from '@keyv/redis';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function resolveRedisUrl(value?: string): string {
  const url = new URL(value ?? 'redis://127.0.0.1:6379');

  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    throw new Error(
      `Redis integration tests require a redis:// URL, got ${url.protocol}`,
    );
  }

  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error(
      `Redis integration tests only accept loopback hosts, got ${url.hostname}`,
    );
  }

  return url.toString();
}

export function createRedisTestStore(
  redisUrl: string,
  namespace: string,
): Keyv {
  return createKeyv(redisUrl, {
    namespace,
    throwOnConnectError: true,
    throwOnErrors: true,
    useUnlink: true,
  });
}
