import { useEffect, useState } from 'react';

/**
 * A value that lags behind the one typed.
 *
 * Used by the search boxes that hit the server on every keystroke. Without it,
 * typing a six-letter surname issues six directory queries and renders the
 * answer to the fifth one whenever it happens to arrive last.
 */
export function useDebounced<T>(value: T, delayMs = 250): T {
  const [settled, setSettled] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return settled;
}
