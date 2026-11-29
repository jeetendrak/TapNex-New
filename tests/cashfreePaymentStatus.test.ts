import { describe, expect, it, vi } from 'vitest';
import {
  CashfreePaymentPendingError,
  verifyCashfreePaymentWithRetry,
} from '../src/lib/cashfreePaymentStatus';

describe('Cashfree bounded payment verification polling', () => {
  it('retries transient unavailable responses and returns when the server confirms payment', async () => {
    const wait = vi.fn(async () => undefined);
    const verify = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Still pending'), { code: 'functions/unavailable' }))
      .mockRejectedValueOnce(Object.assign(new Error('Provider not ready'), { code: 'unavailable' }))
      .mockResolvedValueOnce({ verified: true, orderId: 'cf_retry_01' });

    await expect(verifyCashfreePaymentWithRetry(verify, { maxAttempts: 5, delayMs: 10, wait }))
      .resolves.toEqual({ verified: true, orderId: 'cf_retry_01' });
    expect(verify).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it('returns a clear pending error after the bounded retry limit', async () => {
    const wait = vi.fn(async () => undefined);
    const verify = vi.fn().mockRejectedValue(
      Object.assign(new Error('Cashfree has not confirmed payment yet'), { code: 'functions/unavailable' })
    );

    await expect(verifyCashfreePaymentWithRetry(verify, { maxAttempts: 4, delayMs: 10, wait }))
      .rejects.toBeInstanceOf(CashfreePaymentPendingError);
    expect(verify).toHaveBeenCalledTimes(4);
    expect(wait).toHaveBeenCalledTimes(3);
  });

  it('does not retry permanent payment mismatches', async () => {
    const wait = vi.fn(async () => undefined);
    const error = Object.assign(new Error('Payment amount mismatch'), { code: 'functions/permission-denied' });
    const verify = vi.fn().mockRejectedValue(error);

    await expect(verifyCashfreePaymentWithRetry(verify, { maxAttempts: 5, wait })).rejects.toBe(error);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });


});
