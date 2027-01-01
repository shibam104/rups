import { useCallback, useEffect, useState } from 'react';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';

/**
 * Cancel-safe async state helper for loading / data / error views.
 * Passes an AbortSignal to `asyncFn` and ignores stale updates after unmount.
 */
export function useAsync(asyncFn, deps = [], { immediate = true } = {}) {
  const [state, setState] = useState({
    loading: immediate,
    data: null,
    error: null,
  });
  const [reloadTick, setReloadTick] = useState(0);

  const reload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!immediate && reloadTick === 0) return undefined;

    const controller = new AbortController();
    let active = true;

    setState((prev) => ({ ...prev, loading: true, error: null }));

    Promise.resolve()
      .then(() => asyncFn(controller.signal))
      .then((result) => {
        if (!active) return;
        setState({ loading: false, data: result, error: null });
      })
      .catch((err) => {
        if (!active || err?.isAborted || err?.name === 'AbortError') return;
        setState({
          loading: false,
          data: null,
          error: getUserFriendlyErrorMessage(err),
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, reloadTick, immediate]);

  return { ...state, reload };
}
