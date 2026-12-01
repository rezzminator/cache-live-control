// A hook ends when its dispatch's `next.signal` aborts, whatever it still awaits.
// Claude Code counts every `$.clock` wait (`now` included) against a hook's own 10 s budget, aborts the signal at it, and
// reports a hook still pending 5 s later as one that ignored its signal; five in a row replace the plugin's hooks worker.
// Under a host stall the plugin's `$.clock.now()` round trips alone can outrun the budget, so each hook awaits its work through here.

/** `work`, or a rejection with the signal's reason once it aborts first; work left running settles unobserved. */
export function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return work;
  if (signal.aborted) { work.catch(() => { /* The dispatch went on without it. */ }); return Promise.reject(signal.reason); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); },
    );
  });
}

/**
 * `stream` piece by piece, each pull bounded by `untilAborted`: its pieces, the values sent back and its result pass unchanged.
 * A reader that stops early ends the stream; the abort leaves it as it stands, for the dispatch reads the rest from beneath it
 * (a chunk yielded stays, the rest comes from beneath), so ending it would close the stream beneath the dispatch still reads.
 */
export async function* streamUntilAborted<C, R>(stream: AsyncGenerator<C, R>, signal?: AbortSignal): AsyncGenerator<C, R> {
  let back: unknown;
  let done = false;
  try {
    for (;;) {
      let item: IteratorResult<C, R>;
      try { item = await untilAborted(stream.next(back as never), signal); }
      catch (error) { if (signal?.aborted) done = true; throw error; }
      if (item.done) { done = true; return item.value; }
      back = yield item.value;
    }
  } finally {
    // The reader stopped: the stream is told to end once its held pull settles.
    if (!done) stream.return(undefined as never).catch(() => { /* The dispatch went on without it. */ });
  }
}
