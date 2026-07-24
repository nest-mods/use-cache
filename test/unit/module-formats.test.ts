import { assertEquals } from '@std/assert';
import { describe, it } from '@std/testing/bdd';

const decoder = new TextDecoder();

describe('package module formats', () => {
  it('shares runtime exports and cache state between ESM and CommonJS', async () => {
    const script = `
      import { createRequire } from 'node:module';
      import { Logger } from '@nestjs/common';

      Logger.overrideLogger(false);

      const esm = await import('@nest-mods/use-cache');
      const cjs = createRequire(import.meta.url)('@nest-mods/use-cache');
      const get = async () => 'shared';
      const cache = {
        clear: async () => true,
        del: async () => true,
        get,
        set: async () => true,
        stores: [{ get }],
      };

      new esm.CacheService(cache);

      process.stdout.write(JSON.stringify({
        cacheServiceIdentity: esm.CacheService === cjs.CacheService,
        decoratorIdentity: esm.UseCache === cjs.UseCache,
        moduleIdentity: esm.UseCacheModule === cjs.UseCacheModule,
        value: (await cjs.CacheService.cacheGet('mixed-format')) ?? null,
      }));
    `;
    const output = await new Deno.Command('node', {
      args: ['--input-type=module', '--eval', script],
      stderr: 'piped',
      stdout: 'piped',
    }).output();

    assertEquals(output.code, 0, decoder.decode(output.stderr));
    assertEquals(JSON.parse(decoder.decode(output.stdout)), {
      cacheServiceIdentity: true,
      decoratorIdentity: true,
      moduleIdentity: true,
      value: 'shared',
    });
  });
});
