// Waiting for a reader without being stuck on it: until it is done, the person stops it, or it has taken too long. Pure.
import { FileProblem } from './problems';

/** Rejects as soon as the person cancels, whatever is still running (its worker is stopped by whoever started it). */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Rejects with "takes too long" after `ms`. */
export function atMost<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new FileProblem('tooSlow')), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
