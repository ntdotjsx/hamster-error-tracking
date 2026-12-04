import type { Instrumentation } from 'next';
import { captureRequestError, init } from 'hamster-error-tracking';

export function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') init();
}

export const onRequestError: Instrumentation.onRequestError = captureRequestError;
