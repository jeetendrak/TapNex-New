import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Smartphone,
  Wifi,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { PAYMENT_GATEWAY_ORDER } from '../lib/constants';
import { mergePaymentGateways, saveAppSettings } from '../lib/firestoreService';
import {
  getPaymentGatewayCredentialsStatus,
  isGatewayFunctionUnavailableError,
  savePaymentGatewayCredentials,
  testPaymentGatewayConnection,
  type GatewayConnectionTestResult,
  type GatewayCredSlotKey,
  type GatewayCredentialsStatusMap,
  type GatewayCredentialSlotStatus,
} from '../lib/paymentApi';
import type { PaymentGatewayConfig, PaymentGatewayId } from '../types';

interface CredentialDraftState {
  clientId: string;
  clientSecret: string;
  showSecret: boolean;
}

const EMPTY_CRED_DRAFT: CredentialDraftState = {
  clientId: '',
  clientSecret: '',
  showSecret: false,
};

function makeEmptySlotStatus(slotKey: GatewayCredSlotKey): GatewayCredentialSlotStatus {
  return {
    slotKey,
    configured: false,
    source: 'none',
    appIdMasked: '',
    secretMasked: '',
  };
}

export const PaymentGatewaySettingsPanel: React.FC = () => {
  const { userRecord, appSettings, refreshSettings } = useAuth();
  const { notify } = useToast();
  const [draft, setDraft] = useState<Record<PaymentGatewayId, PaymentGatewayConfig>>(() =>
    mergePaymentGateways(appSettings.paymentGateways)
  );
  const [saving, setSaving] = useState(false);

  const [credStatus, setCredStatus] = useState<GatewayCredentialsStatusMap | null>(null);
  const [loadingCreds, setLoadingCreds] = useState(false);
  const [backendState, setBackendState] = useState<'checking' | 'ready' | 'undeployed' | 'error'>('checking');
  const [backendErrorMsg, setBackendErrorMsg] = useState('');
  const [credInputs, setCredInputs] = useState<Record<GatewayCredSlotKey, CredentialDraftState>>({
    razorpay: { ...EMPTY_CRED_DRAFT },
    cashfree_sandbox: { ...EMPTY_CRED_DRAFT },
    cashfree_live: { ...EMPTY_CRED_DRAFT },
  });
  const [savingSlot, setSavingSlot] = useState<GatewayCredSlotKey | null>(null);
  const [testingSlot, setTestingSlot] = useState<GatewayCredSlotKey | null>(null);
  const [liveTestResults, setLiveTestResults] = useState<
    Partial<Record<GatewayCredSlotKey, GatewayConnectionTestResult>>
  >({});

  useEffect(() => {
    setDraft(mergePaymentGateways(appSettings.paymentGateways));
  }, [appSettings.paymentGateways]);

  const loadCredentialStatus = useCallback(async () => {
    if (!userRecord || userRecord.role !== 'SUPERADMIN') return;
    setLoadingCreds(true);
    try {
      const status = await getPaymentGatewayCredentialsStatus();
      setCredStatus(status);
      setBackendState('ready');
      setBackendErrorMsg('');
    } catch (err) {
      if (isGatewayFunctionUnavailableError(err)) {
        setBackendState('undeployed');
        setBackendErrorMsg(err instanceof Error ? err.message : '');
      } else {
        setBackendState('error');
        setBackendErrorMsg(
          err instanceof Error ? err.message : 'Unable to reach gateway credential service.'
        );
      }
    } finally {
      setLoadingCreds(false);
    }
  }, [userRecord]);

  useEffect(() => {
    void loadCredentialStatus();
  }, [loadCredentialStatus]);

  const updateGateway = (id: PaymentGatewayId, patch: Partial<PaymentGatewayConfig>) => {
    setDraft((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  };

  const updateCredInput = (
    slotKey: GatewayCredSlotKey,
    patch: Partial<CredentialDraftState>
  ) => {
    setCredInputs((prev) => ({
      ...prev,
      [slotKey]: { ...prev[slotKey], ...patch },
    }));
  };

  const saveSingleSlotCredentials = async (
    gateway: 'razorpay' | 'cashfree',
    mode: 'sandbox' | 'live',
    slotKey: GatewayCredSlotKey
  ) => {
    const input = credInputs[slotKey];
    const clientId = input.clientId.trim();
    const clientSecret = input.clientSecret.trim();
    const hasExistingSavedSecret = Boolean(
      credStatus?.[slotKey]?.configured && credStatus[slotKey]?.source === 'portal'
    );

    if (!clientId) {
      notify(
        'App ID required',
        `Please enter the ${gateway === 'cashfree' ? 'App ID (x-client-id)' : 'Key ID / App ID'} first.`,
        'error'
      );
      return;
    }
    if (!clientSecret && !hasExistingSavedSecret) {
      notify(
        'Secret Key required',
        'Please enter the Secret Key (x-secret-key) alongside your App ID.',
        'error'
      );
      return;
    }

    setSavingSlot(slotKey);
    try {
      const updated = await savePaymentGatewayCredentials({
        gateway,
        mode,
        clientId,
        ...(clientSecret ? { clientSecret } : {}),
      });
      setBackendState('ready');
      setBackendErrorMsg('');
      setCredStatus((prev) =>
        prev
          ? { ...prev, [slotKey]: updated }
          : {
              razorpay: makeEmptySlotStatus('razorpay'),
              cashfree_sandbox: makeEmptySlotStatus('cashfree_sandbox'),
              cashfree_live: makeEmptySlotStatus('cashfree_live'),
              [slotKey]: updated,
            }
      );
      setCredInputs((prev) => ({
        ...prev,
        [slotKey]: { clientId: '', clientSecret: '', showSecret: false },
      }));
      notify(
        'Gateway credentials saved',
        `${gateway === 'cashfree' ? `Cashfree (${mode})` : 'Razorpay'} App ID & Secret Key are securely stored on the server.`,
        'success'
      );
    } catch (err) {
      if (isGatewayFunctionUnavailableError(err)) {
        setBackendState('undeployed');
        setBackendErrorMsg(err instanceof Error ? err.message : '');
      }
      notify(
        'Unable to save credentials',
        err instanceof Error ? err.message : 'Please check your App ID and Secret Key.',
        'error'
      );
    } finally {
      setSavingSlot(null);
    }
  };

  const handleTestConnection = async (
    gateway: 'razorpay' | 'cashfree',
    mode: 'sandbox' | 'live',
    slotKey: GatewayCredSlotKey
  ) => {
    const input = credInputs[slotKey];
    const clientId = input.clientId.trim();
    const clientSecret = input.clientSecret.trim();

    if ((clientId && !clientSecret && !credStatus?.[slotKey]?.configured) || (!clientId && clientSecret && !credStatus?.[slotKey]?.configured)) {
      const msg = 'Please enter both App ID (x-client-id) and Secret Key (x-secret-key) to test.';
      setLiveTestResults((prev) => ({
        ...prev,
        [slotKey]: {
          ok: false,
          gateway,
          mode,
          slotKey,
          message: msg,
          testedAt: new Date().toISOString(),
        },
      }));
      notify('Credentials incomplete', msg, 'error');
      return;
    }

    setTestingSlot(slotKey);
    try {
      const result = await testPaymentGatewayConnection({
        gateway,
        mode,
        ...(clientId ? { clientId } : {}),
        ...(clientSecret ? { clientSecret } : {}),
      });
      setBackendState('ready');
      setBackendErrorMsg('');
      setLiveTestResults((prev) => ({ ...prev, [slotKey]: result }));
      if (result.ok) {
        notify('Connection verified', result.message, 'success');
      } else {
        notify('Connection failed', result.message, 'error');
      }
      await loadCredentialStatus();
    } catch (err) {
      if (isGatewayFunctionUnavailableError(err)) {
        setBackendState('undeployed');
        setBackendErrorMsg(err instanceof Error ? err.message : '');
      }
      const message =
        err instanceof Error ? err.message : 'Unable to connect to payment gateway.';
      const failedResult: GatewayConnectionTestResult = {
        ok: false,
        gateway,
        mode,
        slotKey,
        message,
        testedAt: new Date().toISOString(),
      };
      setLiveTestResults((prev) => ({ ...prev, [slotKey]: failedResult }));
      notify('Connection test error', message, 'error');
    } finally {
      setTestingSlot(null);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userRecord) return;
    setSaving(true);
    try {
      // 1. Always save gateway enablement and Sandbox/Live mode to Firestore first
      const normalizedDraft = {
        ...draft,
        easebuzz: { ...draft.easebuzz, enabled: false },
        payu: { ...draft.payu, enabled: false },
        gpay: { ...draft.gpay, enabled: false },
        upi: { ...draft.upi, enabled: false },
      };
      setDraft(normalizedDraft);
      await saveAppSettings(
        { paymentGateways: normalizedDraft },
        { uid: userRecord.uid, email: userRecord.email, role: userRecord.role }
      );
      await refreshSettings();

      // 2. Also persist any unsaved App ID / Secret Key inputs if entered
      const slotDefs: Array<{
        slotKey: GatewayCredSlotKey;
        gateway: 'razorpay' | 'cashfree';
        mode: 'sandbox' | 'live';
      }> = [
        { slotKey: 'razorpay', gateway: 'razorpay', mode: 'live' },
        {
          slotKey: draft.cashfree.mode === 'live' ? 'cashfree_live' : 'cashfree_sandbox',
          gateway: 'cashfree',
          mode: draft.cashfree.mode === 'live' ? 'live' : 'sandbox',
        },
      ];

      let credentialError: Error | null = null;
      for (const s of slotDefs) {
        const entry = credInputs[s.slotKey];
        if (entry.clientId.trim() || entry.clientSecret.trim()) {
          if (!entry.clientId.trim()) {
            credentialError = new Error(
              `Please enter the App ID alongside the Secret Key for ${s.gateway === 'cashfree' ? `Cashfree (${s.mode})` : 'Razorpay'}.`
            );
            break;
          }
          try {
            await savePaymentGatewayCredentials({
              gateway: s.gateway,
              mode: s.mode,
              clientId: entry.clientId.trim(),
              ...(entry.clientSecret.trim() ? { clientSecret: entry.clientSecret.trim() } : {}),
            });
            setBackendState('ready');
            setBackendErrorMsg('');
            setCredInputs((prev) => ({
              ...prev,
              [s.slotKey]: { clientId: '', clientSecret: '', showSecret: false },
            }));
          } catch (credErr) {
            if (isGatewayFunctionUnavailableError(credErr)) {
              setBackendState('undeployed');
              setBackendErrorMsg(credErr instanceof Error ? credErr.message : '');
            }
            credentialError =
              credErr instanceof Error
                ? credErr
                : new Error('Unable to store gateway secret keys.');
            break;
          }
        }
      }

      await loadCredentialStatus();

      const enabled = ['razorpay', 'cashfree'].filter(
        (id) => normalizedDraft[id as PaymentGatewayId].enabled
      );

      if (credentialError) {
        notify(
          'Gateway toggles saved — keys pending backend',
          `${enabled.length ? `Enabled: ${enabled.join(', ')}. ` : ''}${credentialError.message}`,
          'info'
        );
      } else {
        notify(
          'Payment gateway settings updated',
          enabled.length
            ? `Enabled checkout providers: ${enabled.join(', ')}.`
            : 'All supported online payment gateways are disabled.',
          'success'
        );
      }
    } catch (err) {
      notify(
        'Failed to save gateways',
        err instanceof Error ? err.message : 'Unable to save payment gateway settings.',
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  const renderCredentialControls = (
    gateway: 'razorpay' | 'cashfree',
    mode: 'sandbox' | 'live',
    slotKey: GatewayCredSlotKey
  ) => {
    const slotInfo: GatewayCredentialSlotStatus | undefined = credStatus?.[slotKey];
    const input = credInputs[slotKey];
    const testResult = liveTestResults[slotKey];
    const displayTestOk =
      testResult !== undefined
        ? testResult.ok
        : slotInfo?.lastTestOk !== undefined
          ? slotInfo.lastTestOk
          : undefined;
    const displayTestMsg = testResult?.message ?? slotInfo?.lastTestMessage;
    const isTesting = testingSlot === slotKey;
    const isSavingCred = savingSlot === slotKey;
    const hasUnsavedDraft = Boolean(input.clientId.trim() || input.clientSecret.trim());

    return (
      <div className="space-y-3 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-semibold text-[#18142C]">
            {gateway === 'cashfree'
              ? `API Credentials (${mode === 'live' ? 'Live' : 'Sandbox'})`
              : 'API Credentials'}
          </span>
          {loadingCreds && !slotInfo ? (
            <span className="text-slate-400">Checking server vault...</span>
          ) : slotInfo?.configured ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-semibold text-emerald-700">
              <CheckCircle2 className="h-3 w-3 shrink-0" />
              <span>
                {slotInfo.source === 'portal'
                  ? `Saved (${slotInfo.appIdMasked})`
                  : `Secret Manager (${slotInfo.appIdMasked})`}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-semibold text-amber-800">
              <span>Not Configured</span>
            </span>
          )}
        </div>

        <div className="space-y-2.5">
          <div>
            <label
              htmlFor={`gw-appid-${slotKey}`}
              className="block text-[11px] font-semibold text-slate-700 mb-1"
            >
              {gateway === 'cashfree' ? 'App ID (x-client-id)' : 'App ID / Key ID (x-client-id)'}
            </label>
            <input
              id={`gw-appid-${slotKey}`}
              type="text"
              autoComplete="off"
              value={input.clientId}
              onChange={(e) => updateCredInput(slotKey, { clientId: e.target.value })}
              placeholder={
                slotInfo?.appIdMasked
                  ? `Saved: ${slotInfo.appIdMasked} (enter new to update)`
                  : gateway === 'razorpay'
                    ? 'e.g. rzp_test_... or rzp_live_...'
                    : `Enter Cashfree ${mode} App ID`
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs text-[#18142C] font-mono placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#7C3AED]/30 focus:border-[#7C3AED]"
            />
          </div>

          <div>
            <label
              htmlFor={`gw-secret-${slotKey}`}
              className="block text-[11px] font-semibold text-slate-700 mb-1"
            >
              Secret Key (x-secret-key)
            </label>
            <div className="relative">
              <input
                id={`gw-secret-${slotKey}`}
                type={input.showSecret ? 'text' : 'password'}
                autoComplete="new-password"
                value={input.clientSecret}
                onChange={(e) => updateCredInput(slotKey, { clientSecret: e.target.value })}
                placeholder={
                  slotInfo?.secretMasked
                    ? `Saved: ${slotInfo.secretMasked} (leave blank to keep)`
                    : 'Enter Secret Key (x-secret-key)'
                }
                className="w-full pl-3 pr-9 py-2 border border-slate-300 rounded-lg bg-white text-xs text-[#18142C] font-mono placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#7C3AED]/30 focus:border-[#7C3AED]"
              />
              <button
                type="button"
                aria-label={input.showSecret ? 'Hide secret key' : 'Show secret key'}
                onClick={() => updateCredInput(slotKey, { showSecret: !input.showSecret })}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                {input.showSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            disabled={isSavingCred || !hasUnsavedDraft}
            onClick={() => saveSingleSlotCredentials(gateway, mode, slotKey)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#18142C] hover:bg-[#2A2048] text-white text-xs font-semibold disabled:opacity-45 whitespace-nowrap"
          >
            {isSavingCred ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            <span>{isSavingCred ? 'Saving...' : 'Save Keys'}</span>
          </button>

          <button
            type="button"
            disabled={isTesting}
            onClick={() => handleTestConnection(gateway, mode, slotKey)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#7C3AED]/40 bg-white hover:bg-[#F3EEFF] text-[#6D28D9] text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
          >
            {isTesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wifi className="h-3.5 w-3.5" />
            )}
            <span>{isTesting ? 'Testing Connection...' : 'Test Connection'}</span>
          </button>
        </div>

        {displayTestOk !== undefined && (
          <div
            role="status"
            className={`rounded-lg border p-2.5 flex items-start gap-2 text-[11px] ${
              displayTestOk
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            {displayTestOk ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="font-bold">
                {displayTestOk ? 'Connected' : 'Connection Failed'}
              </div>
              {displayTestMsg && <div className="leading-snug">{displayTestMsg}</div>}
              {testResult && testResult.ok && hasUnsavedDraft && (
                <div className="text-[10px] font-semibold text-emerald-800">
                  Credentials tested live — click &ldquo;Save Keys&rdquo; above to store them.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const enabledSupportedCount = Number(draft.razorpay.enabled) + Number(draft.cashfree.enabled);

  return (
    <form onSubmit={handleSave} className="space-y-6">
      <div className="bg-white border border-[#E9E4F5] rounded-2xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display font-bold text-base text-[#18142C] flex items-center gap-2">
              <CreditCard className="h-5 w-5 text-[#7C3AED]" />
              <span>Payment Gateway Control</span>
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              Razorpay is the primary checkout. Cashfree is available as a separately selectable backup. Easebuzz and other providers remain disabled until their backend integrations are complete.
            </p>
          </div>
          <span className="px-3 py-1 rounded-lg bg-[#F3EEFF] text-xs font-mono font-semibold text-[#6D28D9] shrink-0 whitespace-nowrap">
            {enabledSupportedCount} / 2 Supported Gateways Enabled
          </span>
        </div>

        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-xs text-emerald-950">
          <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div>
              <strong>Server-encrypted &amp; Firebase Secret Manager protected:</strong> You can enter your gateway App ID (<code>x-client-id</code>) and Secret Key (<code>x-secret-key</code>) directly below and verify connectivity in real time. Keys are stored only on the server and never exposed to browsers.
            </div>
            <div className="text-emerald-900/90">
              Cashfree keeps separate Sandbox and Live credentials. Choose your environment below, add your keys, and click <strong>Test Connection</strong> before enabling checkout.
            </div>
          </div>
        </div>

        {backendState === 'undeployed' && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-3 text-xs text-amber-950">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-bold">Cloud Functions deployment required for Save Keys &amp; Test Connection</div>
                  <div className="leading-relaxed text-amber-900">
                    Gateway toggles (Enabled / Disabled / Environment) still save directly to Firestore. Storing App IDs &amp; Secret Keys and running live connection tests requires deploying the updated Firebase Cloud Functions to project <code className="px-1 py-0.5 rounded bg-amber-100 font-mono text-[11px]">gen-lang-client-0847571180</code>.
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void loadCredentialStatus()}
                disabled={loadingCreds}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-950 text-xs font-semibold shrink-0 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingCreds ? 'animate-spin' : ''}`} />
                <span>{loadingCreds ? 'Checking...' : 'Check Status'}</span>
              </button>
            </div>
            <div className="rounded-lg bg-white/90 border border-amber-200/90 p-3 space-y-2 text-[11px] text-amber-950">
              <div className="font-semibold">One-time setup checklist:</div>
              <ol className="list-decimal list-inside space-y-1 text-amber-900 leading-relaxed">
                <li>Confirm Firebase project <code className="font-mono">gen-lang-client-0847571180</code> is on the <strong>Blaze (pay-as-you-go)</strong> plan.</li>
                <li>
                  Run in your local project terminal:{' '}
                  <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono text-[10.5px]">
                    cd functions &amp;&amp; npm install &amp;&amp; cd .. &amp;&amp; firebase login &amp;&amp; firebase use gen-lang-client-0847571180 &amp;&amp; firebase deploy --only functions
                  </code>
                </li>
                <li>
                  When prompted by Firebase CLI, provide or create the required Firebase Secret Manager entries for Razorpay, Cashfree (Sandbox &amp; Live), and Resend email delivery.
                </li>
                <li>
                  Set your webhook URLs in Cashfree / Razorpay dashboards: <code className="font-mono text-[10.5px]">https://us-central1-gen-lang-client-0847571180.cloudfunctions.net/cashfreeWebhook</code> and <code className="font-mono text-[10.5px]">razorpayWebhook</code>.
                </li>
                <li>Click <strong>Check Status</strong> above, then test and save your keys.</li>
              </ol>
            </div>
          </div>
        )}

        {backendState === 'error' && backendErrorMsg && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2 text-xs text-rose-900">
            <XCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{backendErrorMsg}</span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {PAYMENT_GATEWAY_ORDER.map((id) => {
          const gw = draft[id];
          const isRazorpay = id === 'razorpay';
          const isCashfree = id === 'cashfree';
          const isSupported = isRazorpay || isCashfree;
          const isUpiStyle = id === 'gpay' || id === 'upi';
          const cfMode: 'sandbox' | 'live' = gw.mode === 'live' ? 'live' : 'sandbox';
          const cfSlotKey: GatewayCredSlotKey =
            cfMode === 'live' ? 'cashfree_live' : 'cashfree_sandbox';

          return (
            <div
              key={id}
              className={`bg-white border rounded-2xl p-5 space-y-4 transition-colors ${
                isSupported && gw.enabled ? 'border-[#7C3AED]/40 shadow-xs' : 'border-[#E9E4F5] opacity-85'
              }`}
            >
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#F0ECF9]">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {isUpiStyle ? (
                      <Smartphone className="h-4 w-4 text-slate-500 shrink-0" />
                    ) : (
                      <CreditCard className="h-4 w-4 text-[#7C3AED] shrink-0" />
                    )}
                    <h3 className="font-display font-bold text-sm text-[#18142C]">{gw.label}</h3>
                    {isSupported ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-semibold text-emerald-700">
                        <KeyRound className="h-2.5 w-2.5" />
                        <span>Server Vault</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-600">
                        Not Integrated
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">{gw.description}</p>
                </div>

                <label
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 shrink-0 whitespace-nowrap ${
                    isSupported ? 'cursor-pointer hover:bg-slate-100' : 'cursor-not-allowed opacity-60'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!isSupported}
                    checked={isSupported ? gw.enabled : false}
                    onChange={(e) => updateGateway(id, { enabled: e.target.checked })}
                    className="h-4 w-4 accent-[#7C3AED]"
                  />
                  <span className="text-xs font-semibold text-[#18142C]">
                    {isSupported ? (gw.enabled ? 'Enabled' : 'Disabled') : 'Unavailable'}
                  </span>
                </label>
              </div>

              {isRazorpay ? (
                <div className="rounded-xl bg-[#FAF9FE] border border-[#E9E4F5] p-3.5 text-xs text-slate-700 space-y-2.5">
                  <div>
                    <div className="font-semibold text-[#18142C]">Primary provider · Server verified</div>
                    <p className="text-[11px] text-slate-600 leading-relaxed mt-0.5">
                      Uses createPaymentOrder, verifyPayment and razorpayWebhook with portal vault or Firebase Secret Manager keys.
                    </p>
                  </div>
                  {renderCredentialControls('razorpay', 'live', 'razorpay')}
                </div>
              ) : isCashfree ? (
                <div className="rounded-xl bg-[#FAF9FE] border border-[#E9E4F5] p-3.5 text-xs text-slate-700 space-y-2.5">
                  <div>
                    <div className="font-semibold text-[#18142C]">Backup provider · Hosted checkout + server verification</div>
                    <p className="text-[11px] text-slate-600 leading-relaxed mt-0.5">
                      Uses createCashfreePaymentOrder, verifyCashfreePayment and cashfreeWebhook. The browser checkout response is not treated as proof of payment.
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 py-1 border-y border-[#E9E4F5]">
                    <label htmlFor="cashfree-mode" className="text-[11px] font-semibold text-slate-700">
                      Active Environment
                    </label>
                    <select
                      id="cashfree-mode"
                      value={cfMode}
                      onChange={(e) =>
                        updateGateway('cashfree', { mode: e.target.value as 'sandbox' | 'live' })
                      }
                      className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs font-semibold text-[#18142C]"
                    >
                      <option value="sandbox">Sandbox (Test)</option>
                      <option value="live">Live (Production)</option>
                    </select>
                  </div>

                  {renderCredentialControls('cashfree', cfMode, cfSlotKey)}
                </div>
              ) : (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-[11px] text-slate-500">
                  Disabled in customer checkout until the provider-specific order creation, server verification, and webhook handling are implemented and tested.
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-end">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-6 py-2.5 bg-[#18142C] hover:bg-[#2A2048] text-white text-sm font-semibold rounded-xl disabled:opacity-50 whitespace-nowrap"
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>{saving ? 'Saving Gateway Settings...' : 'Save Payment Gateway Settings'}</span>
        </button>
      </div>
    </form>
  );
};