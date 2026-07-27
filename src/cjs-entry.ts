import type * as PublicApi from './index.ts';

// Node 24 can synchronously require ESM. Reusing it keeps Nest tokens and
// CacheService's static state identical in mixed ESM/CommonJS module graphs.
const publicApi = require('../esm/index.js') as typeof PublicApi;

export = publicApi;
