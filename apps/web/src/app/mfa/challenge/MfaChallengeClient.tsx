"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { OtpCodeInput } from "@/components/auth/OtpCodeInput";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { getMfaOverviewAction, verifyMfaTotpAction } from "@/actions/account";
import { logoutAction } from "@/actions/auth";
import { sanitizeInternalRedirectPath } from "@oms/shared";
import { toast } from "sonner";
import { AlertCircle, LogOut, ShieldCheck } from "lucide-react";

export default function MfaChallengeClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextUrl = searchParams.get("next")
    ? sanitizeInternalRedirectPath(searchParams.get("next"), "/")
    : "/";

  const [loading, setLoading] = useState(true);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const res = await getMfaOverviewAction();
        if (!active) return;
        if (!res.ok || !res.overview) {
          if (res.error === "Authentication required.") {
            router.replace("/login?authChecked=1");
          } else {
            setError(res.error || "Unable to load two-factor authentication challenge.");
          }
          return;
        }
        if (res.overview.verifiedTotpFactors.length === 0) {
          router.replace(`/mfa/enroll?next=${encodeURIComponent(nextUrl)}`);
          return;
        }
        if (res.overview.currentLevel === "aal2") {
          if (nextUrl.startsWith("/api/integrations/amazon/login-uri/continue")) {
            window.location.assign(nextUrl);
            return;
          }
          router.replace(nextUrl);
          return;
        }
        setFactorId(res.overview.verifiedTotpFactors[0].id);
      } catch {
        if (active) setError("Unable to load two-factor authentication challenge.");
      } finally {
        if (active) setLoading(false);
      }
    }
    init();
    return () => {
      active = false;
    };
  }, [nextUrl, router]);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId) return;
    if (code.length !== 6) {
      setError("Please enter the 6-digit code from your authenticator app.");
      return;
    }
    setVerifying(true);
    setError(null);
    try {
      const res = await verifyMfaTotpAction(factorId, code);
      if (res.ok) {
        toast.success("Verification successful", {
          description: "Welcome back to your workspace.",
        });
        if (nextUrl.startsWith("/api/integrations/amazon/login-uri/continue")) {
          window.location.assign(nextUrl);
          return;
        }
        router.replace(nextUrl);
        router.refresh();
      } else {
        setError(res.error || "Invalid or expired authenticator code.");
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
      stepLabel="Two-Factor Verification"
      title="Authenticator Verification"
      subtitle="Verify your identity to access your SelloOMS workspace."
    >
      {loading ? (
        <div className="py-10 flex flex-col items-center gap-3 text-xs text-slate-500">
          <Spinner size="default" />
          <span>Checking verification status...</span>
        </div>
      ) : (
        <form onSubmit={handleVerify} className="space-y-5" noValidate>
          <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-3.5 flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 text-[#4F46E5] shrink-0 mt-0.5" />
            <p className="text-xs text-slate-700 leading-relaxed">
              Enter the 6-digit verification code from your authenticator app to unlock your
              Business Owner dashboard.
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

          <div className="space-y-2">
            <label
              htmlFor="challenge-totp-0"
              className="block text-xs font-semibold text-slate-700"
            >
              6-Digit Authenticator Code
            </label>
            <OtpCodeInput
              value={code}
              onChange={setCode}
              disabled={verifying}
              error={Boolean(error)}
              idPrefix="challenge-totp"
              ariaLabel="Two-factor authentication 6-digit code"
            />
          </div>

          <Button
            type="submit"
            disabled={verifying || code.length !== 6 || !factorId}
            className="w-full h-11 rounded-xl bg-[#4F46E5] hover:bg-indigo-700 text-white font-semibold shadow-sm"
          >
            {verifying ? (
              <>
                <Spinner size="sm" className="mr-2" />
                Verifying...
              </>
            ) : (
              "Verify & Continue"
            )}
          </Button>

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
