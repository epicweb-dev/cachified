import type {
  CacheMetadata,
  GetFreshValue,
  GetFreshValueContext,
} from './common';
import { HANDLE } from './common';

type OnValueCallback<Value> = (
  context: GetFreshValueContext & {
    value: Value;
  },
) => void;

export type AddFn<Value, Param> = (
  param: Param,
  onValue?: OnValueCallback<Value>,
) => GetFreshValue<Value>;

export type GetFreshValues<Value, Param> = (
  params: Param[],
  metadata: CacheMetadata[],
) => Value[] | Promise<Value[]>;

export function createBatch<Value, Param>(
  getFreshValues: GetFreshValues<Value, Param>,
  autoSubmit: false,
): {
  submit: () => Promise<void>;
  add: AddFn<Value, Param>;
};
export function createBatch<Value, Param>(
  getFreshValues: GetFreshValues<Value, Param>,
): {
  add: AddFn<Value, Param>;
};
export function createBatch<Value, Param>(
  getFreshValues: GetFreshValues<Value, Param>,
  autoSubmit: boolean = true,
): {
  submit?: () => Promise<void>;
  add: AddFn<Value, Param>;
} {
  const requests: [
    param: Param,
    res: (value: Value) => void,
    rej: (reason: unknown) => void,
    metadata: CacheMetadata,
  ][] = [];

  let count = 0;
  let submitted = false;
  const submission = new Deferred<void>();

  const checkSubmission = () => {
    if (submitted) {
      throw new Error('Can not add to batch after submission');
    }
  };

  const submit = async () => {
    if (count !== 0) {
      autoSubmit = true;
      return submission.promise;
    }
    checkSubmission();
    submitted = true;

    if (requests.length === 0) {
      submission.resolve();
      return;
    }

    try {
      const results = await Promise.resolve(
        getFreshValues(
          requests.map(([param]) => param),
          requests.map((args) => args[3]),
        ),
      );
      if (results.length !== requests.length) {
        throw new Error(
          `Batch loader must return an array with the same length as the input array (expected ${requests.length}, got ${results.length})`,
        );
      }
      results.forEach((value, index) => requests[index][1](value));
      submission.resolve();
    } catch (err) {
      requests.forEach(([_, __, rej]) => rej(err));
      submission.resolve();
    }
  };

  const trySubmitting = () => {
    count--;
    if (autoSubmit === false) {
      return;
    }
    submit();
  };

  return {
    ...(autoSubmit === false ? { submit } : {}),
    add(param, onValue) {
      checkSubmission();
      count++;
      let handled = false;

      return Object.assign(
        (context: GetFreshValueContext) => {
          return new Promise<Value>((res, rej) => {
            requests.push([
              param,
              (value) => {
                /* An error in onValue only fails this value, not the batch */
                try {
                  onValue?.({ ...context, value });
                  res(value);
                } catch (err) {
                  rej(err);
                }
              },
              rej,
              context.metadata,
            ]);
            if (!handled) {
              handled = true;
              trySubmitting();
            }
          });
        },
        {
          [HANDLE]: () => {
            if (!handled) {
              handled = true;
              trySubmitting();
            }
          },
        },
      );
    },
  };
}

export class Deferred<Value> {
  readonly promise: Promise<Value>;
  // @ts-ignore
  readonly resolve: (value: Value | Promise<Value>) => void;
  // @ts-ignore
  readonly reject: (reason: unknown) => void;
  constructor() {
    this.promise = new Promise((res, rej) => {
      // @ts-ignore
      this.resolve = res;
      // @ts-ignore
      this.reject = rej;
    });
  }
}
