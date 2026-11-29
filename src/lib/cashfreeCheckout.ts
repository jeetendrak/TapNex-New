export type CashfreeCheckoutMode = 'sandbox' | 'live';

interface CashfreeCheckoutResult {
  error?: { message?: string; code?: string };
  redirect?: boolean;
  paymentDetails?: unknown;
}

interface CashfreeSdkInstance {
  checkout(options: {
    paymentSessionId: string;
    redirectTarget: '_modal';
  }): Promise<CashfreeCheckoutResult | undefined>;
}

declare global {
  interface Window {
    Cashfree?: (options: { mode: 'sandbox' | 'production' }) => CashfreeSdkInstance;
  }
}

let cashfreeSdkPromise: Promise<void> | null = null;

function loadCashfreeSdk(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Cashfree Checkout requires a browser environment.'));
  }
  if (window.Cashfree) return Promise.resolve();
  if (cashfreeSdkPromise) return cashfreeSdkPromise;

  cashfreeSdkPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://sdk.cashfree.com/js/v3/cashfree.js"]'
    );
    const script = existing || document.createElement('script');
    let timeoutId: number | undefined;
    const cleanup = () => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
    };
    const fail = (message: string) => {
      cleanup();
      script.remove();
      reject(new Error(message));
    };
    const onLoad = () => {
      if (window.Cashfree) {
        cleanup();
        resolve();
      } else {
        fail('Cashfree Checkout SDK loaded but did not initialize.');
      }
    };
    const onError = () => fail('Unable to load Cashfree Checkout SDK.');

    if (existing && window.Cashfree) {
      resolve();
      return;
    }

    timeoutId = window.setTimeout(
      () => fail('Cashfree Checkout SDK loading timed out. Please check your connection and try again.'),
      15_000
    );
    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });

    if (!existing) {
      script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
      script.async = true;
      document.head.appendChild(script);
    }
  }).catch((error) => {
    cashfreeSdkPromise = null;
    throw error;
  });

  return cashfreeSdkPromise;
}

/** Opens Cashfree hosted checkout. Its browser result is never treated as payment proof. */
export async function openCashfreeCheckout(
  paymentSessionId: string,
  mode: CashfreeCheckoutMode
): Promise<void> {
  const sessionId = paymentSessionId.trim();
  if (!sessionId) throw new Error('Cashfree payment session ID is missing.');

  await loadCashfreeSdk();
  const cashfree = window.Cashfree?.({ mode: mode === 'live' ? 'production' : 'sandbox' });
  if (!cashfree) throw new Error('Cashfree Checkout SDK failed to initialize.');

  const result = await cashfree.checkout({
    paymentSessionId: sessionId,
    redirectTarget: '_modal',
  });
  if (result?.error) {
    throw new Error(result.error.message || 'Cashfree checkout could not be completed.');
  }
}