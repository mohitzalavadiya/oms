"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { OtpCodeInput } from "@/components/auth/OtpCodeInput";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  enrollMfaTotpAction,
  getMfaOverviewAction,
  verifyMfaTotpAction,
} from "@/actions/account";
import { logoutAction } from "@/actions/auth";
import { sanitizeInternalRedirectPath } from "@oms/shared";
import { toast } from "sonner";
import { AlertCircle, Check, Copy, KeyRound, LogOut, ShieldCheck } from "lucide-react";

interface EnrollmentState {
  factorId: string;
  qrCode: string;
  secret: string;
}

export default function MfaEnrollClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextUrl = searchParams.get("next")
    ? sanitizeInternalRedirectPath(searchParams.get("next"), "/")
    : "/";

  const [loading, setLoading] = useState(true);
  const [enrollment, setEnrollment] = useState<EnrollmentState | null>(null);
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const res = await getMfaOverviewAction();
        if (!active) return;
        if (!res.ok || !res.overview) {
          router.replace("/login");
          return;
        }
        if (res.overview.verifiedTotpFactors.length > 0) {
          if (res.overview.currentLevel === "aal2") {
            router.replace(nextUrl);
          } else {
            router.replace(`/mfa/challenge?next=${encodeURIComponent(nextUrl)}`);
          }
          return;
        }
        const enrolled = await enrollMfaTotpAction("SelloOMS Authenticator");
        if (!active) return;
        if (enrolled.ok && enrolled.factorId && enrolled.qrCode && enrolled.secret) {
          setEnrollment({
            factorId: enrolled.factorId,
            qrCode: enrolled.qrCode,
            secret: enrolled.secret,
          });
        } else {
          setError(enrolled.error || "Unable to initialize authenticator enrollment.");
        }
      } catch {
        if (active) setError("Unable to initialize two-factor authentication setup.");
      } finally {
        if (active) setLoading(false);
      }
    }
    init();
    return () => {
      active = false;
    };
  }, [nextUrl, router]);

  const handleCopySecret = async () => {
    if (!enrollment?.secret) return;
    try {
      await navigator.clipboard.writeText(enrollment.secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollment) return;
    if (code.length !== 6) {
      setError("Please enter the 6-digit code from your authenticator app.");
      return;
    }
    setVerifying(true);
    setError(null);
    try {
      const res = await verifyMfaTotpAction(enrollment.factorId, code);
      if (res.ok) {
        toast.success("Two-factor authentication enabled", {
          description: "Your Business Owner workspace is now secured.",
        });
        if (nextUrl.startsWith("/api/integrations/amazon/login-uri/continue")) {
          window.location.assign(nextUrl);
          return;
        }
        router.replace(nextUrl);
        router.refresh();
      } else {
        setError(res.error || "Invalid authenticator code. Please try again.");
      }
    } catch {
      setError("Unable to verify authenticator code. Please try again.");
    } finally {
      setVerifying(false);
    }
  };

  const handleLogout = async () => {
    await logoutAction();
    router.replace("/login");
    router.refresh();
  };

  return (
    <AuthLayout
      variant="centered"
      maxWidth="lg"
      stepLabel="Step 3 of 3 — Mandatory 2FA Setup"
      title="Set up Two-Factor Authentication"
      subtitle="Link an authenticator app to protect your SelloOMS workspace."
    >
      {loading ? (
        <div className="py-10 flex flex-col items-center gap-3 text-xs text-slate-500">
          <Spinner size="default" />
          <span>Generating secure authenticator setup...</span>
        </div>
      ) : (
        <form onSubmit={handleVerify} className="space-y-5" noValidate>
          <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-3.5 flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 text-[#4F46E5] shrink-0 mt-0.5" />
            <p className="text-xs text-slate-700 leading-relaxed">
              Authenticator-based 2FA is mandatory for all SelloOMS Business Owners to protect
              marketplace credentials, orders, and payout data.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl p-3 flex items-center gap-2"
            >
              <AlertCircle className="size-4 shrink-0 text-rose-600" />
              <span className="font-medium">{error}</span>
            </div>
          )}

          {enrollment && (
            <>
              <div className="flex flex-col items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={enrollment.qrCode}
                  alt="Scan this QR code with your authenticator app"
                  className="h-44 w-44 rounded-lg border border-slate-200 bg-white p-2"
                />
                <p className="text-[11px] text-slate-500 text-center">
                  Scan with Google Authenticator, Authy, 1Password, or Microsoft Authenticator.
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
                    <KeyRound className="h-3.5 w-3.5 text-[#4F46E5]" />
                    Manual Setup Key
                  </span>
                  <button
                    type="button"
                    onClick={handleCopySecret}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#4F46E5] hover:text-indigo-700"
                  >
                    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copied ? "Copied" : "Copy key"}
                  </button>
                </div>
                <p className="font-mono text-xs text-[#0F172A] break-all select-all">
                  {enrollment.secret}
                </p>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="enroll-totp-0"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Enter 6-Digit Authenticator Code
                </label>
                <OtpCodeInput
                  value={code}
                  onChange={setCode}
                  disabled={verifying}
                  error={Boolean(error)}
                  idPrefix="enroll-totp"
                  ariaLabel="Authenticator setup 6-digit code"
                />
              </div>

              <Button
                type="submit"
                disabled={verifying || code.length !== 6}
                className="w-full h-11 rounded-xl bg-[#4F46E5] hover:bg-indigo-700 text-white font-semibold shadow-sm"
              >
                {verifying ? (
                  <>
                    <Spinner size="sm" className="mr-2" />
                    Activating 2FA...
                  </>
                ) : (
                  "Verify & Complete Setup"
                )}
              </Button>
            </>
          )}

          <div className="pt-1 text-center">
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-[#0F172A]"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out and return to login
            </button>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
