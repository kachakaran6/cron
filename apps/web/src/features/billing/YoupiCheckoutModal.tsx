import React, { useEffect, useState, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  X,
  QrCode,
  ExternalLink,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Copy,
  CheckCheck,
  ShieldCheck,
  Clock,
  Sparkles,
} from 'lucide-react';
import {
  createYoupiSession,
  fetchYoupiPaymentStatus,
  YoupiSessionDTO,
  YoupiStatusDTO,
} from '../../services/api';

export const YOUPI_PENDING_PAYMENT_KEY = 'samast_youpi_pending_payment';

interface YoupiCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  planId: 'pro' | 'annual';
  initialPaymentId?: string | null;
  onActivated?: (status: YoupiStatusDTO) => void;
}

export default function YoupiCheckoutModal({
  isOpen,
  onClose,
  planId,
  initialPaymentId,
  onActivated,
}: YoupiCheckoutModalProps) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<YoupiSessionDTO | null>(null);
  const [statusData, setStatusData] = useState<YoupiStatusDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [method, setMethod] = useState<'UPI' | 'MANUAL_UPI'>('UPI');

  const activePaymentId = initialPaymentId || session?.paymentId || null;
  const currentStatus = statusData?.status || session?.status || 'pending';

  const refreshEntitlements = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['user-subscription'] }),
      queryClient.invalidateQueries({ queryKey: ['gumroad-tiers'] }),
      queryClient.invalidateQueries({ queryKey: ['public-pricing-tiers'] }),
      queryClient.invalidateQueries({ queryKey: ['billing-config'] }),
    ]);
  }, [queryClient]);

  const startSession = useCallback(
    async (selectedMethod: 'UPI' | 'MANUAL_UPI' = method) => {
      setLoading(true);
      setError(null);
      setStatusData(null);
      try {
        const returnUrl = `${window.location.origin}/dashboard/billing?youpi_return=1`;
        const res = await createYoupiSession({
          planId,
          returnUrl,
          method: selectedMethod,
        });
        setSession(res);
        try {
          sessionStorage.setItem(
            YOUPI_PENDING_PAYMENT_KEY,
            JSON.stringify({ paymentId: res.paymentId, planId }),
          );
        } catch {
          // Ignore storage errors
        }
      } catch (err: any) {
        setError(err?.message || 'Failed to create YouPI-PG payment session.');
      } finally {
        setLoading(false);
      }
    },
    [planId, method],
  );

  const checkStatus = useCallback(
    async (paymentIdToCheck: string) => {
      setChecking(true);
      try {
        const res = await fetchYoupiPaymentStatus(paymentIdToCheck);
        setStatusData(res);
        if (res.status === 'completed' || res.activated) {
          try {
            sessionStorage.removeItem(YOUPI_PENDING_PAYMENT_KEY);
          } catch {
            // Ignore storage errors
          }
          await refreshEntitlements();
          onActivated?.(res);
        } else if (res.status === 'failed' || res.status === 'expired') {
          try {
            sessionStorage.removeItem(YOUPI_PENDING_PAYMENT_KEY);
          } catch {
            // Ignore storage errors
          }
        }
      } catch (err: any) {
        setError(err?.message || 'Failed to check payment status.');
      } finally {
        setChecking(false);
      }
    },
    [onActivated, refreshEntitlements],
  );

  useEffect(() => {
    if (!isOpen) return;

    if (initialPaymentId) {
      checkStatus(initialPaymentId);
    } else {
      startSession(method);
    }
  }, [isOpen, initialPaymentId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Poll every 3s while payment is pending
  useEffect(() => {
    if (!isOpen || !activePaymentId || currentStatus !== 'pending') return;

    const timer = window.setInterval(() => {
      checkStatus(activePaymentId);
    }, 3000);

    return () => window.clearInterval(timer);
  }, [isOpen, activePaymentId, currentStatus, checkStatus]);

  if (!isOpen) return null;

  const planLabel = planId === 'annual' ? 'Annual Power Pass' : 'Pro Platform Monthly';

  const handleCopyCheckoutUrl = () => {
    if (!session?.checkoutUrl) return;
    navigator.clipboard.writeText(session.checkoutUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border p-6 shadow-2xl relative bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 space-y-5">
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-100 transition-colors cursor-pointer"
          aria-label="Close modal"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Header */}
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <QrCode className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-bold">Pay with YouPI-PG</h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                UPI 0% Fee
              </span>
            </div>
            <p className="text-xs text-zinc-500 mt-0.5">
              {planLabel} {session ? `• ₹${session.amount.toLocaleString()} INR` : ''}
            </p>
          </div>
        </div>

        {/* Loading state */}
        {loading && (
          <div className="py-10 flex flex-col items-center justify-center gap-3 text-xs text-zinc-500">
            <RefreshCw className="w-6 h-6 animate-spin text-emerald-500" />
            <span>Creating secure YouPI-PG UPI payment session...</span>
          </div>
        )}

        {/* Error state */}
        {!loading && error && (
          <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-200 space-y-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-500 mt-0.5" />
              <div>
                <div className="font-semibold">Payment Session Error</div>
                <p className="mt-0.5 leading-relaxed">{error}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => startSession('UPI')}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 font-semibold cursor-pointer"
              >
                Retry UPI
              </button>
              <button
                type="button"
                onClick={() => {
                  setMethod('MANUAL_UPI');
                  startSession('MANUAL_UPI');
                }}
                className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 font-semibold cursor-pointer"
              >
                Try Manual UPI
              </button>
            </div>
          </div>
        )}

        {/* Completed / Activated state */}
        {!loading && currentStatus === 'completed' && (
          <div className="p-5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 space-y-3 text-center">
            <div className="w-11 h-11 rounded-full bg-emerald-500/20 text-emerald-500 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h4 className="text-sm font-bold text-emerald-800 dark:text-emerald-200 flex items-center justify-center gap-1.5">
                <Sparkles className="w-4 h-4 text-amber-500" />
                <span>Payment Verified &amp; Plan Activated!</span>
              </h4>
              <p className="text-xs text-emerald-700 dark:text-emerald-300">
                Your workspace has been upgraded to <strong>{planLabel}</strong>. All new quotas and entitlements are now active.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2.5 px-4 rounded-xl btn-accent text-xs font-bold cursor-pointer"
            >
              Done
            </button>
          </div>
        )}

        {/* Failed / Expired state */}
        {!loading && (currentStatus === 'failed' || currentStatus === 'expired') && (
          <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 space-y-3 text-xs">
            <div className="flex items-start gap-2 text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500 mt-0.5" />
              <div>
                <div className="font-semibold uppercase">Payment {currentStatus}</div>
                <p className="mt-0.5">
                  This payment session did not complete ({statusData?.rawStatus || currentStatus}). You can start a fresh UPI session below.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => startSession(method)}
              className="px-4 py-2 rounded-lg btn-accent font-semibold cursor-pointer"
            >
              Create New Payment Session
            </button>
          </div>
        )}

        {/* Pending / Active Checkout Flow */}
        {!loading && !error && currentStatus === 'pending' && activePaymentId && (
          <div className="space-y-4">
            {/* Status Banner */}
            <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/70 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-500 animate-pulse shrink-0" />
                <div>
                  <div className="font-semibold">Awaiting UPI Payment</div>
                  <div className="text-[11px] text-zinc-500 font-mono">
                    ID: {activePaymentId}
                    {session?.queuePosition ? ` • Queue #${session.queuePosition}` : ''}
                  </div>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono uppercase font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                {statusData?.rawStatus || session?.rawStatus || 'INITIATED'}
              </span>
            </div>

            {/* Optional inline QR if provided directly */}
            {session?.qrCodeUrl && (
              <div className="flex flex-col items-center justify-center p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white">
                <img
                  src={session.qrCodeUrl}
                  alt="UPI Payment QR Code"
                  className="w-44 h-44 object-contain"
                />
                <span className="text-[11px] text-zinc-500 mt-2">
                  Scan with any UPI app (GPay, PhonePe, Paytm, BHIM)
                </span>
              </div>
            )}

            {/* Primary Checkout Actions */}
            {session?.checkoutUrl && (
              <div className="space-y-2.5">
                <a
                  href={session.checkoutUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition-colors"
                >
                  <QrCode className="w-4 h-4" />
                  <span>Open YouPI-PG Checkout &amp; UPI QR</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>

                <div className="flex items-center gap-2">
                  <a
                    href={session.checkoutUrl}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-[11px] font-semibold transition-colors"
                  >
                    <span>Redirect in This Tab</span>
                  </a>
                  <button
                    type="button"
                    onClick={handleCopyCheckoutUrl}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-[11px] font-semibold transition-colors cursor-pointer"
                  >
                    {copiedUrl ? (
                      <>
                        <CheckCheck className="w-3.5 h-3.5 text-emerald-500" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Link</span>
                      </>
                    )}
                  </button>
                </div>

                {session.upiIntentUrl && (
                  <a
                    href={session.upiIntentUrl}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs font-semibold hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
                  >
                    <span>Open Installed UPI App</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            )}

            {/* Manual Verify / Auto-polling notice */}
            <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3">
              <span className="text-[11px] text-zinc-500">
                Auto-checking status every 3s...
              </span>
              <button
                type="button"
                onClick={() => checkStatus(activePaymentId)}
                disabled={checking}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className={`w-3.5 h-3.5 text-emerald-500 ${checking ? 'animate-pulse' : ''}`} />
                <span>{checking ? 'Checking...' : 'Verify Payment Status'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
