/**
 * One question at a time. What is asked in the meantime waits, and of
 * everything that waited only the last is asked: a finger that drags over an
 * hour doesn't want to see every second of it.
 */
export function latest<Q, A>(ask: (question: Q) => Promise<A>, see: (answer: A) => void): (question: Q) => void {
  let next: { question: Q } | null = null;
  let busy = false;
  const work = async () => {
    busy = true;
    while (next) {
      const { question } = next;
      next = null;
      try {
        see(await ask(question));
      } catch (error) {
        // The next question may have an answer. This one keeps what is on the screen.
        console.warn(error);
      }
    }
    busy = false;
  };
  return (question) => {
    next = { question };
    if (!busy) work();
  };
}
