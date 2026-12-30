/**
 * A clock whose sleeps keep their length in a hidden tab. The browser throttles
 * a hidden page's timers to one a second and later to one a minute, but not a
 * worker's, so every sleep is started in both and the first to end wins. With
 * no worker (tests, a policy that forbids blob workers) the page's timer is the
 * one that ends it.
 */
export interface BackgroundClock {
  /** Monotonic real time, ms. */
  now(): number;
  /** Resolves after `ms`; rejects as soon as `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  dispose(): void;
}

const WORKER_TIMER_SOURCE =
  'onmessage=function(e){var d=e.data;setTimeout(function(){postMessage(d.id)},d.ms)}';

/** `cancelled` makes the error an aborted sleep rejects with. */
export function createBackgroundClock(
  cancelled: () => Error = () => new Error('The sleep was cancelled.'),
): BackgroundClock {
  let worker: Worker | null = null;
  let workerUrl: string | null = null;
  let workerTried = false;
  let nextId = 1;
  const waiting = new Map<number, () => void>();

  const dropWorker = () => {
    worker?.terminate();
    worker = null;
    if (workerUrl !== null) URL.revokeObjectURL(workerUrl);
    workerUrl = null;
  };

  const getWorker = (): Worker | null => {
    if (workerTried) return worker;
    workerTried = true;
    if (typeof Worker === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
    try {
      workerUrl = URL.createObjectURL(new Blob([WORKER_TIMER_SOURCE], { type: 'text/javascript' }));
      worker = new Worker(workerUrl);
      worker.onmessage = (e: MessageEvent<number>) => waiting.get(e.data)?.();
      worker.onerror = dropWorker;
    } catch {
      dropWorker();
    }
    return worker;
  };

  return {
    now: () => performance.now(),
    sleep: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(cancelled());
          return;
        }
        const id = nextId++;
        const settle = () => {
          clearTimeout(timer);
          waiting.delete(id);
          signal.removeEventListener('abort', onAbort);
        };
        const onEnd = () => {
          settle();
          resolve();
        };
        const onAbort = () => {
          settle();
          reject(cancelled());
        };
        const timer = setTimeout(onEnd, ms);
        waiting.set(id, onEnd);
        signal.addEventListener('abort', onAbort);
        getWorker()?.postMessage({ id, ms });
      }),
    dispose: dropWorker,
  };
}
