/**
 * How many steps back stay inside the app.
 *
 * The number is stored with each entry of the browser's history, so it is
 * right whichever back button was used, and after a reload.
 */
type HistoryLike = Pick<History, 'state' | 'replaceState'>;

/** Store the number with the current entry. */
export function storeDepth(history: HistoryLike, depth: number): void {
  try {
    history.replaceState({ ...history.state, ogmaraDepth: depth }, '');
  } catch { /* browsers limit how often this may be called */ }
}

export function createHistoryDepth(history: HistoryLike) {
  const read = (): number | null => {
    const d = history.state?.ogmaraDepth;
    return Number.isSafeInteger(d) && d >= 0 ? d : null;
  };
  const enter = (depth: number): void => {
    current = depth;
    storeDepth(history, depth);
  };

  let current = 0;
  // Opened by a link (0), or reloaded (the number is still there).
  enter(read() ?? 0);

  return {
    /** After every change of the entry: a new one is one step deeper than the last. */
    sync(): void {
      const depth = read();
      if (depth === null) enter(current + 1);
      else current = depth;
    },
    /** What came before is not to be reached by going back: the current entry becomes the first. */
    reset(): void {
      enter(0);
    },
    /** Whether one step back stays inside the app; counts it at once, as the browser is slower. */
    takeStepBack(): boolean {
      if (current < 1) return false;
      current--;
      return true;
    },
  };
}
