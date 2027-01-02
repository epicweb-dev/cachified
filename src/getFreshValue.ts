import { Context, CacheMetadata, createCacheEntry } from './common';
import { getCacheEntry, CACHE_EMPTY } from './getCachedValue';
import { isExpired } from './isExpired';
import { Reporter } from './reporter';
import { checkValue } from './checkValue';

export async function getFreshValue<Value>(
  context: Context<Value>,
  metadata: CacheMetadata,
  report: Reporter<Value>,
): Promise<Value> {
  const { fallbackToCache, key, getFreshValue, forceFresh, cache } = context;

  let value: unknown;
  let usedCacheFallback = false;
  try {
    report({ name: 'getFreshValueStart' });
    const freshValue = await getFreshValue({
      metadata: context.metadata,
      background: false,
    });
    value = freshValue;
    report({ name: 'getFreshValueSuccess', value: freshValue });
  } catch (error) {
    report({ name: 'getFreshValueError', error });

    // in case a fresh value was forced (and errored) we might be able to
    // still get one from cache
    if (forceFresh && fallbackToCache > 0) {
      /* A cache that can not be read has no value to fall back to,
         so we still throw the error of getFreshValue */
      const entry = await getCacheEntry(context, report).catch(
        (): typeof CACHE_EMPTY => CACHE_EMPTY,
      );
      if (
        entry === CACHE_EMPTY ||
        entry.metadata.createdTime + fallbackToCache < Date.now()
      ) {
        throw error;
      }
      value = entry.value;
      usedCacheFallback = true;
      report({ name: 'getFreshValueCacheFallback', value });
    } else {
      // we are either not allowed to check the cache or already checked it
      // nothing we can do anymore
      throw error;
    }
  }

  const valueCheck = await checkValue(context, value);
  if (!valueCheck.success) {
    report({ name: 'checkFreshValueErrorObj', reason: valueCheck.reason });
    report({
      name: 'checkFreshValueError',
      reason:
        valueCheck.reason instanceof Error
          ? valueCheck.reason.message
          : String(valueCheck.reason),
    });

    throw new Error(`check failed for fresh value of ${key}`, {
      cause: valueCheck.reason,
    });
  }

  /* The fallback value is already in cache. Writing it again would give it a new
     createdTime, so it would look fresh and never get too old to fall back to */
  if (usedCacheFallback) {
    return valueCheck.value;
  }

  try {
    /* Only write to cache when the value has not already fully expired while getting it */
    const write = isExpired(metadata) !== true;
    if (write) {
      await cache.set(key, createCacheEntry(value, metadata));
    }
    report({
      name: 'writeFreshValueSuccess',
      metadata,
      migrated: valueCheck.migrated,
      written: write,
    });
  } catch (error: unknown) {
    report({ name: 'writeFreshValueError', error });
  }

  return valueCheck.value;
}
