import { httpsCallable } from 'firebase/functions';
import { auth, functions } from './firebase';

import type {
  OrderStatus,
  PaymentStatus,
  QrCodeRecord,
  ShippingAddress,
} from '../types';

export interface CreatePaymentOrderResponse {
  gatewayOrderId: string;
  amountPaise: number;
  currency: 'INR';
  keyId: string;
  subtotal: number;
  tax: number;
  shipping: number;
  total: number;
  reused: boolean;
}

export interface VerifyPaymentRequest {
  orderId: string;
  gatewayOrderId: string;
  gatewayPaymentId: string;
  signature: string;
}

export interface VerifyPaymentResponse {
  verified: boolean;
  alreadyVerified: boolean;
  orderId: string;
  gatewayOrderId: string;
  gatewayPaymentId: string;
  amountPaise: number;
}
export interface CreateCashfreePaymentOrderResponse {
  gatewayOrderId: string;
  paymentSessionId: string;
  amountPaise: number;
  currency: 'INR';
  mode: 'sandbox' | 'live';
  subtotal: number;
  tax: number;
  shipping: number;
  total: number;
  reused: boolean;
}

export interface GeneratePurchasedQrResponse {
  qrCodeId: string;
  targetUrl: string;
  alreadyExists?: boolean;
}

export interface AdminReconcileOrderPaymentRequest {
  orderId: string;
  paymentStatus: PaymentStatus;
  orderStatus?: OrderStatus;
  reason: string;
  gatewayReference?: string;
}

export interface AdminReconcileOrderPaymentResponse {
  orderId: string;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
}

export interface AdminReconcileProfilePaymentRequest {
  profileId: string;
  completed: boolean;
  reference?: string;
  reason?: string;
}

export interface AdminReconcileProfilePaymentResponse {
  profileId: string;
  slug: string;
  paymentConfirmed: boolean;
  paymentCompletedAt: string;
  paymentReference: string;
  isPublic: boolean;
}

export interface AdminSendDesignToPrintRequest {
  designId: string;
  orderId?: string;
  printerId: string;
  initialOrderStatus: OrderStatus;
  cardType?: string;
  quantity: number;
  complimentary?: boolean;
  complimentaryReason?: string;
  shippingAddress: ShippingAddress;
  notes?: string;
}

export interface AdminSendDesignToPrintResponse {
  orderId: string;
  orderNumber: string;
  complimentary?: boolean;
  paymentStatus?: PaymentStatus;
  qrRecord: QrCodeRecord;
}

export interface GenerateAdminQrRequest {
  targetUrl: string;
  customerName?: string;
  orderId?: string;
  description?: string;
}

async function requireAuthenticatedSession(): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in again to continue.');
  }
  await user.getIdToken();
}

export class GatewayFunctionUnavailableError extends Error {
  readonly functionName: string;
  constructor(functionName: string, message?: string) {
    super(
      message ||
        `Cloud Function "${functionName}" is not deployed yet on Firebase project "gen-lang-client-0847571180". Run "firebase deploy --only functions" (after enabling Blaze plan and installing functions dependencies) to enable portal credential saving and live connection tests.`
    );
    this.name = 'GatewayFunctionUnavailableError';
    this.functionName = functionName;
  }
}

export function isGatewayFunctionUnavailableError(err: unknown): boolean {
  if (err instanceof GatewayFunctionUnavailableError) return true;
  if (!err || typeof err !== 'object') return false;
  const maybe = err as { code?: unknown; message?: unknown; details?: unknown };
  const code = typeof maybe.code === 'string' ? maybe.code.toLowerCase() : '';
  const msg = typeof maybe.message === 'string' ? maybe.message.trim() : '';
  if (code === 'functions/not-found' || code === 'functions/unimplemented') {
    return true;
  }
  if (code === 'functions/internal' && (/^internal(\s*\[0\])?$/i.test(msg) || msg === '')) {
    return true;
  }
  if (/^internal\s*\[0\]$/i.test(msg) || /not deployed yet on firebase/i.test(msg)) {
    return true;
  }
  return false;
}

function wrapGatewayManagementError(
  err: unknown,
  functionName: string,
  fallback: string
): Error {
  if (isGatewayFunctionUnavailableError(err)) {
    return new GatewayFunctionUnavailableError(functionName);
  }
  return new Error(extractCallableErrorMessage(err, fallback));
}

function extractCallableErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const maybeErr = err as { message?: unknown; details?: unknown };
    if (typeof maybeErr.details === 'string' && maybeErr.details.trim()) {
      return maybeErr.details.trim();
    }
    if (typeof maybeErr.message === 'string' && maybeErr.message.trim()) {
      const cleaned = maybeErr.message.replace(/^FirebaseError:\s*/i, '').trim();
      if (!/^internal\s*\[0\]$/i.test(cleaned) && !/^internal$/i.test(cleaned)) {
        return cleaned;
      }
    }
  }
  return fallback;
}

export async function createPaymentOrder(orderId: string): Promise<CreatePaymentOrderResponse> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<{ orderId: string }, CreatePaymentOrderResponse>(
    functions,
    'createPaymentOrder'
  );
  try {
    const res = await callable({ orderId });
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to initialize Razorpay payment order.'));
  }
}

export async function verifyPayment(
  payload: VerifyPaymentRequest
): Promise<VerifyPaymentResponse> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<VerifyPaymentRequest, VerifyPaymentResponse>(
    functions,
    'verifyPayment'
  );
  try {
    const res = await callable({
      orderId: payload.orderId,
      gatewayOrderId: payload.gatewayOrderId,
      gatewayPaymentId: payload.gatewayPaymentId,
      signature: payload.signature,
    });
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Server payment verification failed.'));
  }
}

export async function createCashfreePaymentOrder(
  orderId: string
): Promise<CreateCashfreePaymentOrderResponse> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<{ orderId: string }, CreateCashfreePaymentOrderResponse>(
    functions,
    'createCashfreePaymentOrder'
  );
  try {
    const res = await callable({ orderId });
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to initialize Cashfree checkout.'));
  }
}

export async function verifyCashfreePayment(
  orderId: string
): Promise<VerifyPaymentResponse> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<{ orderId: string }, VerifyPaymentResponse>(
    functions,
    'verifyCashfreePayment'
  );
  try {
    const res = await callable({ orderId });
    return res.data;
  } catch (err) {
    const wrapped = new Error(extractCallableErrorMessage(err, 'Cashfree payment is not yet verified by the server.')) as Error & { code?: string };
    const code = err && typeof err === 'object' && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined;
    if (typeof code === 'string') wrapped.code = code;
    throw wrapped;
  }
}
export async function generatePurchasedQr(
  orderId: string
): Promise<GeneratePurchasedQrResponse> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<{ orderId: string }, GeneratePurchasedQrResponse>(
    functions,
    'generatePurchasedQr'
  );
  try {
    const res = await callable({ orderId });
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to generate order QR artwork.'));
  }
}

export async function adminReconcileOrderPayment(
  payload: AdminReconcileOrderPaymentRequest
): Promise<AdminReconcileOrderPaymentResponse> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<AdminReconcileOrderPaymentRequest, AdminReconcileOrderPaymentResponse>(
    functions,
    'adminReconcileOrderPayment'
  );
  try {
    const res = await callable(payload);
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to reconcile order payment status.'));
  }
}

export async function adminReconcileProfilePayment(
  payload: AdminReconcileProfilePaymentRequest
): Promise<AdminReconcileProfilePaymentResponse> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<AdminReconcileProfilePaymentRequest, AdminReconcileProfilePaymentResponse>(
    functions,
    'adminReconcileProfilePayment'
  );
  try {
    const res = await callable(payload);
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to reconcile profile payment status.'));
  }
}

export async function adminEnsureOrderQr(orderId: string): Promise<QrCodeRecord> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<{ orderId: string }, QrCodeRecord>(
    functions,
    'adminEnsureOrderQr'
  );
  try {
    const res = await callable({ orderId });
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to prepare verified order QR artwork.'));
  }
}

export async function adminSendDesignToPrint(
  payload: AdminSendDesignToPrintRequest
): Promise<AdminSendDesignToPrintResponse> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<AdminSendDesignToPrintRequest, AdminSendDesignToPrintResponse>(
    functions,
    'adminSendDesignToPrint'
  );
  try {
    const res = await callable(payload);
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to route approved design to print.'));
  }
}

export async function generateAdminQr(payload: GenerateAdminQrRequest): Promise<QrCodeRecord> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<GenerateAdminQrRequest, QrCodeRecord>(
    functions,
    'generateAdminQr'
  );
  try {
    const res = await callable(payload);
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to generate Admin QR artwork.'));
  }
}

export async function assignOrderPrinter(
  orderId: string,
  printerId: string
): Promise<{ orderId: string; printerId: string; orderStatus: OrderStatus }> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<
    { orderId: string; printerId: string },
    { orderId: string; printerId: string; orderStatus: OrderStatus }
  >(functions, 'assignPrinter');
  try {
    const res = await callable({ orderId, printerId });
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to assign printer.'));
  }
}

export async function updateServerOrderStatus(
  orderId: string,
  orderStatus: OrderStatus
): Promise<{ orderId: string; orderStatus: OrderStatus }> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<
    { orderId: string; orderStatus: OrderStatus },
    { orderId: string; orderStatus: OrderStatus }
  >(functions, 'updateOrderStatus');
  try {
    const res = await callable({ orderId, orderStatus });
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to update order status.'));
  }
}

export async function createServerShippingRecord(params: {
  orderId: string;
  courierName: string;
  trackingNumber: string;
  trackingUrl?: string;
  dispatchDate: string;
}): Promise<{ shippingId: string }> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<
    {
      orderId: string;
      courierName: string;
      trackingNumber: string;
      trackingUrl?: string;
      dispatchDate: string;
    },
    { shippingId: string }
  >(functions, 'createShippingRecord');
  try {
    const res = await callable(params);
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to dispatch order.'));
  }
}

export async function linkPrinterAccount(
  printerId: string,
  printerUid: string
): Promise<{ printerId: string; printerUid: string; linked: true }> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<
    { printerId: string; printerUid: string },
    { printerId: string; printerUid: string; linked: true }
  >(functions, 'linkPrinterAccount');
  try {
    const res = await callable({ printerId, printerUid });
    return res.data;
  } catch (err) {
    throw new Error(extractCallableErrorMessage(err, 'Unable to link the printer login account.'));
  }
}

export type GatewayCredSlotKey = 'razorpay' | 'cashfree_sandbox' | 'cashfree_live';

export interface GatewayCredentialSlotStatus {
  slotKey: GatewayCredSlotKey;
  configured: boolean;
  source: 'portal' | 'secret_manager' | 'none';
  appIdMasked: string;
  secretMasked: string;
  modeLabel?: string;
  lastTestOk?: boolean;
  lastTestMessage?: string;
  lastTestedAt?: string;
  updatedAt?: string;
  updatedByEmail?: string;
}

export interface GatewayCredentialsStatusMap {
  razorpay: GatewayCredentialSlotStatus;
  cashfree_sandbox: GatewayCredentialSlotStatus;
  cashfree_live: GatewayCredentialSlotStatus;
}

export interface GatewayConnectionTestResult {
  ok: boolean;
  gateway: 'razorpay' | 'cashfree';
  mode: 'sandbox' | 'live';
  slotKey: GatewayCredSlotKey;
  statusCode?: number;
  message: string;
  testedAt: string;
}

export async function getPaymentGatewayCredentialsStatus(): Promise<GatewayCredentialsStatusMap> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<Record<string, never>, GatewayCredentialsStatusMap>(
    functions,
    'getPaymentGatewayCredentialsStatus'
  );
  try {
    const res = await callable({});
    return res.data;
  } catch (err) {
    throw wrapGatewayManagementError(
      err,
      'getPaymentGatewayCredentialsStatus',
      'Unable to load payment gateway credential status.'
    );
  }
}

export async function savePaymentGatewayCredentials(params: {
  gateway: 'razorpay' | 'cashfree';
  mode?: 'sandbox' | 'live';
  clientId: string;
  clientSecret?: string;
}): Promise<GatewayCredentialSlotStatus> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<typeof params, GatewayCredentialSlotStatus>(
    functions,
    'savePaymentGatewayCredentials'
  );
  try {
    const res = await callable(params);
    return res.data;
  } catch (err) {
    throw wrapGatewayManagementError(
      err,
      'savePaymentGatewayCredentials',
      'Unable to save payment gateway credentials.'
    );
  }
}

export async function testPaymentGatewayConnection(params: {
  gateway: 'razorpay' | 'cashfree';
  mode?: 'sandbox' | 'live';
  clientId?: string;
  clientSecret?: string;
}): Promise<GatewayConnectionTestResult> {
  await requireAuthenticatedSession();
  const callable = httpsCallable<typeof params, GatewayConnectionTestResult>(
    functions,
    'testPaymentGatewayConnection'
  );
  try {
    const res = await callable(params);
    return res.data;
  } catch (err) {
    throw wrapGatewayManagementError(
      err,
      'testPaymentGatewayConnection',
      'Gateway connection test failed.'
    );
  }
}
