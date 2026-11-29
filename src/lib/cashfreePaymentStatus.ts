/**
 * Bounded server-side status polling for Cashfree payment confirmation.
 * Only explicitly transient callable errors are retried. A pending result never
 * triggers another payment order or another checkout attempt.
 */
export class CashfreePaymentPendingError extends Error {
  constructor() {
    super(
      'Cashfree has not confirmed whether this payment completed. Your order remains pending. Do not pay again until you check your order status or contact TapNex support.'
    );
    this.name = 'CashfreePaymentPendingError';
  }
}

const RETRYABLE_CODES = new Set([
  'functions/unavailable',
  'unavailable',
  'functions/deadline-exceeded',
  'deadline-exceeded',
  'functions/resource-exhausted',
  'resource-exhausted',
  'functions/aborted',
  'aborted',
]);

function isRetryableVerificationError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  const code = String((error as { code?: unknown }).code || '').trim().toLowerCase();
  return RETRYABLE_CODES.has(code);
}

export async function verifyCashfreePaymentWithRetry<T>(
  verify: () => Promise<T>,
  options: {
    maxAttempts?: number;
    delayMs?: number;
    wait?: (ms: number) => Promise<void>;
  } = {}
): Promise<T> {
  const maxAttempts = Math.max(1, Math.min(6, Math.floor(options.maxAttempts ?? 5)));
  const delayMs = Math.max(0, Math.min(10_000, Math.floor(options.delayMs ?? 1_500)));
  const wait = options.wait || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await verify();
    } catch (error) {
      if (!isRetryableVerificationError(error)) throw error;
      if (attempt === maxAttempts) throw new CashfreePaymentPendingError();
      await wait(delayMs);
    }
  }

  throw new CashfreePaymentPendingError();
}
