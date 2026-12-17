"use client";

import { useEffect, useState, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { OtpCodeInput } from "@/components/auth/OtpCodeInput";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { resendSignupOtpAction, verifyEmailOtpAction } from "@/actions/auth";
import { toast } from "sonner";
import { AlertCircle, ArrowLeft, MailCheck, RefreshCw } from "lucide-react";

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return email;
  const visible = local.slice(0, 2);
  return `${visible}${"*".repeat(Math.max(2, local.length - 2))}@${domain}`;
}

function VerifyEmailForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const email = (searchParams.get("email") ?? "").trim();

  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldown, setCooldown] = useState(60);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) {
      setError("Missing registration email address. Please start signup again.");
      return;
    }
    if (code.length !== 6) {
      setError("Please enter the complete 6-digit verification code.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await verifyEmailOtpAction({ email, code });
      if (res.success) {
        toast.success("Email verified", {
          description: "Continue with mandatory two-factor authentication setup.",
        });
        router.push(res.redirectUrl || "/mfa/enroll");
        router.refresh();
      } else {
        setError(res.error || "Invalid or expired verification code.");
      }
    } catch {
      setError("Failed to verify email code. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (!email || cooldown > 0 || resending) return;
    setResending(true);
    setError(null);
    try {
      const res = await resendSignupOtpAction({ email });
      toast.success("Verification code sent", {
        description: res.message,
      });
      setCooldown(60);
    } catch {
      setError("Unable to resend verification code right now.");
    } finally {
      setResending(false);
    }
  };

  return (
    <form onSubmit={handleVerify} className="space-y-5" noValidate>
      <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-3.5 flex items-start gap-3">
        <MailCheck className="h-5 w-5 text-[#4F46E5] shrink-0 mt-0.5" />
        <div className="text-xs text-slate-700 leading-relaxed">
          We sent a 6-digit verification code to{" "}
          <span className="font-semibold text-[#0F172A]">
            {email ? maskEmail(email) : "your email"}
          </span>
          . Enter it below to activate your workspace onboarding.
        </div>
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
          htmlFor="verify-otp-0"
          className="block text-xs font-semibold text-slate-700"
        >
          6-Digit Email Code
        </label>
        <OtpCodeInput
          value={code}
          onChange={setCode}
          disabled={submitting}
          error={Boolean(error)}
          idPrefix="verify-otp"
          ariaLabel="Email verification 6-digit code"
        />
      </div>

      <Button
        type="submit"
        disabled={submitting || code.length !== 6}
        className="w-full h-11 rounded-xl bg-[#4F46E5] hover:bg-indigo-700 text-white font-semibold shadow-sm"
      >
        {submitting ? (
          <>
            <Spinner size="sm" className="mr-2" />
            Verifying Code...
          </>
        ) : (
          "Verify Email & Continue"
        )}
      </Button>

      <div className="flex items-center justify-between pt-2 text-xs">
        <Link
          href="/register"
          className="inline-flex items-center gap-1.5 font-medium text-slate-500 hover:text-[#0F172A]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Signup
        </Link>

        <button
          type="button"
          onClick={handleResend}
          disabled={cooldown > 0 || resending || !email}
          className="inline-flex items-center gap-1.5 font-semibold text-[#4F46E5] hover:text-indigo-700 disabled:text-slate-400 disabled:cursor-not-allowed"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {cooldown > 0 ? `Resend in ${cooldown}s` : resending ? "Sending..." : "Resend Code"}
        </button>
      </div>
    </form>
  );
}

export default function VerifyEmailPage() {
  return (
    <AuthLayout
      variant="centered"
      stepLabel="Step 2 of 3 — Email Verification"
      title="Verify your email address"
      subtitle="Confirm your Business Owner email before setting up two-factor authentication."
    >
      <Suspense fallback={<div className="py-8 text-center text-xs text-slate-500">Loading...</div>}>
        <VerifyEmailForm />
      </Suspense>
    </AuthLayout>
  );
}
