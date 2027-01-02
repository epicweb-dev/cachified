/*
 TODO(next-major): remove zod-legacy in favor of zod@>3.24
 and update tests to only use standard schema
*/
import z from 'zod-legacy';
import {
  cachified,
  CachifiedOptions,
  Context,
  createBatch,
  CreateReporter,
  CacheMetadata,
  CacheEntry,
  GetFreshValue,
  createCacheEntry,
  getPendingValuesCache,
  isExpired,
} from './index';
import { Deferred } from './createBatch';
import { delay, report } from './testHelpers';
import { StandardSchemaV1 } from './StandardSchemaV1';
import { configure } from './configure';

jest.mock('./index', () => {
  if (process.version.startsWith('v20')) {
    return jest.requireActual('./index');
  } else {
    console.log('⚠️ Running Tests against dist/index.cjs');
    return require('../dist/index.cjs');
  }
});

function ignoreNode14<T>(callback: () => T) {
  if (process.version.startsWith('v14')) {
    return;
  }
  return callback();
}

const anyMetadata = expect.objectContaining({
  createdTime: expect.any(Number),
} satisfies CacheMetadata);

let currentTime = 0;
beforeEach(() => {
  currentTime = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => currentTime);
});

describe('cachified', () => {
  it('caches a value', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    const reporter2 = createReporter();

    const value = await cachified(
      {
        cache,
        key: 'test',
        getFreshValue() {
          return 'ONE';
        },
      },
      reporter,
    );

    const value2 = await cachified(
      {
        cache,
        key: 'test',
        getFreshValue() {
          throw new Error('🚧');
        },
      },
      reporter2,
    );

    expect(value).toBe('ONE');
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
"1. init
   {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
2. getCachedValueStart
3. getCachedValueRead
4. getCachedValueEmpty
5. getFreshValueStart
6. getFreshValueSuccess
   {value: 'ONE'}
7. writeFreshValueSuccess
   {metadata: {createdTime: 0, swr: 0, ttl: null}, migrated: false, written: true}
8. done
   {value: 'ONE'}"
`);

    expect(value2).toBe('ONE');
    expect(report(reporter2.mock.calls)).toMatchInlineSnapshot(`
"1. init
   {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
2. getCachedValueStart
3. getCachedValueRead
   {entry: {metadata: {createdTime: 0, swr: 0, ttl: null}, value: 'ONE'}}
4. getCachedValueSuccess
   {migrated: false, value: 'ONE'}
5. done
   {value: 'ONE'}"
`);
  });

  it('does not cache a value when ttl is negative', async () => {
    const cache = new Map<string, CacheEntry>();

    const value = await cachified({
      cache,
      key: 'test',
      ttl: -1,
      getFreshValue() {
        return 'ONE';
      },
    });

    expect(value).toBe('ONE');
    expect(cache.size).toBe(0);
  });

  it('does not cache a value when ttl is negative and staleWhileRevalidate is set', async () => {
    const cache = new Map<string, CacheEntry>();
    let i = 0;
    const getValue = () =>
      cachified({
        cache,
        key: 'test',
        ttl: -1,
        staleWhileRevalidate: 60_000,
        getFreshValue: () => `value-${i++}`,
      });

    expect(await getValue()).toBe('value-0');
    expect(cache.size).toBe(0);
    expect(await getValue()).toBe('value-1');
    currentTime = 10;
    expect(await getValue()).toBe('value-2');
    expect(cache.size).toBe(0);
  });

  it('does not cache a value when getFreshValue sets a negative ttl and staleWhileRevalidate is set', async () => {
    const cache = new Map<string, CacheEntry>();

    const value = await cachified({
      cache,
      key: 'test',
      ttl: 5,
      staleWhileRevalidate: 60_000,
      getFreshValue({ metadata }) {
        metadata.ttl = -1;
        return 'ONE';
      },
    });

    expect(value).toBe('ONE');
    expect(cache.size).toBe(0);
  });

  it('refreshes a cached entry with negative ttl even when staleWhileRevalidate is set', async () => {
    const cache = new Map<string, CacheEntry>();
    cache.set(
      'test',
      createCacheEntry('old', { ttl: -1, swr: 60_000, createdTime: 0 }),
    );
    currentTime = 1;

    const value = await cachified({
      cache,
      key: 'test',
      ttl: -1,
      staleWhileRevalidate: 60_000,
      getFreshValue: () => 'fresh',
    });

    expect(value).toBe('fresh');
  });

  it('immediately refreshes when ttl is 0', async () => {
    const cache = new Map<string, CacheEntry>();

    const value = await cachified({
      cache,
      key: 'test',
      ttl: 0,
      getFreshValue() {
        return 'ONE';
      },
    });

    currentTime = 1;
    const value2 = await cachified({
      cache,
      key: 'test',
      ttl: 0,
      getFreshValue() {
        return 'TWO';
      },
    });

    expect(value).toBe('ONE');
    expect(value2).toBe('TWO');
  });

  it('caches undefined values', async () => {
    const cache = new Map<string, CacheEntry>();

    const value = await cachified({
      cache,
      key: 'test',
      getFreshValue() {
        return undefined;
      },
    });

    const value2 = await cachified({
      cache,
      key: 'test',
      getFreshValue() {
        throw new Error('🛸');
      },
    });

    expect(value).toBe(undefined);
    expect(value2).toBe(undefined);
  });

  it('caches null values', async () => {
    const cache = new Map<string, CacheEntry>();

    const value = await cachified({
      cache,
      key: 'test',
      getFreshValue() {
        return null;
      },
    });

    const value2 = await cachified({
      cache,
      key: 'test',
      getFreshValue() {
        throw new Error('🛸');
      },
    });

    expect(value).toBe(null);
    expect(value2).toBe(null);
  });

  it('throws when no fresh value can be received for empty cache', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();

    const value = cachified(
      {
        cache,
        key: 'test',
        getFreshValue() {
          throw new Error('🙈');
        },
      },
      reporter,
    );

    await expect(value).rejects.toMatchInlineSnapshot(`[Error: 🙈]`);
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
    "1. init
       {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
    2. getCachedValueStart
    3. getCachedValueRead
    4. getCachedValueEmpty
    5. getFreshValueStart
    6. getFreshValueError
       {error: [Error: 🙈]}"
    `);
  });

  it('throws when no forced fresh value can be received on empty cache', async () => {
    const cache = new Map<string, CacheEntry>();

    const value = cachified({
      cache,
      key: 'test',
      forceFresh: true,
      getFreshValue() {
        throw new Error('☠️');
      },
    });

    await expect(value).rejects.toMatchInlineSnapshot(`[Error: ☠️]`);
  });

  it('throws when fresh value does not meet value check', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    const reporter2 = createReporter();

    const value = cachified(
      {
        cache,
        key: 'test',
        checkValue() {
          return '👮';
        },
        getFreshValue() {
          return 'ONE';
        },
      },
      reporter,
    );

    await expect(value).rejects.toThrowErrorMatchingInlineSnapshot(`
      "check failed for fresh value of test
      Cause: 👮"
    `);

    await ignoreNode14(() =>
      expect(value.catch((err) => err.cause)).resolves.toMatchInlineSnapshot(
        `"👮"`,
      ),
    );

    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
    "1. init
       {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
    2. getCachedValueStart
    3. getCachedValueRead
    4. getCachedValueEmpty
    5. getFreshValueStart
    6. getFreshValueSuccess
       {value: 'ONE'}
    7. checkFreshValueErrorObj
       {reason: '👮'}
    8. checkFreshValueError
       {reason: '👮'}"
    `);

    // The following lines only exist to have 100% coverage 😅
    const value2 = cachified(
      {
        cache,
        key: 'test',
        checkValue() {
          return false;
        },
        getFreshValue() {
          return 'ONE';
        },
      },
      reporter2,
    );
    await expect(value2).rejects.toThrowErrorMatchingInlineSnapshot(`
      "check failed for fresh value of test
      Cause: unknown"
    `);
    expect(report(reporter2.mock.calls)).toMatchInlineSnapshot(`
    "1. init
       {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
    2. getCachedValueStart
    3. getCachedValueRead
    4. getCachedValueEmpty
    5. getFreshValueStart
    6. getFreshValueSuccess
       {value: 'ONE'}
    7. checkFreshValueErrorObj
       {reason: 'unknown'}
    8. checkFreshValueError
       {reason: 'unknown'}"
    `);
  });

  it('supports zod validation with checkValue', async () => {
    const cache = new Map<string, CacheEntry>();

    const value = await cachified({
      cache,
      key: 'test',
      checkValue: z.string(),
      getFreshValue() {
        return 'ONE';
      },
    });

    expect(value).toBe('ONE');
  });

  it('fails when zod-schema does not match fresh value', async () => {
    const cache = new Map<string, CacheEntry>();

    const value2 = cachified({
      cache,
      key: 'test',
      checkValue: z.string(),
      /* manually setting unknown here leaves the type-checking to zod during runtime */
      getFreshValue(): unknown {
        /* pretend API returns an unexpected value */
        return 1;
      },
    });

    await expect(value2).rejects.toThrowErrorMatchingInlineSnapshot(`
      "check failed for fresh value of test
      Cause: [
        {
          "code": "invalid_type",
          "expected": "string",
          "received": "number",
          "path": [],
          "message": "Expected string, received number"
        }
      ]"
    `);
    await ignoreNode14(() =>
      expect(value2.catch((err) => err.cause)).resolves.toMatchInlineSnapshot(`
        [ZodError: [
          {
            "code": "invalid_type",
            "expected": "string",
            "received": "number",
            "path": [],
            "message": "Expected string, received number"
          }
        ]]
      `),
    );
  });

  it('fetches fresh value when zod-schema does not match cached value', async () => {
    const cache = new Map<string, CacheEntry>();

    cache.set('test', createCacheEntry(1));

    const value = await cachified({
      cache,
      key: 'test',
      checkValue: z.string(),
      getFreshValue() {
        return 'ONE';
      },
    });

    expect(value).toBe('ONE');
  });

  /* I don't think this is a good idea, but it's possible */
  it('supports zod transforms', async () => {
    const cache = new Map<string, CacheEntry>();

    const getValue = () =>
      cachified({
        cache,
        key: 'test',
        checkValue: z.string().transform((s) => parseInt(s, 10)),
        getFreshValue() {
          return '123';
        },
      });

    expect(await getValue()).toBe(123);

    /* Stores original value in cache */
    expect(cache.get('test')?.value).toBe('123');

    /* Gets transformed value from cache */
    expect(await getValue()).toBe(123);
  });

  it('supports Standard Schema as validators', async () => {
    //  Implement the schema interface
    const checkValue: StandardSchemaV1<string, number> = {
      '~standard': {
        version: 1,
        vendor: 'cachified-test',
        validate(value) {
          return typeof value === 'string'
            ? { value: parseInt(value, 10) }
            : { issues: [{ message: '🙅' }] };
        },
      },
    };

    const cache = new Map<string, CacheEntry>();

    const value = await cachified({
      cache,
      key: 'test',
      checkValue,
      getFreshValue() {
        return '123';
      },
    });

    expect(value).toBe(123);

    const invalidValue = cachified({
      cache,
      key: 'test-2',
      checkValue,
      getFreshValue() {
        return { invalid: 'value' };
      },
    });

    await expect(invalidValue).rejects.toThrowErrorMatchingInlineSnapshot(
      `"check failed for fresh value of test-2"`,
    );
    await ignoreNode14(() =>
      expect(
        invalidValue.catch((err) => err.cause[0].message),
      ).resolves.toMatchInlineSnapshot(`"🙅"`),
    );
  });

  it('supports migrating cached values', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();

    cache.set('weather', createCacheEntry('☁️'));
    const waitUntil = jest.fn();
    const value = await cachified(
      {
        cache,
        key: 'weather',
        checkValue(value, migrate) {
          if (value === '☁️') {
            return migrate('☀️');
          }
        },
        getFreshValue() {
          throw new Error('Never');
        },
        waitUntil,
      },
      reporter,
    );

    expect(value).toBe('☀️');
    expect(cache.get('weather')?.value).toBe('☁️');
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise));
    // Wait for promise (migration is done in background)
    await waitUntil.mock.calls[0][0];
    expect(cache.get('weather')?.value).toBe('☀️');
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
"1. init
   {key: 'weather', metadata: {createdTime: 0, swr: 0, ttl: null}}
2. getCachedValueStart
3. getCachedValueRead
   {entry: {metadata: {createdTime: 0, swr: 0, ttl: null}, value: '☁️'}}
4. getCachedValueSuccess
   {migrated: true, value: '☀️'}
5. done
   {value: '☀️'}"
`);
  });

  it('writes migrated values of entries that were created earlier', async () => {
    const cache = new Map<string, CacheEntry>();

    cache.set('weather', createCacheEntry('☁️', { ttl: 100 }));
    currentTime = 50;
    const waitUntil = jest.fn();
    const value = await cachified({
      cache,
      key: 'weather',
      ttl: 100,
      checkValue(value, migrate) {
        if (value === '☁️') {
          return migrate('☀️');
        }
      },
      getFreshValue() {
        throw new Error('Never');
      },
      waitUntil,
    });

    expect(value).toBe('☀️');
    await waitUntil.mock.calls[0][0];
    expect(cache.get('weather')).toEqual(
      createCacheEntry('☀️', { ttl: 100, createdTime: 0 }),
    );
  });

  it('does not write migrated value to cache when the entry was replaced in the meantime', async () => {
    const cache = new Map<string, CacheEntry>();

    cache.set('weather', createCacheEntry('☁️'));
    currentTime = 50;
    const waitUntil = jest.fn();
    const value = await cachified({
      cache,
      key: 'weather',
      checkValue(value, migrate) {
        if (value === '☁️') {
          return migrate('☀️');
        }
      },
      getFreshValue() {
        throw new Error('Never');
      },
      waitUntil,
    });

    expect(value).toBe('☀️');
    cache.set('weather', createCacheEntry('🌈'));
    await waitUntil.mock.calls[0][0];
    expect(cache.get('weather')?.value).toBe('🌈');
  });

  it('supports async value checkers that throw', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();

    const value = cachified(
      {
        cache,
        key: 'weather',
        async checkValue(value) {
          if (value === '☁️') {
            throw new Error('Bad Weather');
          }
        },
        getFreshValue() {
          return '☁️';
        },
      },
      reporter,
    );

    await expect(value).rejects.toThrowErrorMatchingInlineSnapshot(`
      "check failed for fresh value of weather
      Cause: Bad Weather"
    `);
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
"1. init
   {key: 'weather', metadata: {createdTime: 0, swr: 0, ttl: null}}
2. getCachedValueStart
3. getCachedValueRead
4. getCachedValueEmpty
5. getFreshValueStart
6. getFreshValueSuccess
   {value: '☁️'}
7. checkFreshValueErrorObj
   {reason: [Error: Bad Weather]}
8. checkFreshValueError
   {reason: 'Bad Weather'}"
`);

    // Considers anything thrown as an error

    const value2 = cachified(
      {
        cache,
        key: 'weather',
        async checkValue(value) {
          if (value === '☁️') {
            throw { custom: 'idk..' };
          }
        },
        getFreshValue() {
          return '☁️';
        },
      },
      reporter,
    );

    await expect(value2).rejects.toThrowErrorMatchingInlineSnapshot(
      `"check failed for fresh value of weather"`,
    );
  });

  it('does not write migrated value to cache in case a new fresh value is already incoming', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();

    cache.set('weather', createCacheEntry('☁️'));
    const migration = new Deferred<void>();
    const getValue2 = new Deferred<string>();
    const value = cachified(
      {
        cache,
        key: 'weather',
        async checkValue(value, migrate) {
          if (value === '☁️') {
            await migration.promise;
            return migrate('☀️');
          }
        },
        getFreshValue() {
          throw new Error('Never');
        },
      },
      reporter,
    );

    const value2 = cachified(
      {
        cache,
        forceFresh: true,
        key: 'weather',
        getFreshValue() {
          return getValue2.promise;
        },
      },
      reporter,
    );

    migration.resolve();
    expect(await value).toBe('☀️');
    await delay(1);
    expect(cache.get('weather')?.value).toBe('☁️');

    getValue2.resolve('🌈');
    expect(await value2).toBe('🌈');
    expect(cache.get('weather')?.value).toBe('🌈');
  });

  it('de-duplicates stale refreshes', async () => {
    const cache = new Map<string, CacheEntry>();
    const log: string[] = [];
    const backgroundTasks: Promise<unknown>[] = [];

    const getValue = (id: string) => {
      return cachified({
        cache,
        waitUntil(p) {
          backgroundTasks.push(p);
        },
        key: `test`,
        ttl: 10,
        swr: 50,
        getFreshValue() {
          log.push(id);
          return id;
        },
      });
    };

    // Warm up cache
    await getValue('1');

    // These calls are background refreshing. Second one is de-duplicated.
    currentTime = 15;
    const call2 = getValue('2');
    const call3 = getValue('3');

    // They resolve with stale value
    expect(await call3).toBe('1');
    expect(await call2).toBe('1');

    await Promise.all(backgroundTasks);

    // Only one refresh was executed
    expect(log).toEqual(['1', '2']);
  });

  it('gets different values for different keys', async () => {
    const cache = new Map<string, CacheEntry>();

    const value = await cachified({
      cache,
      key: 'test',
      getFreshValue() {
        return 'ONE';
      },
    });
    const value2 = await cachified({
      cache,
      key: 'test-2',
      getFreshValue() {
        return 'TWO';
      },
    });

    expect(value).toBe('ONE');
    expect(value2).toBe('TWO');

    // sanity check that test-2 is also cached
    const value3 = await cachified({
      cache,
      key: 'test-2',
      getFreshValue() {
        return 'THREE';
      },
    });

    expect(value3).toBe('TWO');
  });

  it('gets fresh value when forced to', async () => {
    const cache = new Map<string, CacheEntry>();

    const value = await cachified({
      cache,
      key: 'test',
      getFreshValue() {
        return 'ONE';
      },
    });
    const value2 = await cachified({
      cache,
      forceFresh: true,
      key: 'test',
      getFreshValue() {
        return 'TWO';
      },
    });

    expect(value).toBe('ONE');
    expect(value2).toBe('TWO');
  });

  it('falls back to cache when forced fresh value fails', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();

    cache.set('test', createCacheEntry('ONE'));
    const value2 = await cachified(
      {
        cache,
        key: 'test',
        forceFresh: true,
        getFreshValue: () => {
          throw '🤡';
        },
      },
      reporter,
    );

    expect(value2).toBe('ONE');
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
"1. init
   {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
2. getFreshValueStart
3. getFreshValueError
   {error: '🤡'}
4. getCachedValueStart
5. getCachedValueRead
   {entry: {metadata: {createdTime: 0, swr: 0, ttl: null}, value: 'ONE'}}
6. getFreshValueCacheFallback
   {value: 'ONE'}
7. done
   {value: 'ONE'}"
`);
  });

  it('does not fall back to a value older than fallbackToCache after an earlier fallback', async () => {
    const cache = new Map<string, CacheEntry>();
    const forceFresh = () =>
      cachified({
        cache,
        key: 'test',
        forceFresh: true,
        fallbackToCache: 10,
        getFreshValue: () => {
          throw '🤡';
        },
      });

    cache.set('test', createCacheEntry('ONE'));
    currentTime = 8;
    expect(await forceFresh()).toBe('ONE');

    currentTime = 16;
    await expect(forceFresh()).rejects.toMatchInlineSnapshot(`"🤡"`);
  });

  it('does not extend the ttl of the cached value when falling back to it', async () => {
    const cache = new Map<string, CacheEntry>();
    const options = { cache, key: 'test', ttl: 10 };

    cache.set('test', createCacheEntry('ONE', { ttl: 10 }));
    currentTime = 8;
    const value = await cachified({
      ...options,
      forceFresh: true,
      getFreshValue: () => {
        throw '🤡';
      },
    });

    currentTime = 16;
    const value2 = await cachified({ ...options, getFreshValue: () => 'TWO' });

    expect(value).toBe('ONE');
    expect(value2).toBe('TWO');
  });

  it('does not fall back to outdated cache', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();

    cache.set('test', createCacheEntry('ONE', { ttl: 5 }));
    currentTime = 15;
    const value = cachified(
      {
        cache,
        key: 'test',
        forceFresh: true,
        fallbackToCache: 10,
        getFreshValue: () => {
          throw '🤡';
        },
      },
      reporter,
    );

    await expect(value).rejects.toMatchInlineSnapshot(`"🤡"`);
  });

  it('throws the fresh value error when the cache can not be read for the fallback', async () => {
    const cache = new Map<string, CacheEntry>();
    jest.spyOn(cache, 'get').mockImplementation(() => {
      throw new Error('cache is down');
    });

    const value = cachified({
      cache,
      key: 'test',
      forceFresh: true,
      getFreshValue: () => {
        throw '🤡';
      },
    });

    await expect(value).rejects.toMatchInlineSnapshot(`"🤡"`);
  });

  it('throws the fresh value error when the cached fallback entry is invalid', async () => {
    const cache = new Map<string, CacheEntry>();
    cache.set('test', 'not a cache entry' as any);

    const value = cachified({
      cache,
      key: 'test',
      forceFresh: true,
      getFreshValue: () => {
        throw '🤡';
      },
    });

    await expect(value).rejects.toMatchInlineSnapshot(`"🤡"`);
  });

  it('it throws when cache fallback is disabled and getting fresh value fails', async () => {
    const cache = new Map<string, CacheEntry>();

    const value1 = await cachified({
      cache,
      key: 'test',
      getFreshValue: () => 'ONE',
    });
    const value2 = cachified({
      cache,
      key: 'test',
      forceFresh: true,
      fallbackToCache: false,
      getFreshValue: () => {
        throw '👾';
      },
    });

    expect(value1).toBe('ONE');
    await expect(value2).rejects.toMatchInlineSnapshot(`"👾"`);
  });

  it('handles cache write fails', async () => {
    const cache = new Map<string, CacheEntry>();
    const setMock = jest.spyOn(cache, 'set');
    const reporter = createReporter();
    let i = 0;
    const getValue = () =>
      cachified(
        {
          cache,
          key: 'test',
          getFreshValue: () => `value-${i++}`,
        },
        reporter,
      );

    setMock.mockImplementationOnce(() => {
      throw '🔥';
    });
    expect(await getValue()).toBe('value-0');
    expect(await getValue()).toBe('value-1');
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
" 1. init
    {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
 2. getCachedValueStart
 3. getCachedValueRead
 4. getCachedValueEmpty
 5. getFreshValueStart
 6. getFreshValueSuccess
    {value: 'value-0'}
 7. writeFreshValueError
    {error: '🔥'}
 8. done
    {value: 'value-0'}
 9. init
    {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
10. getCachedValueStart
11. getCachedValueRead
12. getCachedValueEmpty
13. getFreshValueStart
14. getFreshValueSuccess
    {value: 'value-1'}
15. writeFreshValueSuccess
    {metadata: {createdTime: 0, swr: 0, ttl: null}, migrated: false, written: true}
16. done
    {value: 'value-1'}"
`);
    expect(await getValue()).toBe('value-1');
  });

  it('gets fresh value when cache read and delete fail', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    jest.spyOn(cache, 'get').mockImplementationOnce(() => {
      throw '🔥';
    });
    jest.spyOn(cache, 'delete').mockImplementationOnce(() => {
      throw '💥';
    });

    const value = await cachified(
      {
        cache,
        key: 'test',
        getFreshValue: () => 'ONE',
      },
      reporter,
    );

    expect(value).toBe('ONE');
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
"1. init
   {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
2. getCachedValueStart
3. getCachedValueError
   {error: '🔥'}
4. getFreshValueStart
5. getFreshValueSuccess
   {value: 'ONE'}
6. writeFreshValueSuccess
   {metadata: {createdTime: 0, swr: 0, ttl: null}, migrated: false, written: true}
7. done
   {value: 'ONE'}"
`);
  });

  it('gets fresh value when invalid cached value can not be deleted', async () => {
    const cache = new Map<string, CacheEntry>();
    cache.set('test', createCacheEntry('INVALID'));
    jest.spyOn(cache, 'delete').mockImplementation(() => {
      throw '💥';
    });

    const value = await cachified({
      cache,
      key: 'test',
      checkValue: (value) => value !== 'INVALID',
      getFreshValue: () => 'VALID',
    });

    expect(value).toBe('VALID');
    expect(cache.get('test')?.value).toBe('VALID');
  });

  it('gets fresh value when ttl is exceeded', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    let i = 0;
    const getValue = () =>
      cachified(
        {
          cache,
          key: 'test',
          ttl: 5,
          getFreshValue: () => `value-${i++}`,
        },
        reporter,
      );

    expect(await getValue()).toBe('value-0');

    // does use cached value since ttl is not exceeded
    currentTime = 4;
    expect(await getValue()).toBe('value-0');

    // gets new value because ttl is exceeded
    currentTime = 6;
    expect(await getValue()).toBe('value-1');
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
" 1. init
    {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: 5}}
 2. getCachedValueStart
 3. getCachedValueRead
 4. getCachedValueEmpty
 5. getFreshValueStart
 6. getFreshValueSuccess
    {value: 'value-0'}
 7. writeFreshValueSuccess
    {metadata: {createdTime: 0, swr: 0, ttl: 5}, migrated: false, written: true}
 8. done
    {value: 'value-0'}
 9. init
    {key: 'test', metadata: {createdTime: 4, swr: 0, ttl: 5}}
10. getCachedValueStart
11. getCachedValueRead
    {entry: {metadata: {createdTime: 0, swr: 0, ttl: 5}, value: 'value-0'}}
12. getCachedValueSuccess
    {migrated: false, value: 'value-0'}
13. done
    {value: 'value-0'}
14. init
    {key: 'test', metadata: {createdTime: 6, swr: 0, ttl: 5}}
15. getCachedValueStart
16. getCachedValueRead
    {entry: {metadata: {createdTime: 0, swr: 0, ttl: 5}, value: 'value-0'}}
17. getCachedValueOutdated
    {metadata: {createdTime: 0, swr: 0, ttl: 5}, value: 'value-0'}
18. getFreshValueStart
19. getFreshValueSuccess
    {value: 'value-1'}
20. writeFreshValueSuccess
    {metadata: {createdTime: 6, swr: 0, ttl: 5}, migrated: false, written: true}
21. done
    {value: 'value-1'}"
`);
  });

  it('does not write to cache when ttl is exceeded before value is received', async () => {
    const cache = new Map<string, CacheEntry>();
    const setMock = jest.spyOn(cache, 'set');
    const reporter = createReporter();

    const value = await cachified(
      {
        cache,
        key: 'test',
        ttl: 5,
        getFreshValue() {
          currentTime = 6;
          return 'ONE';
        },
      },
      reporter,
    );

    expect(value).toBe('ONE');
    expect(setMock).not.toHaveBeenCalled();
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
"1. init
   {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: 5}}
2. getCachedValueStart
3. getCachedValueRead
4. getCachedValueEmpty
5. getFreshValueStart
6. getFreshValueSuccess
   {value: 'ONE'}
7. writeFreshValueSuccess
   {metadata: {createdTime: 0, swr: 0, ttl: 5}, migrated: false, written: false}
8. done
   {value: 'ONE'}"
`);
  });

  it('reuses pending fresh value for parallel calls', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    const getValue = (
      getFreshValue: CachifiedOptions<string>['getFreshValue'],
    ) =>
      cachified(
        {
          cache,
          key: 'test',
          getFreshValue,
        },
        reporter,
      );

    const d = new Deferred<string>();
    const pValue1 = getValue(() => d.promise);
    // value from first call is pending so this one is never called
    const pValue2 = getValue(() => 'TWO');

    d.resolve('ONE');

    expect(await pValue1).toBe('ONE');
    expect(await pValue2).toBe('ONE');
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
" 1. init
    {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
 2. getCachedValueStart
 3. init
    {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
 4. getCachedValueStart
 5. getCachedValueRead
 6. getCachedValueRead
 7. getCachedValueEmpty
 8. getCachedValueEmpty
 9. getFreshValueStart
10. getFreshValueHookPending
11. getFreshValueSuccess
    {value: 'ONE'}
12. writeFreshValueSuccess
    {metadata: {createdTime: 0, swr: 0, ttl: null}, migrated: false, written: true}
13. done
    {value: 'ONE'}
14. done
    {value: 'ONE'}"
`);
  });

  it('does not use pending values after TTL is over', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    const getValue = (
      getFreshValue: CachifiedOptions<string>['getFreshValue'],
    ) =>
      cachified(
        {
          cache,
          ttl: 5,
          key: 'test',
          getFreshValue,
        },
        reporter,
      );

    const d = new Deferred<string>();
    const pValue1 = getValue(() => d.promise);
    currentTime = 6;
    const pValue2 = getValue(() => 'TWO');

    d.resolve('ONE');
    expect(await pValue1).toBe('ONE');
    expect(await pValue2).toBe('TWO');
  });

  it('supports extending ttl during getFreshValue operation', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    const getValue = (
      getFreshValue: CachifiedOptions<string>['getFreshValue'],
    ) =>
      cachified(
        {
          cache,
          ttl: 5,
          key: 'test',
          getFreshValue,
        },
        reporter,
      );

    const firstCallMetaDataD = new Deferred<CacheMetadata>();

    const d = new Deferred<string>();
    const p1 = getValue(({ metadata }) => {
      metadata.ttl = 10;
      // Don't do this at home kids...
      firstCallMetaDataD.resolve(metadata);
      return d.promise;
    });

    const metadata = await firstCallMetaDataD.promise;

    currentTime = 6;
    // First call is still ongoing and initial ttl is over, still we exceeded
    // the ttl in the call so this should not be called ever
    const p2 = getValue(() => {
      throw new Error('Never');
    });

    // Further exceeding the ttl and resolving first call
    metadata!.ttl = 15;
    d.resolve('ONE');

    expect(await p1).toBe('ONE');
    expect(await p2).toBe('ONE');

    // now proceed to time between first and second modification of ttl
    currentTime = 13;
    // we still get the cached value from first call
    expect(
      await getValue(() => {
        throw new Error('Never2');
      }),
    ).toBe('ONE');
  });

  it('supports bailing out of caching during getFreshValue operation', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();

    const value = await cachified(
      {
        cache,
        ttl: 5,
        key: 'test',
        getFreshValue({ metadata }) {
          metadata.ttl = -1;
          return null;
        },
      },
      reporter,
    );

    expect(value).toBe(null);
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
"1. init
   {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: -1}}
2. getCachedValueStart
3. getCachedValueRead
4. getCachedValueEmpty
5. getFreshValueStart
6. getFreshValueSuccess
   {value: null}
7. writeFreshValueSuccess
   {metadata: {createdTime: 0, swr: 0, ttl: -1}, migrated: false, written: false}
8. done
   {value: null}"
`);
  });

  it('resolves earlier pending values with faster responses from later calls', async () => {
    const cache = new Map<string, CacheEntry>();
    const getValue = (
      getFreshValue: CachifiedOptions<string>['getFreshValue'],
    ) =>
      cachified({
        cache,
        key: 'test',
        ttl: 5,
        getFreshValue,
      });

    const d1 = new Deferred<string>();
    const pValue1 = getValue(() => d1.promise);

    currentTime = 6;
    // value from first call is pending but ttl is also exceeded, get fresh value
    const d2 = new Deferred<string>();
    const pValue2 = getValue(() => d2.promise);

    currentTime = 12;
    // this one delivers the earliest response take it for all pending calls
    const pValue3 = getValue(() => 'THREE');

    expect(await pValue1).toBe('THREE');
    expect(await pValue2).toBe('THREE');
    expect(await pValue3).toBe('THREE');

    d1.resolve('ONE');
    d2.reject('TWO');

    // late responses from earlier calls do not update cache
    expect(await getValue(() => 'FOUR')).toBe('THREE');
  });

  it('keeps the pending value of a later call when an earlier call settles', async () => {
    const cache = new Map<string, CacheEntry>();
    const getValue = (
      getFreshValue: CachifiedOptions<string>['getFreshValue'],
    ) =>
      cachified({
        cache,
        key: 'test',
        ttl: 5,
        getFreshValue,
      });

    const d1 = new Deferred<string>();
    const pValue1 = getValue(() => d1.promise);
    await delay(0);

    currentTime = 6;
    // pending value of first call has expired, second call gets a fresh value
    const d2 = new Deferred<string>();
    const pValue2 = getValue(() => d2.promise);
    await delay(0);

    // first call settles while the second one is still pending
    d1.resolve('ONE');
    expect(await pValue1).toBe('ONE');

    currentTime = 7;
    // third call must join the pending value of the second call
    const getFreshValue3 = jest.fn(() => 'THREE');
    const pValue3 = getValue(getFreshValue3);

    d2.resolve('TWO');
    expect(await pValue2).toBe('TWO');
    expect(await pValue3).toBe('TWO');
    expect(getFreshValue3).not.toHaveBeenCalled();
  });

  it('removes the pending value once the call that set it settles', async () => {
    const cache = new Map<string, CacheEntry>();
    const pendingValuesCache = getPendingValuesCache(cache);
    const getValue = (
      getFreshValue: CachifiedOptions<string>['getFreshValue'],
    ) =>
      cachified({
        cache,
        key: 'test',
        ttl: 5,
        getFreshValue,
      });

    const d1 = new Deferred<string>();
    const pValue1 = getValue(() => d1.promise);
    await delay(0);

    currentTime = 6;
    const d2 = new Deferred<string>();
    const pValue2 = getValue(() => d2.promise);
    await delay(0);

    d1.resolve('ONE');
    await pValue1;
    expect(pendingValuesCache.has('test')).toBe(true);

    d2.resolve('TWO');
    await pValue2;
    expect(pendingValuesCache.has('test')).toBe(false);
  });

  it('provides access to internal pending values cache', async () => {
    const cache = new Map<string, CacheEntry>();
    const pendingValuesCache = getPendingValuesCache(cache);
    const d = new Deferred<string>();

    cachified({ cache, key: 'test', ttl: 5, getFreshValue: () => d.promise });
    await delay(0); // pending values are not set immediately

    expect(pendingValuesCache.get('test')).toEqual(
      expect.objectContaining({
        metadata: anyMetadata,
        value: expect.any(Promise),
        resolve: expect.any(Function),
      }),
    );
  });

  it('uses stale cache while revalidating', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    let i = 0;
    const getFreshValue = jest.fn(() => `value-${i++}`);
    const waitUntil = jest.fn();
    const getValue = () =>
      cachified(
        {
          cache,
          key: 'test',
          ttl: 5,
          staleWhileRevalidate: 10,
          getFreshValue,
          waitUntil,
        },
        reporter,
      );

    expect(await getValue()).toBe('value-0');
    currentTime = 6;
    // receive cached response since call exceeds ttl but is in stale while revalidate range
    expect(cache.get('test')?.value).toBe('value-0');
    expect(await getValue()).toBe('value-0');
    // wait for promise (revalidation is done in background)
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise));
    await waitUntil.mock.calls[0][0];
    // We don't care about the latter calls
    const calls = [...reporter.mock.calls];

    // next call gets the revalidated response
    expect(cache.get('test')?.value).toBe('value-1');
    expect(await getValue()).toBe('value-1');

    const getFreshValueCalls = getFreshValue.mock.calls as any as Parameters<
      GetFreshValue<string>
    >[];
    expect(getFreshValue).toHaveBeenCalledTimes(2);

    // Does pass info if it's a stale while revalidate call
    expect(getFreshValueCalls[0][0].background).toBe(false);
    expect(getFreshValueCalls[1][0].background).toBe(true);

    // Does not deliver stale cache when swr is exceeded
    currentTime = 30;
    expect(await getValue()).toBe('value-2');
    expect(getFreshValue).toHaveBeenCalledTimes(3);

    expect(report(calls)).toMatchInlineSnapshot(`
" 1. init
    {key: 'test', metadata: {createdTime: 0, swr: 10, ttl: 5}}
 2. getCachedValueStart
 3. getCachedValueRead
 4. getCachedValueEmpty
 5. getFreshValueStart
 6. getFreshValueSuccess
    {value: 'value-0'}
 7. writeFreshValueSuccess
    {metadata: {createdTime: 0, swr: 10, ttl: 5}, migrated: false, written: true}
 8. done
    {value: 'value-0'}
 9. init
    {key: 'test', metadata: {createdTime: 6, swr: 10, ttl: 5}}
10. getCachedValueStart
11. getCachedValueRead
    {entry: {metadata: {createdTime: 0, swr: 10, ttl: 5}, value: 'value-0'}}
12. getCachedValueSuccess
    {migrated: false, value: 'value-0'}
13. done
    {value: 'value-0'}
14. refreshValueStart
15. refreshValueSuccess
    {value: 'value-1'}"
`);
  });

  it('handles negative staleWhileRevalidate gracefully', async () => {
    const cache = new Map<string, CacheEntry>();
    let i = 0;
    const getFreshValue = jest.fn(() => `value-${i++}`);
    const getValue = () =>
      cachified({
        cache,
        key: 'test',
        ttl: 5,
        staleWhileRevalidate: -1,
        getFreshValue,
      });

    expect(await getValue()).toBe('value-0');
    currentTime = 6;
    expect(await getValue()).toBe('value-1');
  });

  it('falls back to deprecated swv when swr is not present', async () => {
    const cache = new Map<string, CacheEntry>();
    let i = 0;
    const getFreshValue = jest.fn(() => `value-${i++}`);
    const oldCacheEntry = createCacheEntry(`value-${i++}`, { swr: 5, ttl: 5 });
    // @ts-ignore (we actually want to create an entry with a now deprecated signature)
    oldCacheEntry.metadata.swv = oldCacheEntry.metadata.swr;
    delete oldCacheEntry.metadata.swr;
    cache.set('test', oldCacheEntry);

    const getValue = () =>
      cachified({
        cache,
        key: 'test',
        ttl: 5,
        swr: 5,
        getFreshValue,
      });

    expect(await getValue()).toBe('value-0');
    currentTime = 6;
    expect(await getValue()).toBe('value-0');
    await delay(1);
    expect(await getValue()).toBe('value-1');
    expect(getFreshValue).toHaveBeenCalledTimes(1);
  });

  it('supports infinite stale while revalidate', async () => {
    const cache = new Map<string, CacheEntry>();
    let i = 0;
    const getFreshValue = jest.fn(() => `value-${i++}`);
    const getValue = () =>
      cachified({
        cache,
        key: 'test',
        ttl: 5,
        staleWhileRevalidate: Infinity,
        getFreshValue,
      });

    expect(await getValue()).toBe('value-0');
    currentTime = 6;
    expect(await getValue()).toBe('value-0');
    await delay(0);
    expect(await getValue()).toBe('value-1');
    expect(getFreshValue).toHaveBeenCalledTimes(2);

    // Does deliver stale cache in the far future
    currentTime = Infinity;
    expect(await getValue()).toBe('value-1');
    await delay(0);
    expect(await getValue()).toBe('value-2');
    expect(getFreshValue).toHaveBeenCalledTimes(3);
  });

  it('serves entries stored with infinite stale while revalidate as stale', async () => {
    const cache = new Map<string, CacheEntry>();
    cache.set('test', createCacheEntry('value-0', { ttl: 5, swr: Infinity }));
    expect(cache.get('test')!.metadata.swr).toBe(null);
    let i = 1;
    const getFreshValue = jest.fn(() => `value-${i++}`);
    const getValue = () => cachified({ cache, key: 'test', getFreshValue });

    currentTime = 6;
    expect(isExpired(cache.get('test')!.metadata)).toBe('stale');
    expect(await getValue()).toBe('value-0');
    await delay(0);
    expect(getFreshValue).toHaveBeenCalledTimes(1);
    expect(await getValue()).toBe('value-1');
  });

  it('ignores errors when revalidating cache in the background', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    let i = 0;
    const getFreshValue = jest.fn(() => `value-${i++}`);
    const getValue = () =>
      cachified(
        {
          cache,
          key: 'test',
          ttl: 5,
          staleWhileRevalidate: 10,
          getFreshValue,
        },
        reporter,
      );

    expect(await getValue()).toBe('value-0');
    currentTime = 6;
    getFreshValue.mockImplementationOnce(() => {
      throw new Error('💩');
    });
    // this triggers revalidation which errors but we don't care
    expect(await getValue()).toBe('value-0');
    await delay(0);
    // we don't care about later calls
    const calls = [...reporter.mock.calls];

    // this again triggers revalidation this time with no error
    expect(await getValue()).toBe('value-0');
    await delay(0);
    // next call gets the fresh value
    expect(await getValue()).toBe('value-1');
    expect(getFreshValue).toHaveBeenCalledTimes(3);
    expect(report(calls)).toMatchInlineSnapshot(`
" 1. init
    {key: 'test', metadata: {createdTime: 0, swr: 10, ttl: 5}}
 2. getCachedValueStart
 3. getCachedValueRead
 4. getCachedValueEmpty
 5. getFreshValueStart
 6. getFreshValueSuccess
    {value: 'value-0'}
 7. writeFreshValueSuccess
    {metadata: {createdTime: 0, swr: 10, ttl: 5}, migrated: false, written: true}
 8. done
    {value: 'value-0'}
 9. init
    {key: 'test', metadata: {createdTime: 6, swr: 10, ttl: 5}}
10. getCachedValueStart
11. getCachedValueRead
    {entry: {metadata: {createdTime: 0, swr: 10, ttl: 5}, value: 'value-0'}}
12. getCachedValueSuccess
    {migrated: false, value: 'value-0'}
13. done
    {value: 'value-0'}
14. refreshValueStart
15. refreshValueError
    {error: [Error: 💩]}"
`);
  });

  it('gets fresh value in case cached one does not meet value check', async () => {
    const cache = new Map<string, CacheEntry>();
    const reporter = createReporter();
    const reporter2 = createReporter();

    cache.set('test', createCacheEntry('ONE'));
    const value = await cachified(
      {
        cache,
        key: 'test',
        checkValue(value) {
          return value === 'TWO';
        },
        getFreshValue() {
          return 'TWO';
        },
      },
      reporter,
    );

    expect(value).toBe('TWO');
    expect(report(reporter.mock.calls)).toMatchInlineSnapshot(`
" 1. init
    {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
 2. getCachedValueStart
 3. getCachedValueRead
    {entry: {metadata: {createdTime: 0, swr: 0, ttl: null}, value: 'ONE'}}
 4. checkCachedValueErrorObj
    {reason: 'unknown'}
 5. checkCachedValueError
    {reason: 'unknown'}
 6. getFreshValueStart
 7. getFreshValueSuccess
    {value: 'TWO'}
 8. writeFreshValueSuccess
    {metadata: {createdTime: 0, swr: 0, ttl: null}, migrated: false, written: true}
 9. done
    {value: 'TWO'}"
`);

    // the following lines only exist for 100% coverage 😅
    cache.set('test', createCacheEntry('ONE'));
    const value2 = await cachified(
      {
        cache,
        key: 'test',
        checkValue(value) {
          return value === 'TWO' ? true : '🖕';
        },
        getFreshValue() {
          return 'TWO';
        },
      },
      reporter2,
    );
    expect(value2).toBe('TWO');
    expect(report(reporter2.mock.calls)).toMatchInlineSnapshot(`
" 1. init
    {key: 'test', metadata: {createdTime: 0, swr: 0, ttl: null}}
 2. getCachedValueStart
 3. getCachedValueRead
    {entry: {metadata: {createdTime: 0, swr: 0, ttl: null}, value: 'ONE'}}
 4. checkCachedValueErrorObj
    {reason: '🖕'}
 5. checkCachedValueError
    {reason: '🖕'}
 6. getFreshValueStart
 7. getFreshValueSuccess
    {value: 'TWO'}
 8. writeFreshValueSuccess
    {metadata: {createdTime: 0, swr: 0, ttl: null}, migrated: false, written: true}
 9. done
    {value: 'TWO'}"
`);
  });

  it('supports batch-getting fresh values', async () => {
    const cache = new Map<string, CacheEntry>();
    cache.set('test-2', createCacheEntry('YOLO!', { swr: null }));
    const getValues = jest.fn((indexes: number[]) =>
      indexes.map((i) => `value-${i}`),
    );
    const batch = createBatch(getValues);

    const values = await Promise.all(
      [1, 2, 3].map((index) =>
        cachified({
          cache,
          key: `test-${index}`,
          getFreshValue: batch.add(index),
        }),
      ),
    );

    // It's not possible to re-use batches
    expect(() => {
      batch.add(77);
    }).toThrowErrorMatchingInlineSnapshot(
      `"Can not add to batch after submission"`,
    );

    expect(values).toEqual(['value-1', 'YOLO!', 'value-3']);
    expect(getValues).toHaveBeenCalledTimes(1);
    expect(getValues).toHaveBeenCalledWith([1, 3], [anyMetadata, anyMetadata]);
  });

  it('rejects all values when batch get fails', async () => {
    const cache = new Map<string, CacheEntry>();

    const batch = createBatch<string, any>(() => {
      throw new Error('🥊');
    });

    const values = [1, 2, 3].map((index) =>
      cachified({
        cache,
        key: `test-${index}`,
        getFreshValue: batch.add(index),
      }),
    );

    await expect(values[0]).rejects.toMatchInlineSnapshot(`[Error: 🥊]`);
    await expect(values[1]).rejects.toMatchInlineSnapshot(`[Error: 🥊]`);
    await expect(values[2]).rejects.toMatchInlineSnapshot(`[Error: 🥊]`);
  });

  it('supports manual submission of batch', async () => {
    const cache = new Map<string, CacheEntry>();
    const getValues = jest.fn((indexes: (number | string)[]) =>
      indexes.map((i) => `value-${i}`),
    );
    const batch = createBatch(getValues, false);

    const valuesP = Promise.all(
      [1, 'seven'].map((index) =>
        cachified({
          cache,
          key: `test-${index}`,
          getFreshValue: batch.add(index),
        }),
      ),
    );
    await delay(0);
    expect(getValues).not.toHaveBeenCalled();

    await batch.submit();

    expect(await valuesP).toEqual(['value-1', 'value-seven']);
    expect(getValues).toHaveBeenCalledTimes(1);
    expect(getValues).toHaveBeenCalledWith(
      [1, 'seven'],
      [anyMetadata, anyMetadata],
    );
  });

  it('can edit metadata for single batch values', async () => {
    const cache = new Map<string, CacheEntry>();
    const getValues = jest.fn(() => [
      'one',
      null /* pretend this value does not exist (yet) */,
    ]);
    const batch = createBatch(getValues);

    const values = await Promise.all(
      [1, 2].map((index) =>
        cachified({
          cache,
          key: `test-${index}`,
          ttl: 5,
          getFreshValue: batch.add(index, ({ value, metadata }) => {
            if (value === null) {
              metadata.ttl = -1;
            }
          }),
        }),
      ),
    );

    expect(values).toEqual(['one', null]);
    expect(cache.get('test-1')).toEqual({
      metadata: { createdTime: 0, swr: 0, ttl: 5 },
      value: 'one',
    });
    /* Has not been written to cache */
    expect(cache.get('test-2')).toBe(undefined);
  });

  it('only rejects the batch value whose onValue callback throws', async () => {
    const cache = new Map<string, CacheEntry>();
    const getValues = jest.fn((indexes: number[]) =>
      indexes.map((i) => `value-${i}`),
    );
    const batch = createBatch(getValues);

    const values = await Promise.allSettled(
      [1, 2, 3].map((index) =>
        cachified({
          cache,
          key: `test-${index}`,
          getFreshValue: batch.add(index, () => {
            if (index === 2) {
              throw new Error('🥊');
            }
          }),
        }),
      ),
    );

    expect(values).toEqual([
      { status: 'fulfilled', value: 'value-1' },
      { status: 'rejected', reason: new Error('🥊') },
      { status: 'fulfilled', value: 'value-3' },
    ]);
    expect(getValues).toHaveBeenCalledTimes(1);
    expect(cache.get('test-1')?.value).toBe('value-1');
    expect(cache.get('test-2')).toBe(undefined);
    expect(cache.get('test-3')?.value).toBe('value-3');
  });

  it('de-duplicates batched cache calls', async () => {
    const cache = new Map<string, CacheEntry>();

    function getValues(indexes: number[], callId: number) {
      const batch = createBatch((freshIndexes: number[]) =>
        freshIndexes.map((i) => `value-${i}-call-${callId}`),
      );

      return Promise.all(
        indexes.map((index) =>
          cachified({
            cache,
            key: `test-${index}`,
            ttl: Infinity,
            getFreshValue: batch.add(index),
          }),
        ),
      );
    }

    const batch1 = getValues([1, 2, 3], 1);
    const batch2 = getValues([1, 2, 5], 2);

    expect(await batch1).toEqual([
      'value-1-call-1',
      'value-2-call-1',
      'value-3-call-1',
    ]);
    expect(await batch2).toEqual([
      'value-1-call-1',
      'value-2-call-1',
      'value-5-call-2',
    ]);
  });

  it('de-duplicates duplicated keys within a batch', async () => {
    const cache = new Map<string, CacheEntry>();

    let i = 0;
    const batch = createBatch((freshIndexes: number[]) =>
      freshIndexes.map((j) => `value-${j}-call-${i++}`),
    );

    const results = await Promise.all(
      [1, 2, 3, 1].map((index) =>
        cachified({
          cache,
          key: `test-${index}`,
          ttl: Infinity,
          getFreshValue: batch.add(index),
        }),
      ),
    );

    expect(results).toEqual([
      'value-1-call-0',
      'value-2-call-1',
      'value-3-call-2',
      'value-1-call-0',
    ]);
  });

  it('resolves batched calls when a stale cached value is invalid', async () => {
    const cache = new Map<string, CacheEntry>();
    const getValues = jest.fn((indexes: number[]) =>
      indexes.map((i) => `value-${i}`),
    );
    const batch = createBatch(getValues);

    // 1 is stale and invalid, 2 is not in cache
    cache.set('test-1', createCacheEntry('INVALID', { ttl: 5, swr: 10 }));
    currentTime = 6;

    const values = Promise.all(
      [1, 2].map((index) =>
        cachified<string>({
          cache,
          key: `test-${index}`,
          ttl: 5,
          swr: 10,
          checkValue: (value) => String(value).startsWith('value-'),
          getFreshValue: batch.add(index),
        }),
      ),
    );

    expect(await values).toEqual(['value-1', 'value-2']);
    expect(getValues).toHaveBeenCalledTimes(1);
  });

  it('does not refresh in background when a stale cached value is invalid', async () => {
    const cache = new Map<string, CacheEntry>();
    const waitUntil = jest.fn();
    const getFreshValue = jest.fn(({ background }) => `value-${background}`);

    cache.set('test', createCacheEntry('INVALID', { ttl: 5, swr: 10 }));
    currentTime = 6;

    const value = await cachified({
      cache,
      key: 'test',
      ttl: 5,
      swr: 10,
      checkValue: (value) => value !== 'INVALID',
      getFreshValue,
      waitUntil,
    });

    expect(value).toBe('value-false');
    expect(getFreshValue).toHaveBeenCalledTimes(1);
    expect(waitUntil).not.toHaveBeenCalled();
    expect(cache.get('test')?.value).toBe('value-false');
  });

  it('does not invoke onValue when value comes from cache', async () => {
    const cache = new Map<string, CacheEntry>();
    const onValue = jest.fn();
    const getValues = jest.fn(() => ['two']);
    const batch = createBatch(getValues);

    cache.set('test-1', createCacheEntry('one'));

    const value = await cachified({
      cache,
      key: `test-1`,
      getFreshValue: batch.add(1, onValue),
    });

    expect(value).toEqual('one');
    expect(onValue).not.toHaveBeenCalled();
    expect(getValues).not.toHaveBeenCalled();
  });

  it('does not use faulty cache entries', async () => {
    expect.assertions(23);
    const cache = new Map<string, any>();

    const getValue = (reporter: CreateReporter<string>) =>
      cachified(
        {
          cache,
          key: 'test',
          getFreshValue() {
            return 'ONE';
          },
        },
        reporter,
      );

    cache.set('test', 'THIS IS NOT AN OBJECT');
    expect(
      await getValue(() => (event) => {
        if (event.name === 'getCachedValueError') {
          expect(event.error).toMatchInlineSnapshot(
            `[Error: Cache entry for test is not a cache entry object, it's a string]`,
          );
        }
      }),
    ).toBe('ONE');

    cache.set('test', { metadata: { ttl: null, createdTime: Date.now() } });
    expect(
      await getValue(() => (event) => {
        if (event.name === 'getCachedValueError') {
          expect(event.error).toMatchInlineSnapshot(
            `[Error: Cache entry for for test does not have a value property]`,
          );
        }
      }),
    ).toBe('ONE');

    const wrongMetadata = [
      {}, // Missing
      { metadata: '' }, // Not an object
      { metadata: null }, // YEAH...
      { metadata: [] }, // Also not the kind of object we like
      { metadata: {} }, // empty object...
      { metadata: { ttl: 60 } }, // missing created time
      { metadata: { createdTime: 'yesterday' } }, // wrong created time
      { metadata: { ttl: '1h', createdTime: 1234 } }, // wrong ttl
      { metadata: { swr: '1y', createdTime: 1234 } }, // wrong swr
    ];
    for (let metadata of wrongMetadata) {
      cache.set('test', { value: 'FOUR', ...metadata });
      expect(
        await getValue(() => (event) => {
          if (event.name === 'getCachedValueError') {
            expect(event.error).toMatchInlineSnapshot(
              `[Error: Cache entry for test does not have valid metadata property]`,
            );
          }
        }),
      ).toBe('ONE');
    }

    // sanity check that we can set a valid entry to cache manually
    cache.set('test', {
      value: 'FOUR',
      metadata: { ttl: null, swr: null, createdTime: Date.now() },
    });
    expect(await getValue(() => () => {})).toBe('FOUR');
  });

  it('supports creating pre-configured cachified functions', async () => {
    const configuredCachified = configure({
      cache: new Map(),
    });

    const value = await configuredCachified({
      key: 'test',
      // look mom, no cache!
      getFreshValue() {
        return 'ONE';
      },
    });

    expect(value).toBe('ONE');
  });

  it('supports trace ids', async () => {
    expect.assertions(7);

    const cache = new Map<string, CacheEntry>();
    const traceId1 = Symbol();
    const d = new Deferred<string>();

    const value = cachified({
      cache,
      key: 'test-1',
      ttl: 200,
      traceId: traceId1,
      async getFreshValue({ metadata: { traceId } }) {
        // in getFreshValue
        expect(traceId).toBe(traceId1);
        return d.promise;
      },
    });
    await delay(0);

    // on pending values cache
    expect(getPendingValuesCache(cache).get('test-1')?.metadata.traceId).toBe(
      traceId1,
    );

    d.resolve('ONE');
    expect(await value).toBe('ONE');

    // on cache entry
    expect(cache.get('test-1')?.metadata.traceId).toBe(traceId1);

    const traceId2 = 'some-string-id';

    // in batch getFreshValues
    const batch = createBatch((freshIndexes, metadata) => {
      expect(metadata[0].traceId).toBe(traceId2);
      return freshIndexes.map((i) => `value-${i}`);
    });

    const createReporter = jest.fn(() => () => {});

    await cachified(
      {
        cache,
        key: 'test-2',
        ttl: 200,
        traceId: traceId2,
        getFreshValue: batch.add(1),
      },
      createReporter,
    );

    expect(cache.get('test-2')?.metadata.traceId).toBe(traceId2);

    expect(createReporter).toHaveBeenCalledWith(
      expect.objectContaining({
        traceId: traceId2,
        metadata: expect.objectContaining({
          traceId: traceId2,
        }),
      }),
    );
  });

  it('rejects all values when batch loader returns wrong array length', async () => {
    // Simulates an API that omits missing data (e.g., requesting posts 1, 2, 3
    // but post 2 was deleted, so API returns only posts 1 and 3)
    const getBatchLoader = () =>
      createBatch<{ id: number; title: string }, number>((ids: number[]) => {
        // Incorrect implementation: returns filtered results without mapping back
        const allPosts = [
          { id: 1, title: 'Post 1' },
          { id: 3, title: 'Post 3' },
        ];
        return allPosts.filter((post) => ids.includes(post.id));
      });

    // Requesting [1, 2, 3] fails because batch loader returns only 2 items
    const cache1 = new Map<string, CacheEntry>();
    const batch1 = getBatchLoader();
    const values = [1, 2, 3].map((id) =>
      cachified({
        cache: cache1,
        key: `post-${id}`,
        getFreshValue: batch1.add(id),
      }),
    );

    await expect(values[0]).rejects.toMatchInlineSnapshot(
      `[Error: Batch loader must return an array with the same length as the input array (expected 3, got 2)]`,
    );
    await expect(values[1]).rejects.toMatchInlineSnapshot(
      `[Error: Batch loader must return an array with the same length as the input array (expected 3, got 2)]`,
    );
    await expect(values[2]).rejects.toMatchInlineSnapshot(
      `[Error: Batch loader must return an array with the same length as the input array (expected 3, got 2)]`,
    );

    // Requesting [1, 3] succeeds because batch loader returns exactly 2 items
    const cache2 = new Map<string, CacheEntry>();
    const batch2 = getBatchLoader();
    const validValues = await Promise.all(
      [1, 3].map((id) =>
        cachified({
          cache: cache2,
          key: `post-${id}`,
          getFreshValue: batch2.add(id),
        }),
      ),
    );

    expect(validValues).toEqual([
      { id: 1, title: 'Post 1' },
      { id: 3, title: 'Post 3' },
    ]);
  });
});

function createReporter() {
  const report = jest.fn();
  const creator = ({ key, metadata }: Omit<Context<any>, 'report'>) => {
    report({ name: 'init', key, metadata });
    return report;
  };
  creator.mock = report.mock;
  return creator;
}
