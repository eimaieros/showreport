/** Questions and answers between two threads, in Node and in a browser. */

interface Port {
  postMessage(message: unknown): void;
}

/** Ports in Node have `onmessage` as well. Only their types leave it out. */
function listen(port: Port, hear: (data: any) => void): void {
  (port as { onmessage?: (event: { data: any }) => void }).onmessage = (event) => hear(event.data);
}

type Answers = Record<string, (...question: any[]) => Promise<unknown>>;

export function answerOn(port: Port, answers: Answers): void {
  listen(port, async ({ id, ask, question }) => {
    try {
      port.postMessage({ id, answer: await answers[ask]!(...question) });
    } catch (error) {
      port.postMessage({ id, error: (error as Error).message });
    }
  });
}

/** `ask('universe', key, at)` on this side runs `universe(key, at)` on the other. */
export function askOn<A extends { [K in keyof A]: (...question: any[]) => Promise<unknown> }>(port: Port) {
  const waiting = new Map<number, { resolve(x: any): void; reject(e: Error): void }>();
  let last = 0;
  listen(port, ({ id, answer, error }) => {
    const w = waiting.get(id);
    waiting.delete(id);
    if (error === undefined) w?.resolve(answer);
    else w?.reject(new Error(error));
  });
  return <K extends keyof A>(ask: K, ...question: Parameters<A[K]>): ReturnType<A[K]> =>
    new Promise((resolve, reject) => {
      waiting.set(++last, { resolve, reject });
      port.postMessage({ id: last, ask, question });
    }) as ReturnType<A[K]>;
}
