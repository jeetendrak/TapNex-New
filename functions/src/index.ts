import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type UserRecord as AuthUserRecord } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import { Firestore, FieldValue, type DocumentReference, type Transaction } from '@google-cloud/firestore';
import { onCall, HttpsError, onRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import * as crypto from 'crypto';
import * as QRCode from 'qrcode';
import { jsPDF } from 'jspdf';

const EXPECTED_FIREBASE_PROJECT_ID = 'gen-lang-client-0847571180';
const EXPECTED_FIRESTORE_DATABASE_ID = 'ai-studio-fd49cfa5-0ced-4799-9f48-6494d06b1b0d';
const EXPECTED_STORAGE_BUCKET = 'gen-lang-client-0847571180.firebasestorage.app';

const projectEnvEntries: Array<[string, string | undefined]> = [
  ['FIREBASE_PROJECT_ID', process.env.FIREBASE_PROJECT_ID],
  ['GOOGLE_CLOUD_PROJECT', process.env.GOOGLE_CLOUD_PROJECT],
  ['GCLOUD_PROJECT', process.env.GCLOUD_PROJECT],
];

for (const [envName, rawValue] of projectEnvEntries) {
  const trimmed = rawValue?.trim();
  if (trimmed && trimmed !== EXPECTED_FIREBASE_PROJECT_ID) {
    throw new Error(
      `Firebase project ID mismatch in ${envName}: received "${trimmed}", expected "${EXPECTED_FIREBASE_PROJECT_ID}".`
    );
  }
}

const firebaseProjectId = (
  process.env.FIREBASE_PROJECT_ID ||
  process.env.GOOGLE_CLOUD_PROJECT ||
  process.env.GCLOUD_PROJECT ||
  EXPECTED_FIREBASE_PROJECT_ID
).trim();

if (firebaseProjectId !== EXPECTED_FIREBASE_PROJECT_ID) {
  throw new Error(
    `Effective Firebase project ID mismatch: resolved "${firebaseProjectId || '(unset)'}", expected "${EXPECTED_FIREBASE_PROJECT_ID}".`
  );
}

const configuredDatabaseId = (
  process.env.FIRESTORE_DATABASE_ID || EXPECTED_FIRESTORE_DATABASE_ID
).trim();

if (!configuredDatabaseId || configuredDatabaseId === '(default)') {
  throw new Error(
    `Invalid FIRESTORE_DATABASE_ID "${configuredDatabaseId}". Refusing to initialize against the (default) Firestore database; expected "${EXPECTED_FIRESTORE_DATABASE_ID}".`
  );
}

if (configuredDatabaseId !== EXPECTED_FIRESTORE_DATABASE_ID) {
  throw new Error(
    `FIRESTORE_DATABASE_ID mismatch: received "${configuredDatabaseId}", expected "${EXPECTED_FIRESTORE_DATABASE_ID}".`
  );
}

const app = getApps().some((existing) => existing.name === '[DEFAULT]')
  ? getApp()
  : initializeApp({
      projectId: firebaseProjectId,
      storageBucket: (process.env.FIREBASE_STORAGE_BUCKET || EXPECTED_STORAGE_BUCKET).trim(),
    });

const appProjectId = app.options.projectId?.trim();
if (appProjectId !== EXPECTED_FIREBASE_PROJECT_ID) {
  throw new Error(
    `Firebase Admin app projectId mismatch: resolved "${appProjectId || '(unset)'}", expected "${EXPECTED_FIREBASE_PROJECT_ID}".`
  );
}

const auth = getAuth(app);
const storage = getStorage(app);

// Use production @google-cloud/firestore client with explicit named databaseId via ADC
const db = new Firestore({
  projectId: firebaseProjectId,
  databaseId: configuredDatabaseId,
});

if (db.databaseId !== EXPECTED_FIRESTORE_DATABASE_ID) {
  throw new Error(
    `Firestore client databaseId assertion failed: resolved "${db.databaseId}", expected "${EXPECTED_FIRESTORE_DATABASE_ID}".`
  );
}

type Role = 'USER' | 'PRINTER' | 'ADMIN' | 'SUPERADMIN';

interface CallableAuthContext {
  uid: string;
  token?: Record<string, unknown>;
}

async function assertRole(authInfo: CallableAuthContext, allowed: Role[]): Promise<Role> {
  const uid = authInfo.uid;
  const userSnap = await db.collection('users').doc(uid).get();
  const userData = userSnap.data();
  const userStatus = typeof userData?.status === 'string' ? userData.status : '';
  if (userStatus === 'Blocked' || userStatus === 'Disabled') {
    throw new HttpsError('permission-denied', 'Account is blocked or disabled.');
  }

  const requiresPrivilegedAccount = !allowed.includes('USER');
  if (requiresPrivilegedAccount && userStatus === 'Pending Verification') {
    throw new HttpsError('permission-denied', 'Account verification is pending.');
  }

  const adminSnap = await db.collection('admins').doc(uid).get();
  let resolvedRole: Role;
  if (adminSnap.exists) {
    const adminData = adminSnap.data() || {};
    if (adminData.active !== true) {
      throw new HttpsError('permission-denied', 'Admin account is inactive.');
    }
    const adminRole = adminData.role as Role;
    if (adminRole !== 'ADMIN' && adminRole !== 'SUPERADMIN') {
      throw new HttpsError('permission-denied', 'Admin record has an invalid role.');
    }
    if (!allowed.includes(adminRole)) {
      throw new HttpsError('permission-denied', `Requires one of roles: ${allowed.join(', ')}`);
    }
    resolvedRole = adminRole;
  } else {
    // ADMIN and SUPERADMIN privileges must come from an active admins/{uid} record.
    // Never grant administrator access from the legacy users/{uid}.role field.
    const userRole = (userData?.role || 'USER') as Role;
    if (userRole === 'ADMIN' || userRole === 'SUPERADMIN') {
      throw new HttpsError(
        'permission-denied',
        'Administrator access requires an active admins account record.'
      );
    }
    if (userRole !== 'USER' && userRole !== 'PRINTER') {
      throw new HttpsError('permission-denied', 'User account has an invalid role.');
    }
    if (!allowed.includes(userRole)) {
      throw new HttpsError('permission-denied', `Requires one of roles: ${allowed.join(', ')}`);
    }
    resolvedRole = userRole;
  }

  if (resolvedRole === 'ADMIN' || resolvedRole === 'SUPERADMIN') {
    if (authInfo.token?.email_verified !== true) {
      throw new HttpsError(
        'permission-denied',
        'Verified email session is required for administrator operations.'
      );
    }
  }

  if (resolvedRole === 'PRINTER') {
    const printerSnap = await db.collection('printers').doc(uid).get();
    const printerStatus = typeof printerSnap.data()?.status === 'string' ? printerSnap.data()?.status : '';
    if (
      printerSnap.exists &&
      (printerStatus === 'Blocked' ||
        printerStatus === 'Disabled' ||
        (requiresPrivilegedAccount && printerStatus === 'Pending Verification'))
    ) {
      throw new HttpsError('permission-denied', 'Printer account is blocked, disabled, or pending verification.');
    }
    if (requiresPrivilegedAccount && (!printerSnap.exists || printerStatus !== 'Active')) {
      throw new HttpsError('permission-denied', 'Active printer account is required.');
    }
  }

  return resolvedRole;
}

function assertValidDocId(raw: unknown, label: string): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean || clean.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(clean)) {
    throw new HttpsError('invalid-argument', `Valid ${label} is required.`);
  }
  return clean;
}

async function getActiveLinkedPrinterId(printerUid: string): Promise<string> {
  const printerSnap = await db.collection('printers').doc(printerUid).get();
  const printer = printerSnap.data() || {};
  const linkedPrinterId =
    typeof printer.printerId === 'string' ? printer.printerId.trim() : '';

  // A legacy printer may use its Firebase UID as its own Print Auth ID.
  // That exact-identity case is valid; it still cannot access orders assigned
  // to a different facility ID unless an Admin explicitly links the account.
  if (
    !printerSnap.exists ||
    printer.uid !== printerUid ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(linkedPrinterId) ||
    printer.status !== 'Active'
  ) {
    throw new HttpsError('permission-denied', 'An active linked printer facility is required.');
  }
  return linkedPrinterId;
}

function normalizePublicHttpUrl(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || trimmed.length > 2048) {
    throw new HttpsError('invalid-argument', 'Valid public http/https targetUrl is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpsError('invalid-argument', 'Invalid targetUrl format.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpsError('invalid-argument', 'targetUrl must use http:// or https:// protocol.');
  }
  if (!parsed.hostname) {
    throw new HttpsError('invalid-argument', 'targetUrl must include a valid hostname.');
  }
  return parsed.toString();
}

async function generateServerQrArtwork(params: {
  targetUrl: string;
  storagePath?: string;
}): Promise<{ svgContent: string; pngDataUrl: string }> {
  const svgContent = await QRCode.toString(params.targetUrl, {
    type: 'svg',
    errorCorrectionLevel: 'H',
    margin: 4,
  });
  const pngBuffer = await QRCode.toBuffer(params.targetUrl, {
    errorCorrectionLevel: 'H',
    margin: 4,
    width: 1024,
  });
  const pngDataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;
  if (params.storagePath) {
    await storage.bucket().file(params.storagePath).save(pngBuffer, { contentType: 'image/png' });
  }
  return { svgContent, pngDataUrl };
}

async function writeAuditLog(params: {
  actorUid: string;
  actorEmail?: string;
  actorRole: Role | 'SYSTEM';
  action: string;
  targetCollection: string;
  targetId: string;
  details: string;
}) {
  const logRef = db.collection('auditLogs').doc();
  await logRef.set({
    logId: logRef.id,
    ...params,
    createdAt: FieldValue.serverTimestamp(),
  });
}

// 1. createUserProfile
export const createUserProfile = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  const uid = req.auth.uid;
  const email = req.auth.token.email || '';
  const emailVerified = Boolean(req.auth.token.email_verified);
  const now = FieldValue.serverTimestamp();
  const userRef = db.collection('users').doc(uid);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) {
      tx.set(userRef, {
        uid,
        username: email.split('@')[0] || uid.slice(0, 8),
        email,
        displayName: req.data?.displayName || email.split('@')[0] || 'Customer',
        role: 'USER',
        status: emailVerified ? 'Active' : 'Pending Verification',
        emailVerified,
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
      });
    }
  });
  return { uid, role: 'USER' };
});

// 2. bootstrapSuperAdmin (One-time env-driven setup)
export const bootstrapSuperAdmin = onCall(async (req) => {
  if (process.env.SUPERADMIN_BOOTSTRAP_ENABLED !== 'true') {
    throw new HttpsError('failed-precondition', 'SuperAdmin bootstrap is disabled.');
  }
  const { username, password } = req.data as { username: string; password: string };
  if (
    username !== process.env.SUPERADMIN_INITIAL_USERNAME ||
    password !== process.env.SUPERADMIN_INITIAL_PASSWORD
  ) {
    throw new HttpsError('permission-denied', 'Invalid bootstrap credentials.');
  }
  const email = process.env.SUPERADMIN_INITIAL_EMAIL || 'superadmin@tapnex.in';
  let userRecord: AuthUserRecord;
  try {
    userRecord = await auth.getUserByEmail(email);
  } catch {
    userRecord = await auth.createUser({ email, password, emailVerified: true, displayName: 'SuperAdmin' });
  }
  await auth.setCustomUserClaims(userRecord.uid, { role: 'SUPERADMIN' });
  const now = FieldValue.serverTimestamp();
  await db.collection('users').doc(userRecord.uid).set(
    {
      uid: userRecord.uid,
      username: 'superadmin',
      email,
      displayName: 'Platform SuperAdmin',
      role: 'SUPERADMIN',
      status: 'Active',
      emailVerified: true,
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
    },
    { merge: true }
  );
  await db.collection('admins').doc(userRecord.uid).set({
    uid: userRecord.uid,
    email,
    role: 'SUPERADMIN',
    active: true,
    permissions: ['ALL'],
    updatedAt: now,
  });
  await writeAuditLog({
    actorUid: userRecord.uid,
    actorEmail: email,
    actorRole: 'SYSTEM',
    action: 'BOOTSTRAP_SUPERADMIN',
    targetCollection: 'users',
    targetId: userRecord.uid,
    details: 'One-time SuperAdmin provisioned with mandatory password rotation flag.',
  });
  return { uid: userRecord.uid, mustChangePassword: true };
});

// 3. assignUserRole
export const assignUserRole = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const { targetUid, newRole } = req.data as { targetUid: string; newRole: Role };
  if (!['USER', 'PRINTER', 'ADMIN', 'SUPERADMIN'].includes(newRole)) {
    throw new HttpsError('invalid-argument', 'Invalid role.');
  }
  if ((newRole === 'SUPERADMIN' || targetUid === req.auth.uid) && actorRole !== 'SUPERADMIN') {
    throw new HttpsError('permission-denied', 'Only SuperAdmin can assign SuperAdmin role.');
  }
  const superAdminsSnap = await db.collection('admins').where('role', '==', 'SUPERADMIN').where('active', '==', true).get();
  if (superAdminsSnap.size <= 1 && superAdminsSnap.docs[0]?.id === targetUid && newRole !== 'SUPERADMIN') {
    throw new HttpsError('failed-precondition', 'Cannot demote the last active SuperAdmin.');
  }

  await auth.setCustomUserClaims(targetUid, { role: newRole });
  await db.collection('users').doc(targetUid).update({ role: newRole, updatedAt: FieldValue.serverTimestamp() });
  if (newRole === 'ADMIN' || newRole === 'SUPERADMIN') {
    const u = await db.collection('users').doc(targetUid).get();
    await db.collection('admins').doc(targetUid).set({
      uid: targetUid,
      email: u.data()?.email || '',
      role: newRole,
      active: true,
      updatedAt: FieldValue.serverTimestamp(),
    });
  } else {
    await db.collection('admins').doc(targetUid).delete();
  }
  await writeAuditLog({
    actorUid: req.auth.uid,
    actorRole,
    action: 'ASSIGN_ROLE',
    targetCollection: 'users',
    targetId: targetUid,
    details: `Role changed to ${newRole}`,
  });
  return { targetUid, newRole };
});

// 3A. linkPrinterAccount
// Links a verified PRINTER login to an existing print facility without changing
// the stable Print Auth ID already stored on assigned orders.
export const linkPrinterAccount = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const printerId = assertValidDocId(req.data?.printerId, 'Print Auth ID');
  const printerUid = assertValidDocId(req.data?.printerUid, 'printer account UID');

  if (printerId === printerUid) {
    throw new HttpsError('invalid-argument', 'The Print Auth ID and Firebase UID must be different.');
  }

  let authAccount: AuthUserRecord;
  try {
    authAccount = await auth.getUser(printerUid);
  } catch {
    throw new HttpsError('not-found', 'The selected Firebase Authentication account was not found.');
  }

  if (authAccount.disabled || authAccount.emailVerified !== true || !authAccount.email) {
    throw new HttpsError('failed-precondition', 'The printer login must be enabled and have a verified email address.');
  }

  const facilityRef = db.collection('printers').doc(printerId);
  const mappingRef = db.collection('printers').doc(printerUid);
  const userRef = db.collection('users').doc(printerUid);
  const mappingsForFacility = db.collection('printers').where('printerId', '==', printerId);

  await db.runTransaction(async (tx) => {
    const facilitySnap = await tx.get(facilityRef);
    const userSnap = await tx.get(userRef);
    const mappingSnap = await tx.get(mappingRef);
    const existingFacilityMappings = await tx.get(mappingsForFacility);

    if (!facilitySnap.exists) {
      throw new HttpsError('not-found', 'The Print Auth ID does not match an existing printer facility.');
    }
    if (!userSnap.exists) {
      throw new HttpsError('not-found', 'The printer user profile was not found.');
    }

    const facility = facilitySnap.data() || {};
    const user = userSnap.data() || {};
    const authEmail = authAccount.email!.trim().toLowerCase();
    const userEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    const facilityEmail = typeof facility.email === 'string' ? facility.email.trim().toLowerCase() : '';

    if (user.role !== 'PRINTER' || user.status !== 'Active') {
      throw new HttpsError('failed-precondition', 'Select an active user whose role is PRINTER; the Firebase Auth email must also be verified.');
    }
    if (userEmail !== authEmail) {
      throw new HttpsError('failed-precondition', 'The Firebase Auth email and user profile email do not match.');
    }
    if (!facilityEmail || facilityEmail !== authEmail) {
      throw new HttpsError('failed-precondition', 'The printer account email must match the print facility email.');
    }
    if (facility.printerId !== printerId || facility.uid !== printerId) {
      throw new HttpsError('failed-precondition', 'The selected record is not an unlinked Print Auth facility record.');
    }
    if (facility.status !== 'Active') {
      throw new HttpsError('failed-precondition', 'Activate the print facility before linking a login.');
    }
    if (
      typeof facility.businessName !== 'string' || facility.businessName.trim().length < 2 ||
      typeof facility.contactPerson !== 'string' || facility.contactPerson.trim().length < 2
    ) {
      throw new HttpsError('failed-precondition', 'The print facility is missing its business or contact details.');
    }

    if (mappingSnap.exists) {
      const currentMapping = mappingSnap.data() || {};
      const isUnlinkedPlaceholder =
        currentMapping.uid === printerUid && currentMapping.printerId === printerUid;
      const isAlreadyLinkedToThisFacility =
        currentMapping.uid === printerUid && currentMapping.printerId === printerId;
      if (!isUnlinkedPlaceholder && !isAlreadyLinkedToThisFacility) {
        throw new HttpsError('already-exists', 'This login is already linked to a different print facility.');
      }
    }

    for (const mappedDoc of existingFacilityMappings.docs) {
      if (mappedDoc.id !== printerId && mappedDoc.id !== printerUid) {
        throw new HttpsError('already-exists', 'This print facility is already linked to another login.');
      }
      if (mappedDoc.id === printerUid && mappedDoc.data().uid !== printerUid) {
        throw new HttpsError('already-exists', 'This printer login mapping is already in use.');
      }
    }

    const linkedPrinter: Record<string, unknown> = {
      printerId,
      uid: printerUid,
      businessName: facility.businessName,
      contactPerson: facility.contactPerson,
      email: authAccount.email,
      phone: typeof facility.phone === 'string' ? facility.phone : '',
      status: facility.status,
      serviceAreas: Array.isArray(facility.serviceAreas) ? facility.serviceAreas : ['All India'],
      createdAt:
        (mappingSnap.exists ? mappingSnap.data()?.createdAt : undefined) ||
        facility.createdAt ||
        FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (typeof facility.address === 'string' && facility.address) {
      linkedPrinter.address = facility.address;
    }

    // Admin SDK writes the UID-keyed mapping. The original printers/{printerId}
    // facility document is intentionally retained for stable order references.
    tx.set(mappingRef, linkedPrinter);
  });

  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail: typeof req.auth.token.email === 'string' ? req.auth.token.email : undefined,
    actorRole,
    action: 'LINK_PRINTER_ACCOUNT',
    targetCollection: 'printers',
    targetId: printerId,
    details: `Linked Print Auth ID ${printerId} to printer UID ${printerUid} (${authAccount.email})`,
  });

  return { printerId, printerUid, linked: true as const };
});

// 4. updateUserStatus
export const updateUserStatus = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const { targetUid, status } = req.data as { targetUid: string; status: string };
  await auth.updateUser(targetUid, { disabled: status === 'Blocked' || status === 'Disabled' });
  await db.collection('users').doc(targetUid).update({ status, updatedAt: FieldValue.serverTimestamp() });
  await writeAuditLog({
    actorUid: req.auth.uid,
    actorRole,
    action: 'UPDATE_USER_STATUS',
    targetCollection: 'users',
    targetId: targetUid,
    details: `Status set to ${status}`,
  });
  return { targetUid, status };
});

// 5. generatePublicProfileSlug
export const generatePublicProfileSlug = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const base = String(req.data?.desiredSlug || 'profile')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  let candidate = base.length >= 3 ? base : `card-${req.auth.uid.slice(0, 6).toLowerCase()}`;
  const existing = await db.collection('publicProfiles').doc(candidate).get();
  if (existing.exists && existing.data()?.uid !== req.auth.uid) {
    candidate = `${candidate}-${Math.floor(100 + Math.random() * 900)}`;
  }
  return { slug: candidate, available: true };
});

const razorpayKeyId = defineSecret('RAZORPAY_KEY_ID');
const razorpayKeySecret = defineSecret('RAZORPAY_KEY_SECRET');
const razorpayWebhookSecret = defineSecret('RAZORPAY_WEBHOOK_SECRET');
const cashfreeSandboxClientId = defineSecret('CASHFREE_SANDBOX_CLIENT_ID');
const cashfreeSandboxClientSecret = defineSecret('CASHFREE_SANDBOX_CLIENT_SECRET');
const cashfreeLiveClientId = defineSecret('CASHFREE_LIVE_CLIENT_ID');
const cashfreeLiveClientSecret = defineSecret('CASHFREE_LIVE_CLIENT_SECRET');
const resendApiKey = defineSecret('RESEND_API_KEY');

const RAZORPAY_API_BASE_URL = 'https://api.razorpay.com/v1';
const CASHFREE_API_VERSION = '2026-01-01';
const CASHFREE_SANDBOX_API_BASE_URL = 'https://sandbox.cashfree.com/pg';
const CASHFREE_LIVE_API_BASE_URL = 'https://api.cashfree.com/pg';
const CASHFREE_CREATION_LOCK_TTL_MS = 60_000;

const CARD_TIER_PRICING: Record<'minimal' | 'designer', Record<'qr_only' | 'qr_smart', number>> = {
  minimal: { qr_only: 499, qr_smart: 999 },
  designer: { qr_only: 599, qr_smart: 1499 },
};

const MINIMAL_TEMPLATE_IDS = new Set([
  'azure-tech-waves',
  'minimal-white',
  'blue-gradient',
  'modern-business',
  'slate-wave-minimal',
  'blank-custom',
]);

const FIXED_PACK_TEMPLATE_IDS = new Set([
  'pet-dog-tag-classic',
  'belongings-helmet-sticker-round',
]);

const TERMINAL_PAYMENT_STATUSES = new Set(['Verified', 'Completed', 'Refunded']);
const ELIGIBLE_CHECKOUT_PAYMENT_STATUSES = new Set(['', 'Pending', 'Failed', 'Created']);
const ELIGIBLE_CHECKOUT_ORDER_STATUSES = new Set(['', 'Awaiting Payment', 'Design Approved', 'Design Pending']);
const PROGRESSED_ORDER_STATUSES = new Set([
  'Payment Successful',
  'Processing',
  'Assigned to Printer',
  'Printing in Progress',
  'Quality Check',
  'Ready for Dispatch',
  'Dispatched',
  'In Transit',
  'Delivered',
]);

function constantTimeHexEquals(provided: string, expectedHex: string): boolean {
  const cleanProvided = provided.trim();
  const cleanExpected = expectedHex.trim();
  if (!/^[0-9a-f]{64}$/i.test(cleanProvided) || !/^[0-9a-f]{64}$/i.test(cleanExpected)) {
    return false;
  }
  const providedBuf = Buffer.from(cleanProvided, 'hex');
  const expectedBuf = Buffer.from(cleanExpected, 'hex');
  if (providedBuf.length !== 32 || expectedBuf.length !== 32 || providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function isValidLiveRazorpayOrderId(value: string): boolean {
  return (
    /^order_[A-Za-z0-9_]{6,64}$/.test(value) &&
    !/(_sbx_|sandbox|manual|admin_direct|fake)/i.test(value)
  );
}

function isValidLiveRazorpayPaymentId(value: string): boolean {
  return (
    /^pay_[A-Za-z0-9_]{6,64}$/.test(value) &&
    !/(_sbx_|sandbox|manual|upi_|gpay_|admin_|fake)/i.test(value)
  );
}

function sanitizeSlug(raw: unknown): string {
  return String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

function requireRazorpayApiCredentials(): { keyId: string; keySecret: string } {
  const keyId = razorpayKeyId.value().trim();
  const keySecret = razorpayKeySecret.value().trim();
  if (!keyId || !keySecret) {
    throw new HttpsError(
      'failed-precondition',
      'Razorpay API credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured.'
    );
  }
  return { keyId, keySecret };
}

function maskGatewayClientId(raw: string): string {
  const val = raw.trim();
  if (!val) return '';
  if (val.length <= 4) return '••••';
  if (val.length <= 10) return `${val.slice(0, 2)}••••${val.slice(-2)}`;
  return `${val.slice(0, 6)}••••${val.slice(-4)}`;
}

function maskGatewaySecret(raw: string): string {
  const val = raw.trim();
  if (!val) return '';
  return `••••••••${val.slice(-4)}`;
}

async function resolvePortalOrSecretRazorpayCredentials(): Promise<{
  keyId: string;
  keySecret: string;
  source: 'portal' | 'secret_manager';
}> {
  const docSnap = await db.collection('privateGatewaySecrets').doc('razorpay').get();
  if (docSnap.exists) {
    const data = (docSnap.data() || {}) as Record<string, unknown>;
    const keyId = typeof data.clientId === 'string' ? data.clientId.trim() : '';
    const keySecret = typeof data.clientSecret === 'string' ? data.clientSecret.trim() : '';
    if (keyId && keySecret) {
      return { keyId, keySecret, source: 'portal' };
    }
  }
  const fallback = requireRazorpayApiCredentials();
  return { ...fallback, source: 'secret_manager' };
}

function razorpayBasicAuthHeader(keyId: string, keySecret: string): string {
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
}

interface AuthoritativeOrderPricing {
  orderSource: 'studio' | 'shop';
  quantity: number;
  subtotal: number;
  tax: number;
  shipping: number;
  total: number;
  amountPaise: number;
  currency: 'INR';
  gatewayMode?: 'sandbox' | 'live';
}

async function computeAuthoritativeOrderPricing(
  orderId: string,
  orderData: Record<string, unknown>,
  uid: string,
  provider: PaymentProviderId = 'razorpay'
): Promise<AuthoritativeOrderPricing> {
  if (orderData.currency !== 'INR') {
    throw new HttpsError(
      'failed-precondition',
      `Unsupported order currency "${String(orderData.currency || '(unset)')}". Only INR is supported.`
    );
  }

  const paymentStatus = String(orderData.paymentStatus || '').trim();
  const orderStatus = String(orderData.orderStatus || '').trim();

  if (TERMINAL_PAYMENT_STATUSES.has(paymentStatus)) {
    throw new HttpsError(
      'failed-precondition',
      `Order ${orderId} cannot create a payment order because paymentStatus is already "${paymentStatus}".`
    );
  }
  if (!ELIGIBLE_CHECKOUT_PAYMENT_STATUSES.has(paymentStatus)) {
    throw new HttpsError(
      'failed-precondition',
      `Order ${orderId} has ineligible paymentStatus "${paymentStatus}".`
    );
  }
  if (!ELIGIBLE_CHECKOUT_ORDER_STATUSES.has(orderStatus)) {
    throw new HttpsError(
      'failed-precondition',
      `Order ${orderId} has ineligible orderStatus "${orderStatus}".`
    );
  }

  const settingsSnap = await db.collection('appSettings').doc('global').get();
  if (!settingsSnap.exists) {
    throw new HttpsError(
      'failed-precondition',
      'Missing authoritative pricing configuration: appSettings/global does not exist.'
    );
  }
  const settingsData = (settingsSnap.data() || {}) as Record<string, unknown>;
  const gateways = settingsData.paymentGateways as
    | Record<string, { enabled?: unknown; mode?: unknown }>
    | undefined;
  const selectedGatewayConfig = gateways?.[provider];

  // Preserve Razorpay's historical default behaviour, but require an explicit
  // SuperAdmin enablement for backup providers.
  if (provider === 'razorpay' && selectedGatewayConfig?.enabled === false) {
    throw new HttpsError(
      'failed-precondition',
      'Razorpay payment gateway is disabled in appSettings/global.'
    );
  }
  if (provider !== 'razorpay' && selectedGatewayConfig?.enabled !== true) {
    throw new HttpsError(
      'failed-precondition',
      `${provider} payment gateway is not enabled in appSettings/global.`
    );
  }

  const taxRatePercent = settingsData.taxRatePercent;
  if (
    typeof taxRatePercent !== 'number' ||
    !Number.isFinite(taxRatePercent) ||
    taxRatePercent < 0 ||
    taxRatePercent > 100
  ) {
    throw new HttpsError(
      'failed-precondition',
      'Missing or invalid authoritative taxRatePercent in appSettings/global.'
    );
  }

  const shippingFeeInr = settingsData.shippingFeeInr;
  if (
    typeof shippingFeeInr !== 'number' ||
    !Number.isFinite(shippingFeeInr) ||
    shippingFeeInr < 0 ||
    shippingFeeInr > 100000
  ) {
    throw new HttpsError(
      'failed-precondition',
      'Missing or invalid authoritative shippingFeeInr in appSettings/global.'
    );
  }

  const isShopOrder = orderData.orderSource === 'shop' || orderData.designId === 'shop_direct';
  let subtotalInr = 0;
  let authoritativeQty = 0;

  if (isShopOrder) {
    const rawItems = orderData.shopItems;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw new HttpsError(
        'failed-precondition',
        `Shop order ${orderId} is missing shopItems required for authoritative pricing.`
      );
    }

    for (const rawItem of rawItems) {
      const item = (rawItem || {}) as Record<string, unknown>;
      const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
      const itemQty = Number(item.quantity);
      if (!productId) {
        throw new HttpsError(
          'failed-precondition',
          `Shop order ${orderId} contains a line item without a valid productId.`
        );
      }
      if (!Number.isInteger(itemQty) || itemQty < 1 || itemQty > 50) {
        throw new HttpsError(
          'invalid-argument',
          `Invalid quantity (${String(item.quantity)}) for shopProducts/${productId}.`
        );
      }

      const prodSnap = await db.collection('shopProducts').doc(productId).get();
      if (!prodSnap.exists) {
        throw new HttpsError(
          'failed-precondition',
          `Missing authoritative shop product record: shopProducts/${productId}.`
        );
      }
      const prod = (prodSnap.data() || {}) as Record<string, unknown>;
      if (prod.visibleOnShop === false) {
        throw new HttpsError(
          'failed-precondition',
          `Shop product is not available for purchase: shopProducts/${productId}.`
        );
      }
      if (prod.inStock === false) {
        throw new HttpsError(
          'failed-precondition',
          `Shop product is out of stock: shopProducts/${productId}.`
        );
      }
      const priceInr = prod.priceInr;
      if (typeof priceInr !== 'number' || !Number.isFinite(priceInr) || priceInr <= 0) {
        throw new HttpsError(
          'failed-precondition',
          `Missing or invalid authoritative priceInr on shopProducts/${productId}.`
        );
      }

      subtotalInr += priceInr * itemQty;
      authoritativeQty += itemQty;
    }

    const orderQty = Number(orderData.quantity);
    if (!Number.isInteger(orderQty) || orderQty !== authoritativeQty || authoritativeQty < 1 || authoritativeQty > 100) {
      throw new HttpsError(
        'invalid-argument',
        `Order quantity (${String(orderData.quantity)}) does not match validated shop item quantity (${authoritativeQty}).`
      );
    }
  } else {
    const quantity = Number(orderData.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new HttpsError(
        'invalid-argument',
        `Order quantity (${String(orderData.quantity)}) must be an integer between 1 and 100.`
      );
    }

    const designId = typeof orderData.designId === 'string' ? orderData.designId.trim() : '';
    if (!designId) {
      throw new HttpsError(
        'failed-precondition',
        `Studio order ${orderId} is missing designId required for authoritative pricing.`
      );
    }

    const designSnap = await db.collection('cardDesigns').doc(designId).get();
    if (!designSnap.exists) {
      throw new HttpsError(
        'failed-precondition',
        `Missing authoritative card design record: cardDesigns/${designId}.`
      );
    }
    const design = (designSnap.data() || {}) as Record<string, unknown>;
    if (design.uid !== uid) {
      throw new HttpsError(
        'permission-denied',
        `Card design cardDesigns/${designId} does not belong to the authenticated customer.`
      );
    }
    if (design.locked !== true) {
      throw new HttpsError(
        'failed-precondition',
        `Card design cardDesigns/${designId} must be locked before payment order creation.`
      );
    }
    const designOrderId = typeof design.orderId === 'string' ? design.orderId.trim() : '';
    if (!designOrderId || designOrderId !== orderId) {
      throw new HttpsError(
        'failed-precondition',
        `Card design cardDesigns/${designId} is not linked to order ${orderId}.`
      );
    }

    const templateId = typeof design.templateId === 'string' ? design.templateId.trim() : '';
    if (!templateId) {
      throw new HttpsError(
        'failed-precondition',
        `Missing templateId on cardDesigns/${designId}.`
      );
    }

    let cardTechnology: 'qr_only' | 'qr_smart' | null = null;
    if (design.cardTechnology === 'qr_only' || design.cardTechnology === 'qr_smart') {
      cardTechnology = design.cardTechnology;
    } else {
      const frontDesign = design.frontDesign as { showNfcIcon?: unknown } | undefined;
      if (typeof frontDesign?.showNfcIcon === 'boolean') {
        cardTechnology = frontDesign.showNfcIcon ? 'qr_smart' : 'qr_only';
      }
    }
    if (!cardTechnology) {
      throw new HttpsError(
        'failed-precondition',
        `Missing authoritative cardTechnology on cardDesigns/${designId}.`
      );
    }

    const tplSnap = await db.collection('cardTemplates').doc(templateId).get();
    if (!tplSnap.exists) {
      throw new HttpsError(
        'failed-precondition',
        `Missing authoritative card template record: cardTemplates/${templateId}.`
      );
    }
    const tpl = (tplSnap.data() || {}) as Record<string, unknown>;
    if (tpl.active === false) {
      throw new HttpsError(
        'failed-precondition',
        `Card template is inactive: cardTemplates/${templateId}.`
      );
    }

    const isFixedPack =
      tpl.pricingMode === 'fixed_pack' ||
      (tpl.pricingMode !== 'card_tiers' && FIXED_PACK_TEMPLATE_IDS.has(templateId));
    let unitPriceInr = 0;

    if (isFixedPack) {
      const tplPrice = tpl.priceInr;
      if (typeof tplPrice !== 'number' || !Number.isFinite(tplPrice) || tplPrice <= 0) {
        throw new HttpsError(
          'failed-precondition',
          `Missing or invalid fixed_pack priceInr on cardTemplates/${templateId}.`
        );
      }
      unitPriceInr = tplPrice;
    } else {
      const overridePrice =
        cardTechnology === 'qr_only' ? tpl.qrOnlyPriceInr : tpl.qrSmartPriceInr;
      if (typeof overridePrice === 'number' && Number.isFinite(overridePrice) && overridePrice > 0) {
        unitPriceInr = overridePrice;
      } else {
        let designTier: 'minimal' | 'designer' | null = null;
        if (tpl.designTier === 'minimal' || tpl.designTier === 'designer') {
          designTier = tpl.designTier;
        } else if (MINIMAL_TEMPLATE_IDS.has(templateId)) {
          designTier = 'minimal';
        } else if (typeof tpl.category === 'string' && tpl.category.trim().length > 0) {
          const lowerCat = tpl.category.toLowerCase();
          designTier = lowerCat.includes('minimal') || lowerCat.includes('custom upload') ? 'minimal' : 'designer';
        }

        if (!designTier) {
          throw new HttpsError(
            'failed-precondition',
            `Missing designTier or category on cardTemplates/${templateId}.`
          );
        }
        unitPriceInr = CARD_TIER_PRICING[designTier][cardTechnology];
      }
    }

    subtotalInr = unitPriceInr * quantity;
    authoritativeQty = quantity;
  }

  const subtotal = Math.round(subtotalInr * 100) / 100;
  const tax = Math.round((subtotal * taxRatePercent) / 100);
  const shipping = subtotal > 0 ? Math.round(shippingFeeInr * 100) / 100 : 0;
  const total = Math.round((subtotal + tax + shipping) * 100) / 100;
  const amountPaise = Math.round(total * 100);

  if (!Number.isInteger(amountPaise) || amountPaise < 100) {
    throw new HttpsError(
      'failed-precondition',
      `Computed payable amount (${amountPaise} paise) is below the ₹1.00 Razorpay minimum.`
    );
  }

  return {
    orderSource: isShopOrder ? 'shop' : 'studio',
    quantity: authoritativeQty,
    subtotal,
    tax,
    shipping,
    total,
    amountPaise,
    currency: 'INR',
    ...(provider === 'cashfree'
      ? { gatewayMode: selectedGatewayConfig?.mode === 'live' ? 'live' as const : 'sandbox' as const }
      : {}),
  };
}

interface RazorpayOrderApiResponse {
  id?: string;
  amount?: number;
  amount_paid?: number;
  currency?: string;
  status?: string;
  receipt?: string;
}

interface RazorpayPaymentApiResponse {
  id?: string;
  order_id?: string;
  amount?: number;
  currency?: string;
  status?: string;
  method?: string;
  captured?: boolean;
}

const RAZORPAY_CREATION_LOCK_TTL_MS = 60_000;

async function fetchRazorpayOrderById(
  gatewayOrderId: string,
  keyId: string,
  keySecret: string
): Promise<RazorpayOrderApiResponse> {
  const resp = await fetch(`${RAZORPAY_API_BASE_URL}/orders/${encodeURIComponent(gatewayOrderId)}`, {
    method: 'GET',
    headers: {
      Authorization: razorpayBasicAuthHeader(keyId, keySecret),
    },
  });
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new HttpsError(
      'failed-precondition',
      `Failed to inspect existing Razorpay order ${gatewayOrderId} (HTTP ${resp.status}): ${errBody.slice(0, 200)}`
    );
  }
  return (await resp.json()) as RazorpayOrderApiResponse;
}

async function fetchRazorpayPaymentById(
  paymentId: string,
  keyId: string,
  keySecret: string
): Promise<RazorpayPaymentApiResponse> {
  const resp = await fetch(`${RAZORPAY_API_BASE_URL}/payments/${encodeURIComponent(paymentId)}`, {
    method: 'GET',
    headers: {
      Authorization: razorpayBasicAuthHeader(keyId, keySecret),
    },
  });
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new HttpsError(
      'failed-precondition',
      `Failed to verify payment with Razorpay API (HTTP ${resp.status}): ${errBody.slice(0, 200)}`
    );
  }
  return (await resp.json()) as RazorpayPaymentApiResponse;
}


interface CashfreeOrderApiResponse {
  order_id?: string;
  order_amount?: number;
  order_currency?: string;
  order_status?: string;
  payment_session_id?: string;
}

interface CashfreePaymentApiResponse {
  cf_payment_id?: string | number;
  order_id?: string;
  order_amount?: number;
  order_currency?: string;
  payment_amount?: number;
  payment_currency?: string;
  payment_status?: string;
  is_captured?: boolean;
  payment_time?: string;
}

interface CashfreeCustomerDetails {
  customer_id: string;
  customer_name?: string;
  customer_email?: string;
  customer_phone: string;
}

function requireCashfreeApiCredentials(mode: 'sandbox' | 'live'): { clientId: string; clientSecret: string } {
  const clientId = (mode === 'live' ? cashfreeLiveClientId : cashfreeSandboxClientId).value().trim();
  const clientSecret = (mode === 'live' ? cashfreeLiveClientSecret : cashfreeSandboxClientSecret).value().trim();
  if (!clientId || !clientSecret) {
    const prefix = mode === 'live' ? 'CASHFREE_LIVE' : 'CASHFREE_SANDBOX';
    throw new HttpsError(
      'failed-precondition',
      `Cashfree ${mode} credentials (${prefix}_CLIENT_ID / ${prefix}_CLIENT_SECRET) are not configured in Secret Manager.`
    );
  }
  return { clientId, clientSecret };
}

async function resolvePortalOrSecretCashfreeCredentials(mode: 'sandbox' | 'live'): Promise<{
  clientId: string;
  clientSecret: string;
  source: 'portal' | 'secret_manager';
}> {
  const docSnap = await db.collection('privateGatewaySecrets').doc(`cashfree_${mode}`).get();
  if (docSnap.exists) {
    const data = (docSnap.data() || {}) as Record<string, unknown>;
    const clientId = typeof data.clientId === 'string' ? data.clientId.trim() : '';
    const clientSecret = typeof data.clientSecret === 'string' ? data.clientSecret.trim() : '';
    if (clientId && clientSecret) {
      return { clientId, clientSecret, source: 'portal' };
    }
  }
  const fallback = requireCashfreeApiCredentials(mode);
  return { ...fallback, source: 'secret_manager' };
}

function cashfreeApiBaseUrl(mode: 'sandbox' | 'live'): string {
  return mode === 'live' ? CASHFREE_LIVE_API_BASE_URL : CASHFREE_SANDBOX_API_BASE_URL;
}

function cashfreeApiHeaders(clientId: string, clientSecret: string, extra?: Record<string, string>) {
  return {
    'Content-Type': 'application/json',
    'x-client-id': clientId,
    'x-client-secret': clientSecret,
    'x-api-version': CASHFREE_API_VERSION,
    ...(extra || {}),
  };
}

function getCashfreeCustomerDetails(orderData: Record<string, unknown>, uid: string): CashfreeCustomerDetails {
  const shipping = (orderData.shippingAddress || {}) as Record<string, unknown>;
  const rawPhone = typeof shipping.mobile === 'string' ? shipping.mobile : '';
  const phone = rawPhone.replace(/\D/g, '').slice(-10);
  if (!/^[6-9]\d{9}$/.test(phone)) {
    throw new HttpsError(
      'failed-precondition',
      'A valid 10-digit Indian mobile number is required in the order shipping address for Cashfree checkout.'
    );
  }

  const fullName = typeof shipping.fullName === 'string' ? shipping.fullName.trim() : '';
  const email = typeof shipping.email === 'string' ? shipping.email.trim().toLowerCase() : '';
  const customer: CashfreeCustomerDetails = {
    customer_id: uid.slice(0, 50),
    customer_phone: phone,
  };
  if (fullName) customer.customer_name = fullName.slice(0, 100);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) customer.customer_email = email.slice(0, 100);
  return customer;
}

async function fetchCashfreeOrder(
  orderId: string,
  mode: 'sandbox' | 'live',
  clientId: string,
  clientSecret: string
): Promise<CashfreeOrderApiResponse> {
  const resp = await fetch(
    `${cashfreeApiBaseUrl(mode)}/orders/${encodeURIComponent(orderId)}`,
    { method: 'GET', headers: cashfreeApiHeaders(clientId, clientSecret) }
  );
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    const retryable = [401, 403, 408, 425, 429].includes(resp.status) || resp.status >= 500;
    throw new HttpsError(
      retryable ? 'unavailable' : 'failed-precondition',
      `Failed to inspect Cashfree order ${orderId} (HTTP ${resp.status}): ${errBody.slice(0, 200)}`
    );
  }
  return (await resp.json()) as CashfreeOrderApiResponse;
}

async function fetchCashfreePaymentsForOrder(
  orderId: string,
  mode: 'sandbox' | 'live',
  clientId: string,
  clientSecret: string
): Promise<CashfreePaymentApiResponse[]> {
  const resp = await fetch(
    `${cashfreeApiBaseUrl(mode)}/orders/${encodeURIComponent(orderId)}/payments`,
    { method: 'GET', headers: cashfreeApiHeaders(clientId, clientSecret) }
  );
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    const retryable = [401, 403, 408, 425, 429].includes(resp.status) || resp.status >= 500;
    throw new HttpsError(
      retryable ? 'unavailable' : 'failed-precondition',
      `Failed to inspect Cashfree payments for order ${orderId} (HTTP ${resp.status}): ${errBody.slice(0, 200)}`
    );
  }
  const payload = await resp.json();
  if (!Array.isArray(payload)) {
    throw new HttpsError('unavailable', 'Cashfree returned an invalid payments response.');
  }
  return payload as CashfreePaymentApiResponse[];
}

async function releaseCashfreeCreationLockSafely(
  paymentRef: DocumentReference,
  attemptId: string
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(paymentRef);
    if (!snap.exists) return;
    const data = (snap.data() || {}) as Record<string, unknown>;
    const lock = data.cashfreeCreationLock as Record<string, unknown> | null | undefined;
    if (!lock || lock.attemptId !== attemptId || lock.status !== 'creating') return;
    tx.set(paymentRef, {
      status: 'Failed',
      cashfreeCreationLock: null,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

async function markCashfreeCreationAmbiguousSafely(
  paymentRef: DocumentReference,
  attemptId: string,
  reason: string
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(paymentRef);
    if (!snap.exists) return;
    const data = (snap.data() || {}) as Record<string, unknown>;
    const lock = data.cashfreeCreationLock as Record<string, unknown> | null | undefined;
    if (!lock || lock.attemptId !== attemptId) return;
    tx.set(paymentRef, {
      status: 'Created',
      cashfreeCreationLock: {
        ...lock,
        status: 'ambiguous',
        reason: reason.slice(0, 250),
        markedAmbiguousAtMs: Date.now(),
      },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

function constantTimeBase64Equals(provided: string, expectedBase64: string): boolean {
  const left = Buffer.from(provided.trim(), 'base64');
  const right = Buffer.from(expectedBase64.trim(), 'base64');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

async function verifyCashfreeOrderPayment(params: {
  orderId: string;
  expectedPaymentId?: string;
  expectedMode?: 'sandbox' | 'live';
  verifiedVia: 'cashfreeVerifyPayment' | 'cashfreeWebhook';
  webhookEventId?: string;
}): Promise<{
  outcome: 'verified' | 'already_verified';
  gatewayOrderId: string;
  gatewayPaymentId: string;
  amountPaise: number;
}> {
  const { orderId, expectedPaymentId, expectedMode, verifiedVia, webhookEventId } = params;
  const [orderSnap, paymentSnap] = await Promise.all([
    db.collection('orders').doc(orderId).get(),
    db.collection('payments').doc(orderId).get(),
  ]);
  if (!orderSnap.exists || !paymentSnap.exists) {
    throw new HttpsError('not-found', 'Cashfree payment order record was not found.');
  }
  const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
  const paymentData = (paymentSnap.data() || {}) as Record<string, unknown>;
  const gateway = String(paymentData.gateway || '').trim();
  if (gateway !== 'cashfree_live' && gateway !== 'cashfree_sandbox') {
    throw new HttpsError('failed-precondition', 'This TapNex order is not bound to a Cashfree payment session.');
  }
  const mode: 'sandbox' | 'live' = gateway === 'cashfree_live' ? 'live' : 'sandbox';
  if (expectedMode && mode !== expectedMode) {
    throw new HttpsError('permission-denied', 'Cashfree webhook environment does not match the stored payment session.');
  }
  const gatewayOrderId = String(paymentData.gatewayOrderId || '').trim();
  const sessionId = String(paymentData.paymentSessionId || '').trim();
  const expectedAmountPaise = Number(paymentData.amountPaise);
  if (
    !gatewayOrderId ||
    !sessionId ||
    !Number.isInteger(expectedAmountPaise) ||
    expectedAmountPaise < 100 ||
    orderData.uid !== paymentData.uid
  ) {
    throw new HttpsError('failed-precondition', 'Stored Cashfree payment session is incomplete or inconsistent.');
  }
  if (orderData.currency !== 'INR') {
    throw new HttpsError('failed-precondition', 'TapNex order currency must be INR.');
  }

  const credentials = await resolvePortalOrSecretCashfreeCredentials(mode);
  const [cashfreeOrder, payments] = await Promise.all([
    fetchCashfreeOrder(gatewayOrderId, mode, credentials.clientId, credentials.clientSecret),
    fetchCashfreePaymentsForOrder(gatewayOrderId, mode, credentials.clientId, credentials.clientSecret),
  ]);
  if (
    cashfreeOrder.order_id !== gatewayOrderId ||
    cashfreeOrder.order_currency !== 'INR' ||
    Math.round(Number(cashfreeOrder.order_amount) * 100) !== expectedAmountPaise
  ) {
    throw new HttpsError(
      'permission-denied',
      'Cashfree order ID, currency, or amount does not match the TapNex payment record.'
    );
  }
  const successfulPayments = payments.filter((payment) => {
    const paymentId = String(payment.cf_payment_id ?? '').trim();
    return (
      paymentId &&
      payment.order_id === gatewayOrderId &&
      payment.payment_status === 'SUCCESS'
    );
  });
  // Any order with multiple successful attempts is ambiguous, even when a webhook
  // names one cf_payment_id. Never fulfill one attempt while another may also have
  // charged the customer; require manual reconciliation first.
  if (successfulPayments.length > 1) {
    throw new HttpsError(
      'already-exists',
      'Cashfree reports multiple successful payments for this order. Manual reconciliation is required before fulfillment.'
    );
  }
  const matchingPayment = expectedPaymentId
    ? successfulPayments.find((payment) => String(payment.cf_payment_id ?? '').trim() === expectedPaymentId)
    : successfulPayments[0];
  if (!matchingPayment) {
    const matchingAttempt = expectedPaymentId
      ? payments.find((payment) => String(payment.cf_payment_id ?? '').trim() === expectedPaymentId)
      : payments.find((payment) => ['PENDING', 'NOT_ATTEMPTED', 'ACTIVE', 'PROCESSING'].includes(
          String(payment.payment_status || '').trim().toUpperCase()
        )) || payments[0];
    const currentStatus = String(matchingAttempt?.payment_status || 'PENDING').trim().toUpperCase();
    const pendingStatuses = new Set(['PENDING', 'NOT_ATTEMPTED', 'ACTIVE', 'PROCESSING']);
    const isStillPending = !matchingAttempt || pendingStatuses.has(currentStatus);
    throw new HttpsError(
      isStillPending ? 'unavailable' : 'failed-precondition',
      `Cashfree payment is not confirmed as successful yet (status: ${currentStatus}). Do not pay again while payment confirmation is pending.`
    );
  }

  const gatewayPaymentId = String(matchingPayment.cf_payment_id ?? '').trim();
  const paymentAmountPaise = Math.round(Number(matchingPayment.payment_amount) * 100);
  const paymentOrderAmountPaise =
    typeof matchingPayment.order_amount === 'number'
      ? Math.round(matchingPayment.order_amount * 100)
      : expectedAmountPaise;
  const paymentOrderCurrency =
    typeof matchingPayment.order_currency === 'string'
      ? matchingPayment.order_currency
      : 'INR';
  if (
    !gatewayPaymentId ||
    matchingPayment.payment_currency !== 'INR' ||
    paymentOrderCurrency !== 'INR' ||
    paymentAmountPaise !== expectedAmountPaise ||
    paymentOrderAmountPaise !== expectedAmountPaise ||
    (matchingPayment.is_captured === false)
  ) {
    throw new HttpsError(
      'permission-denied',
      'Cashfree payment order, currency, capture state, or amount does not match the TapNex order.'
    );
  }

  const txResult = await db.runTransaction((tx) =>
    applyVerifiedPaymentInTransaction({
      tx,
      orderId,
      gatewayOrderId,
      gatewayPaymentId,
      expectedAmountPaise,
      verifiedVia,
      gateway,
      ...(webhookEventId ? { webhookEventId } : {}),
    })
  );
  if (txResult.outcome === 'conflict') {
    throw new HttpsError('already-exists', txResult.reason || 'Conflicting Cashfree payment detected.');
  }
  if (txResult.outcome === 'terminal_ignored') {
    throw new HttpsError('failed-precondition', txResult.reason || 'Order is in a terminal state.');
  }
  return {
    outcome: txResult.outcome === 'already_verified' ? 'already_verified' : 'verified',
    gatewayOrderId,
    gatewayPaymentId,
    amountPaise: expectedAmountPaise,
  };
}

type PaymentProviderId = 'razorpay' | 'cashfree' | 'easebuzz';

type PaymentGatewayMode = `${PaymentProviderId}_${'live' | 'sandbox'}`;

type PaymentVerificationSource =
  | 'verifyPayment'
  | 'razorpayWebhook'
  | 'cashfreeVerifyPayment'
  | 'cashfreeWebhook'
  | 'easebuzzCallback';

async function applyVerifiedPaymentInTransaction(params: {
  tx: Transaction;
  orderId: string;
  gatewayOrderId: string;
  gatewayPaymentId: string;
  expectedAmountPaise: number;
  verifiedVia: PaymentVerificationSource;
  gateway?: PaymentGatewayMode;
  webhookEventId?: string;
}): Promise<{
  outcome: 'verified' | 'already_verified' | 'conflict' | 'terminal_ignored';
  reason?: string;
}> {
  const {
    tx,
    orderId,
    gatewayOrderId,
    gatewayPaymentId,
    expectedAmountPaise,
    verifiedVia,
    webhookEventId,
  } = params;

  // Existing Razorpay callers remain compatible while new providers pass
  // their own explicit live/sandbox gateway mode.
  const gateway: PaymentGatewayMode = params.gateway ?? 'razorpay_live';

  const provider: PaymentProviderId = gateway.startsWith('cashfree_')
    ? 'cashfree'
    : gateway.startsWith('easebuzz_')
      ? 'easebuzz'
      : 'razorpay';

  if (
    !Number.isInteger(expectedAmountPaise) ||
    expectedAmountPaise < 100 ||
    !gatewayOrderId.trim() ||
    !gatewayPaymentId.trim()
  ) {
    throw new HttpsError(
      'invalid-argument',
      'Verified payment requires valid gateway order/payment references and an integer amount of at least 100 paise.'
    );
  }

  // Keep provider-specific payment-ID namespaces separate. Razorpay retains
  // its existing collection so existing records and tests remain compatible.
  const usedPaymentCollection =
    provider === 'razorpay'
      ? 'razorpayPayments'
      : provider === 'cashfree'
        ? 'cashfreePayments'
        : 'easebuzzPayments';

  const orderRef = db.collection('orders').doc(orderId);
  const paymentRef = db.collection('payments').doc(orderId);
  const usedPaymentRef = db
    .collection(usedPaymentCollection)
    .doc(gatewayPaymentId);

  const [orderSnap, paymentSnap, usedPaymentSnap] = await Promise.all([
    tx.get(orderRef),
    tx.get(paymentRef),
    tx.get(usedPaymentRef),
  ]);

  if (!orderSnap.exists) {
    throw new HttpsError('not-found', `Order ${orderId} not found.`);
  }

  const orderData = (orderSnap.data() || {}) as Record<string, unknown>;

  const usedPaymentData = usedPaymentSnap.exists
    ? ((usedPaymentSnap.data() || {}) as Record<string, unknown>)
    : {};
  const usedPaymentOrderId = String(usedPaymentData.orderId || '').trim();
  const usedPaymentGateway = String(usedPaymentData.gateway || '').trim();
  const usedPaymentGatewayOrderId = String(
    usedPaymentData.gatewayOrderId || ''
  ).trim();

  if (
    usedPaymentSnap.exists &&
    (
      usedPaymentOrderId !== orderId ||
      (usedPaymentGateway && usedPaymentGateway !== gateway) ||
      (usedPaymentGatewayOrderId && usedPaymentGatewayOrderId !== gatewayOrderId)
    )
  ) {
    return {
      outcome: 'conflict',
      reason: `${provider} payment ${gatewayPaymentId} is already bound to a different order or gateway session.`,
    };
  }

  const currentOrderStatus = String(orderData.orderStatus || '').trim();
  const currentPaymentStatus = String(orderData.paymentStatus || '').trim();

  if (
    currentOrderStatus === 'Cancelled' ||
    currentOrderStatus === 'Refunded' ||
    currentPaymentStatus === 'Refunded'
  ) {
    return {
      outcome: 'terminal_ignored',
      reason: `Order ${orderId} has terminal status (${currentOrderStatus || currentPaymentStatus}).`,
    };
  }

  const existingPaymentData = paymentSnap.exists
    ? ((paymentSnap.data() || {}) as Record<string, unknown>)
    : {};
  const existingPaymentDocId = String(
    existingPaymentData.gatewayPaymentId || ''
  ).trim();
  const existingPaymentGateway = String(
    existingPaymentData.gateway || ''
  ).trim();
  const existingPaymentGatewayOrderId = String(
    existingPaymentData.gatewayOrderId || ''
  ).trim();
  const paymentDocStatus = String(existingPaymentData.status || '').trim();

  const legacyRazorpayOrderId = String(
    orderData.razorpayOrderId || ''
  ).trim();
  const legacyRazorpayPaymentId = String(
    orderData.razorpayPaymentId || ''
  ).trim();
  const existingOrderGateway = String(
    orderData.paymentGateway || ''
  ).trim();
  const existingGenericGatewayOrderId = String(
    orderData.gatewayOrderId || ''
  ).trim();
  const existingGenericGatewayPaymentId = String(
    orderData.gatewayPaymentId || ''
  ).trim();

  if (existingOrderGateway && existingOrderGateway !== gateway) {
    return {
      outcome: 'conflict',
      reason: `Order ${orderId} is already assigned to ${existingOrderGateway}, not ${gateway}.`,
    };
  }

  // The canonical payment record must remain bound to its original
  // gateway order session. Never accept a callback for another session.
  if (
    paymentSnap.exists &&
    existingPaymentGatewayOrderId &&
    existingPaymentGatewayOrderId !== gatewayOrderId
  ) {
    return {
      outcome: 'conflict',
      reason: `Payment record payments/${orderId} is bound to a different gateway order ID.`,
    };
  }

  if (
    (existingGenericGatewayOrderId && existingGenericGatewayOrderId !== gatewayOrderId) ||
    (existingGenericGatewayPaymentId && existingGenericGatewayPaymentId !== gatewayPaymentId)
  ) {
    return {
      outcome: 'conflict',
      reason: `Order ${orderId} has gateway references that do not match this payment callback.`,
    };
  }

  if (
    provider === 'razorpay' &&
    legacyRazorpayOrderId &&
    legacyRazorpayOrderId !== gatewayOrderId
  ) {
    return {
      outcome: 'conflict',
      reason: `Order ${orderId} has a different previously issued Razorpay order ID.`,
    };
  }

  // A payment record belongs to one gateway session only. Do not allow a
  // callback from a different provider/mode to complete that same order.
  if (
    paymentSnap.exists &&
    (
      (existingPaymentGateway && existingPaymentGateway !== gateway) ||
      (!existingPaymentGateway && provider !== 'razorpay')
    )
  ) {
    return {
      outcome: 'conflict',
      reason: `Order ${orderId} is already bound to a different or unidentified payment gateway session.`,
    };
  }

  // A previously-issued Razorpay session must be reconciled before another
  // provider can complete this order. Never silently switch a live attempt.
  if (
    provider !== 'razorpay' &&
    (legacyRazorpayOrderId || legacyRazorpayPaymentId)
  ) {
    return {
      outcome: 'conflict',
      reason: `Order ${orderId} has an existing Razorpay payment reference requiring reconciliation.`,
    };
  }

  const existingOrderPaymentId =
    provider === 'razorpay' ? legacyRazorpayPaymentId : '';

  if (
    currentPaymentStatus === 'Verified' ||
    currentPaymentStatus === 'Completed'
  ) {
    const existingBoundId =
      existingOrderPaymentId || existingPaymentDocId || existingGenericGatewayPaymentId;

    // A paid order with no persisted payment identity cannot safely be
    // treated as an idempotent retry; require reconciliation instead.
    if (!existingBoundId || existingBoundId !== gatewayPaymentId) {
      return {
        outcome: 'conflict',
        reason: `Order ${orderId} is already paid with a different or unidentified payment ID.`,
      };
    }

    return { outcome: 'already_verified' };
  }

  if (
    paymentSnap.exists &&
    (paymentDocStatus === 'Verified' || paymentDocStatus === 'Completed') &&
    existingPaymentDocId &&
    existingPaymentDocId !== gatewayPaymentId
  ) {
    return {
      outcome: 'conflict',
      reason: `Payment record payments/${orderId} is already verified with another payment ID.`,
    };
  }

  const profileId =
    typeof orderData.profileId === 'string'
      ? orderData.profileId.trim()
      : '';
  const profileRef =
    profileId && profileId !== 'shop_cart'
      ? db.collection('profiles').doc(profileId)
      : null;
  const profileSnap = profileRef ? await tx.get(profileRef) : null;

  const resolvedSlug = sanitizeSlug(
    orderData.profileSlug ||
      (profileSnap?.exists ? profileSnap.data()?.slug : '')
  );
  const publicProfileRef = resolvedSlug
    ? db.collection('publicProfiles').doc(resolvedSlug)
    : null;
  const publicProfileSnap = publicProfileRef
    ? await tx.get(publicProfileRef)
    : null;

  const now = FieldValue.serverTimestamp();
  const amountInr = Math.round(expectedAmountPaise) / 100;
  const nextOrderStatus = PROGRESSED_ORDER_STATUSES.has(currentOrderStatus)
    ? currentOrderStatus
    : 'Payment Successful';

  // Persist the provider-scoped payment identity for replay protection.
  tx.set(
    usedPaymentRef,
    {
      gateway,
      gatewayPaymentId,
      gatewayOrderId,
      orderId,
      uid: orderData.uid || '',
      amountPaise: expectedAmountPaise,
      currency: 'INR',
      verifiedVia,
      ...(webhookEventId ? { webhookEventId } : {}),
      verifiedAt: now,
    },
    { merge: true }
  );

  // Keep one canonical payment record per TapNex order, irrespective of provider.
  tx.set(
    paymentRef,
    {
      paymentId: orderId,
      orderId,
      uid: orderData.uid || '',
      gateway,
      gatewayOrderId,
      gatewayPaymentId,
      signatureVerified: true,
      amount: amountInr,
      amountPaise: expectedAmountPaise,
      currency: 'INR',
      status: 'Verified',
      verifiedVia,
      ...(webhookEventId ? { lastWebhookEventId: webhookEventId } : {}),
      verifiedAt: now,
      updatedAt: now,
      ...(paymentSnap.exists ? {} : { createdAt: now }),
    },
    { merge: true }
  );

  // Store provider-neutral references for new integrations while retaining
  // Razorpay legacy fields for existing consumers and historical records.
  tx.update(orderRef, {
    paymentStatus: 'Verified',
    orderStatus: nextOrderStatus,
    paymentGateway: gateway,
    gatewayOrderId,
    gatewayPaymentId,
    gatewayAmountPaise: expectedAmountPaise,
    gatewayCurrency: 'INR',
    ...(provider === 'razorpay'
      ? {
          razorpayOrderId: gatewayOrderId,
          razorpayPaymentId: gatewayPaymentId,
          razorpayAmountPaise: expectedAmountPaise,
          razorpayCurrency: 'INR',
        }
      : {}),
    updatedAt: now,
  });

  if (
    profileRef &&
    profileSnap?.exists &&
    !profileSnap.data()?.adminDisabled
  ) {
    tx.update(profileRef, {
      paymentConfirmed: true,
      isPublic: true,
      updatedAt: now,
    });
  }

  if (
    publicProfileRef &&
    publicProfileSnap?.exists &&
    !publicProfileSnap.data()?.adminDisabled
  ) {
    tx.update(publicProfileRef, {
      paymentConfirmed: true,
      isPublic: true,
      lastPaidOrderId: orderId,
      updatedAt: now,
    });
  }

  return { outcome: 'verified' };
}

async function releaseOrderCreationLockSafely(
  orderRef: DocumentReference,
  attemptId: string
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) return;
    const data = (snap.data() || {}) as Record<string, unknown>;
    const existingOrderId = typeof data.razorpayOrderId === 'string' ? data.razorpayOrderId.trim() : '';
    const lock = data.razorpayOrderLock as Record<string, unknown> | null | undefined;
    if (existingOrderId || !lock || lock.attemptId !== attemptId || lock.status !== 'creating') {
      return;
    }
    tx.update(orderRef, {
      razorpayOrderLock: null,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

async function markOrderCreationAmbiguousSafely(
  orderRef: DocumentReference,
  attemptId: string,
  reason: string
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) return;
    const data = (snap.data() || {}) as Record<string, unknown>;
    const lock = data.razorpayOrderLock as Record<string, unknown> | null | undefined;
    if (!lock || lock.attemptId !== attemptId) {
      return;
    }
    tx.update(orderRef, {
      razorpayOrderLock: {
        ...lock,
        status: 'ambiguous',
        reason: reason.slice(0, 250),
        markedAmbiguousAtMs: Date.now(),
      },
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

// Cashfree hosted-checkout order creation. Razorpay remains independently available.
export const createCashfreePaymentOrder = onCall(
  { secrets: [cashfreeSandboxClientId, cashfreeSandboxClientSecret, cashfreeLiveClientId, cashfreeLiveClientSecret] },
  async (req) => {
    if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
    const uid = req.auth.uid;
    const orderId = typeof req.data?.orderId === 'string' ? req.data.orderId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{3,45}$/.test(orderId)) {
      throw new HttpsError('invalid-argument', 'Cashfree requires a valid orderId of 3–45 alphanumeric, underscore, or hyphen characters.');
    }

    const orderRef = db.collection('orders').doc(orderId);
    const paymentRef = db.collection('payments').doc(orderId);
    const orderSnap = await orderRef.get();
    if (!orderSnap.exists) throw new HttpsError('not-found', 'Order not found.');
    const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
    if (orderData.uid !== uid) throw new HttpsError('permission-denied', 'You do not own this order.');

    const pricing = await computeAuthoritativeOrderPricing(orderId, orderData, uid, 'cashfree');
    const mode = pricing.gatewayMode || 'sandbox';
    const gateway = `cashfree_${mode}` as PaymentGatewayMode;
    const credentials = await resolvePortalOrSecretCashfreeCredentials(mode);
    const customerDetails = getCashfreeCustomerDetails(orderData, uid);
    const attemptId = crypto.randomUUID();
    const idempotencyKey = crypto.randomUUID();
    const nowMs = Date.now();

    const preflight = await db.runTransaction(async (tx) => {
      const [latestOrderSnap, latestPaymentSnap] = await Promise.all([
        tx.get(orderRef),
        tx.get(paymentRef),
      ]);
      if (!latestOrderSnap.exists) throw new HttpsError('not-found', 'Order not found.');
      const latestOrder = (latestOrderSnap.data() || {}) as Record<string, unknown>;
      if (latestOrder.uid !== uid) throw new HttpsError('permission-denied', 'You do not own this order.');
      const paymentStatus = String(latestOrder.paymentStatus || '').trim();
      const orderStatus = String(latestOrder.orderStatus || '').trim();
      if (TERMINAL_PAYMENT_STATUSES.has(paymentStatus)) {
        throw new HttpsError('failed-precondition', `Order ${orderId} already reached paymentStatus "${paymentStatus}".`);
      }
      if (!ELIGIBLE_CHECKOUT_PAYMENT_STATUSES.has(paymentStatus) || !ELIGIBLE_CHECKOUT_ORDER_STATUSES.has(orderStatus)) {
        throw new HttpsError('failed-precondition', `Order ${orderId} is not eligible for checkout.`);
      }
      const existingRazorpayOrderId = String(latestOrder.razorpayOrderId || '').trim();
      if (existingRazorpayOrderId) {
        throw new HttpsError('failed-precondition', 'This order already has a Razorpay payment session. Reconcile that attempt before switching to Cashfree.');
      }

      const paymentData = latestPaymentSnap.exists
        ? ((latestPaymentSnap.data() || {}) as Record<string, unknown>)
        : {};
      if (latestPaymentSnap.exists) {
        const existingGateway = String(paymentData.gateway || '').trim();
        if (existingGateway && existingGateway !== gateway) {
          throw new HttpsError('failed-precondition', `Order is already assigned to ${existingGateway}; it cannot be switched to ${gateway} automatically.`);
        }
        const existingOrderId = String(paymentData.gatewayOrderId || '').trim();
        const existingSession = String(paymentData.paymentSessionId || '').trim();
        if (existingOrderId && existingSession) {
          return {
            mode: 'inspect_existing' as const,
            gatewayOrderId: existingOrderId,
            paymentSessionId: existingSession,
          };
        }
        const existingLock = paymentData.cashfreeCreationLock as Record<string, unknown> | null | undefined;
        if (existingLock && typeof existingLock === 'object') {
          const lockStatus = String(existingLock.status || '').trim();
          const expiresAtMs = Number(existingLock.expiresAtMs || 0);
          if (lockStatus === 'ambiguous' || (lockStatus === 'creating' && (!Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs))) {
            tx.set(paymentRef, {
              cashfreeCreationLock: {
                ...existingLock,
                status: 'ambiguous',
                reason: 'Previous Cashfree order creation attempt expired without a persisted payment session.',
                markedAmbiguousAtMs: nowMs,
              },
              updatedAt: FieldValue.serverTimestamp(),
            }, { merge: true });
            return { mode: 'ambiguous_blocked' as const };
          }
          if (lockStatus === 'creating') {
            throw new HttpsError('aborted', `Cashfree order creation is already in progress for order ${orderId}.`);
          }
        }
        if (String(paymentData.status || '').trim() !== 'Failed') {
          throw new HttpsError('failed-precondition', 'An incomplete Cashfree payment record exists and requires reconciliation before a new attempt.');
        }
      }

      tx.set(paymentRef, {
        paymentId: orderId,
        orderId,
        uid,
        gateway,
        amount: pricing.total,
        amountPaise: pricing.amountPaise,
        currency: 'INR',
        status: 'Creating',
        signatureVerified: false,
        cashfreeCreationLock: {
          attemptId,
          idempotencyKey,
          status: 'creating',
          acquiredAtMs: nowMs,
          expiresAtMs: nowMs + CASHFREE_CREATION_LOCK_TTL_MS,
          amountPaise: pricing.amountPaise,
        },
        updatedAt: FieldValue.serverTimestamp(),
        ...(latestPaymentSnap.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
      }, { merge: true });
      return { mode: 'create_new' as const };
    });

    if (preflight.mode === 'ambiguous_blocked') {
      throw new HttpsError('failed-precondition', 'Previous Cashfree order creation is in an ambiguous state and requires reconciliation. No replacement payment was created.');
    }

    if (preflight.mode === 'inspect_existing') {
      const existingOrder = await fetchCashfreeOrder(
        preflight.gatewayOrderId,
        mode,
        credentials.clientId,
        credentials.clientSecret
      );
      if (
        existingOrder.order_id !== preflight.gatewayOrderId ||
        Number(existingOrder.order_amount) !== pricing.total ||
        existingOrder.order_currency !== 'INR' ||
        existingOrder.order_status !== 'ACTIVE'
      ) {
        throw new HttpsError('failed-precondition', `Existing Cashfree order ${preflight.gatewayOrderId} is not reusable; status="${String(existingOrder.order_status)}". Reconcile it before retrying.`);
      }
      return {
        gatewayOrderId: preflight.gatewayOrderId,
        paymentSessionId: preflight.paymentSessionId,
        amountPaise: pricing.amountPaise,
        currency: 'INR' as const,
        mode,
        subtotal: pricing.subtotal,
        tax: pricing.tax,
        shipping: pricing.shipping,
        total: pricing.total,
        reused: true,
      };
    }

    let response: Response;
    try {
      response = await fetch(`${cashfreeApiBaseUrl(mode)}/orders`, {
        method: 'POST',
        headers: cashfreeApiHeaders(credentials.clientId, credentials.clientSecret, {
          'x-idempotency-key': idempotencyKey,
        }),
        body: JSON.stringify({
          order_id: orderId,
          order_amount: pricing.total,
          order_currency: 'INR',
          customer_details: customerDetails,
          order_note: `TapNex order ${String(orderData.orderNumber || orderId)}`.slice(0, 200),
          order_tags: { tapnex_order_id: orderId, order_source: String(pricing.orderSource) },
        }),
      });
    } catch (networkErr) {
      const message = networkErr instanceof Error ? networkErr.message : String(networkErr || 'Network error');
      await markCashfreeCreationAmbiguousSafely(paymentRef, attemptId, `Cashfree order creation network failure: ${message}`).catch(() => null);
      throw new HttpsError('failed-precondition', 'Cashfree order creation ended in an ambiguous state. Do not retry or switch gateways until the attempt is reconciled.');
    }

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      if (response.status >= 500 || response.status === 409) {
        await markCashfreeCreationAmbiguousSafely(paymentRef, attemptId, `Cashfree API returned HTTP ${response.status}: ${errorBody.slice(0, 180)}`).catch(() => null);
      } else {
        await releaseCashfreeCreationLockSafely(paymentRef, attemptId).catch(() => null);
      }
      throw new HttpsError('failed-precondition', `Cashfree Orders API error (HTTP ${response.status}): ${errorBody.slice(0, 200)}`);
    }

    let cashfreeOrder: CashfreeOrderApiResponse;
    try {
      cashfreeOrder = (await response.json()) as CashfreeOrderApiResponse;
    } catch {
      await markCashfreeCreationAmbiguousSafely(paymentRef, attemptId, 'Cashfree returned HTTP 200 with unparseable JSON.').catch(() => null);
      throw new HttpsError('failed-precondition', 'Cashfree returned an unparseable order response; the attempt is marked ambiguous.');
    }

    const cashfreeOrderId = String(cashfreeOrder.order_id || '').trim();
    const paymentSessionId = String(cashfreeOrder.payment_session_id || '').trim();
    if (
      cashfreeOrderId !== orderId ||
      !paymentSessionId ||
      Number(cashfreeOrder.order_amount) !== pricing.total ||
      cashfreeOrder.order_currency !== 'INR' ||
      cashfreeOrder.order_status !== 'ACTIVE'
    ) {
      await markCashfreeCreationAmbiguousSafely(paymentRef, attemptId, 'Cashfree returned HTTP 200 with a missing or mismatched order/session/amount response.').catch(() => null);
      throw new HttpsError('failed-precondition', 'Cashfree returned an invalid or mismatched order response; the attempt is marked ambiguous.');
    }

    try {
      await db.runTransaction(async (tx) => {
        const [latestOrderSnap, latestPaymentSnap] = await Promise.all([
          tx.get(orderRef),
          tx.get(paymentRef),
        ]);
        if (!latestOrderSnap.exists || !latestPaymentSnap.exists) {
          throw new HttpsError('not-found', 'TapNex order/payment record disappeared during Cashfree initialization.');
        }
        const latestOrder = (latestOrderSnap.data() || {}) as Record<string, unknown>;
        const latestPayment = (latestPaymentSnap.data() || {}) as Record<string, unknown>;
        const lock = latestPayment.cashfreeCreationLock as Record<string, unknown> | null | undefined;
        if (
          latestOrder.uid !== uid ||
          latestPayment.gateway !== gateway ||
          !lock ||
          lock.attemptId !== attemptId ||
          lock.status !== 'creating' ||
          String(latestPayment.gatewayOrderId || '').trim()
        ) {
          throw new HttpsError('aborted', 'Cashfree order creation no longer owns the payment record lock.');
        }
        tx.set(paymentRef, {
          gateway,
          gatewayOrderId: cashfreeOrderId,
          cashfreeOrderId,
          paymentSessionId,
          amount: pricing.total,
          amountPaise: pricing.amountPaise,
          currency: 'INR',
          status: 'Created',
          signatureVerified: false,
          cashfreeCreationLock: null,
          subtotal: pricing.subtotal,
          tax: pricing.tax,
          shipping: pricing.shipping,
          total: pricing.total,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      });
    } catch (persistErr) {
      await markCashfreeCreationAmbiguousSafely(paymentRef, attemptId, `Cashfree order ${cashfreeOrderId} created externally but Firestore persistence failed.`).catch(() => null);
      throw persistErr;
    }

    return {
      gatewayOrderId: cashfreeOrderId,
      paymentSessionId,
      amountPaise: pricing.amountPaise,
      currency: 'INR' as const,
      mode,
      subtotal: pricing.subtotal,
      tax: pricing.tax,
      shipping: pricing.shipping,
      total: pricing.total,
      reused: false,
    };
  }
);

// Verify Cashfree from its server-side payment API. Browser checkout results are never trusted.
export const verifyCashfreePayment = onCall(
  { secrets: [cashfreeSandboxClientId, cashfreeSandboxClientSecret, cashfreeLiveClientId, cashfreeLiveClientSecret] },
  async (req) => {
    if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
    const orderId = typeof req.data?.orderId === 'string' ? req.data.orderId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{3,45}$/.test(orderId)) {
      throw new HttpsError('invalid-argument', 'Valid orderId is required.');
    }
    const orderSnap = await db.collection('orders').doc(orderId).get();
    if (!orderSnap.exists) throw new HttpsError('not-found', 'Order not found.');
    if (orderSnap.data()?.uid !== req.auth.uid) {
      throw new HttpsError('permission-denied', 'You do not own this order.');
    }
    const result = await verifyCashfreeOrderPayment({
      orderId,
      verifiedVia: 'cashfreeVerifyPayment',
    });
    return {
      verified: true,
      alreadyVerified: result.outcome === 'already_verified',
      orderId,
      gatewayOrderId: result.gatewayOrderId,
      gatewayPaymentId: result.gatewayPaymentId,
      amountPaise: result.amountPaise,
    };
  }
);

// Cashfree webhook signature is HMAC-SHA256(timestamp + exact raw body), Base64 encoded.
export const cashfreeWebhook = onRequest(
  { secrets: [cashfreeSandboxClientId, cashfreeSandboxClientSecret, cashfreeLiveClientId, cashfreeLiveClientSecret] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }
    const rawBody = Buffer.isBuffer(req.rawBody)
      ? req.rawBody
      : typeof req.rawBody === 'string'
        ? Buffer.from(req.rawBody, 'utf8')
        : null;
    const signatureHeader = req.headers['x-webhook-signature'];
    const timestampHeader = req.headers['x-webhook-timestamp'];
    const signature = (Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader || '').toString().trim();
    const timestamp = (Array.isArray(timestampHeader) ? timestampHeader[0] : timestampHeader || '').toString().trim();
    if (!rawBody || !signature || !timestamp) {
      res.status(401).json({ error: 'Missing Cashfree webhook signature, timestamp, or raw body.' });
      return;
    }
    const signaturePayload = `${timestamp}${rawBody.toString('utf8')}`;
    const [portalSandboxSnap, portalLiveSnap] = await Promise.all([
      db.collection('privateGatewaySecrets').doc('cashfree_sandbox').get(),
      db.collection('privateGatewaySecrets').doc('cashfree_live').get(),
    ]);
    const portalSandboxSecret = portalSandboxSnap.exists && typeof portalSandboxSnap.data()?.clientSecret === 'string'
      ? String(portalSandboxSnap.data()?.clientSecret || '').trim()
      : '';
    const portalLiveSecret = portalLiveSnap.exists && typeof portalLiveSnap.data()?.clientSecret === 'string'
      ? String(portalLiveSnap.data()?.clientSecret || '').trim()
      : '';
    const webhookSecretCandidates = [
      { mode: 'sandbox' as const, secret: portalSandboxSecret || cashfreeSandboxClientSecret.value().trim() },
      { mode: 'live' as const, secret: portalLiveSecret || cashfreeLiveClientSecret.value().trim() },
    ].filter((candidate) => candidate.secret);
    if (webhookSecretCandidates.length === 0) {
      res.status(500).json({ error: 'Cashfree Secret Manager credentials are not configured.' });
      return;
    }
    const matchedWebhookMode = webhookSecretCandidates.find((candidate) => {
      const expectedSignature = crypto
        .createHmac('sha256', candidate.secret)
        .update(signaturePayload)
        .digest('base64');
      return constantTimeBase64Equals(signature, expectedSignature);
    })?.mode;
    if (!matchedWebhookMode) {
      res.status(401).json({ error: 'Invalid Cashfree webhook signature.' });
      return;
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    } catch {
      res.status(400).json({ error: 'Malformed Cashfree webhook JSON payload.' });
      return;
    }
    const eventType = String(payload.type || payload.event_type || payload.event || '').trim();
    if (eventType !== 'PAYMENT_SUCCESS_WEBHOOK') {
      res.status(200).json({ received: true, ignored: true, eventType: eventType || 'unknown' });
      return;
    }
    const data = (payload.data || {}) as Record<string, unknown>;
    const orderEntity = (data.order || {}) as Record<string, unknown>;
    const paymentEntity = (data.payment || {}) as Record<string, unknown>;
    const orderId = String(orderEntity.order_id || '').trim();
    const paymentId = String(paymentEntity.cf_payment_id ?? '').trim();
    if (!/^[a-zA-Z0-9_-]{3,45}$/.test(orderId) || !paymentId) {
      res.status(400).json({ error: 'Cashfree success webhook is missing a valid order_id or cf_payment_id.' });
      return;
    }
    if (String(paymentEntity.payment_status || '').trim() !== 'SUCCESS') {
      res.status(200).json({ received: true, ignored: true, reason: 'Payment is not successful.' });
      return;
    }
    try {
      const result = await verifyCashfreeOrderPayment({
        orderId,
        expectedPaymentId: paymentId,
        expectedMode: matchedWebhookMode,
        verifiedVia: 'cashfreeWebhook',
        webhookEventId: `cashfree_${paymentId}`,
      });
      res.status(200).json({ received: true, verified: true, alreadyVerified: result.outcome === 'already_verified' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Cashfree webhook processing failed.';
      const rawCode = err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code || '').replace(/^functions\//, '')
        : '';
      const permanentCodes = new Set([
        'already-exists',
        'failed-precondition',
        'permission-denied',
        'not-found',
        'invalid-argument',
        'unauthenticated',
      ]);
      const credentialsMissing = rawCode === 'failed-precondition' &&
        /credentials .* are not configured in Secret Manager/i.test(message);
      if (permanentCodes.has(rawCode) && !credentialsMissing) {
        // Acknowledge terminal mismatches to stop endless provider retries, but do
        // not mark the order paid. Operations must reconcile these cases manually.
        console.error('Cashfree webhook requires manual reconciliation:', message);
        res.status(200).json({ received: true, verified: false, manualReviewRequired: true });
        return;
      }
      // Provider/network/Firestore transient failures return 5xx so Cashfree retries.
      console.error('Cashfree webhook processing error (retryable):', message);
      res.status(500).json({ error: 'Cashfree webhook could not be processed safely.' });
    }
  }
);

// 6. createPaymentOrder
export const createPaymentOrder = onCall(
  { secrets: [razorpayKeyId, razorpayKeySecret] },
  async (req) => {
    if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
    const uid = req.auth.uid;
    const orderId = typeof req.data?.orderId === 'string' ? req.data.orderId.trim() : '';
    if (!orderId || orderId.includes('/')) {
      throw new HttpsError('invalid-argument', 'Valid orderId is required.');
    }

    const orderRef = db.collection('orders').doc(orderId);
    const orderSnap = await orderRef.get();
    if (!orderSnap.exists) {
      throw new HttpsError('not-found', 'Order not found.');
    }

    const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
    if (orderData.uid !== uid) {
      throw new HttpsError('permission-denied', 'You do not own this order.');
    }

    const pricing = await computeAuthoritativeOrderPricing(orderId, orderData, uid);
    const { keyId, keySecret } = await resolvePortalOrSecretRazorpayCredentials();
    const paymentRef = db.collection('payments').doc(orderId);

    const attemptId = crypto.randomUUID();
    const lockNowMs = Date.now();

    const preflight = await db.runTransaction(async (tx) => {
      const latestSnap = await tx.get(orderRef);
      if (!latestSnap.exists) {
        throw new HttpsError('not-found', 'Order not found.');
      }
      const latestData = (latestSnap.data() || {}) as Record<string, unknown>;
      if (latestData.uid !== uid) {
        throw new HttpsError('permission-denied', 'You do not own this order.');
      }
      if (latestData.currency !== 'INR') {
        throw new HttpsError('failed-precondition', 'Order currency must be INR.');
      }

      const latestPayStatus = String(latestData.paymentStatus || '').trim();
      const latestOrderStatus = String(latestData.orderStatus || '').trim();
      if (TERMINAL_PAYMENT_STATUSES.has(latestPayStatus)) {
        throw new HttpsError(
          'failed-precondition',
          `Order ${orderId} already reached paymentStatus "${latestPayStatus}".`
        );
      }
      if (!ELIGIBLE_CHECKOUT_PAYMENT_STATUSES.has(latestPayStatus)) {
        throw new HttpsError(
          'failed-precondition',
          `Order ${orderId} has ineligible paymentStatus "${latestPayStatus}".`
        );
      }
      if (!ELIGIBLE_CHECKOUT_ORDER_STATUSES.has(latestOrderStatus)) {
        throw new HttpsError(
          'failed-precondition',
          `Order ${orderId} has ineligible orderStatus "${latestOrderStatus}".`
        );
      }

      const existingGatewayOrderId =
        typeof latestData.razorpayOrderId === 'string' ? latestData.razorpayOrderId.trim() : '';
      if (existingGatewayOrderId) {
        return {
          mode: 'inspect_existing' as const,
          existingGatewayOrderId,
          orderNumber: latestData.orderNumber,
        };
      }

      const existingLock = latestData.razorpayOrderLock as Record<string, unknown> | null | undefined;
      if (existingLock && typeof existingLock === 'object') {
        const lockStatus = String(existingLock.status || '').trim();
        const expiresAtMs = Number(existingLock.expiresAtMs || 0);
        if (lockStatus === 'ambiguous') {
          const detail =
            typeof existingLock.reason === 'string' && existingLock.reason.trim()
              ? ` (${existingLock.reason.trim()})`
              : '';
          return {
            mode: 'ambiguous_blocked' as const,
            reason: `Previous Razorpay order creation attempt is in an ambiguous state${detail} and requires reconciliation.`,
          };
        }
        if (lockStatus === 'creating') {
          if (Number.isFinite(expiresAtMs) && lockNowMs < expiresAtMs) {
            throw new HttpsError(
              'aborted',
              `Razorpay order creation is already in progress for order ${orderId}.`
            );
          }
          tx.update(orderRef, {
            razorpayOrderLock: {
              ...existingLock,
              status: 'ambiguous',
              reason: 'Previous Razorpay order creation lock expired without completion.',
              markedAmbiguousAtMs: lockNowMs,
            },
            updatedAt: FieldValue.serverTimestamp(),
          });
          return {
            mode: 'ambiguous_blocked' as const,
            reason:
              'Previous Razorpay order creation attempt expired in an ambiguous state and requires reconciliation.',
          };
        }
        throw new HttpsError(
          'failed-precondition',
          `Order ${orderId} has an unrecognized Razorpay creation lock state.`
        );
      }

      tx.update(orderRef, {
        razorpayOrderLock: {
          attemptId,
          uid,
          status: 'creating',
          acquiredAtMs: lockNowMs,
          expiresAtMs: lockNowMs + RAZORPAY_CREATION_LOCK_TTL_MS,
          amountPaise: pricing.amountPaise,
        },
        updatedAt: FieldValue.serverTimestamp(),
      });

      return {
        mode: 'create_new' as const,
        orderNumber: latestData.orderNumber,
      };
    });

    if (preflight.mode === 'ambiguous_blocked') {
      throw new HttpsError('failed-precondition', preflight.reason);
    }

    if (preflight.mode === 'inspect_existing') {
      const existingGatewayOrderId = preflight.existingGatewayOrderId;
      if (!isValidLiveRazorpayOrderId(existingGatewayOrderId)) {
        throw new HttpsError(
          'failed-precondition',
          `Order ${orderId} has an invalid existing razorpayOrderId and cannot be reused.`
        );
      }

      const existingRzpOrder = await fetchRazorpayOrderById(existingGatewayOrderId, keyId, keySecret);
      const rzpStatus = String(existingRzpOrder.status || '').trim();
      const amountPaid =
        typeof existingRzpOrder.amount_paid === 'number' ? existingRzpOrder.amount_paid : 0;

      if (rzpStatus === 'paid' || amountPaid > 0) {
        throw new HttpsError(
          'already-exists',
          `Existing Razorpay order ${existingGatewayOrderId} is already paid (status "${rzpStatus}") and requires payment reconciliation.`
        );
      }

      if (
        existingRzpOrder.id !== existingGatewayOrderId ||
        rzpStatus !== 'created' ||
        Number(existingRzpOrder.amount) !== pricing.amountPaise ||
        existingRzpOrder.currency !== 'INR'
      ) {
        throw new HttpsError(
          'failed-precondition',
          `Existing Razorpay order ${existingGatewayOrderId} cannot be reused (status="${rzpStatus}", amount=${String(existingRzpOrder.amount)}, currency="${String(existingRzpOrder.currency)}") and will not be overwritten.`
        );
      }

      await db.runTransaction(async (tx) => {
        const [latestOrderSnap, latestPaySnap] = await Promise.all([
          tx.get(orderRef),
          tx.get(paymentRef),
        ]);
        if (!latestOrderSnap.exists) {
          throw new HttpsError('not-found', 'Order disappeared during Razorpay reuse verification.');
        }
        const latestOrder = (latestOrderSnap.data() || {}) as Record<string, unknown>;
        const latestPayStatus = String(latestOrder.paymentStatus || '').trim();
        if (TERMINAL_PAYMENT_STATUSES.has(latestPayStatus)) {
          throw new HttpsError(
            'failed-precondition',
            `Order ${orderId} already reached paymentStatus "${latestPayStatus}".`
          );
        }
        const storedOrderId =
          typeof latestOrder.razorpayOrderId === 'string' ? latestOrder.razorpayOrderId.trim() : '';
        if (storedOrderId !== existingGatewayOrderId) {
          throw new HttpsError(
            'aborted',
            `Order ${orderId} razorpayOrderId changed concurrently during verification.`
          );
        }
        if (
          typeof latestOrder.razorpayAmountPaise === 'number' &&
          latestOrder.razorpayAmountPaise !== pricing.amountPaise
        ) {
          throw new HttpsError(
            'failed-precondition',
            `Order ${orderId} stored razorpayAmountPaise (${latestOrder.razorpayAmountPaise}) mismatches authoritative pricing (${pricing.amountPaise}).`
          );
        }

        const now = FieldValue.serverTimestamp();
        tx.update(orderRef, {
          razorpayAmountPaise: pricing.amountPaise,
          razorpayCurrency: 'INR',
          subtotal: pricing.subtotal,
          tax: pricing.tax,
          shipping: pricing.shipping,
          total: pricing.total,
          updatedAt: now,
        });

        const existingPayStatus = latestPaySnap.exists
          ? String(latestPaySnap.data()?.status || '').trim()
          : '';
        if (!TERMINAL_PAYMENT_STATUSES.has(existingPayStatus)) {
          tx.set(
            paymentRef,
            {
              paymentId: orderId,
              orderId,
              uid,
              gateway: 'razorpay_live',
              gatewayOrderId: existingGatewayOrderId,
              signatureVerified: false,
              amount: pricing.total,
              amountPaise: pricing.amountPaise,
              currency: 'INR',
              status: existingPayStatus || 'Created',
              updatedAt: now,
              ...(latestPaySnap.exists ? {} : { createdAt: now }),
            },
            { merge: true }
          );
        }
      });

      return {
        gatewayOrderId: existingGatewayOrderId,
        amountPaise: pricing.amountPaise,
        currency: 'INR',
        keyId,
        subtotal: pricing.subtotal,
        tax: pricing.tax,
        shipping: pricing.shipping,
        total: pricing.total,
        reused: true,
      };
    }

    const receiptRaw =
      typeof preflight.orderNumber === 'string' && preflight.orderNumber.trim()
        ? preflight.orderNumber.trim()
        : orderId;
    const receipt = receiptRaw.slice(0, 40);

    let rzpResp: Response;
    try {
      rzpResp = await fetch(`${RAZORPAY_API_BASE_URL}/orders`, {
        method: 'POST',
        headers: {
          Authorization: razorpayBasicAuthHeader(keyId, keySecret),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: pricing.amountPaise,
          currency: 'INR',
          receipt,
          notes: {
            internalOrderId: orderId,
            uid,
            orderSource: pricing.orderSource,
          },
        }),
      });
    } catch (networkErr) {
      const errName = networkErr instanceof Error ? networkErr.name : '';
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr || '');
      const isTimeoutAmbiguous =
        errName === 'AbortError' ||
        errName === 'TimeoutError' ||
        /timeout|timed out|aborted/i.test(errMsg);
      if (isTimeoutAmbiguous) {
        await markOrderCreationAmbiguousSafely(
          orderRef,
          attemptId,
          `Razorpay Orders API request timed out/aborted: ${errMsg}`
        ).catch(() => null);
        throw new HttpsError(
          'failed-precondition',
          `Razorpay Orders API request ended in an ambiguous state: ${errMsg}`
        );
      }
      await releaseOrderCreationLockSafely(orderRef, attemptId).catch(() => null);
      throw new HttpsError(
        'failed-precondition',
        `Razorpay Orders API request failed: ${errMsg || 'Network error'}`
      );
    }

    if (!rzpResp.ok) {
      const errBody = await rzpResp.text().catch(() => '');
      await releaseOrderCreationLockSafely(orderRef, attemptId).catch(() => null);
      throw new HttpsError(
        'failed-precondition',
        `Razorpay Orders API error (HTTP ${rzpResp.status}): ${errBody.slice(0, 250)}`
      );
    }

    let rzpOrder: RazorpayOrderApiResponse;
    try {
      rzpOrder = (await rzpResp.json()) as RazorpayOrderApiResponse;
    } catch {
      await markOrderCreationAmbiguousSafely(
        orderRef,
        attemptId,
        'Razorpay Orders API returned HTTP 200 with unparseable JSON payload.'
      ).catch(() => null);
      throw new HttpsError(
        'failed-precondition',
        'Razorpay Orders API returned an unparseable response; order marked ambiguous for reconciliation.'
      );
    }

    const gatewayOrderId = typeof rzpOrder.id === 'string' ? rzpOrder.id.trim() : '';
    if (
      !isValidLiveRazorpayOrderId(gatewayOrderId) ||
      Number(rzpOrder.amount) !== pricing.amountPaise ||
      rzpOrder.currency !== 'INR'
    ) {
      await markOrderCreationAmbiguousSafely(
        orderRef,
        attemptId,
        'Razorpay Orders API returned HTTP 200 with invalid or mismatched order payload.'
      ).catch(() => null);
      throw new HttpsError(
        'failed-precondition',
        'Razorpay Orders API returned invalid or mismatched order payload; order marked ambiguous for reconciliation.'
      );
    }

    try {
      await db.runTransaction(async (tx) => {
        const [latestOrderSnap, latestPaySnap] = await Promise.all([
          tx.get(orderRef),
          tx.get(paymentRef),
        ]);
        if (!latestOrderSnap.exists) {
          throw new HttpsError('not-found', 'Order disappeared during Razorpay initialization.');
        }
        const latestOrder = (latestOrderSnap.data() || {}) as Record<string, unknown>;
        const latestPayStatus = String(latestOrder.paymentStatus || '').trim();
        if (TERMINAL_PAYMENT_STATUSES.has(latestPayStatus)) {
          throw new HttpsError(
            'failed-precondition',
            `Order ${orderId} already reached paymentStatus "${latestPayStatus}".`
          );
        }

        const existingSavedOrderId =
          typeof latestOrder.razorpayOrderId === 'string' ? latestOrder.razorpayOrderId.trim() : '';
        const latestLock = latestOrder.razorpayOrderLock as Record<string, unknown> | null | undefined;
        if (
          existingSavedOrderId ||
          !latestLock ||
          latestLock.attemptId !== attemptId ||
          latestLock.status !== 'creating'
        ) {
          throw new HttpsError(
            'aborted',
            `Cannot persist Razorpay order ${gatewayOrderId}: creation attempt ${attemptId} no longer holds the lock.`
          );
        }

        const now = FieldValue.serverTimestamp();
        tx.update(orderRef, {
          razorpayOrderId: gatewayOrderId,
          razorpayAmountPaise: pricing.amountPaise,
          razorpayCurrency: 'INR',
          subtotal: pricing.subtotal,
          tax: pricing.tax,
          shipping: pricing.shipping,
          total: pricing.total,
          razorpayOrderLock: null,
          updatedAt: now,
        });

        const existingPayStatus = latestPaySnap.exists
          ? String(latestPaySnap.data()?.status || '').trim()
          : '';
        if (!TERMINAL_PAYMENT_STATUSES.has(existingPayStatus)) {
          tx.set(
            paymentRef,
            {
              paymentId: orderId,
              orderId,
              uid,
              gateway: 'razorpay_live',
              gatewayOrderId,
              signatureVerified: false,
              amount: pricing.total,
              amountPaise: pricing.amountPaise,
              currency: 'INR',
              status: 'Created',
              updatedAt: now,
              ...(latestPaySnap.exists ? {} : { createdAt: now }),
            },
            { merge: true }
          );
        }
      });
    } catch (persistErr) {
      await markOrderCreationAmbiguousSafely(
        orderRef,
        attemptId,
        `Razorpay order ${gatewayOrderId} was created externally but Firestore persistence failed.`
      ).catch(() => null);
      throw persistErr;
    }

    return {
      gatewayOrderId,
      amountPaise: pricing.amountPaise,
      currency: 'INR',
      keyId,
      subtotal: pricing.subtotal,
      tax: pricing.tax,
      shipping: pricing.shipping,
      total: pricing.total,
      reused: false,
    };
  }
);

// 7. verifyPayment (Atomic + Idempotent + Independent Razorpay Capture Check)
export const verifyPayment = onCall(
  { secrets: [razorpayKeyId, razorpayKeySecret] },
  async (req) => {
    if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
    const body = (req.data || {}) as Record<string, unknown>;
    const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
    const gatewayOrderId = typeof body.gatewayOrderId === 'string' ? body.gatewayOrderId.trim() : '';
    const gatewayPaymentId = typeof body.gatewayPaymentId === 'string' ? body.gatewayPaymentId.trim() : '';
    const signature = typeof body.signature === 'string' ? body.signature.trim() : '';

    if (!orderId || !gatewayOrderId || !gatewayPaymentId || !signature) {
      throw new HttpsError(
        'invalid-argument',
        'orderId, gatewayOrderId, gatewayPaymentId, and signature are all required.'
      );
    }

    if (!isValidLiveRazorpayOrderId(gatewayOrderId) || !isValidLiveRazorpayPaymentId(gatewayPaymentId)) {
      throw new HttpsError(
        'invalid-argument',
        'Rejected synthetic, sandbox, or malformed Razorpay order/payment identifier.'
      );
    }

    const { keyId, keySecret } = await resolvePortalOrSecretRazorpayCredentials();

    const orderSnap = await db.collection('orders').doc(orderId).get();
    if (!orderSnap.exists) {
      throw new HttpsError('not-found', 'Order missing.');
    }
    const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
    if (orderData.uid !== req.auth.uid) {
      throw new HttpsError('permission-denied', 'You do not own this order.');
    }
    if (orderData.currency !== 'INR') {
      throw new HttpsError('failed-precondition', 'Order currency must be INR.');
    }

    const storedRazorpayOrderId =
      typeof orderData.razorpayOrderId === 'string' ? orderData.razorpayOrderId.trim() : '';
    if (!storedRazorpayOrderId) {
      throw new HttpsError(
        'failed-precondition',
        'Order does not have a server-issued Razorpay order ID.'
      );
    }
    if (gatewayOrderId !== storedRazorpayOrderId) {
      throw new HttpsError(
        'permission-denied',
        'Submitted Razorpay order ID does not match the order record.'
      );
    }

    const rawStoredPaise = orderData.razorpayAmountPaise;
    if (
      typeof rawStoredPaise !== 'number' ||
      !Number.isInteger(rawStoredPaise) ||
      rawStoredPaise < 100
    ) {
      throw new HttpsError(
        'failed-precondition',
        'Order does not have a valid server-computed razorpayAmountPaise.'
      );
    }
    const expectedAmountPaise = rawStoredPaise;

    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(`${storedRazorpayOrderId}|${gatewayPaymentId}`)
      .digest('hex');

    if (!constantTimeHexEquals(signature, expectedSignature)) {
      throw new HttpsError('permission-denied', 'Invalid Razorpay payment signature.');
    }

    const rzpPayment = await fetchRazorpayPaymentById(gatewayPaymentId, keyId, keySecret);
    if (
      rzpPayment.id !== gatewayPaymentId ||
      rzpPayment.order_id !== storedRazorpayOrderId ||
      rzpPayment.currency !== 'INR' ||
      Number(rzpPayment.amount) !== expectedAmountPaise
    ) {
      throw new HttpsError(
        'permission-denied',
        'Razorpay payment details (order_id, currency, or amount) do not match the TapNex order.'
      );
    }
    if (rzpPayment.status !== 'captured') {
      throw new HttpsError(
        'failed-precondition',
        `Razorpay payment status is "${String(rzpPayment.status || 'unknown')}"; only captured payments can be verified.`
      );
    }

    const txResult = await db.runTransaction((tx) =>
      applyVerifiedPaymentInTransaction({
        tx,
        orderId,
        gatewayOrderId: storedRazorpayOrderId,
        gatewayPaymentId,
        expectedAmountPaise,
        verifiedVia: 'verifyPayment',
      })
    );

    if (txResult.outcome === 'conflict') {
      throw new HttpsError('already-exists', txResult.reason || 'Conflicting payment verification detected.');
    }
    if (txResult.outcome === 'terminal_ignored') {
      throw new HttpsError('failed-precondition', txResult.reason || 'Order is in a terminal state.');
    }

    return {
      verified: true,
      alreadyVerified: txResult.outcome === 'already_verified',
      orderId,
      gatewayOrderId: storedRazorpayOrderId,
      gatewayPaymentId,
      amountPaise: expectedAmountPaise,
    };
  }
);

// 8. razorpayWebhook
export const razorpayWebhook = onRequest(
  { secrets: [razorpayWebhookSecret, razorpayKeyId, razorpayKeySecret] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    const webhookSecret = razorpayWebhookSecret.value().trim();
    if (!webhookSecret) {
      res.status(500).json({ error: 'RAZORPAY_WEBHOOK_SECRET is not configured.' });
      return;
    }

    const sigHeader = req.headers['x-razorpay-signature'];
    const signature = Array.isArray(sigHeader) ? String(sigHeader[0] || '') : String(sigHeader || '');
    const rawBody = Buffer.isBuffer(req.rawBody)
      ? req.rawBody
      : typeof req.rawBody === 'string'
        ? Buffer.from(req.rawBody, 'utf8')
        : null;

    if (!rawBody || !signature) {
      res.status(401).json({ error: 'Invalid signature' });
      return;
    }

    const expectedSignature = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody)
      .digest('hex');

    if (!constantTimeHexEquals(signature, expectedSignature)) {
      res.status(401).json({ error: 'Invalid signature' });
      return;
    }

    const eventIdHeader = req.headers['x-razorpay-event-id'];
    const eventId = (Array.isArray(eventIdHeader) ? String(eventIdHeader[0] || '') : String(eventIdHeader || '')).trim();
    if (!eventId || eventId.length > 200 || eventId.includes('/')) {
      res.status(400).json({ error: 'Valid x-razorpay-event-id header is required.' });
      return;
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    } catch {
      res.status(400).json({ error: 'Malformed webhook JSON payload.' });
      return;
    }

    const event = typeof payload.event === 'string' ? payload.event.trim() : '';
    const payloadObj = (payload.payload || {}) as Record<string, unknown>;
    const paymentEntity = ((payloadObj.payment as { entity?: Record<string, unknown> } | undefined)?.entity || {}) as Record<string, unknown>;
    const orderEntity = ((payloadObj.order as { entity?: Record<string, unknown> } | undefined)?.entity || {}) as Record<string, unknown>;

    const eventRef = db.collection('razorpayWebhookEvents').doc(eventId);
    const existingEventSnap = await eventRef.get();
    if (existingEventSnap.exists) {
      res.status(200).json({ received: true, duplicate: true, eventId });
      return;
    }

    if (event === 'payment.captured' || event === 'order.paid') {
      const rzpPaymentId = typeof paymentEntity.id === 'string' ? paymentEntity.id.trim() : '';
      const rzpOrderId = String(paymentEntity.order_id || orderEntity.id || '').trim();

      if (!isValidLiveRazorpayOrderId(rzpOrderId) || !isValidLiveRazorpayPaymentId(rzpPaymentId)) {
        res.status(400).json({ error: 'Webhook missing valid live Razorpay payment/order identifiers.' });
        return;
      }

      if (paymentEntity.status !== 'captured' || paymentEntity.currency !== 'INR') {
        await db.runTransaction(async (tx) => {
          const evSnap = await tx.get(eventRef);
          if (!evSnap.exists) {
            tx.set(eventRef, {
              eventId,
              event,
              gatewayOrderId: rzpOrderId,
              gatewayPaymentId: rzpPaymentId,
              status: 'ignored_uncaptured_entity',
              processedAt: FieldValue.serverTimestamp(),
            });
          }
        });
        res.status(200).json({ received: true, ignored: true, reason: 'Payment entity is not captured in INR.' });
        return;
      }

      let keyId = '';
      let keySecret = '';
      try {
        ({ keyId, keySecret } = await resolvePortalOrSecretRazorpayCredentials());
      } catch (credErr) {
        res.status(500).json({
          error: credErr instanceof Error ? credErr.message : 'Razorpay credentials not configured.',
        });
        return;
      }

      let verifiedPayment: RazorpayPaymentApiResponse;
      try {
        verifiedPayment = await fetchRazorpayPaymentById(rzpPaymentId, keyId, keySecret);
      } catch (apiErr) {
        res.status(502).json({
          error: apiErr instanceof Error ? apiErr.message : 'Failed to verify payment with Razorpay API.',
        });
        return;
      }

      if (
        verifiedPayment.id !== rzpPaymentId ||
        verifiedPayment.order_id !== rzpOrderId ||
        verifiedPayment.currency !== 'INR' ||
        verifiedPayment.status !== 'captured'
      ) {
        await db.runTransaction(async (tx) => {
          const evSnap = await tx.get(eventRef);
          if (!evSnap.exists) {
            tx.set(eventRef, {
              eventId,
              event,
              gatewayOrderId: rzpOrderId,
              gatewayPaymentId: rzpPaymentId,
              status: 'rejected_api_verification',
              processedAt: FieldValue.serverTimestamp(),
            });
          }
        });
        res.status(400).json({ error: 'Razorpay API payment state is not captured for this order.' });
        return;
      }

      const verifiedAmountPaise = Number(verifiedPayment.amount);
      if (!Number.isInteger(verifiedAmountPaise) || verifiedAmountPaise < 100) {
        res.status(400).json({ error: 'Invalid payment amount returned by Razorpay API.' });
        return;
      }

      const ordersSnap = await db.collection('orders').where('razorpayOrderId', '==', rzpOrderId).limit(2).get();

      const outcome = await db.runTransaction(async (tx) => {
        const evSnap = await tx.get(eventRef);
        if (evSnap.exists) {
          return { statusCode: 200, body: { received: true, duplicate: true, eventId } };
        }

        if (ordersSnap.empty) {
          tx.set(eventRef, {
            eventId,
            event,
            gatewayOrderId: rzpOrderId,
            gatewayPaymentId: rzpPaymentId,
            status: 'ignored_order_not_found',
            processedAt: FieldValue.serverTimestamp(),
          });
          return { statusCode: 200, body: { received: true, ignored: true, eventId } };
        }

        if (ordersSnap.size > 1) {
          tx.set(eventRef, {
            eventId,
            event,
            gatewayOrderId: rzpOrderId,
            gatewayPaymentId: rzpPaymentId,
            status: 'error_ambiguous_order',
            processedAt: FieldValue.serverTimestamp(),
          });
          return { statusCode: 409, body: { error: 'Multiple TapNex orders match razorpayOrderId.' } };
        }

        const matchedDoc = ordersSnap.docs[0];
        const orderId = matchedDoc.id;
        const orderData = (matchedDoc.data() || {}) as Record<string, unknown>;
        const expectedAmountPaise = orderData.razorpayAmountPaise;
        if (
          typeof expectedAmountPaise !== 'number' ||
          !Number.isInteger(expectedAmountPaise) ||
          expectedAmountPaise < 100 ||
          orderData.currency !== 'INR' ||
          verifiedAmountPaise !== expectedAmountPaise
        ) {
          tx.set(eventRef, {
            eventId,
            event,
            orderId,
            gatewayOrderId: rzpOrderId,
            gatewayPaymentId: rzpPaymentId,
            status: 'rejected_amount_mismatch',
            expectedAmountPaise,
            receivedAmountPaise: verifiedAmountPaise,
            processedAt: FieldValue.serverTimestamp(),
          });
          return { statusCode: 400, body: { error: 'Payment amount or currency mismatch.' } };
        }

        const applyRes = await applyVerifiedPaymentInTransaction({
          tx,
          orderId,
          gatewayOrderId: rzpOrderId,
          gatewayPaymentId: rzpPaymentId,
          expectedAmountPaise,
          verifiedVia: 'razorpayWebhook',
          webhookEventId: eventId,
        });

        if (applyRes.outcome === 'conflict') {
          tx.set(eventRef, {
            eventId,
            event,
            orderId,
            gatewayOrderId: rzpOrderId,
            gatewayPaymentId: rzpPaymentId,
            status: 'conflict_different_payment',
            reason: applyRes.reason || '',
            processedAt: FieldValue.serverTimestamp(),
          });
          return { statusCode: 409, body: { error: applyRes.reason || 'Payment conflict.' } };
        }

        if (applyRes.outcome === 'terminal_ignored') {
          tx.set(eventRef, {
            eventId,
            event,
            orderId,
            gatewayOrderId: rzpOrderId,
            gatewayPaymentId: rzpPaymentId,
            status: 'ignored_terminal_order',
            reason: applyRes.reason || '',
            processedAt: FieldValue.serverTimestamp(),
          });
          return { statusCode: 200, body: { received: true, ignored: true, eventId } };
        }

        tx.set(eventRef, {
          eventId,
          event,
          orderId,
          gatewayOrderId: rzpOrderId,
          gatewayPaymentId: rzpPaymentId,
          amountPaise: expectedAmountPaise,
          status: applyRes.outcome === 'already_verified' ? 'already_verified' : 'processed_paid',
          processedAt: FieldValue.serverTimestamp(),
        });

        return {
          statusCode: 200,
          body: {
            received: true,
            eventId,
            orderId,
            alreadyVerified: applyRes.outcome === 'already_verified',
          },
        };
      });

      res.status(outcome.statusCode).json(outcome.body);
      return;
    }

    if (event === 'payment.failed') {
      const rzpPaymentId = typeof paymentEntity.id === 'string' ? paymentEntity.id.trim() : '';
      const rzpOrderId = String(paymentEntity.order_id || '').trim();
      const ordersSnap = rzpOrderId
        ? await db.collection('orders').where('razorpayOrderId', '==', rzpOrderId).limit(1).get()
        : null;

      await db.runTransaction(async (tx) => {
        const evSnap = await tx.get(eventRef);
        if (evSnap.exists) return;

        if (!ordersSnap || ordersSnap.empty) {
          tx.set(eventRef, {
            eventId,
            event,
            gatewayOrderId: rzpOrderId,
            gatewayPaymentId: rzpPaymentId,
            status: 'ignored_order_not_found',
            processedAt: FieldValue.serverTimestamp(),
          });
          return;
        }

        const matchedRef = ordersSnap.docs[0].ref;
        const orderId = matchedRef.id;
        const paymentRef = db.collection('payments').doc(orderId);
        const [latestOrderSnap, latestPaySnap] = await Promise.all([
          tx.get(matchedRef),
          tx.get(paymentRef),
        ]);
        const latestOrder = (latestOrderSnap.data() || {}) as Record<string, unknown>;
        const currentPaymentStatus = String(latestOrder.paymentStatus || '').trim();
        const currentOrderStatus = String(latestOrder.orderStatus || '').trim();

        const isAlreadyPaidOrProgressed =
          currentPaymentStatus === 'Verified' ||
          currentPaymentStatus === 'Completed' ||
          currentPaymentStatus === 'Refunded' ||
          PROGRESSED_ORDER_STATUSES.has(currentOrderStatus);

        if (isAlreadyPaidOrProgressed) {
          tx.set(eventRef, {
            eventId,
            event,
            orderId,
            gatewayOrderId: rzpOrderId,
            gatewayPaymentId: rzpPaymentId,
            status: 'ignored_already_paid_out_of_order',
            processedAt: FieldValue.serverTimestamp(),
          });
          return;
        }

        const now = FieldValue.serverTimestamp();
        const failureReason = String(
          paymentEntity.error_description || paymentEntity.error_reason || 'Payment failed'
        ).slice(0, 200);

        tx.update(matchedRef, {
          paymentStatus: 'Failed',
          lastPaymentFailureReason: failureReason,
          updatedAt: now,
        });

        tx.set(
          paymentRef,
          {
            paymentId: orderId,
            orderId,
            uid: latestOrder.uid || '',
            gateway: 'razorpay_live',
            gatewayOrderId: rzpOrderId,
            ...(rzpPaymentId ? { gatewayPaymentId: rzpPaymentId } : {}),
            signatureVerified: false,
            amount: latestOrder.total || 0,
            currency: 'INR',
            status: 'Failed',
            failureReason,
            lastWebhookEventId: eventId,
            updatedAt: now,
            ...(latestPaySnap.exists ? {} : { createdAt: now }),
          },
          { merge: true }
        );

        tx.set(eventRef, {
          eventId,
          event,
          orderId,
          gatewayOrderId: rzpOrderId,
          gatewayPaymentId: rzpPaymentId,
          status: 'processed_failed',
          processedAt: FieldValue.serverTimestamp(),
        });
      });

      res.status(200).json({ received: true, eventId });
      return;
    }

    // All other events (e.g., payment.authorized, order.created) are logged durably and NEVER mark paid
    await db.runTransaction(async (tx) => {
      const evSnap = await tx.get(eventRef);
      if (!evSnap.exists) {
        tx.set(eventRef, {
          eventId,
          event,
          status: 'ignored_event_type',
          processedAt: FieldValue.serverTimestamp(),
        });
      }
    });
    res.status(200).json({ received: true, ignored: true, event, eventId });
  }
);

// 9. generatePurchasedQr
export const generatePurchasedQr = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const uid = req.auth.uid;
  const orderId = typeof req.data?.orderId === 'string' ? req.data.orderId.trim() : '';
  if (!orderId || orderId.length > 128 || orderId.includes('/')) {
    throw new HttpsError('invalid-argument', 'Valid orderId is required.');
  }

  const orderRef = db.collection('orders').doc(orderId);
  const orderSnap = await orderRef.get();
  if (!orderSnap.exists) {
    throw new HttpsError('not-found', 'Order not found.');
  }
  const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
  if (orderData.uid !== uid) {
    throw new HttpsError('permission-denied', 'You do not own this order.');
  }
  if (orderData.paymentStatus !== 'Verified') {
    throw new HttpsError('failed-precondition', 'Payment must be verified before QR generation.');
  }

  let slug = sanitizeSlug(orderData.profileSlug);
  const isShopOrder = orderData.orderSource === 'shop' || orderData.designId === 'shop_direct';
  const profileId = typeof orderData.profileId === 'string' ? orderData.profileId.trim() : '';

  if (!slug && profileId && profileId !== 'shop_cart') {
    const profSnap = await db.collection('profiles').doc(profileId).get();
    if (profSnap.exists && profSnap.data()?.uid === uid) {
      slug = sanitizeSlug(profSnap.data()?.slug);
    }
  }

  if (
    !slug ||
    slug.length < 3 ||
    slug.length > 64 ||
    !/^[a-z0-9-]+$/.test(slug) ||
    slug === 'undefined' ||
    slug === 'null' ||
    slug === 'shop-cart' ||
    (isShopOrder && (!profileId || profileId === 'shop_cart') && !orderData.profileSlug)
  ) {
    throw new HttpsError(
      'failed-precondition',
      'Order does not have a valid linked profileSlug for QR generation.'
    );
  }

  const qrRef = db.collection('qrCodes').doc(orderId);
  const existingQrSnap = await qrRef.get();
  if (existingQrSnap.exists) {
    const existingQr = (existingQrSnap.data() || {}) as Record<string, unknown>;
    const existingTargetUrl = typeof existingQr.targetUrl === 'string' ? existingQr.targetUrl.trim() : '';
    if (existingTargetUrl && !existingTargetUrl.endsWith('/p/undefined')) {
      if (orderData.qrCodeId !== orderId) {
        await orderRef.update({
          qrCodeId: orderId,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      return { qrCodeId: orderId, targetUrl: existingTargetUrl, alreadyExists: true };
    }
  }

  const baseUrl = (process.env.APP_URL || 'https://tapnex.in').replace(/\/+$/, '');
  const targetUrl = `${baseUrl}/p/${slug}`;
  const svgContent = await QRCode.toString(targetUrl, {
    type: 'svg',
    errorCorrectionLevel: 'H',
    margin: 4,
  });
  const pngBuffer = await QRCode.toBuffer(targetUrl, {
    errorCorrectionLevel: 'H',
    margin: 4,
    width: 1024,
  });
  const pngDataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;
  const storagePath = `qrCodes/${orderId}/qr.png`;
  await storage.bucket().file(storagePath).save(pngBuffer, { contentType: 'image/png' });

  const txOutcome = await db.runTransaction(async (tx) => {
    const [latestOrderSnap, latestQrSnap] = await Promise.all([tx.get(orderRef), tx.get(qrRef)]);
    if (!latestOrderSnap.exists) {
      throw new HttpsError('not-found', 'Order not found.');
    }
    const latestOrder = (latestOrderSnap.data() || {}) as Record<string, unknown>;
    if (latestOrder.uid !== uid) {
      throw new HttpsError('permission-denied', 'You do not own this order.');
    }
    if (latestOrder.paymentStatus !== 'Verified') {
      throw new HttpsError('failed-precondition', 'Payment must be verified before QR generation.');
    }

    const now = FieldValue.serverTimestamp();
    if (latestQrSnap.exists) {
      const existingData = (latestQrSnap.data() || {}) as Record<string, unknown>;
      const existingUrl = typeof existingData.targetUrl === 'string' ? existingData.targetUrl.trim() : '';
      if (existingUrl && !existingUrl.endsWith('/p/undefined')) {
        if (latestOrder.qrCodeId !== orderId) {
          tx.update(orderRef, {
            qrCodeId: orderId,
            updatedAt: now,
          });
        }
        return { qrCodeId: orderId, targetUrl: existingUrl, alreadyExists: true };
      }
    }

    tx.set(qrRef, {
      qrCodeId: orderId,
      uid: latestOrder.uid,
      orderId,
      printerId: typeof latestOrder.printerId === 'string' ? latestOrder.printerId : '',
      targetUrl,
      svgContent,
      pngDataUrl,
      storagePath,
      format: 'PNG_SVG',
      qrType: 'CUSTOMER_ORDER',
      version: 1,
      createdBy: uid,
      createdAt: now,
    });
    tx.update(orderRef, {
      qrCodeId: orderId,
      printFileReady: true,
      updatedAt: now,
    });
    return { qrCodeId: orderId, targetUrl, alreadyExists: false };
  });

  return txOutcome;
});

const ALL_ORDER_STATUSES = new Set([
  'Design Pending',
  'Design Approved',
  'Awaiting Payment',
  'Payment Successful',
  'Processing',
  'Assigned to Printer',
  'Printing in Progress',
  'Quality Check',
  'Ready for Dispatch',
  'Dispatched',
  'In Transit',
  'Delivered',
  'Cancelled',
  'Refunded',
]);

const PRINTER_ALLOWED_ORDER_STATUSES = new Set([
  'Processing',
  'Assigned to Printer',
  'Printing in Progress',
  'Quality Check',
  'Ready for Dispatch',
  'Dispatched',
  'In Transit',
  'Delivered',
]);

const ALLOWED_RECONCILE_PAYMENT_STATUSES = new Set([
  'Pending',
  'Completed',
  'Verified',
  'Rejected',
  'Failed',
  'Refunded',
]);

// 10. generateAdminQr
export const generateAdminQr = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['SUPERADMIN', 'ADMIN']);
  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  const data = (req.data || {}) as {
    targetUrl?: unknown;
    customerName?: unknown;
    orderId?: unknown;
    description?: unknown;
  };

  const targetUrl = normalizePublicHttpUrl(data.targetUrl);
  const customerName = typeof data.customerName === 'string' ? data.customerName.trim().slice(0, 120) : '';
  const orderId = typeof data.orderId === 'string' ? data.orderId.trim().slice(0, 128) : '';
  if (orderId.includes('/')) {
    throw new HttpsError('invalid-argument', 'orderId reference cannot contain "/".');
  }
  const description = typeof data.description === 'string' ? data.description.trim().slice(0, 400) : '';

  const qrRef = db.collection('qrCodes').doc();
  const storagePath = `qrCodes/${qrRef.id}/qr.png`;
  const { svgContent, pngDataUrl } = await generateServerQrArtwork({ targetUrl, storagePath });

  const now = FieldValue.serverTimestamp();
  await qrRef.set({
    qrCodeId: qrRef.id,
    orderId,
    targetUrl,
    svgContent,
    pngDataUrl,
    storagePath,
    format: 'PNG_SVG',
    qrType: 'ADMIN_CUSTOM',
    customerName,
    description,
    version: 1,
    createdBy: req.auth.uid,
    createdAt: now,
  });

  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail,
    actorRole,
    action: 'GENERATE_ADMIN_QR',
    targetCollection: 'qrCodes',
    targetId: qrRef.id,
    details: `Generated admin QR for ${targetUrl}`,
  });

  return {
    qrCodeId: qrRef.id,
    orderId,
    targetUrl,
    svgContent,
    pngDataUrl,
    storagePath,
    format: 'PNG_SVG',
    qrType: 'ADMIN_CUSTOM',
    customerName,
    description,
    version: 1,
    createdBy: req.auth.uid,
  };
});

// 11. generatePrintReadyPdf (Exact 85.6x54mm + 3mm bleed)
export const generatePrintReadyPdf = onCall(async (req) => {
  if (!req.auth) {
    throw new HttpsError('unauthenticated', 'Auth required.');
  }

  const actorRole = await assertRole(req.auth, [
    'PRINTER',
    'ADMIN',
    'SUPERADMIN',
  ]);

  const orderId = assertValidDocId(
    (req.data as { orderId?: unknown })?.orderId,
    'orderId'
  );

  // Verify that the requested order exists.
  const orderRef = db.collection('orders').doc(orderId);
  const orderSnap = await orderRef.get();

  if (!orderSnap.exists) {
    throw new HttpsError('not-found', `Order ${orderId} not found.`);
  }

  // Printers can generate PDFs only for orders assigned
  // to their linked Print Auth ID.
  if (actorRole === 'PRINTER') {
    const linkedPrinterId = await getActiveLinkedPrinterId(req.auth.uid);

    if (orderSnap.data()?.printerId !== linkedPrinterId) {
      throw new HttpsError(
        'permission-denied',
        'Printer can only generate PDFs for orders assigned to its linked Print Auth ID.'
      );
    }
  }

  // Generate print-ready PDF.
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: [91.6, 60],
  });

  doc.setFillColor(11, 29, 58);
  doc.rect(0, 0, 91.6, 60, 'F');

  doc.addPage([91.6, 60], 'landscape');
  doc.setFillColor(255, 255, 255);
  doc.rect(0, 0, 91.6, 60, 'F');

  const pdfBuffer = Buffer.from(doc.output('arraybuffer'));

  // Save PDF to Firebase Storage.
  const path = `printFiles/${orderId}/card-print-300dpi.pdf`;

  await storage.bucket().file(path).save(pdfBuffer, {
    contentType: 'application/pdf',
  });

  // Update the existing order document.
  await orderRef.update({
    printFileReady: true,
    updatedAt: FieldValue.serverTimestamp(),
  });

  return {
    storagePath: path,
    dimensions: '85.6x54mm+3mm_bleed',
  };
});

// 12. assignPrinter
export const assignPrinter = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  const data = (req.data || {}) as { orderId?: unknown; printerId?: unknown };
  const orderId = assertValidDocId(data.orderId, 'orderId');
  const printerId = assertValidDocId(data.printerId, 'printerId');

  if (printerId !== 'admin_inhouse') {
    const printerSnap = await db.collection('printers').doc(printerId).get();
    if (!printerSnap.exists || printerSnap.data()?.status !== 'Active') {
      throw new HttpsError('failed-precondition', `Printer ${printerId} is not active.`);
    }
  }

  const orderRef = db.collection('orders').doc(orderId);
  const qrRef = db.collection('qrCodes').doc(orderId);

  const result = await db.runTransaction(async (tx) => {
    const [orderSnap, qrSnap] = await Promise.all([tx.get(orderRef), tx.get(qrRef)]);
    if (!orderSnap.exists) {
      throw new HttpsError('not-found', `Order ${orderId} not found.`);
    }
    const existingOrder = (orderSnap.data() || {}) as Record<string, unknown>;
    const currentStatus = String(existingOrder.orderStatus || '');
    const preserveStatuses = new Set([
      'Printing in Progress',
      'Quality Check',
      'Ready for Dispatch',
      'Dispatched',
      'In Transit',
      'Delivered',
      'Cancelled',
      'Refunded',
    ]);
    const nextOrderStatus = preserveStatuses.has(currentStatus) ? currentStatus : 'Assigned to Printer';
    const now = FieldValue.serverTimestamp();

    tx.update(orderRef, {
      printerId,
      orderStatus: nextOrderStatus,
      updatedAt: now,
    });
    if (qrSnap.exists) {
      tx.update(qrRef, { printerId });
    }
    return { orderId, printerId, orderStatus: nextOrderStatus };
  });

  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail,
    actorRole,
    action: 'ASSIGN_PRINTER',
    targetCollection: 'orders',
    targetId: orderId,
    details: `Assigned to printer ${printerId} (status=${result.orderStatus})`,
  });
  return result;
});

// 13. updateOrderStatus
export const updateOrderStatus = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['PRINTER', 'ADMIN', 'SUPERADMIN']);
  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  const data = (req.data || {}) as { orderId?: unknown; orderStatus?: unknown };
  const orderId = assertValidDocId(data.orderId, 'orderId');
  const orderStatus = typeof data.orderStatus === 'string' ? data.orderStatus.trim() : '';

  if (!ALL_ORDER_STATUSES.has(orderStatus)) {
    throw new HttpsError('invalid-argument', `Unsupported orderStatus "${orderStatus}".`);
  }
  if (orderStatus === 'Payment Successful' || orderStatus === 'Refunded') {
    throw new HttpsError(
      'failed-precondition',
      `Status "${orderStatus}" affects payment state and must be updated via payment verification or adminReconcileOrderPayment.`
    );
  }
  if (actorRole === 'PRINTER' && !PRINTER_ALLOWED_ORDER_STATUSES.has(orderStatus)) {
    throw new HttpsError(
      'permission-denied',
      `Printer role is not allowed to set orderStatus "${orderStatus}".`
    );
  }

  const orderRef = db.collection('orders').doc(orderId);
  const linkedPrinterId = actorRole === 'PRINTER' ? await getActiveLinkedPrinterId(req.auth.uid) : '';

  // Printers must follow the fulfilment workflow. Admins and superadmins may
  // override transitions when necessary; payment statuses remain protected above.
  const PRINTER_ORDER_STATUS_TRANSITIONS: Record<string, Set<string>> = {
    Processing: new Set(['Assigned to Printer']),
    'Assigned to Printer': new Set(['Printing in Progress']),
    'Printing in Progress': new Set(['Quality Check']),
    'Quality Check': new Set(['Printing in Progress', 'Ready for Dispatch']),
    'Ready for Dispatch': new Set(['Dispatched']),
    Dispatched: new Set(['In Transit']),
    'In Transit': new Set(['Delivered']),
  };

  await db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      throw new HttpsError('not-found', `Order ${orderId} not found.`);
    }

    const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
    const currentOrderStatus =
      typeof orderData.orderStatus === 'string' ? orderData.orderStatus.trim() : '';

    if (actorRole === 'PRINTER') {
      if (orderData.printerId !== linkedPrinterId) {
        throw new HttpsError(
          'permission-denied',
          'Printer can only update orders assigned to its linked Print Auth ID.'
        );
      }
      if (currentOrderStatus !== orderStatus && !PRINTER_ORDER_STATUS_TRANSITIONS[currentOrderStatus]?.has(orderStatus)) {
        throw new HttpsError(
          'failed-precondition',
          `Printer cannot move order from "${currentOrderStatus || 'Unknown'}" to "${orderStatus}". Follow the fulfilment workflow or ask an admin for an override.`
        );
      }
    }

    tx.update(orderRef, {
      orderStatus,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail,
    actorRole,
    action: 'UPDATE_ORDER_STATUS',
    targetCollection: 'orders',
    targetId: orderId,
    details: `Order status set to ${orderStatus}`,
  });
  return { orderId, orderStatus };
});

// 20. adminReconcileOrderPayment (Explicit, audited server-only payment reconciliation)
export const adminReconcileOrderPayment = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  const data = (req.data || {}) as {
    orderId?: unknown;
    paymentStatus?: unknown;
    orderStatus?: unknown;
    reason?: unknown;
    gatewayReference?: unknown;
  };

  const orderId = assertValidDocId(data.orderId, 'orderId');
  const paymentStatus = typeof data.paymentStatus === 'string' ? data.paymentStatus.trim() : '';
  if (!ALLOWED_RECONCILE_PAYMENT_STATUSES.has(paymentStatus)) {
    throw new HttpsError('invalid-argument', `Invalid paymentStatus "${paymentStatus}".`);
  }

  const requestedOrderStatus =
    typeof data.orderStatus === 'string' && data.orderStatus.trim() ? data.orderStatus.trim() : '';
  if (requestedOrderStatus && !ALL_ORDER_STATUSES.has(requestedOrderStatus)) {
    throw new HttpsError('invalid-argument', `Invalid orderStatus "${requestedOrderStatus}".`);
  }

  const cleanReason = typeof data.reason === 'string' ? data.reason.trim().slice(0, 400) : '';
  if (cleanReason.length < 3) {
    throw new HttpsError(
      'invalid-argument',
      'An explicit reconciliation reason (at least 3 characters) is required.'
    );
  }
  const cleanGatewayRef =
    typeof data.gatewayReference === 'string' ? data.gatewayReference.trim().slice(0, 128) : '';

  const orderRef = db.collection('orders').doc(orderId);
  const paymentRef = db.collection('payments').doc(orderId);

  const txResult = await db.runTransaction(async (tx) => {
    const [orderSnap, paymentSnap] = await Promise.all([tx.get(orderRef), tx.get(paymentRef)]);
    if (!orderSnap.exists) {
      throw new HttpsError('not-found', `Order ${orderId} not found.`);
    }
    const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
    const existingPaymentData = (paymentSnap.data() || {}) as Record<string, unknown>;

    const profileId = typeof orderData.profileId === 'string' ? orderData.profileId.trim() : '';
    const profileRef =
      profileId && profileId !== 'shop_cart' && /^[a-zA-Z0-9_-]+$/.test(profileId)
        ? db.collection('profiles').doc(profileId)
        : null;
    const profileSnap = profileRef ? await tx.get(profileRef) : null;

    const resolvedSlug = sanitizeSlug(
      orderData.profileSlug || (profileSnap?.exists ? profileSnap.data()?.slug : '')
    );
    const publicProfileRef = resolvedSlug ? db.collection('publicProfiles').doc(resolvedSlug) : null;
    const publicProfileSnap = publicProfileRef ? await tx.get(publicProfileRef) : null;

    const currentPaymentStatus = String(orderData.paymentStatus || 'Pending');
    const currentOrderStatus = String(orderData.orderStatus || 'Awaiting Payment');
    const isPaid = paymentStatus === 'Verified' || paymentStatus === 'Completed';

    const nextOrderStatus = requestedOrderStatus
      ? requestedOrderStatus
      : isPaid
        ? currentOrderStatus === 'Awaiting Payment' ||
          currentOrderStatus === 'Design Pending' ||
          currentOrderStatus === 'Design Approved'
          ? 'Payment Successful'
          : currentOrderStatus
        : paymentStatus === 'Refunded'
          ? 'Refunded'
          : paymentStatus === 'Rejected'
            ? 'Cancelled'
            : currentOrderStatus;

    const now = FieldValue.serverTimestamp();
    const totalInr = typeof orderData.total === 'number' && Number.isFinite(orderData.total) ? orderData.total : 0;
    const amountPaise = Math.round(totalInr * 100);

    tx.update(orderRef, {
      paymentStatus,
      orderStatus: nextOrderStatus,
      updatedAt: now,
    });

    tx.set(
      paymentRef,
      {
        paymentId: orderId,
        orderId,
        uid: orderData.uid || '',
        gateway:
          typeof existingPaymentData.gateway === 'string' && existingPaymentData.gateway
            ? existingPaymentData.gateway
            : 'razorpay_live',
        gatewayOrderId:
          cleanGatewayRef ||
          (typeof existingPaymentData.gatewayOrderId === 'string' && existingPaymentData.gatewayOrderId) ||
          (typeof orderData.razorpayOrderId === 'string' && orderData.razorpayOrderId) ||
          `admin_reconcile_${orderId}`,
        signatureVerified: Boolean(existingPaymentData.signatureVerified),
        amount: totalInr,
        amountPaise,
        currency: 'INR',
        status: paymentStatus,
        verifiedVia: 'adminReconciliation',
        reconciledByUid: req.auth!.uid,
        reconciledByEmail: actorEmail,
        reconciliationReason: cleanReason,
        ...(isPaid ? { verifiedAt: now } : {}),
        updatedAt: now,
        ...(paymentSnap.exists ? {} : { createdAt: now }),
      },
      { merge: true }
    );

    if (profileRef && profileSnap?.exists) {
      const profileData = (profileSnap.data() || {}) as Record<string, unknown>;
      if (isPaid && !profileData.adminDisabled) {
        tx.update(profileRef, {
          paymentConfirmed: true,
          isPublic: true,
          updatedAt: now,
        });
      } else if (!isPaid && profileData.paymentConfirmed) {
        tx.update(profileRef, {
          paymentConfirmed: false,
          updatedAt: now,
        });
      }
    }

    if (publicProfileRef && publicProfileSnap?.exists) {
      const pubData = (publicProfileSnap.data() || {}) as Record<string, unknown>;
      if (isPaid && !pubData.adminDisabled) {
        tx.update(publicProfileRef, {
          paymentConfirmed: true,
          isPublic: true,
          lastPaidOrderId: orderId,
          updatedAt: now,
        });
      } else if (!isPaid) {
        tx.update(publicProfileRef, {
          paymentConfirmed: false,
          lastPaidOrderId: '',
          updatedAt: now,
        });
      }
    }

    return {
      orderId,
      orderNumber: String(orderData.orderNumber || orderId),
      previousPaymentStatus: currentPaymentStatus,
      previousOrderStatus: currentOrderStatus,
      paymentStatus,
      orderStatus: nextOrderStatus,
    };
  });

  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail,
    actorRole,
    action: 'ADMIN_RECONCILE_ORDER_PAYMENT',
    targetCollection: 'orders',
    targetId: orderId,
    details: `Order ${txResult.orderNumber}: paymentStatus ${txResult.previousPaymentStatus} -> ${txResult.paymentStatus}, orderStatus ${txResult.previousOrderStatus} -> ${txResult.orderStatus}. Reason: ${cleanReason}`,
  });

  return {
    orderId: txResult.orderId,
    paymentStatus: txResult.paymentStatus,
    orderStatus: txResult.orderStatus,
  };
});

// 21. adminReconcileProfilePayment (Server-only profile unlock/revoke for verified admin)
export const adminReconcileProfilePayment = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  const data = (req.data || {}) as {
    profileId?: unknown;
    completed?: unknown;
    reference?: unknown;
    reason?: unknown;
  };

  const profileId = assertValidDocId(data.profileId, 'profileId');
  const completed = data.completed === undefined ? true : Boolean(data.completed);
  const reference = typeof data.reference === 'string' ? data.reference.trim().slice(0, 128) : '';
  const reason =
    typeof data.reason === 'string' && data.reason.trim()
      ? data.reason.trim().slice(0, 400)
      : completed
        ? 'Admin profile payment reconciliation'
        : 'Admin revoked profile payment status';

  const profileRef = db.collection('profiles').doc(profileId);
  const completedAt = completed ? new Date().toISOString() : '';

  const outcome = await db.runTransaction(async (tx) => {
    const profileSnap = await tx.get(profileRef);
    if (!profileSnap.exists) {
      throw new HttpsError('not-found', `Profile ${profileId} not found.`);
    }
    const profileData = (profileSnap.data() || {}) as Record<string, unknown>;
    const slug = sanitizeSlug(profileData.slug);
    const pubRef = slug ? db.collection('publicProfiles').doc(slug) : null;
    const pubSnap = pubRef ? await tx.get(pubRef) : null;

    const now = FieldValue.serverTimestamp();
    const nextIsPublic = completed && !profileData.adminDisabled ? true : Boolean(profileData.isPublic);

    tx.update(profileRef, {
      paymentConfirmed: completed,
      paymentCompletedAt: completedAt,
      paymentReference: reference,
      isPublic: nextIsPublic,
      updatedAt: now,
    });

    if (pubRef && pubSnap?.exists) {
      tx.update(pubRef, {
        paymentConfirmed: completed,
        paymentCompletedAt: completedAt,
        isPublic: completed && !pubSnap.data()?.adminDisabled ? true : Boolean(pubSnap.data()?.isPublic),
        updatedAt: now,
      });
    } else if (pubRef) {
      tx.set(pubRef, {
        slug,
        profileId,
        uid: profileData.uid || '',
        profileType: profileData.profileType || 'adult',
        isPublic: nextIsPublic,
        personalInformation: profileData.personalInformation || {},
        socialLinks: Array.isArray(profileData.socialLinks) ? profileData.socialLinks : [],
        customFields: Array.isArray(profileData.customFields) ? profileData.customFields : [],
        themeColor: '#0B1D3A',
        paymentConfirmed: completed,
        paymentCompletedAt: completedAt,
        adminDisabled: Boolean(profileData.adminDisabled),
        adminApproved: Boolean(profileData.adminApproved),
        updatedAt: now,
      });
    }

    return {
      profileId,
      slug,
      previousPaymentConfirmed: Boolean(profileData.paymentConfirmed),
      paymentConfirmed: completed,
      paymentCompletedAt: completedAt,
      paymentReference: reference,
      isPublic: nextIsPublic,
    };
  });

  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail,
    actorRole,
    action: completed ? 'MARK_PROFILE_PAYMENT_COMPLETED' : 'REVOKE_PROFILE_PAYMENT_STATUS',
    targetCollection: 'profiles',
    targetId: profileId,
    details: `/p/${outcome.slug}: paymentConfirmed ${outcome.previousPaymentConfirmed} -> ${completed}${reference ? ` (Ref: ${reference})` : ''}. Reason: ${reason}`,
  });

  return {
    profileId: outcome.profileId,
    slug: outcome.slug,
    paymentConfirmed: outcome.paymentConfirmed,
    paymentCompletedAt: outcome.paymentCompletedAt,
    paymentReference: outcome.paymentReference,
    isPublic: outcome.isPublic,
  };
});

// 22. adminEnsureOrderQr (Admin server-only CUSTOMER_ORDER QR preparation for paid orders)
export const adminEnsureOrderQr = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  const orderId = assertValidDocId((req.data as { orderId?: unknown })?.orderId, 'orderId');

  const orderRef = db.collection('orders').doc(orderId);
  const orderSnap = await orderRef.get();
  if (!orderSnap.exists) {
    throw new HttpsError('not-found', `Order ${orderId} not found.`);
  }
  const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
  const paymentStatus = String(orderData.paymentStatus || '');
  if (paymentStatus !== 'Verified' && paymentStatus !== 'Completed') {
    throw new HttpsError(
      'failed-precondition',
      `Order ${orderId} paymentStatus is "${paymentStatus}". Payment must be Verified or Completed before generating CUSTOMER_ORDER QR artwork.`
    );
  }

  let slug = sanitizeSlug(orderData.profileSlug);
  const profileId = typeof orderData.profileId === 'string' ? orderData.profileId.trim() : '';
  if (!slug && profileId && profileId !== 'shop_cart') {
    const profSnap = await db.collection('profiles').doc(profileId).get();
    if (profSnap.exists) {
      slug = sanitizeSlug(profSnap.data()?.slug);
    }
  }
  if (!slug || slug.length < 3 || slug.length > 64 || !/^[a-z0-9-]+$/.test(slug) || slug === 'undefined' || slug === 'null' || slug === 'shop-cart') {
    throw new HttpsError(
      'failed-precondition',
      `Order ${orderId} is missing a valid linked profileSlug for QR generation.`
    );
  }

  const qrRef = db.collection('qrCodes').doc(orderId);
  const existingQrSnap = await qrRef.get();
  if (existingQrSnap.exists) {
    const existingQr = (existingQrSnap.data() || {}) as Record<string, unknown>;
    const existingTargetUrl = typeof existingQr.targetUrl === 'string' ? existingQr.targetUrl.trim() : '';
    const existingPng = typeof existingQr.pngDataUrl === 'string' ? existingQr.pngDataUrl : '';
    const existingSvg = typeof existingQr.svgContent === 'string' ? existingQr.svgContent : '';
    if (existingTargetUrl && !existingTargetUrl.endsWith('/p/undefined') && existingPng && existingSvg) {
      if (orderData.qrCodeId !== orderId || orderData.printFileReady !== true) {
        await orderRef.update({
          qrCodeId: orderId,
          printFileReady: true,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      return {
        qrCodeId: orderId,
        uid: String(existingQr.uid || orderData.uid || ''),
        orderId,
        printerId: String(existingQr.printerId || orderData.printerId || ''),
        targetUrl: existingTargetUrl,
        svgContent: existingSvg,
        pngDataUrl: existingPng,
        storagePath: String(existingQr.storagePath || `qrCodes/${orderId}/qr.png`),
        format: 'PNG_SVG',
        qrType: String(existingQr.qrType || 'CUSTOMER_ORDER'),
        version: Number(existingQr.version || 1),
        createdBy: String(existingQr.createdBy || req.auth.uid),
        alreadyExists: true,
      };
    }
  }

  const baseUrl = (process.env.APP_URL || 'https://tapnex.in').replace(/\/+$/, '');
  const targetUrl = `${baseUrl}/p/${slug}`;
  const storagePath = `qrCodes/${orderId}/qr.png`;
  const { svgContent, pngDataUrl } = await generateServerQrArtwork({ targetUrl, storagePath });

  const txOutcome = await db.runTransaction(async (tx) => {
    const [latestOrderSnap, latestQrSnap] = await Promise.all([tx.get(orderRef), tx.get(qrRef)]);
    if (!latestOrderSnap.exists) {
      throw new HttpsError('not-found', `Order ${orderId} not found.`);
    }
    const latestOrder = (latestOrderSnap.data() || {}) as Record<string, unknown>;
    const latestPay = String(latestOrder.paymentStatus || '');
    if (latestPay !== 'Verified' && latestPay !== 'Completed') {
      throw new HttpsError(
        'failed-precondition',
        'Order payment must be Verified or Completed before QR generation.'
      );
    }

    const now = FieldValue.serverTimestamp();
    if (latestQrSnap.exists) {
      const existingData = (latestQrSnap.data() || {}) as Record<string, unknown>;
      const existingUrl = typeof existingData.targetUrl === 'string' ? existingData.targetUrl.trim() : '';
      const exPng = typeof existingData.pngDataUrl === 'string' ? existingData.pngDataUrl : '';
      if (existingUrl && !existingUrl.endsWith('/p/undefined') && exPng) {
        if (latestOrder.qrCodeId !== orderId || latestOrder.printFileReady !== true) {
          tx.update(orderRef, {
            qrCodeId: orderId,
            printFileReady: true,
            updatedAt: now,
          });
        }
        return {
          qrCodeId: orderId,
          uid: String(existingData.uid || latestOrder.uid || ''),
          orderId,
          printerId: String(existingData.printerId || latestOrder.printerId || ''),
          targetUrl: existingUrl,
          svgContent: String(existingData.svgContent || svgContent),
          pngDataUrl: exPng,
          storagePath: String(existingData.storagePath || storagePath),
          format: 'PNG_SVG' as const,
          qrType: String(existingData.qrType || 'CUSTOMER_ORDER'),
          version: Number(existingData.version || 1),
          createdBy: String(existingData.createdBy || req.auth!.uid),
          alreadyExists: true,
        };
      }
    }

    const qrDocPayload = {
      qrCodeId: orderId,
      uid: String(latestOrder.uid || ''),
      orderId,
      printerId: typeof latestOrder.printerId === 'string' ? latestOrder.printerId : '',
      targetUrl,
      svgContent,
      pngDataUrl,
      storagePath,
      format: 'PNG_SVG' as const,
      qrType: 'CUSTOMER_ORDER' as const,
      version: 1,
      createdBy: req.auth!.uid,
      createdAt: now,
    };

    tx.set(qrRef, qrDocPayload);
    tx.update(orderRef, {
      qrCodeId: orderId,
      printFileReady: true,
      updatedAt: now,
    });

    return {
      ...qrDocPayload,
      createdAt: new Date().toISOString(),
      alreadyExists: false,
    };
  });

  if (!txOutcome.alreadyExists) {
    await writeAuditLog({
      actorUid: req.auth.uid,
      actorEmail,
      actorRole,
      action: 'GENERATE_ORDER_QR',
      targetCollection: 'qrCodes',
      targetId: orderId,
      details: `Prepared verified print QR for order ${String(orderData.orderNumber || orderId)} (${txOutcome.targetUrl})`,
    });
  }

  return txOutcome;
});

// 23. adminSendDesignToPrint (Server-authoritative direct-to-print order + QR for verified paid orders or explicit complimentary runs)
export const adminSendDesignToPrint = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  const data = (req.data || {}) as {
    designId?: unknown;
    orderId?: unknown;
    printerId?: unknown;
    initialOrderStatus?: unknown;
    cardType?: unknown;
    quantity?: unknown;
    markPaymentCompleted?: unknown;
    complimentary?: unknown;
    complimentaryReason?: unknown;
    shippingAddress?: Record<string, unknown>;
    notes?: unknown;
  };

  if (data.markPaymentCompleted !== undefined) {
    throw new HttpsError(
      'invalid-argument',
      'markPaymentCompleted is no longer supported; use adminReconcileOrderPayment to verify payments or pass complimentary=true with complimentaryReason for unpaid complimentary runs.'
    );
  }

  const designId = assertValidDocId(data.designId, 'designId');
  const existingOrderId =
    typeof data.orderId === 'string' && data.orderId.trim()
      ? assertValidDocId(data.orderId, 'orderId')
      : '';
  const printerId = assertValidDocId(data.printerId || 'admin_inhouse', 'printerId');
  const initialOrderStatus =
    typeof data.initialOrderStatus === 'string' && data.initialOrderStatus.trim()
      ? data.initialOrderStatus.trim()
      : 'Assigned to Printer';
  if (!ALL_ORDER_STATUSES.has(initialOrderStatus) || initialOrderStatus === 'Payment Successful' || initialOrderStatus === 'Refunded') {
    throw new HttpsError('invalid-argument', `Invalid initialOrderStatus "${initialOrderStatus}".`);
  }

  const quantity = Number(data.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 500) {
    throw new HttpsError('invalid-argument', 'Quantity must be an integer between 1 and 500.');
  }

  const complimentary = data.complimentary === true;
  const complimentaryReason =
    typeof data.complimentaryReason === 'string' ? data.complimentaryReason.trim().slice(0, 500) : '';
  if (data.complimentary !== undefined && typeof data.complimentary !== 'boolean') {
    throw new HttpsError('invalid-argument', 'complimentary must be a boolean.');
  }

  const rawAddr = (data.shippingAddress || {}) as Record<string, unknown>;
  const shippingAddress = {
    fullName: String(rawAddr.fullName || '').trim().slice(0, 120),
    mobile: String(rawAddr.mobile || '').trim().slice(0, 30),
    email: String(rawAddr.email || '').trim().slice(0, 254),
    addressLine1: String(rawAddr.addressLine1 || '').trim().slice(0, 300),
    addressLine2: String(rawAddr.addressLine2 || '').trim().slice(0, 300),
    city: String(rawAddr.city || '').trim().slice(0, 100),
    state: String(rawAddr.state || 'Maharashtra').trim().slice(0, 100),
    pinCode: String(rawAddr.pinCode || '').trim().slice(0, 20),
    country: String(rawAddr.country || 'India').trim().slice(0, 80),
  };
  if (!shippingAddress.fullName || !shippingAddress.mobile || !shippingAddress.email || !shippingAddress.addressLine1 || !shippingAddress.city || !shippingAddress.pinCode) {
    throw new HttpsError('invalid-argument', 'Complete recipient shippingAddress is required.');
  }
  const notes = typeof data.notes === 'string' ? data.notes.trim().slice(0, 2000) : undefined;

  if (printerId !== 'admin_inhouse') {
    const printerSnap = await db.collection('printers').doc(printerId).get();
    if (!printerSnap.exists || printerSnap.data()?.status !== 'Active') {
      throw new HttpsError('failed-precondition', `Printer ${printerId} is not active.`);
    }
  }

  const designSnap = await db.collection('cardDesigns').doc(designId).get();
  if (!designSnap.exists) {
    throw new HttpsError('not-found', `Card design cardDesigns/${designId} not found.`);
  }
  const designData = (designSnap.data() || {}) as Record<string, unknown>;
  if (designData.approved !== true) {
    throw new HttpsError('failed-precondition', `Card design ${designId} must be approved before sending to print.`);
  }
  const ownerUid = String(designData.uid || '').trim();
  const profileId = String(designData.profileId || '').trim();
  const templateId = String(designData.templateId || '').trim();
  if (!ownerUid || !profileId || !templateId) {
    throw new HttpsError('failed-precondition', `Card design ${designId} is missing uid, profileId, or templateId.`);
  }

  let existingOrderData: Record<string, unknown> | null = null;
  if (existingOrderId) {
    const ordSnap = await db.collection('orders').doc(existingOrderId).get();
    if (!ordSnap.exists) {
      throw new HttpsError('not-found', `Existing order ${existingOrderId} not found.`);
    }
    existingOrderData = (ordSnap.data() || {}) as Record<string, unknown>;
    if (existingOrderData.uid !== ownerUid) {
      throw new HttpsError('failed-precondition', 'Existing order owner does not match card design owner.');
    }
  }

  const alreadyPaid =
    existingOrderData?.paymentStatus === 'Verified' ||
    existingOrderData?.paymentStatus === 'Completed';

  if (alreadyPaid && complimentary) {
    throw new HttpsError(
      'invalid-argument',
      'Order already has a verified payment and cannot be dispatched as complimentary.'
    );
  }
  if (!alreadyPaid) {
    if (!complimentary) {
      throw new HttpsError(
        'failed-precondition',
        'Order payment is not verified. Verify payment via adminReconcileOrderPayment first, or explicitly send as complimentary=true with complimentaryReason.'
      );
    }
    if (complimentaryReason.length < 3) {
      throw new HttpsError(
        'invalid-argument',
        'complimentaryReason (at least 3 characters) is required for complimentary unpaid print jobs.'
      );
    }
  }

  const [tplSnap, settingsSnap, profSnap] = await Promise.all([
    db.collection('cardTemplates').doc(templateId).get(),
    db.collection('appSettings').doc('global').get(),
    db.collection('profiles').doc(profileId).get(),
  ]);

  if (!tplSnap.exists) {
    throw new HttpsError('failed-precondition', `Missing authoritative template cardTemplates/${templateId}.`);
  }
  const tpl = (tplSnap.data() || {}) as Record<string, unknown>;
  if (!settingsSnap.exists) {
    throw new HttpsError('failed-precondition', 'Missing authoritative pricing settings appSettings/global.');
  }
  const settingsData = (settingsSnap.data() || {}) as Record<string, unknown>;
  const taxRatePercent = typeof settingsData.taxRatePercent === 'number' && Number.isFinite(settingsData.taxRatePercent) ? settingsData.taxRatePercent : 18;
  const shippingFeeInr = typeof settingsData.shippingFeeInr === 'number' && Number.isFinite(settingsData.shippingFeeInr) ? settingsData.shippingFeeInr : 0;

  let cardTechnology: 'qr_only' | 'qr_smart' = 'qr_smart';
  if (designData.cardTechnology === 'qr_only' || designData.cardTechnology === 'qr_smart') {
    cardTechnology = designData.cardTechnology;
  } else {
    const front = designData.frontDesign as { showNfcIcon?: unknown } | undefined;
    if (front?.showNfcIcon === false) cardTechnology = 'qr_only';
  }

  const isFixedPack =
    tpl.pricingMode === 'fixed_pack' ||
    (tpl.pricingMode !== 'card_tiers' && FIXED_PACK_TEMPLATE_IDS.has(templateId));
  let unitPriceInr = 0;
  if (isFixedPack) {
    if (typeof tpl.priceInr !== 'number' || !Number.isFinite(tpl.priceInr) || tpl.priceInr <= 0) {
      throw new HttpsError('failed-precondition', `Missing priceInr on fixed_pack template cardTemplates/${templateId}.`);
    }
    unitPriceInr = tpl.priceInr;
  } else {
    const overridePrice =
      cardTechnology === 'qr_only' ? tpl.qrOnlyPriceInr : tpl.qrSmartPriceInr;
    if (typeof overridePrice === 'number' && Number.isFinite(overridePrice) && overridePrice > 0) {
      unitPriceInr = overridePrice;
    } else {
      let designTier: 'minimal' | 'designer' | null = null;
      if (tpl.designTier === 'minimal' || tpl.designTier === 'designer') {
        designTier = tpl.designTier;
      } else if (MINIMAL_TEMPLATE_IDS.has(templateId)) {
        designTier = 'minimal';
      } else if (typeof tpl.category === 'string' && tpl.category.trim().length > 0) {
        const lowerCat = tpl.category.toLowerCase();
        designTier = lowerCat.includes('minimal') || lowerCat.includes('custom upload') ? 'minimal' : 'designer';
      }
      if (!designTier) {
        throw new HttpsError('failed-precondition', `Missing designTier on cardTemplates/${templateId}.`);
      }
      unitPriceInr = CARD_TIER_PRICING[designTier][cardTechnology];
    }
  }

  const finalQuantity = alreadyPaid && typeof existingOrderData?.quantity === 'number'
    ? existingOrderData.quantity
    : quantity;
  const subtotal = alreadyPaid && typeof existingOrderData?.subtotal === 'number'
    ? existingOrderData.subtotal
    : Math.round(unitPriceInr * finalQuantity * 100) / 100;
  const tax = alreadyPaid && typeof existingOrderData?.tax === 'number'
    ? existingOrderData.tax
    : Math.round((subtotal * taxRatePercent) / 100);
  const shipping = alreadyPaid && typeof existingOrderData?.shipping === 'number'
    ? existingOrderData.shipping
    : (subtotal > 0 ? Math.round(shippingFeeInr * 100) / 100 : 0);
  const total = alreadyPaid && typeof existingOrderData?.total === 'number'
    ? existingOrderData.total
    : Math.round((subtotal + tax + shipping) * 100) / 100;

  const isPaid = alreadyPaid;
  const effectivePaymentStatus = isPaid
    ? String(existingOrderData!.paymentStatus)
    : 'Pending';
  const effectiveNotes = !isPaid
    ? `[COMPLIMENTARY: ${complimentaryReason}]${notes ? ` ${notes}` : ''}`.slice(0, 2000)
    : notes;

  const resolvedOrderId = existingOrderId || `ord_${Date.now()}`;
  const resolvedOrderNumber =
    (typeof existingOrderData?.orderNumber === 'string' && existingOrderData.orderNumber) ||
    `TNX-${new Date().getFullYear()}-${String(Math.floor(100000 + Math.random() * 900000))}`;
  const resolvedCardType =
    (typeof data.cardType === 'string' && data.cardType.trim().slice(0, 80)) ||
    (typeof tpl.cardType === 'string' && tpl.cardType) ||
    (cardTechnology === 'qr_only' ? 'QR Only Card' : 'Matte PVC SMART');

  const slug = sanitizeSlug(
    (profSnap.exists ? profSnap.data()?.slug : '') || existingOrderData?.profileSlug || ''
  );
  if (!slug || slug.length < 3) {
    throw new HttpsError('failed-precondition', `Linked profile ${profileId} does not have a valid public slug.`);
  }

  const baseUrl = (process.env.APP_URL || 'https://tapnex.in').replace(/\/+$/, '');
  const targetUrl = `${baseUrl}/p/${slug}`;
  const qrRef = db.collection('qrCodes').doc(resolvedOrderId);
  const existingQrSnap = await qrRef.get();
  const needsFreshQr =
    !existingQrSnap.exists ||
    !existingQrSnap.data()?.pngDataUrl ||
    !existingQrSnap.data()?.svgContent ||
    String(existingQrSnap.data()?.targetUrl || '').endsWith('/p/undefined');

  const storagePath = `qrCodes/${resolvedOrderId}/qr.png`;
  const generatedArt = needsFreshQr ? await generateServerQrArtwork({ targetUrl, storagePath }) : null;
  const resolvedQrType = isPaid ? 'CUSTOMER_ORDER' : 'ADMIN_CUSTOM';

  const orderRef = db.collection('orders').doc(resolvedOrderId);
  const designRef = db.collection('cardDesigns').doc(designId);
  const profileRef = db.collection('profiles').doc(profileId);
  const pubProfileRef = db.collection('publicProfiles').doc(slug);

  const txResult = await db.runTransaction(async (tx) => {
    const [curOrderSnap, curQrSnap, curProfSnap, curPubSnap] = await Promise.all([
      tx.get(orderRef),
      tx.get(qrRef),
      tx.get(profileRef),
      tx.get(pubProfileRef),
    ]);

    const now = FieldValue.serverTimestamp();
    let finalQrRecord: Record<string, unknown>;

    if (curQrSnap.exists && !needsFreshQr) {
      const existingQrData = (curQrSnap.data() || {}) as Record<string, unknown>;
      tx.update(qrRef, {
        printerId,
        qrType: resolvedQrType,
      });
      finalQrRecord = {
        ...existingQrData,
        printerId,
        qrType: resolvedQrType,
      };
    } else {
      finalQrRecord = {
        qrCodeId: resolvedOrderId,
        uid: ownerUid,
        orderId: resolvedOrderId,
        printerId,
        targetUrl,
        svgContent: generatedArt!.svgContent,
        pngDataUrl: generatedArt!.pngDataUrl,
        storagePath,
        format: 'PNG_SVG',
        qrType: resolvedQrType,
        version: 1,
        createdBy: req.auth!.uid,
        createdAt: now,
      };
      tx.set(qrRef, finalQrRecord);
    }

    if (curOrderSnap.exists) {
      const curOrderData = (curOrderSnap.data() || {}) as Record<string, unknown>;
      const curPaid =
        curOrderData.paymentStatus === 'Verified' ||
        curOrderData.paymentStatus === 'Completed';
      if (isPaid && !curPaid) {
        throw new HttpsError('failed-precondition', 'Order payment status changed before transaction completed.');
      }
      if (!isPaid && curPaid) {
        throw new HttpsError('failed-precondition', 'Order was paid before complimentary dispatch completed.');
      }
      tx.update(orderRef, {
        printerId,
        quantity: finalQuantity,
        cardType: resolvedCardType,
        subtotal,
        tax,
        shipping,
        total,
        paymentStatus: effectivePaymentStatus,
        orderStatus: initialOrderStatus,
        shippingAddress,
        qrCodeId: resolvedOrderId,
        printFileReady: true,
        ...(!isPaid ? { complimentary: true, complimentaryReason } : {}),
        ...(effectiveNotes !== undefined ? { internalNotes: effectiveNotes } : {}),
        updatedAt: now,
      });
    } else {
      tx.set(orderRef, {
        orderId: resolvedOrderId,
        orderNumber: resolvedOrderNumber,
        uid: ownerUid,
        profileId,
        profileSlug: slug,
        designId,
        orderSource: 'studio',
        printerId,
        quantity: finalQuantity,
        cardType: resolvedCardType,
        subtotal,
        tax,
        shipping,
        total,
        currency: 'INR',
        paymentStatus: effectivePaymentStatus,
        orderStatus: initialOrderStatus,
        shippingAddress,
        qrCodeId: resolvedOrderId,
        printFileReady: true,
        ...(!isPaid ? { complimentary: true, complimentaryReason } : {}),
        ...(effectiveNotes ? { internalNotes: effectiveNotes } : {}),
        createdAt: now,
        updatedAt: now,
      });
    }

    tx.update(designRef, {
      approved: true,
      locked: true,
      orderId: resolvedOrderId,
      updatedAt: now,
    });

    if (isPaid) {
      if (curProfSnap.exists && !curProfSnap.data()?.adminDisabled) {
        tx.update(profileRef, {
          paymentConfirmed: true,
          isPublic: true,
          updatedAt: now,
        });
      }
      if (curPubSnap.exists && !curPubSnap.data()?.adminDisabled) {
        tx.update(pubProfileRef, {
          paymentConfirmed: true,
          isPublic: true,
          lastPaidOrderId: resolvedOrderId,
          updatedAt: now,
        });
      }
    }

    return {
      orderId: resolvedOrderId,
      orderNumber: resolvedOrderNumber,
      complimentary: !isPaid,
      paymentStatus: effectivePaymentStatus,
      qrRecord: {
        ...finalQrRecord,
        createdAt: new Date().toISOString(),
      },
    };
  });

  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail,
    actorRole,
    action: isPaid ? 'SEND_DESIGN_TO_PRINT' : 'SEND_COMPLIMENTARY_PRINT',
    targetCollection: 'orders',
    targetId: resolvedOrderId,
    details: isPaid
      ? `Sent paid design ${designId} (${resolvedOrderNumber}) to print [${printerId}] status=${initialOrderStatus}, payment=${effectivePaymentStatus}, total=${total}`
      : `Sent complimentary unpaid design ${designId} (${resolvedOrderNumber}) to print [${printerId}] status=${initialOrderStatus}, payment=Pending, reason="${complimentaryReason}"`,
  });

  return txResult;
});

const ALLOWED_TRANSACTIONAL_TEMPLATES = new Set([
  'welcome',
  'email_verification',
  'password_reset',
  'order_confirmation',
  'payment_success',
  'payment_failure',
  'design_approved',
  'printer_assigned',
  'printing_started',
  'dispatched',
  'delivered',
  'order_cancelled',
  'refund_notification',
  'admin_new_order',
  'test_email',
]);

const ORDER_SCOPED_EMAIL_TEMPLATES = new Set([
  'order_confirmation',
  'payment_success',
  'payment_failure',
  'printer_assigned',
  'printing_started',
  'dispatched',
  'delivered',
  'order_cancelled',
  'refund_notification',
]);

const PRINTER_ALLOWED_EMAIL_TEMPLATES = new Set([
  'printing_started',
  'dispatched',
  'delivered',
]);

function escapeEmailHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeEmailHeaderText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim();
}

function isValidEmailAddress(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 254 || /[\r\n\0]/.test(trimmed)) {
    return false;
  }
  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmed);
}

function resolveResendFromAddress(rawEnv?: string): { valid: boolean; from: string } {
  const defaultFrom = 'TapNex <orders@tapnex.in>';
  if (!rawEnv || !rawEnv.trim()) {
    return { valid: true, from: defaultFrom };
  }
  const trimmed = rawEnv.replace(/[\r\n\0]+/g, '').trim();
  if (isValidEmailAddress(trimmed)) {
    return { valid: true, from: trimmed };
  }
  const namedMatch = trimmed.match(/^([^<>]+)<([^<>]+)>$/);
  if (namedMatch) {
    const displayName = namedMatch[1].trim();
    const emailPart = namedMatch[2].trim();
    if (displayName && isValidEmailAddress(emailPart)) {
      return { valid: true, from: `${displayName} <${emailPart}>` };
    }
  }
  return { valid: false, from: '' };
}

function normalizeOptionalTrackingUrl(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || trimmed.length > 2048) return '';
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

function buildTrackingCtaHtml(rawUrl: unknown): string {
  const validTrackingUrl = normalizeOptionalTrackingUrl(rawUrl);
  if (!validTrackingUrl) return '';
  return `<div style="margin:20px 0;">
        <a href="${escapeEmailHtml(validTrackingUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;background:#7C3AED;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;border-radius:10px;">Track Your Order</a>
      </div>`;
}

function sanitizeEmailErrorMessage(raw: unknown, secretToMask?: string): string {
  let msg = String(raw ?? 'Email delivery failed.').replace(/[\r\n]+/g, ' ').trim();
  if (secretToMask && secretToMask.trim()) {
    msg = msg.split(secretToMask.trim()).join('[REDACTED]');
  }
  msg = msg.replace(/re_[a-zA-Z0-9_-]{8,}/g, '[REDACTED]');
  if (!msg) return 'Email delivery failed.';
  return msg.length > 260 ? `${msg.slice(0, 257)}...` : msg;
}

function wrapTapNexEmailShell(params: {
  heading: string;
  subtitle?: string;
  bodyHtml: string;
}): string {
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;margin:0 auto;padding:24px;background:#F7F5FD;">
      <div style="background:#ffffff;border:1px solid #E9E4F5;border-radius:16px;overflow:hidden;">
        <div style="background:linear-gradient(135deg,#18122B 0%,#311B6B 100%);padding:20px 24px;">
          <div style="font-size:20px;font-weight:700;color:#ffffff;letter-spacing:0.2px;">TapNex</div>
          <div style="font-size:12px;color:#D8CCFF;margin-top:4px;">${escapeEmailHtml(params.subtitle || 'Smart NFC & QR Business Cards')}</div>
        </div>
        <div style="padding:24px;color:#18142C;font-size:14px;line-height:1.6;">
          <h2 style="margin:0 0 12px;font-size:18px;color:#18122B;">${escapeEmailHtml(params.heading)}</h2>
          ${params.bodyHtml}
        </div>
        <div style="padding:16px 24px;background:#FAF9FE;font-size:12px;color:#64607D;border-top:1px solid #E9E4F5;">
          TapNex Digital Identity Platform · Need help? Visit your TapNex portal.
        </div>
      </div>
    </div>`;
}

function buildDispatchedEmailContent(params: {
  customerName: string;
  orderNumber: string;
  orderId: string;
  courierName: string;
  trackingNumber: string;
  dispatchDate: string;
  trackingUrl?: string;
}): { subject: string; html: string } {
  const safeCustomerName = escapeEmailHtml(params.customerName || 'Valued Customer');
  const displayOrder = params.orderNumber || params.orderId;
  const safeOrderDisplay = escapeEmailHtml(displayOrder);
  const safeOrderId = escapeEmailHtml(params.orderId);
  const safeCourier = escapeEmailHtml(params.courierName);
  const safeTracking = escapeEmailHtml(params.trackingNumber);
  const safeDispatchDate = escapeEmailHtml(params.dispatchDate);
  const trackingCtaHtml = buildTrackingCtaHtml(params.trackingUrl);

  const orderIdRow =
    params.orderId && params.orderNumber && params.orderId !== params.orderNumber
      ? `<tr><td style="padding:10px 14px;font-size:13px;color:#64607D;border-bottom:1px solid #E9E4F5;">Order Reference</td><td style="padding:10px 14px;font-size:13px;font-family:monospace;color:#18142C;border-bottom:1px solid #E9E4F5;">${safeOrderId}</td></tr>`
      : '';

  return {
    subject: 'Your TapNex Order Has Been Dispatched!',
    html: wrapTapNexEmailShell({
      heading: 'Your TapNex Order Has Been Dispatched!',
      bodyHtml: `
        <p style="margin:0 0 12px;">Dear ${safeCustomerName},</p>
        <p style="margin:0 0 18px;">Great news! Your TapNex smart card order has been handed over to our courier partner and is now on its way.</p>
        <table role="presentation" style="width:100%;border-collapse:collapse;background:#FAF9FE;border:1px solid #E9E4F5;border-radius:12px;margin-bottom:20px;">
          <tr><td style="padding:10px 14px;font-size:13px;color:#64607D;border-bottom:1px solid #E9E4F5;">Order ID</td><td style="padding:10px 14px;font-size:13px;font-weight:600;color:#18142C;border-bottom:1px solid #E9E4F5;">${safeOrderDisplay}</td></tr>
          ${orderIdRow}
          <tr><td style="padding:10px 14px;font-size:13px;color:#64607D;border-bottom:1px solid #E9E4F5;">Courier Partner</td><td style="padding:10px 14px;font-size:13px;font-weight:600;color:#18142C;border-bottom:1px solid #E9E4F5;">${safeCourier}</td></tr>
          <tr><td style="padding:10px 14px;font-size:13px;color:#64607D;border-bottom:1px solid #E9E4F5;">Tracking Number</td><td style="padding:10px 14px;font-size:13px;font-weight:600;font-family:monospace;color:#18142C;border-bottom:1px solid #E9E4F5;">${safeTracking}</td></tr>
          <tr><td style="padding:10px 14px;font-size:13px;color:#64607D;">Dispatch Date</td><td style="padding:10px 14px;font-size:13px;font-weight:600;color:#18142C;">${safeDispatchDate}</td></tr>
        </table>
        ${trackingCtaHtml}
        <p style="margin:16px 0 0;font-size:13px;color:#64607D;">Expected delivery within 10–15 days across India. Once delivered, tap your smart card against any compatible smartphone or scan the QR code to share your digital profile.</p>
      `,
    }),
  };
}

function buildStandardTransactionalEmailContent(params: {
  templateId: string;
  customerName: string;
  orderNumber: string;
  orderId: string;
  amount: string;
  designId?: string;
}): { subject: string; html: string } {
  const safeName = escapeEmailHtml(params.customerName || 'Valued Customer');
  const safeOrder = escapeEmailHtml(params.orderNumber || params.orderId || 'TapNex Order');
  const safeAmount = escapeEmailHtml(params.amount || '');
  const safeDesignId = escapeEmailHtml(params.designId || '');

  switch (params.templateId) {
    case 'welcome':
      return {
        subject: 'Welcome to TapNex Smart Business Cards',
        html: `<div style="font-family:sans-serif;max-width:600px;margin:auto;padding:24px;border:1px solid #E9E4F5;border-radius:12px;"><h2 style="color:#18142C;">Welcome to TapNex</h2><p>Dear ${safeName},</p><p>Your digital identity workspace is ready. Complete your profile and design your 85.6 × 54 mm SMART business card.</p></div>`,
      };
    case 'email_verification':
      return {
        subject: 'Verify Your TapNex Account Email',
        html: '<div style="font-family:sans-serif;max-width:600px;margin:auto;padding:24px;"><h2 style="color:#18142C;">Verify Your Email</h2><p>Please click the verification link sent by Firebase Authentication to activate your account.</p></div>',
      };
    case 'password_reset':
      return {
        subject: 'Reset Your TapNex Password',
        html: '<div style="font-family:sans-serif;max-width:600px;margin:auto;padding:24px;"><h2 style="color:#18142C;">Password Reset Request</h2><p>Follow the secure reset link sent to your email address.</p></div>',
      };
    case 'admin_new_order':
      return {
        subject: `New Paid Order Received: ${params.orderNumber || params.orderId}`,
        html: wrapTapNexEmailShell({
          heading: 'New Verified Order',
          bodyHtml: `<p style="margin:0 0 12px;">Order <strong>${safeOrder}</strong> (${safeAmount ? `₹${safeAmount}` : 'amount unavailable'}) is awaiting printer assignment in the Admin Portal.</p>`,
        }),
      };
    case 'order_confirmation':
      return {
        subject: `Your Smart Business Card Order Is Confirmed! (${params.orderNumber || params.orderId})`,
        html: wrapTapNexEmailShell({
          heading: 'Your Smart Business Card Order Is Confirmed!',
          bodyHtml: `
            <p style="margin:0 0 12px;">Dear ${safeName},</p>
            <p style="margin:0 0 12px;">Thank you for ordering with TapNex. Your personalized smart card order <strong>${safeOrder}</strong>${safeAmount ? ` (₹${safeAmount})` : ''} has been confirmed and queued for production.</p>
            <p style="margin:0 0 12px;"><strong>Expected delivery:</strong> 10–15 days within India.</p>
            <p style="margin:0;color:#64607D;">Log in to your TapNex Customer Portal anytime to view your live 12-step fulfilment timeline.</p>
          `,
        }),
      };
    case 'payment_success':
      return {
        subject: `Payment Verified for Order ${params.orderNumber || params.orderId}`,
        html: wrapTapNexEmailShell({
          heading: 'Payment Verified & Received',
          bodyHtml: `
            <p style="margin:0 0 12px;">Dear ${safeName},</p>
            <p style="margin:0 0 12px;">We have verified your payment${safeAmount ? ` of <strong>₹${safeAmount}</strong>` : ''} for order <strong>${safeOrder}</strong>.</p>
            <p style="margin:0;color:#64607D;">Your digital profile and verified QR artwork are now unlocked and ready for print fulfilment.</p>
          `,
        }),
      };
    case 'payment_failure':
      return {
        subject: `Payment Action Required for Order ${params.orderNumber || params.orderId}`,
        html: wrapTapNexEmailShell({
          heading: 'Payment Could Not Be Completed',
          bodyHtml: `
            <p style="margin:0 0 12px;">Dear ${safeName},</p>
            <p style="margin:0 0 12px;">Your payment attempt for order <strong>${safeOrder}</strong> was not completed or marked unsuccessful.</p>
            <p style="margin:0;color:#64607D;">You can safely retry checkout from your TapNex Customer Portal or contact support for assistance.</p>
          `,
        }),
      };
    case 'design_approved':
      return {
        subject: `Your TapNex Card Design Is Approved (${params.orderNumber || params.designId || 'Ready'})`,
        html: wrapTapNexEmailShell({
          heading: 'Card Design Approved for Production',
          bodyHtml: `
            <p style="margin:0 0 12px;">Dear ${safeName},</p>
            <p style="margin:0 0 12px;">Your 85.6 × 54 mm smart business card layout${safeDesignId ? ` (<span style="font-family:monospace;">${safeDesignId}</span>)` : ''} is approved and locked for 300 DPI production${params.orderNumber ? ` on order <strong>${safeOrder}</strong>` : ''}.</p>
            <p style="margin:0;color:#64607D;">We will notify you by email as printing and dispatch progress.</p>
          `,
        }),
      };
    case 'printer_assigned':
      return {
        subject: `New Print Job Assigned: ${params.orderNumber || params.orderId}`,
        html: wrapTapNexEmailShell({
          heading: 'New Print Job Assigned',
          subtitle: 'TapNex Print Partner Network',
          bodyHtml: `
            <p style="margin:0 0 12px;">Order <strong>${safeOrder}</strong> has been assigned to your facility in the TapNex Printer Portal.</p>
            <p style="margin:0;color:#64607D;">Please sign in to download the 300 DPI print-ready PDF and verified QR code, then update each fulfilment step.</p>
          `,
        }),
      };
    case 'printing_started':
      return {
        subject: `Your TapNex Smart Card Is Now Printing (${params.orderNumber || params.orderId})`,
        html: wrapTapNexEmailShell({
          heading: 'Printing & Smart Encoding Started',
          bodyHtml: `
            <p style="margin:0 0 12px;">Dear ${safeName},</p>
            <p style="margin:0 0 12px;">Our production team has started printing and encoding your personalized smart card for order <strong>${safeOrder}</strong>.</p>
            <p style="margin:0;color:#64607D;">You will receive tracking details via email as soon as your package is dispatched.</p>
          `,
        }),
      };
    case 'delivered':
      return {
        subject: `Delivered: Your TapNex Smart Card (${params.orderNumber || params.orderId})`,
        html: wrapTapNexEmailShell({
          heading: 'Your TapNex Smart Card Has Been Delivered!',
          bodyHtml: `
            <p style="margin:0 0 12px;">Dear ${safeName},</p>
            <p style="margin:0 0 12px;">Order <strong>${safeOrder}</strong> has been marked delivered.</p>
            <p style="margin:0;color:#64607D;">Tap your smart card against any compatible smartphone or scan the printed QR code to share your live digital profile anytime.</p>
          `,
        }),
      };
    case 'order_cancelled':
      return {
        subject: `Order Cancelled (${params.orderNumber || params.orderId})`,
        html: wrapTapNexEmailShell({
          heading: 'Order Cancelled',
          bodyHtml: `
            <p style="margin:0 0 12px;">Dear ${safeName},</p>
            <p style="margin:0 0 12px;">Your TapNex order <strong>${safeOrder}</strong> has been cancelled.</p>
            <p style="margin:0;color:#64607D;">If a refund applies or you need help placing a new order, please check your Customer Portal or contact support.</p>
          `,
        }),
      };
    case 'refund_notification':
      return {
        subject: `Refund Initiated for Order ${params.orderNumber || params.orderId}`,
        html: wrapTapNexEmailShell({
          heading: 'Refund Initiated',
          bodyHtml: `
            <p style="margin:0 0 12px;">Dear ${safeName},</p>
            <p style="margin:0 0 12px;">A refund${safeAmount ? ` of <strong>₹${safeAmount}</strong>` : ''} for order <strong>${safeOrder}</strong> has been initiated and your order has been updated.</p>
            <p style="margin:0;color:#64607D;">Bank settlement typically completes within 5–7 business days depending on your payment method.</p>
          `,
        }),
      };
    case 'test_email':
      return {
        subject: 'TapNex Resend Email Configuration Test',
        html: wrapTapNexEmailShell({
          heading: 'Resend Transactional Email Is Working',
          bodyHtml: `
            <p style="margin:0 0 12px;">Hello ${safeName},</p>
            <p style="margin:0 0 12px;">This test email confirms that TapNex Cloud Functions can authenticate with Resend and deliver customer emails.</p>
            <p style="margin:0;color:#64607D;">Customer confirmation, printing, dispatch, delivery, cancellation, and refund notifications are active.</p>
          `,
        }),
      };
    default:
      return {
        subject: `TapNex Notification (${params.orderNumber || params.templateId})`,
        html: wrapTapNexEmailShell({
          heading: 'TapNex Order & Account Update',
          bodyHtml: `
            <p style="margin:0 0 12px;">Dear ${safeName},</p>
            <p style="margin:0;">There is an update on your TapNex account${params.orderNumber ? ` for order <strong>${safeOrder}</strong>` : ''} (${escapeEmailHtml(params.templateId)}).</p>
          `,
        }),
      };
  }
}

type EmailTemplateReplacementValues = Record<string, string>;

function renderEmailTemplateSubject(
  template: string,
  values: EmailTemplateReplacementValues
): string {
  const rendered = template.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (_match, key: string) =>
    sanitizeEmailHeaderText(values[key] || '')
  );
  return sanitizeEmailHeaderText(rendered).slice(0, 300);
}

function renderEmailTemplateHtml(
  template: string,
  values: EmailTemplateReplacementValues
): string {
  return template.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const value = values[key] || '';
    // This placeholder is created exclusively by buildTrackingCtaHtml(), which
    // validates the URL and HTML-escapes its attribute value. All other values
    // are escaped as text before insertion into the administrator-authored HTML.
    return key === 'TRACKING_CTA' ? value : escapeEmailHtml(value);
  });
}

async function resolveTransactionalEmailContent(params: {
  templateId: string;
  values: EmailTemplateReplacementValues;
  fallback: { subject: string; html: string };
}): Promise<{ subject: string; html: string }> {
  try {
    const templateSnap = await db.collection('emailTemplates').doc(params.templateId).get();
    if (!templateSnap.exists) return params.fallback;

    const templateData = (templateSnap.data() || {}) as Record<string, unknown>;
    const subjectTemplate = typeof templateData.subject === 'string' ? templateData.subject.trim() : '';
    const htmlTemplate = typeof templateData.htmlBody === 'string' ? templateData.htmlBody.trim() : '';

    // Ignore malformed or unexpectedly large stored templates and use the
    // server-generated fallback instead of failing a transactional email.
    if (
      !subjectTemplate ||
      !htmlTemplate ||
      subjectTemplate.length > 500 ||
      htmlTemplate.length > 200_000
    ) {
      return params.fallback;
    }

    const subject = renderEmailTemplateSubject(subjectTemplate, params.values);
    const html = renderEmailTemplateHtml(htmlTemplate, params.values);
    if (!subject || !html) return params.fallback;
    return { subject, html };
  } catch {
    // Firestore template reads must never block delivery; retain the secure
    // server-generated template whenever the custom template is unavailable.
    return params.fallback;
  }
}

async function logEmailNotification(params: {
  orderId: string | null;
  uid: string;
  recipientEmail: string;
  templateId: string;
  subject: string;
  deliveryStatus: 'Sent' | 'ConfigRequired' | 'Failed';
  resendMessageId?: string | null;
  error?: string | null;
}): Promise<string> {
  const notifRef = db.collection('notifications').doc();
  const statusSummary =
    params.deliveryStatus === 'Sent'
      ? 'Sent via Resend'
      : params.deliveryStatus === 'ConfigRequired'
        ? 'Resend API key required'
        : `Failed (${params.error || 'Delivery error'})`;
  await notifRef.set({
    notificationId: notifRef.id,
    orderId: params.orderId,
    uid: params.uid,
    recipientEmail: params.recipientEmail,
    templateId: params.templateId,
    title: params.subject.slice(0, 150) || 'TapNex Email Notification',
    message: `Email notification (${params.templateId}) -> ${params.recipientEmail || 'unknown'} [${statusSummary}]`.slice(
      0,
      950
    ),
    channel: 'email',
    deliveryStatus: params.deliveryStatus,
    resendMessageId: params.resendMessageId || null,
    error: params.error || null,
    createdAt: FieldValue.serverTimestamp(),
  });
  return notifRef.id;
}

// 14. sendTransactionalEmail
export const sendTransactionalEmail = onCall({ secrets: [resendApiKey] }, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['USER', 'PRINTER', 'ADMIN', 'SUPERADMIN']);

  const payload = (req.data || {}) as {
    orderId?: unknown;
    uid?: unknown;
    templateId?: unknown;
    variables?: Record<string, unknown>;
    to?: unknown;
  };

  const templateId = typeof payload.templateId === 'string' ? payload.templateId.trim() : '';
  if (!templateId || !ALLOWED_TRANSACTIONAL_TEMPLATES.has(templateId)) {
    throw new HttpsError('invalid-argument', 'A valid transactional email templateId is required.');
  }

  const rawVariables =
    payload.variables && typeof payload.variables === 'object' ? payload.variables : {};

  let resolvedOrderId: string | null = null;
  let recipientUid = req.auth.uid;
  let recipientEmail = '';
  // Content is always generated server-side from the approved template or
  // the server fallback. Client-supplied subject/html fields are intentionally ignored.
  let resolvedSubject = '';
  let resolvedHtml = '';

  if (ORDER_SCOPED_EMAIL_TEMPLATES.has(templateId) || payload.orderId !== undefined) {
    const orderId = assertValidDocId(payload.orderId, 'orderId');
    resolvedOrderId = orderId;
    const orderSnap = await db.collection('orders').doc(orderId).get();
    if (!orderSnap.exists) {
      throw new HttpsError('not-found', `Order ${orderId} not found.`);
    }
    const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
    const orderUid = typeof orderData.uid === 'string' ? orderData.uid.trim() : '';

    if (actorRole === 'USER') {
      const paymentStatus = typeof orderData.paymentStatus === 'string' ? orderData.paymentStatus : '';
      if (
        templateId !== 'order_confirmation' ||
        orderUid !== req.auth.uid ||
        (paymentStatus !== 'Verified' && paymentStatus !== 'Completed')
      ) {
        throw new HttpsError(
          'permission-denied',
          'Customers may only trigger confirmation emails for their own verified orders.'
        );
      }
    } else if (actorRole === 'PRINTER') {
      if (!PRINTER_ALLOWED_EMAIL_TEMPLATES.has(templateId)) {
        throw new HttpsError(
          'permission-denied',
          'Printers may only trigger fulfilment status emails.'
        );
      }
      const linkedPrinterId = await getActiveLinkedPrinterId(req.auth.uid);
      if (orderData.printerId !== linkedPrinterId) {
        throw new HttpsError(
          'permission-denied',
          'Printer can only send notification emails for orders assigned to its linked Print Auth ID.'
        );
      }
    }

    recipientUid = orderUid || req.auth.uid;

    if (templateId === 'printer_assigned') {
      const assignedPrinterId =
        typeof orderData.printerId === 'string' ? orderData.printerId.trim() : '';
      if (!assignedPrinterId || assignedPrinterId === 'admin_inhouse') {
        throw new HttpsError(
          'failed-precondition',
          'Order does not have an external printer facility assigned.'
        );
      }
      const directPrinterSnap = await db.collection('printers').doc(assignedPrinterId).get();
      let printerData = directPrinterSnap.exists ? directPrinterSnap.data() : undefined;
      if (!printerData) {
        const printerQuery = await db
          .collection('printers')
          .where('printerId', '==', assignedPrinterId)
          .limit(1)
          .get();
        printerData = printerQuery.docs[0]?.data();
      }
      recipientEmail =
        typeof printerData?.email === 'string' ? printerData.email.trim() : '';
      if (typeof printerData?.uid === 'string' && printerData.uid.trim()) {
        recipientUid = printerData.uid.trim();
      }
    } else {
      const shippingAddr =
        orderData.shippingAddress && typeof orderData.shippingAddress === 'object'
          ? (orderData.shippingAddress as Record<string, unknown>)
          : {};
      recipientEmail =
        typeof shippingAddr.email === 'string' ? shippingAddr.email.trim() : '';
      if (!recipientEmail && orderUid) {
        const userSnap = await db.collection('users').doc(orderUid).get();
        const userEmail = userSnap.data()?.email;
        if (typeof userEmail === 'string') {
          recipientEmail = userEmail.trim();
        }
      }
    }

    if (templateId === 'dispatched') {
      const orderCourier = sanitizeEmailHeaderText(orderData.courierName);
      const orderTracking = sanitizeEmailHeaderText(orderData.trackingNumber);
      const orderStatus = typeof orderData.orderStatus === 'string' ? orderData.orderStatus : '';
      if (orderStatus !== 'Dispatched' && (!orderCourier || !orderTracking)) {
        throw new HttpsError(
          'failed-precondition',
          'Dispatch information must be saved on the order before sending the dispatch email.'
        );
      }

      const shippingAddr =
        orderData.shippingAddress && typeof orderData.shippingAddress === 'object'
          ? (orderData.shippingAddress as Record<string, unknown>)
          : {};
      const customerName = sanitizeEmailHeaderText(
        shippingAddr.fullName || rawVariables.CUSTOMER_NAME || 'Valued Customer'
      );
      const orderNumber = sanitizeEmailHeaderText(
        orderData.orderNumber || rawVariables.ORDER_NUMBER || orderId
      );
      const courierName =
        orderCourier || sanitizeEmailHeaderText(rawVariables.COURIER_NAME);
      const trackingNumber =
        orderTracking || sanitizeEmailHeaderText(rawVariables.TRACKING_NUMBER);
      const dispatchDate = sanitizeEmailHeaderText(
        orderData.dispatchDate || rawVariables.DISPATCH_DATE || new Date().toISOString().slice(0, 10)
      );
      const trackingUrl =
        typeof orderData.trackingUrl === 'string' && orderData.trackingUrl.trim()
          ? orderData.trackingUrl.trim()
          : typeof rawVariables.TRACKING_URL === 'string'
            ? rawVariables.TRACKING_URL.trim()
            : '';

      if (!courierName || !trackingNumber) {
        const notifId = await logEmailNotification({
          orderId: resolvedOrderId,
          uid: recipientUid,
          recipientEmail,
          templateId,
          subject: 'Your TapNex Order Has Been Dispatched!',
          deliveryStatus: 'Failed',
          error: 'Required dispatch fields (courierName, trackingNumber) are missing.',
        });
        return {
          delivered: false,
          mode: 'invalid_dispatch_data',
          notificationId: notifId,
          error: 'Required dispatch details are missing.',
        };
      }

      const built = buildDispatchedEmailContent({
        customerName,
        orderNumber,
        orderId,
        courierName,
        trackingNumber,
        dispatchDate,
        trackingUrl,
      });
      const resolved = await resolveTransactionalEmailContent({
        templateId,
        fallback: built,
        values: {
          CUSTOMER_NAME: customerName,
          ORDER_NUMBER: orderNumber,
          ORDER_ID: orderId,
          COURIER_NAME: courierName,
          TRACKING_NUMBER: trackingNumber,
          DISPATCH_DATE: dispatchDate,
          TRACKING_URL: normalizeOptionalTrackingUrl(trackingUrl),
          TRACKING_CTA: buildTrackingCtaHtml(trackingUrl),
        },
      });
      resolvedSubject = resolved.subject;
      resolvedHtml = resolved.html;
    } else {
      const shippingAddr =
        orderData.shippingAddress && typeof orderData.shippingAddress === 'object'
          ? (orderData.shippingAddress as Record<string, unknown>)
          : {};
      const customerName = sanitizeEmailHeaderText(
        shippingAddr.fullName || rawVariables.CUSTOMER_NAME || 'Valued Customer'
      );
      const orderNumber = sanitizeEmailHeaderText(
        orderData.orderNumber || rawVariables.ORDER_NUMBER || orderId
      );
      const amount = sanitizeEmailHeaderText(
        rawVariables.AMOUNT || (typeof orderData.total === 'number' ? String(orderData.total) : '')
      );
      const designId = sanitizeEmailHeaderText(
        orderData.designId || rawVariables.DESIGN_ID || ''
      );
      const built = buildStandardTransactionalEmailContent({
        templateId,
        customerName,
        orderNumber,
        orderId,
        amount,
        designId,
      });
      const resolved = await resolveTransactionalEmailContent({
        templateId,
        fallback: built,
        values: {
          CUSTOMER_NAME: customerName,
          ORDER_NUMBER: orderNumber,
          ORDER_ID: orderId,
          AMOUNT: amount,
          DESIGN_ID: designId,
          COURIER_NAME: '',
          TRACKING_NUMBER: '',
          DISPATCH_DATE: '',
          TRACKING_URL: '',
          TRACKING_CTA: '',
        },
      });
      resolvedSubject = resolved.subject;
      resolvedHtml = resolved.html;
    }
  } else {
    if (actorRole !== 'ADMIN' && actorRole !== 'SUPERADMIN') {
      throw new HttpsError(
        'permission-denied',
        'Administrator privileges are required for this notification type.'
      );
    }
    const targetUid = typeof payload.uid === 'string' ? payload.uid.trim() : '';
    if (targetUid) {
      recipientUid = targetUid;
      const userSnap = await db.collection('users').doc(targetUid).get();
      if (typeof userSnap.data()?.email === 'string') {
        recipientEmail = String(userSnap.data()?.email).trim();
      }
    }
    if (typeof payload.to === 'string' && payload.to.trim() && (!recipientEmail || templateId === 'test_email')) {
      recipientEmail = payload.to.trim();
    }
    const customerName = sanitizeEmailHeaderText(rawVariables.CUSTOMER_NAME || 'Valued Customer');
    const orderNumber = sanitizeEmailHeaderText(rawVariables.ORDER_NUMBER || '');
    const amount = sanitizeEmailHeaderText(rawVariables.AMOUNT || '');
    const designId = sanitizeEmailHeaderText(rawVariables.DESIGN_ID || '');
    const built = buildStandardTransactionalEmailContent({
      templateId,
      customerName,
      orderNumber,
      orderId: '',
      amount,
      designId,
    });
    const resolved = await resolveTransactionalEmailContent({
      templateId,
      fallback: built,
      values: {
        CUSTOMER_NAME: customerName,
        ORDER_NUMBER: orderNumber,
        ORDER_ID: '',
        AMOUNT: amount,
        DESIGN_ID: designId,
        COURIER_NAME: '',
        TRACKING_NUMBER: '',
        DISPATCH_DATE: '',
        TRACKING_URL: '',
        TRACKING_CTA: '',
      },
    });
    resolvedSubject = resolved.subject;
    resolvedHtml = resolved.html;
  }

  if (!isValidEmailAddress(recipientEmail)) {
    const errorMsg = 'Recipient email address is missing or invalid.';
    const notifId = await logEmailNotification({
      orderId: resolvedOrderId,
      uid: recipientUid,
      recipientEmail,
      templateId,
      subject: resolvedSubject || 'TapNex Notification',
      deliveryStatus: 'Failed',
      error: errorMsg,
    });
    return {
      delivered: false,
      mode: 'invalid_email',
      notificationId: notifId,
      error: errorMsg,
    };
  }

  let configuredFromOverride = '';
  if (!process.env.RESEND_FROM_EMAIL || !process.env.RESEND_FROM_EMAIL.trim()) {
    try {
      const senderSnap = await db.collection('emailTemplates').doc('sender_config').get();
      if (senderSnap.exists) {
        const cfg = (senderSnap.data() || {}) as Record<string, unknown>;
        const cfgEmail = typeof cfg.fromEmail === 'string' ? cfg.fromEmail.trim() : '';
        const cfgName = typeof cfg.fromName === 'string' ? sanitizeEmailHeaderText(cfg.fromName) : 'TapNex';
        if (cfgEmail && isValidEmailAddress(cfgEmail)) {
          configuredFromOverride = cfgName ? `${cfgName} <${cfgEmail}>` : cfgEmail;
        }
      }
    } catch {
      configuredFromOverride = '';
    }
  }

  const sender = resolveResendFromAddress(process.env.RESEND_FROM_EMAIL || configuredFromOverride);
  if (!sender.valid) {
    const errorMsg = 'Invalid RESEND_FROM_EMAIL configuration.';
    const notifId = await logEmailNotification({
      orderId: resolvedOrderId,
      uid: recipientUid,
      recipientEmail,
      templateId,
      subject: resolvedSubject,
      deliveryStatus: 'Failed',
      error: errorMsg,
    });
    return {
      delivered: false,
      mode: 'invalid_sender',
      notificationId: notifId,
      error: errorMsg,
    };
  }

  let secretApiKey = '';
  try {
    secretApiKey = (resendApiKey.value() || '').trim();
  } catch {
    secretApiKey = '';
  }
  const apiKey = secretApiKey || (process.env.RESEND_API_KEY || '').trim();

  if (!apiKey) {
    const errorMsg = 'Resend API key is not configured.';
    const notifId = await logEmailNotification({
      orderId: resolvedOrderId,
      uid: recipientUid,
      recipientEmail,
      templateId,
      subject: resolvedSubject,
      deliveryStatus: 'ConfigRequired',
      error: errorMsg,
    });
    return {
      delivered: false,
      mode: 'unconfigured',
      notificationId: notifId,
      error: errorMsg,
    };
  }

  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: sender.from,
        to: [recipientEmail],
        subject: resolvedSubject,
        html: resolvedHtml,
      }),
    });

    const rawText = await resp.text();
    let parsedBody: Record<string, unknown> = {};
    if (rawText) {
      try {
        parsedBody = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsedBody = {};
      }
    }

    if (!resp.ok) {
      const rawErrText = String(
        parsedBody.message || parsedBody.error || rawText || `Resend returned HTTP ${resp.status}`
      );
      const needsDomainHint =
        /domain is not verified|verify your domain|testing emails/i.test(rawErrText)
          ? ' Verify your domain in Resend or update Sender Email in Admin Email Settings / RESEND_FROM_EMAIL.'
          : '';
      const apiErr = sanitizeEmailErrorMessage(`${rawErrText}${needsDomainHint}`, apiKey);
      const notifId = await logEmailNotification({
        orderId: resolvedOrderId,
        uid: recipientUid,
        recipientEmail,
        templateId,
        subject: resolvedSubject,
        deliveryStatus: 'Failed',
        error: apiErr,
      });
      return {
        delivered: false,
        mode: 'resend_error',
        notificationId: notifId,
        error: apiErr,
      };
    }

    const resendMessageId =
      typeof parsedBody.id === 'string' && parsedBody.id.trim() ? parsedBody.id.trim() : null;
    const notifId = await logEmailNotification({
      orderId: resolvedOrderId,
      uid: recipientUid,
      recipientEmail,
      templateId,
      subject: resolvedSubject,
      deliveryStatus: 'Sent',
      resendMessageId,
      error: null,
    });

    return {
      delivered: true,
      mode: 'resend_live',
      notificationId: notifId,
      resendMessageId,
    };
  } catch (err) {
    const safeError = sanitizeEmailErrorMessage(
      err instanceof Error ? err.message : 'Unable to reach Resend email service.',
      apiKey
    );
    const notifId = await logEmailNotification({
      orderId: resolvedOrderId,
      uid: recipientUid,
      recipientEmail,
      templateId,
      subject: resolvedSubject,
      deliveryStatus: 'Failed',
      error: safeError,
    });
    return {
      delivered: false,
      mode: 'network_error',
      notificationId: notifId,
      error: safeError,
    };
  }
});

// 15. createShippingRecord
export const createShippingRecord = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');

  const actorRole = await assertRole(req.auth, ['PRINTER', 'ADMIN', 'SUPERADMIN']);
  const payload = (req.data || {}) as {
    orderId?: unknown;
    courierName?: unknown;
    trackingNumber?: unknown;
    trackingUrl?: unknown;
    dispatchDate?: unknown;
  };

  const orderId = assertValidDocId(payload.orderId, 'orderId');
  const courierName = sanitizeEmailHeaderText(payload.courierName);
  const trackingNumber = sanitizeEmailHeaderText(payload.trackingNumber);
  const dispatchDate = sanitizeEmailHeaderText(payload.dispatchDate);
  const rawTrackingUrl = typeof payload.trackingUrl === 'string' ? payload.trackingUrl.trim() : '';

  if (!courierName || !trackingNumber || !dispatchDate) {
    throw new HttpsError(
      'invalid-argument',
      'Courier name, tracking number, and dispatch date are required.'
    );
  }

  let safeTrackingUrl = '';
  if (rawTrackingUrl) {
    safeTrackingUrl = normalizeOptionalTrackingUrl(rawTrackingUrl);
    if (!safeTrackingUrl) {
      throw new HttpsError(
        'invalid-argument',
        'Tracking URL must be a valid http:// or https:// web link.'
      );
    }
  }

  const linkedPrinterId =
    actorRole === 'PRINTER' ? await getActiveLinkedPrinterId(req.auth.uid) : '';

  const orderRef = db.collection('orders').doc(orderId);
  // A stable per-order ID prevents retries from creating additional records.
  const shippingRef = db.collection('shippingRecords').doc(`dispatch_${orderId}`);

  await db.runTransaction(async (transaction) => {
    const orderSnap = await transaction.get(orderRef);

    if (!orderSnap.exists) {
      throw new HttpsError('not-found', `Order ${orderId} not found.`);
    }

    const orderData = orderSnap.data() || {};

    if (actorRole === 'PRINTER' && orderData.printerId !== linkedPrinterId) {
      throw new HttpsError(
        'permission-denied',
        'Printer can only dispatch orders assigned to its linked Print Auth ID.'
      );
    }

    if (orderData.orderStatus !== 'Ready for Dispatch') {
      throw new HttpsError(
        'failed-precondition',
        `Order cannot be dispatched from its current status: ${String(orderData.orderStatus || 'Unknown')}.`
      );
    }

    const existingShippingSnap = await transaction.get(shippingRef);
    if (existingShippingSnap.exists) {
      throw new HttpsError(
        'already-exists',
        'A shipping record already exists for this order.'
      );
    }

    const effectivePrinterId =
      typeof orderData.printerId === 'string' && orderData.printerId
        ? orderData.printerId
        : 'admin_inhouse';

    transaction.set(shippingRef, {
      shippingId: shippingRef.id,
      orderId,
      uid: orderData.uid,
      printerId: effectivePrinterId,
      courierName,
      trackingNumber,
      trackingUrl: safeTrackingUrl,
      dispatchDate,
      createdAt: FieldValue.serverTimestamp(),
    });

    transaction.update(orderRef, {
      orderStatus: 'Dispatched',
      courierName,
      trackingNumber,
      trackingUrl: safeTrackingUrl,
      dispatchDate,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  return { shippingId: shippingRef.id };
});

// 16. exportAdminReport
export const exportAdminReport = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const ordersSnap = await db.collection('orders').get();
  return { totalOrders: ordersSnap.size, generatedAt: new Date().toISOString() };
});

// 17. deleteUserSafely
export const deleteUserSafely = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['ADMIN', 'SUPERADMIN']);
  const { targetUid } = req.data as { targetUid: string };
  if (targetUid === req.auth.uid) throw new HttpsError('failed-precondition', 'Cannot delete own active account.');
  await db.collection('users').doc(targetUid).update({ status: 'Disabled', updatedAt: FieldValue.serverTimestamp() });
  await writeAuditLog({
    actorUid: req.auth.uid,
    actorRole,
    action: 'SAFE_DELETE_USER',
    targetCollection: 'users',
    targetId: targetUid,
    details: 'Account disabled and anonymized while retaining order ledger integrity.',
  });
  return { targetUid, disabled: true };
});

// 18. recordAuditLog
export const recordAuditLog = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['USER', 'PRINTER', 'ADMIN', 'SUPERADMIN']);
  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail: req.auth.token.email,
    actorRole,
    action: String(req.data?.action || 'ACTION'),
    targetCollection: String(req.data?.targetCollection || 'system'),
    targetId: String(req.data?.targetId || 'unknown'),
    details: String(req.data?.details || ''),
  });
  return { logged: true };
});

// 19. validatePrinterAccess
export const validatePrinterAccess = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const actorRole = await assertRole(req.auth, ['PRINTER', 'ADMIN', 'SUPERADMIN']);
  const { orderId } = req.data as { orderId: string };
  const orderSnap = await db.collection('orders').doc(orderId).get();
  const linkedPrinterId = actorRole === 'PRINTER' ? await getActiveLinkedPrinterId(req.auth.uid) : '';
  const allowed = orderSnap.exists && (
    actorRole !== 'PRINTER' || orderSnap.data()?.printerId === linkedPrinterId
  );
  return { allowed };
});

// --- Phase 2C: Secure Dispatch Document Helpers, Callables & Authenticated HTTP Stream ---
const DISPATCH_DOC_MAX_BYTES = 5 * 1024 * 1024;
const DISPATCH_DOC_MAX_BASE64_LENGTH = 7_200_000;
const DISPATCH_DOC_MIME_BY_EXTENSION: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
};

function assertValidDispatchFileName(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (
    !trimmed ||
    trimmed.length > 128 ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(trimmed)
  ) {
    throw new HttpsError('invalid-argument', 'Valid dispatch document fileName is required.');
  }
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    throw new HttpsError('invalid-argument', 'Dispatch document fileName must include a valid extension.');
  }
  const ext = trimmed.slice(dotIdx).toLowerCase();
  if (!DISPATCH_DOC_MIME_BY_EXTENSION[ext]) {
    throw new HttpsError(
      'invalid-argument',
      'Unsupported file extension. Allowed dispatch document types: PDF, JPEG, PNG.'
    );
  }
  return trimmed;
}

function assertValidDispatchContentType(raw: unknown, fileName: string): string {
  const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
  const expectedMime = DISPATCH_DOC_MIME_BY_EXTENSION[ext];
  if (!expectedMime || !normalized || normalized !== expectedMime) {
    throw new HttpsError(
      'invalid-argument',
      `Invalid contentType "${normalized || '(empty)'}" for "${fileName}". Expected "${expectedMime}".`
    );
  }
  return normalized;
}

function decodeDispatchFileBase64(raw: unknown, expectedContentType: string): Buffer {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new HttpsError('invalid-argument', 'Dispatch document file data is required.');
  }
  let base64Part = raw.trim();
  if (base64Part.toLowerCase().startsWith('data:')) {
    const commaIdx = base64Part.indexOf(',');
    if (commaIdx <= 5) {
      throw new HttpsError('invalid-argument', 'Invalid data URL encoding for dispatch document.');
    }
    const header = base64Part.slice(0, commaIdx);
    const headerMatch = /^data:([a-z0-9/+.-]+);base64$/i.exec(header);
    if (!headerMatch) {
      throw new HttpsError('invalid-argument', 'Invalid data URL encoding for dispatch document.');
    }
    if (headerMatch[1].trim().toLowerCase() !== expectedContentType) {
      throw new HttpsError(
        'invalid-argument',
        `Data URL MIME type "${headerMatch[1]}" does not match "${expectedContentType}".`
      );
    }
    base64Part = base64Part.slice(commaIdx + 1);
  }
  const cleanBase64 = base64Part.replace(/\s+/g, '');
  if (!cleanBase64) {
    throw new HttpsError('invalid-argument', 'Dispatch document cannot be empty.');
  }
  if (cleanBase64.length > DISPATCH_DOC_MAX_BASE64_LENGTH) {
    throw new HttpsError('invalid-argument', 'Dispatch document exceeds maximum allowed size of 5 MB.');
  }
  if (cleanBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)) {
    throw new HttpsError('invalid-argument', 'Dispatch document file data must be valid base64.');
  }
  const decoded = Buffer.from(cleanBase64, 'base64');
  if (decoded.byteLength === 0) {
    throw new HttpsError('invalid-argument', 'Dispatch document cannot be empty.');
  }
  if (decoded.byteLength > DISPATCH_DOC_MAX_BYTES) {
    throw new HttpsError('invalid-argument', 'Dispatch document exceeds maximum allowed size of 5 MB.');
  }
  return decoded;
}

async function assertDispatchDocOrderAccess(
  authInfo: CallableAuthContext,
  orderIdRaw: unknown
): Promise<{ actorRole: Role; orderId: string; orderData: Record<string, unknown> }> {
  const actorRole = await assertRole(authInfo, ['PRINTER', 'ADMIN', 'SUPERADMIN']);
  if (actorRole === 'ADMIN' || actorRole === 'SUPERADMIN') {
    const adminSnap = await db.collection('admins').doc(authInfo.uid).get();
    const adminData = adminSnap.data() || {};
    if (!adminSnap.exists || adminData.active !== true || adminData.role !== actorRole) {
      throw new HttpsError(
        'permission-denied',
        'Active Admin/SuperAdmin registry entry is required.'
      );
    }
  }
  const orderId = assertValidDocId(orderIdRaw, 'orderId');
  const orderSnap = await db.collection('orders').doc(orderId).get();
  if (!orderSnap.exists) {
    throw new HttpsError('not-found', `Order ${orderId} not found.`);
  }
  const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
  if (actorRole === 'PRINTER') {
    const assignedPrinterId = typeof orderData.printerId === 'string' ? orderData.printerId.trim() : '';
    const linkedPrinterId = await getActiveLinkedPrinterId(authInfo.uid);
    if (!assignedPrinterId || assignedPrinterId !== linkedPrinterId) {
      throw new HttpsError(
        'permission-denied',
        'Printer can only access dispatch documents for orders currently assigned to its linked Print Auth ID.'
      );
    }
  }
  return { actorRole, orderId, orderData };
}

function parseConfiguredDispatchOrigins(raw: string | undefined): string[] {
  return (raw || '')
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => Boolean(entry) && entry !== '*');
}

function isAllowedDispatchCorsOrigin(origin: string): boolean {
  const clean = origin.trim();
  if (!clean) return false;
  const exactAllowed = new Set([
    ...parseConfiguredDispatchOrigins(process.env.APP_URL),
    ...parseConfiguredDispatchOrigins(process.env.VITE_APP_URL),
    'https://tapnex.in',
    'https://www.tapnex.in',
    `https://${firebaseProjectId}.web.app`,
    `https://${firebaseProjectId}.firebaseapp.com`,
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]);
  return exactAllowed.has(clean);
}

function applyDispatchCorsHeaders(
  req: { headers: Record<string, unknown> },
  res: { setHeader?: (name: string, value: string) => void }
): void {
  const rawOrigin = req.headers.origin;
  const origin = Array.isArray(rawOrigin)
    ? String(rawOrigin[0] || '')
    : typeof rawOrigin === 'string'
      ? rawOrigin
      : '';
  if (origin && isAllowedDispatchCorsOrigin(origin)) {
    res.setHeader?.('Access-Control-Allow-Origin', origin);
    res.setHeader?.('Vary', 'Origin');
    res.setHeader?.('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader?.('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader?.('Access-Control-Expose-Headers', 'Content-Disposition, Content-Type');
  }
}

function mapHttpsErrorToStatus(err: unknown): { statusCode: number; message: string } {
  if (err instanceof HttpsError) {
    switch (err.code) {
      case 'unauthenticated':
        return { statusCode: 401, message: err.message };
      case 'permission-denied':
        return { statusCode: 403, message: err.message };
      case 'not-found':
        return { statusCode: 404, message: err.message };
      case 'invalid-argument':
        return { statusCode: 400, message: err.message };
      case 'failed-precondition':
        return { statusCode: 412, message: err.message };
      default:
        return { statusCode: 500, message: err.message };
    }
  }
  return {
    statusCode: 500,
    message: err instanceof Error ? err.message : 'Internal server error.',
  };
}

// 24. uploadDispatchDoc
export const uploadDispatchDoc = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const data = (req.data || {}) as {
    orderId?: unknown;
    fileName?: unknown;
    contentType?: unknown;
    fileData?: unknown;
    dataBase64?: unknown;
    fileDataBase64?: unknown;
  };

  const { actorRole, orderId, orderData } = await assertDispatchDocOrderAccess(req.auth, data.orderId);
  const fileName = assertValidDispatchFileName(data.fileName);
  const contentType = assertValidDispatchContentType(data.contentType, fileName);
  const rawPayload = data.fileData ?? data.dataBase64 ?? data.fileDataBase64;
  const fileBuffer = decodeDispatchFileBase64(rawPayload, contentType);

  const storagePath = `dispatchDocs/${orderId}/${fileName}`;
  const createdAt = new Date().toISOString();
  const serverMetadata = {
    orderId,
    ownerUid: typeof orderData.uid === 'string' ? orderData.uid : '',
    assignedPrinterUid: typeof orderData.printerId === 'string' ? orderData.printerId : '',
    uploadedByUid: req.auth.uid,
    uploadedByRole: actorRole,
    contentType,
    createdAt,
  };

  await storage.bucket().file(storagePath).save(fileBuffer, {
    contentType,
    resumable: false,
    metadata: {
      contentType,
      metadata: serverMetadata,
    },
  });

  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail,
    actorRole,
    action: 'UPLOAD_DISPATCH_DOC',
    targetCollection: 'dispatchDocs',
    targetId: storagePath,
    details: `Uploaded dispatch document ${fileName} (${contentType}, ${fileBuffer.byteLength} bytes) for order ${orderId}`,
  });

  return {
    orderId,
    fileName,
    storagePath,
    contentType,
    sizeBytes: fileBuffer.byteLength,
    metadata: serverMetadata,
  };
});

// 25. downloadDispatchDoc (Authenticated HTTP streaming endpoint; no signed URLs or download tokens)
export const downloadDispatchDoc = onRequest(async (req, res) => {
  applyDispatchCorsHeaders(req as unknown as { headers: Record<string, unknown> }, res);

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  try {
    const rawAuthHeader = req.headers.authorization;
    const authHeader = (
      Array.isArray(rawAuthHeader) ? String(rawAuthHeader[0] || '') : String(rawAuthHeader || '')
    ).trim();
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
    const idToken = bearerMatch?.[1]?.trim() || '';
    if (!idToken) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    let decodedToken: Record<string, unknown> & { uid: string };
    try {
      decodedToken = (await auth.verifyIdToken(idToken, true)) as unknown as Record<string, unknown> & {
        uid: string;
      };
    } catch {
      res.status(401).json({ error: 'Invalid or expired authentication token.' });
      return;
    }
    if (!decodedToken || typeof decodedToken.uid !== 'string' || !decodedToken.uid.trim()) {
      res.status(401).json({ error: 'Invalid authentication token.' });
      return;
    }

    const reqQuery = (req.query || {}) as Record<string, unknown>;
    const rawOrderId = reqQuery.orderId;
    const rawFileName = reqQuery.fileName;

    const { orderId } = await assertDispatchDocOrderAccess(
      { uid: decodedToken.uid, token: decodedToken },
      rawOrderId
    );
    const fileName = assertValidDispatchFileName(rawFileName);

    const storagePath = `dispatchDocs/${orderId}/${fileName}`;
    const fileRef = storage.bucket().file(storagePath);
    const [exists] = await fileRef.exists();
    if (!exists) {
      res.status(404).json({ error: `Dispatch document ${storagePath} not found.` });
      return;
    }

    const [rawFileMeta] = await fileRef.getMetadata();
    const fileMeta = (rawFileMeta || {}) as {
      contentType?: unknown;
      metadata?: Record<string, unknown>;
    };
    const customMeta = fileMeta.metadata || {};
    if (customMeta.orderId !== orderId) {
      res.status(403).json({ error: 'Dispatch document order metadata mismatch.' });
      return;
    }

    const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
    const expectedMime = DISPATCH_DOC_MIME_BY_EXTENSION[ext];
    const metaContentType =
      typeof fileMeta.contentType === 'string'
        ? fileMeta.contentType.trim().toLowerCase()
        : typeof customMeta.contentType === 'string'
          ? customMeta.contentType.trim().toLowerCase()
          : '';
    const resolvedContentType =
      metaContentType === 'application/pdf' ||
      metaContentType === 'image/jpeg' ||
      metaContentType === 'image/png'
        ? metaContentType
        : expectedMime;

    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', resolvedContentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
    );
    res.status(200);

    await new Promise<void>((resolve, reject) => {
      const readStream = fileRef.createReadStream();
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      readStream.on('error', (streamErr: Error) => finish(streamErr));
      res.on('finish', () => finish());
      res.on('close', () => finish());
      readStream.pipe(res as unknown as NodeJS.WritableStream);
    });
  } catch (err) {
    if (res.headersSent) {
      res.destroy?.();
      return;
    }
    const { statusCode, message } = mapHttpsErrorToStatus(err);
    res.status(statusCode).json({ error: message });
  }
});

// 26. deleteDispatchDoc
export const deleteDispatchDoc = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  const data = (req.data || {}) as {
    orderId?: unknown;
    fileName?: unknown;
  };

  const { actorRole, orderId } = await assertDispatchDocOrderAccess(req.auth, data.orderId);
  const fileName = assertValidDispatchFileName(data.fileName);

  const storagePath = `dispatchDocs/${orderId}/${fileName}`;
  const fileRef = storage.bucket().file(storagePath);
  const [exists] = await fileRef.exists();
  if (!exists) {
    throw new HttpsError('not-found', `Dispatch document ${storagePath} not found.`);
  }

  const [rawFileMeta] = await fileRef.getMetadata();
  const fileMeta = (rawFileMeta || {}) as { metadata?: Record<string, unknown> };
  const customMeta = fileMeta.metadata || {};
  if (customMeta.orderId !== orderId) {
    throw new HttpsError('permission-denied', 'Dispatch document order metadata mismatch.');
  }

  await fileRef.delete();

  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail,
    actorRole,
    action: 'DELETE_DISPATCH_DOC',
    targetCollection: 'dispatchDocs',
    targetId: storagePath,
    details: `Deleted dispatch document ${fileName} for order ${orderId}`,
  });

  return {
    orderId,
    fileName,
    storagePath,
    deleted: true,
  };
});

type GatewayCredSlotKey = 'razorpay' | 'cashfree_sandbox' | 'cashfree_live';

function buildGatewaySlotStatus(
  slotKey: GatewayCredSlotKey,
  portalData: Record<string, unknown> | undefined,
  envClientId: string,
  envClientSecret: string
) {
  const portalId = typeof portalData?.clientId === 'string' ? portalData.clientId.trim() : '';
  const portalSecret = typeof portalData?.clientSecret === 'string' ? portalData.clientSecret.trim() : '';
  const hasPortal = Boolean(portalId && portalSecret);
  const hasEnv = Boolean(envClientId.trim() && envClientSecret.trim());
  const effectiveId = hasPortal ? portalId : hasEnv ? envClientId.trim() : '';
  const effectiveSecret = hasPortal ? portalSecret : hasEnv ? envClientSecret.trim() : '';
  const source: 'portal' | 'secret_manager' | 'none' = hasPortal
    ? 'portal'
    : hasEnv
      ? 'secret_manager'
      : 'none';

  const modeLabel =
    slotKey === 'razorpay'
      ? effectiveId.startsWith('rzp_live_')
        ? 'Live'
        : effectiveId.startsWith('rzp_test_')
          ? 'Test / Sandbox'
          : undefined
      : slotKey === 'cashfree_live'
        ? 'Live'
        : 'Sandbox';

  const updatedAtRaw = portalData?.updatedAt;
  const updatedAt =
    typeof updatedAtRaw === 'string'
      ? updatedAtRaw
      : updatedAtRaw && typeof updatedAtRaw === 'object' && 'toDate' in updatedAtRaw && typeof (updatedAtRaw as { toDate?: () => Date }).toDate === 'function'
        ? (updatedAtRaw as { toDate: () => Date }).toDate().toISOString()
        : undefined;

  return {
    slotKey,
    configured: source !== 'none',
    source,
    appIdMasked: maskGatewayClientId(effectiveId),
    secretMasked: maskGatewaySecret(effectiveSecret),
    modeLabel,
    lastTestOk: typeof portalData?.lastTestOk === 'boolean' ? portalData.lastTestOk : undefined,
    lastTestMessage: typeof portalData?.lastTestMessage === 'string' ? portalData.lastTestMessage : undefined,
    lastTestedAt: typeof portalData?.lastTestedAt === 'string' ? portalData.lastTestedAt : undefined,
    updatedAt,
    updatedByEmail: typeof portalData?.updatedByEmail === 'string' ? portalData.updatedByEmail : undefined,
  };
}

function safeSecretValue(param: { value: () => string }): string {
  try {
    return (param.value() || '').trim();
  } catch {
    return '';
  }
}

// 27. getPaymentGatewayCredentialsStatus
export const getPaymentGatewayCredentialsStatus = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  await assertRole(req.auth, ['SUPERADMIN']);

  const [rzpSnap, cfSandboxSnap, cfLiveSnap] = await Promise.all([
    db.collection('privateGatewaySecrets').doc('razorpay').get(),
    db.collection('privateGatewaySecrets').doc('cashfree_sandbox').get(),
    db.collection('privateGatewaySecrets').doc('cashfree_live').get(),
  ]);

  return {
    razorpay: buildGatewaySlotStatus(
      'razorpay',
      rzpSnap.exists ? (rzpSnap.data() as Record<string, unknown>) : undefined,
      safeSecretValue(razorpayKeyId),
      safeSecretValue(razorpayKeySecret)
    ),
    cashfree_sandbox: buildGatewaySlotStatus(
      'cashfree_sandbox',
      cfSandboxSnap.exists ? (cfSandboxSnap.data() as Record<string, unknown>) : undefined,
      safeSecretValue(cashfreeSandboxClientId),
      safeSecretValue(cashfreeSandboxClientSecret)
    ),
    cashfree_live: buildGatewaySlotStatus(
      'cashfree_live',
      cfLiveSnap.exists ? (cfLiveSnap.data() as Record<string, unknown>) : undefined,
      safeSecretValue(cashfreeLiveClientId),
      safeSecretValue(cashfreeLiveClientSecret)
    ),
  };
});

// 28. savePaymentGatewayCredentials
export const savePaymentGatewayCredentials = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  await assertRole(req.auth, ['SUPERADMIN']);

  const data = (req.data || {}) as {
    gateway?: unknown;
    mode?: unknown;
    clientId?: unknown;
    clientSecret?: unknown;
  };

  const gateway = data.gateway === 'razorpay' || data.gateway === 'cashfree' ? data.gateway : null;
  if (!gateway) {
    throw new HttpsError('invalid-argument', 'Supported gateway ("razorpay" or "cashfree") is required.');
  }

  const mode: 'sandbox' | 'live' = data.mode === 'live' ? 'live' : 'sandbox';
  const slotKey: GatewayCredSlotKey = gateway === 'razorpay' ? 'razorpay' : `cashfree_${mode}`;
  const clientId = typeof data.clientId === 'string' ? data.clientId.trim() : '';
  const suppliedSecret = typeof data.clientSecret === 'string' ? data.clientSecret.trim() : '';

  if (/[\r\n]/.test(clientId) || /[\r\n]/.test(suppliedSecret)) {
    throw new HttpsError('invalid-argument', 'Credentials cannot contain newline characters.');
  }

  if (gateway === 'razorpay') {
    if (!/^rzp_(test|live)_[A-Za-z0-9]{4,}$/.test(clientId)) {
      throw new HttpsError(
        'invalid-argument',
        'Enter a valid Razorpay Key ID / App ID starting with rzp_test_ or rzp_live_.'
      );
    }
  } else if (clientId.length < 6 || clientId.length > 200) {
    throw new HttpsError(
      'invalid-argument',
      'Enter a valid Cashfree App ID (x-client-id) between 6 and 200 characters.'
    );
  }

  const docRef = db.collection('privateGatewaySecrets').doc(slotKey);
  const existingSnap = await docRef.get();
  const existingData = existingSnap.exists ? ((existingSnap.data() || {}) as Record<string, unknown>) : {};
  const existingSecret = typeof existingData.clientSecret === 'string' ? existingData.clientSecret.trim() : '';

  const effectiveSecret = suppliedSecret || existingSecret;
  if (!effectiveSecret || effectiveSecret.length < 8 || effectiveSecret.length > 400) {
    throw new HttpsError(
      'invalid-argument',
      'Enter a valid Secret Key (x-secret-key) of at least 8 characters.'
    );
  }

  const nowIso = new Date().toISOString();
  const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
  const resolvedMode: 'sandbox' | 'live' =
    gateway === 'razorpay'
      ? clientId.startsWith('rzp_live_')
        ? 'live'
        : 'sandbox'
      : mode;

  const payload = {
    gatewayKey: slotKey,
    gateway,
    mode: resolvedMode,
    clientId,
    clientSecret: effectiveSecret,
    updatedByUid: req.auth.uid,
    updatedByEmail: actorEmail,
    updatedAt: nowIso,
  };

  await docRef.set(payload, { merge: true });

  await writeAuditLog({
    actorUid: req.auth.uid,
    actorEmail,
    actorRole: 'SUPERADMIN',
    action: 'SAVE_GATEWAY_CREDENTIALS',
    targetCollection: 'privateGatewaySecrets',
    targetId: slotKey,
    details: `Saved ${gateway} (${resolvedMode}) credentials for App ID ${maskGatewayClientId(clientId)}`,
  });

  return buildGatewaySlotStatus(slotKey, { ...existingData, ...payload }, '', '');
});

// 29. testPaymentGatewayConnection
export const testPaymentGatewayConnection = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Auth required.');
  await assertRole(req.auth, ['SUPERADMIN']);

  const data = (req.data || {}) as {
    gateway?: unknown;
    mode?: unknown;
    clientId?: unknown;
    clientSecret?: unknown;
  };

  const gateway = data.gateway === 'razorpay' || data.gateway === 'cashfree' ? data.gateway : null;
  if (!gateway) {
    throw new HttpsError('invalid-argument', 'Supported gateway ("razorpay" or "cashfree") is required.');
  }

  const mode: 'sandbox' | 'live' = data.mode === 'live' ? 'live' : 'sandbox';
  const slotKey: GatewayCredSlotKey = gateway === 'razorpay' ? 'razorpay' : `cashfree_${mode}`;
  const suppliedId = typeof data.clientId === 'string' ? data.clientId.trim() : '';
  const suppliedSecret = typeof data.clientSecret === 'string' ? data.clientSecret.trim() : '';
  const testedAt = new Date().toISOString();

  const docSnap = await db.collection('privateGatewaySecrets').doc(slotKey).get();
  const docData = docSnap.exists ? ((docSnap.data() || {}) as Record<string, unknown>) : undefined;
  const savedId = typeof docData?.clientId === 'string' ? docData.clientId.trim() : '';
  const savedSecret = typeof docData?.clientSecret === 'string' ? docData.clientSecret.trim() : '';

  if (suppliedId && !suppliedSecret && suppliedId !== savedId) {
    throw new HttpsError(
      'invalid-argument',
      'Please enter the Secret Key (x-secret-key) for the new App ID before testing.'
    );
  }

  let testClientId = '';
  let testClientSecret = '';
  let testingSavedRecord = false;

  if (suppliedId && suppliedSecret) {
    testClientId = suppliedId;
    testClientSecret = suppliedSecret;
  } else if (!suppliedId && suppliedSecret && savedId) {
    testClientId = savedId;
    testClientSecret = suppliedSecret;
  } else if (savedId && savedSecret) {
    testClientId = savedId;
    testClientSecret = savedSecret;
    testingSavedRecord = true;
  } else if (gateway === 'razorpay') {
    const envId = safeSecretValue(razorpayKeyId);
    const envSecret = safeSecretValue(razorpayKeySecret);
    if (envId && envSecret) {
      testClientId = envId;
      testClientSecret = envSecret;
      testingSavedRecord = true;
    }
  } else {
    const envId = safeSecretValue(mode === 'live' ? cashfreeLiveClientId : cashfreeSandboxClientId);
    const envSecret = safeSecretValue(
      mode === 'live' ? cashfreeLiveClientSecret : cashfreeSandboxClientSecret
    );
    if (envId && envSecret) {
      testClientId = envId;
      testClientSecret = envSecret;
      testingSavedRecord = true;
    }
  }

  if (!testClientId || !testClientSecret) {
    return {
      ok: false,
      gateway,
      mode,
      slotKey,
      statusCode: 0,
      message:
        'No App ID or Secret Key saved or entered yet. Enter App ID (x-client-id) and Secret Key (x-secret-key) above to test.',
      testedAt,
    };
  }

  let ok = false;
  let message = '';
  let statusCode = 0;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        if (gateway === 'razorpay') {
          if (!/^rzp_(test|live)_[A-Za-z0-9]{4,}$/.test(testClientId)) {
            ok = false;
            message = 'Invalid Razorpay Key ID format. It must start with rzp_test_ or rzp_live_.';
          } else {
            const resp = await fetch(`${RAZORPAY_API_BASE_URL}/orders?count=1`, {
              method: 'GET',
              headers: {
                Authorization: razorpayBasicAuthHeader(testClientId, testClientSecret),
              },
              signal: controller.signal,
            });
            statusCode = resp.status;
            const detectedMode = testClientId.startsWith('rzp_live_') ? 'Live' : 'Test';
            if (resp.ok) {
              ok = true;
              message = `Connected to Razorpay ${detectedMode} API — App ID and Secret Key verified.`;
            } else {
              const errText = await resp.text().catch(() => '');
              let providerDesc = '';
              try {
                const parsed = JSON.parse(errText) as { error?: { description?: string } };
                providerDesc = parsed?.error?.description || '';
              } catch {
                providerDesc = errText.slice(0, 120);
              }
              ok = false;
              message =
                resp.status === 401 || resp.status === 403
                  ? `Razorpay authentication failed (HTTP ${resp.status}). Check your App ID / Key ID and Secret Key.`
                  : `Razorpay connection returned HTTP ${resp.status}${providerDesc ? `: ${providerDesc}` : ''}.`;
            }
          }
        } else {
          const resp = await fetch(
            `${cashfreeApiBaseUrl(mode)}/orders/tapnex_conn_probe_check`,
            {
              method: 'GET',
              headers: cashfreeApiHeaders(testClientId, testClientSecret),
              signal: controller.signal,
            }
          );
          statusCode = resp.status;
          const bodyText = await resp.text().catch(() => '');
          let parsedCode = '';
          let parsedMsg = '';
          try {
            const parsed = JSON.parse(bodyText) as { code?: string; message?: string; type?: string };
            parsedCode = String(parsed.code || '').toLowerCase();
            parsedMsg = String(parsed.message || '');
          } catch {
            parsedMsg = bodyText.slice(0, 140);
          }

          if (
            resp.ok ||
            (resp.status === 404 && (parsedCode === 'order_not_found' || /order/i.test(parsedMsg)))
          ) {
            ok = true;
            message = `Connected to Cashfree ${mode === 'live' ? 'Live' : 'Sandbox'} API — App ID (x-client-id) and Secret Key verified.`;
          } else if (resp.status === 401 || resp.status === 403) {
            ok = false;
            message = `Cashfree ${mode} authentication failed (HTTP ${resp.status}). Verify your App ID (x-client-id), Secret Key (x-secret-key), and ${mode === 'live' ? 'Live' : 'Sandbox'} mode.`;
          } else {
            ok = false;
            message = `Cashfree ${mode} connection failed (HTTP ${resp.status})${parsedMsg ? `: ${parsedMsg}` : ''}.`;
          }
        }
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      ok = false;
      message = err instanceof Error
        ? `Network error contacting ${gateway} API: ${err.message}`
        : `Unable to reach ${gateway} API.`;
    }

    if (testingSavedRecord) {
      await db.collection('privateGatewaySecrets').doc(slotKey).set(
        {
          gatewayKey: slotKey,
          gateway,
          mode,
          lastTestOk: ok,
          lastTestMessage: message.slice(0, 400),
          lastTestedAt: testedAt,
        },
        { merge: true }
      );
    }

    const actorEmail = typeof req.auth.token?.email === 'string' ? req.auth.token.email : '';
    await writeAuditLog({
      actorUid: req.auth.uid,
      actorEmail,
      actorRole: 'SUPERADMIN',
      action: 'TEST_GATEWAY_CONNECTION',
      targetCollection: 'privateGatewaySecrets',
      targetId: slotKey,
      details: `${ok ? 'PASS' : 'FAIL'}: ${message}`.slice(0, 500),
    });

    return {
      ok,
      gateway,
      mode,
      slotKey,
      statusCode,
      message,
      testedAt,
    };
  }
);
