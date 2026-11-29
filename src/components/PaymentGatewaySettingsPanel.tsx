import React, { useEffect, useState } from 'react';
import { CheckCircle2, CreditCard, KeyRound, ShieldCheck, Smartphone } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { PAYMENT_GATEWAY_ORDER } from '../lib/constants';
import { mergePaymentGateways, saveAppSettings } from '../lib/firestoreService';
import type { PaymentGatewayConfig, PaymentGatewayId } from '../types';

export const PaymentGatewaySettingsPanel: React.FC = () => {
  const { userRecord, appSettings, refreshSettings } = useAuth();
  const { notify } = useToast();
  const [draft, setDraft] = useState<Record<PaymentGatewayId, PaymentGatewayConfig>>(() =>
    mergePaymentGateways(appSettings.paymentGateways)
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(mergePaymentGateways(appSettings.paymentGateways));
  }, [appSettings.paymentGateways]);

  const updateGateway = (id: PaymentGatewayId, patch: Partial<PaymentGatewayConfig>) => {
    setDraft((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userRecord) return;
    setSaving(true);
    try {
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
      const enabled = ['razorpay', 'cashfree'].filter((id) => normalizedDraft[id as PaymentGatewayId].enabled);
      notify(
        'Payment gateway settings updated',
        enabled.length ? `Enabled checkout providers: ${enabled.join(', ')}.` : 'All supported online payment gateways are disabled.',
        'success'
      );
    } catch (err) {
      notify('Failed to save gateways', err instanceof Error ? err.message : 'Unable to save payment gateway settings.', 'error');
    } finally {
      setSaving(false);
    }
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
          <span className="px-3 py-1 rounded-lg bg-[#F3EEFF] text-xs font-mono font-semibold text-[#6D28D9] shrink-0">
            {enabledSupportedCount} / 2 Supported Gateways Enabled
          </span>
        </div>

        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-xs text-emerald-950">
          <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div>
              <strong>Backend-managed credentials:</strong> Razorpay and Cashfree API credentials are stored only in Firebase Secret Manager. This panel stores enablement and environment selection, never secret keys.
            </div>
            <div className="text-emerald-900/90">
              Cashfree requires separate sandbox and live Client ID/Client Secret pairs in Secret Manager. Enable Cashfree only after the appropriate credentials and webhook URL have been configured and tested.
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {PAYMENT_GATEWAY_ORDER.map((id) => {
          const gw = draft[id];
          const isRazorpay = id === 'razorpay';
          const isCashfree = id === 'cashfree';
          const isSupported = isRazorpay || isCashfree;
          const isUpiStyle = id === 'gpay' || id === 'upi';
          return (
            <div
              key={id}
              className={`bg-white border rounded-2xl p-5 space-y-4 transition-colors ${
                isSupported && gw.enabled ? 'border-[#7C3AED]/40 shadow-xs' : 'border-[#E9E4F5] opacity-75'
              }`}
            >
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#F0ECF9]">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {isUpiStyle ? <Smartphone className="h-4 w-4 text-slate-500 shrink-0" /> : <CreditCard className="h-4 w-4 text-[#7C3AED] shrink-0" />}
                    <h3 className="font-display font-bold text-sm text-[#18142C]">{gw.label}</h3>
                    {isSupported ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-semibold text-emerald-700">
                        <KeyRound className="h-2.5 w-2.5" />
                        <span>Secret Manager</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-600">
                        Not Integrated
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">{gw.description}</p>
                </div>

                <label className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 shrink-0 ${isSupported ? 'cursor-pointer hover:bg-slate-100' : 'cursor-not-allowed opacity-60'}`}>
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
                <div className="rounded-xl bg-[#FAF9FE] border border-[#E9E4F5] p-3.5 text-xs text-slate-700 space-y-1">
                  <div className="font-semibold text-[#18142C]">Primary provider · Server verified</div>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Uses createPaymentOrder, verifyPayment and razorpayWebhook. Razorpay keys and webhook secret remain in Firebase Secret Manager.
                  </p>
                </div>
              ) : isCashfree ? (
                <div className="rounded-xl bg-[#FAF9FE] border border-[#E9E4F5] p-3.5 text-xs text-slate-700 space-y-2">
                  <div className="font-semibold text-[#18142C]">Backup provider · Hosted checkout + server verification</div>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Uses createCashfreePaymentOrder, verifyCashfreePayment and cashfreeWebhook. The browser checkout response is not treated as proof of payment.
                  </p>
                  <div className="flex items-center gap-2 pt-1">
                    <label htmlFor="cashfree-mode" className="text-[11px] font-semibold text-slate-600">Environment</label>
                    <select
                      id="cashfree-mode"
                      value={gw.mode}
                      onChange={(e) => updateGateway('cashfree', { mode: e.target.value as 'sandbox' | 'live' })}
                      className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs font-semibold"
                    >
                      <option value="sandbox">Sandbox</option>
                      <option value="live">Live</option>
                    </select>
                  </div>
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
        <button type="submit" disabled={saving} className="inline-flex items-center gap-2 px-6 py-2.5 bg-[#18142C] hover:bg-[#2A2048] text-white text-sm font-semibold rounded-xl disabled:opacity-50">
          <CheckCircle2 className="h-4 w-4" />
          <span>{saving ? 'Saving Gateway Settings...' : 'Save Payment Gateway Settings'}</span>
        </button>
      </div>
    </form>
  );
};