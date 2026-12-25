import { Context, CacheEntry, CachifiedOptions } from './common';
import { assertCacheEntry } from './assertCacheEntry';
import { HANDLE } from './common';
import { isExpired } from './isExpired';
import { cachified } from './cachified';
import { Reporter } from './reporter';
import { checkValue } from './checkValue';

export const CACHE_EMPTY = Symbol();

export type CachedValue<Value> = {
  value: Value;
  /** true when the entry is stale and a background refresh was queued */
  stale: boolean;
};
export async function getCacheEntry<Value>(
  { key, cache }: Pick<Context<Value>, 'key' | 'cache'>,
  report: Reporter<Value>,
): Promise<CacheEntry<unknown> | typeof CACHE_EMPTY> {
  report({ name: 'getCachedValueStart' });
  const cached = await cache.get(key);
  report({ name: 'getCachedValueRead', entry: cached });
  if (cached) {
    assertCacheEntry(cached, key);
    return cached;
  }
  return CACHE_EMPTY;
}

export async function getCachedValue<Value>(
  context: Context<Value>,
  report: Reporter<Value>,
  hasPendingValue: () => boolean,
): Promise<CachedValue<Value> | typeof CACHE_EMPTY> {
  const {
    key,
    cache,
    staleWhileRevalidate,
    staleRefreshTimeout,
    getFreshValue,
  } = context;

  try {
    const cached = await getCacheEntry(context, report);

    if (cached === CACHE_EMPTY) {
      report({ name: 'getCachedValueEmpty' });
      return CACHE_EMPTY;
    }

    const expired = isExpired(cached.metadata);
    const staleRefresh =
      expired === 'stale' ||
      (expired === true && staleWhileRevalidate === Infinity);

    if (expired === true) {
      report({ name: 'getCachedValueOutdated', ...cached });
    }

    const refreshInBackground = () => {
      const staleRefreshOptions: CachifiedOptions<Value> = {
        ...context,
        async getFreshValue({ metadata }) {
          /* TODO: When staleRefreshTimeout option is removed we should
           also remove this or set it to ~0-200ms depending on ttl values.
           The intention of the delay is to not take sync resources for
           background refreshing – still we need to queue the refresh
           directly so that the de-duplication works.
           See https://github.com/epicweb-dev/cachified/issues/132 */
          await sleep(staleRefreshTimeout);
          report({ name: 'refreshValueStart' });
          return getFreshValue({
            metadata,
            background: true,
          });
        },
        forceFresh: true,
        fallbackToCache: false,
      };

      // pass down batch handle when present
      // https://github.com/epicweb-dev/cachified/issues/144
      staleRefreshOptions.getFreshValue[HANDLE] = context.getFreshValue[HANDLE];

      // refresh cache in background so future requests are faster
      context.waitUntil(
        cachified(staleRefreshOptions)
          .then((value) => {
            report({ name: 'refreshValueSuccess', value });
          })
          .catch((error) => {
            report({ name: 'refreshValueError', error });
          }),
      );
    };

    if (!expired || staleRefresh) {
      const valueCheck = await checkValue(context, cached.value);
      if (valueCheck.success) {
        report({
          name: 'getCachedValueSuccess',
          value: valueCheck.value,
          migrated: valueCheck.migrated,
        });
        if (staleRefresh) {
          /* Only refresh in background when the stale value is used. For an
             invalid value the caller gets the fresh value itself */
          refreshInBackground();
        } else {
          // Notify batch that we handled this call using cached value
          getFreshValue[HANDLE]?.();
        }

        if (valueCheck.migrated) {
          context.waitUntil(
            Promise.resolve().then(async () => {
              try {
                await sleep(0); // align with original setTimeout behavior (allowing other microtasks/tasks to run)
                const current = await context.cache.get(context.key);

                // Unless cached value was changed in the meantime or is about to
                // change
                if (
                  current &&
                  current.metadata.createdTime ===
                    cached.metadata.createdTime &&
                  !hasPendingValue()
                ) {
                  // update with migrated value
                  await context.cache.set(context.key, {
                    ...current,
                    value: valueCheck.value,
                  });
                }
              } catch (err) {
                /* ¯\_(ツ)_/¯ */
              }
            }),
          );
        }

        return { value: valueCheck.value, stale: staleRefresh };
      } else {
        report({ name: 'checkCachedValueErrorObj', reason: valueCheck.reason });
        report({
          name: 'checkCachedValueError',
          reason:
            valueCheck.reason instanceof Error
              ? valueCheck.reason.message
              : String(valueCheck.reason),
        });

        await cache.delete(key);
      }
    }
  } catch (error: unknown) {
    report({ name: 'getCachedValueError', error });

    try {
      await cache.delete(key);
    } catch (err) {
      /* Still get a fresh value when the entry can not be deleted */
    }
  }

  return CACHE_EMPTY;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
