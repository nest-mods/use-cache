const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export interface RedisTestConnection {
  host: string;
  port: number;
}

export function resolveRedisConnection(value?: string): RedisTestConnection {
  const url = new URL(value ?? 'redis://127.0.0.1:6379');

  if (url.protocol !== 'redis:') {
    throw new Error(
      `Redis integration tests require a redis:// URL, got ${url.protocol}`,
    );
  }

  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error(
      `Redis integration tests only accept loopback hosts, got ${url.hostname}`,
    );
  }

  return {
    host: url.hostname,
    port: Number(url.port || 6379),
  };
}
