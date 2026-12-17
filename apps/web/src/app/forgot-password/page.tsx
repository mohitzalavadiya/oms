"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { OtpCodeInput } from "@/components/auth/OtpCodeInput";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  forgotPasswordAction,
  resetPasswordAction,
  verifyRecoveryOtpAction,
} from "@/actions/auth";
import { verifyMfaTotpAction } from "@/actions/account";
import { PASSWORD_REGEX } from "@oms/shared";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";

type RecoveryStep = "email" | "otp" | "mfa" | "password" | "done";

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return email;
  const visible = local.slice(0, 2);
  return `${visible}${"*".repeat(Math.max(2, local.length - 2))}@${domain}`;
}

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [step, setStep] = useState<RecoveryStep>("email");
  const [email, setEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [factorId, setFactorId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes("@")) {
      setError("Please enter a valid email address.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await forgotPasswordAction({ email: trimmed });
      if (res.success) {
        setCooldown(60);
        setStep("otp");
      } else {
        setError(res.error || "Unable to send recovery code.");
      }
    } catch {
      setError("Unable to process your request. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleResendOtp = async () => {
    if (cooldown > 0 || busy || !email.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await forgotPasswordAction({ email: email.trim() });
      toast.success("Recovery code sent", {
        description: "If an account exists, a new recovery code has been sent.",
      });
      setCooldown(60);
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otpCode.length !== 6) {
      setError("Please enter the 6-digit recovery code.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await verifyRecoveryOtpAction({ email: email.trim(), code: otpCode });
      if (res.success) {
        if (res.mfaRequired && res.factorId) {
          setFactorId(res.factorId);
          setStep("mfa");
        } else {
          setStep("password");
        }
      } else {
        setError(res.error || "Invalid or expired recovery code.");
      }
    } catch {
      setError("Unable to verify recovery code. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId || totpCode.length !== 6) {
      setError("Please enter the 6-digit code from your authenticator app.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await verifyMfaTotpAction(factorId, totpCode);
      if (res.ok) {
        setStep("password");
      } else {
        setError(res.error || "Invalid authenticator code.");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown client error";
      console.error("[ForgotPassword MFA Client Error]", msg);
      setError("Unable to verify authenticator code. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await resetPasswordAction({ password, confirmPassword });
      if (res.success) {
        setStep("done");
        toast.success("Password reset complete", {
          description: "Sign in with your new password.",
        });
        router.push("/login?reset=success");
        router.refresh();
      } else {
        setError(res.error || "Failed to reset password.");
      }
    } catch {
      setError("Unable to reset password. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const passwordChecks = [
    { label: `${PASSWORD_REGEX.MIN_LENGTH}+ characters`, met: password.length >= PASSWORD_REGEX.MIN_LENGTH },
    { label: "Uppercase letter", met: PASSWORD_REGEX.HAS_UPPERCASE.test(password) },
    { label: "Lowercase letter", met: PASSWORD_REGEX.HAS_LOWERCASE.test(password) },
    { label: "Numeric digit", met: PASSWORD_REGEX.HAS_NUMBER.test(password) },
    { label: "Special character", met: PASSWORD_REGEX.HAS_SPECIAL.test(password) },
  ];

  const titles: Record<RecoveryStep, { stepLabel: string; title: string; subtitle: string }> = {
    email: {
      stepLabel: "Password Recovery — Step 1",
      title: "Forgot your password?",
      subtitle: "Enter your Business Owner email to receive a 6-digit recovery code.",
    },
    otp: {
      stepLabel: "Password Recovery — Step 2",
      title: "Verify recovery code",
      subtitle: "Enter the 6-digit code sent to your email address.",
    },
    mfa: {
      stepLabel: "Password Recovery — Step 3",
      title: "Two-Factor Verification",
      subtitle: "Verify your authenticator app before changing your password.",
    },
    password: {
      stepLabel: "Password Recovery — Final Step",
      title: "Set a new password",
      subtitle: "Choose a strong password that meets SelloOMS security requirements.",
    },
    done: {
      stepLabel: "Password Reset Complete",
      title: "Password updated",
      subtitle: "Redirecting you to the sign-in screen.",
    },
  };

  const header = titles[step];

  return (
    <AuthLayout
      variant={step === "email" ? "split" : "centered"}
      stepLabel={header.stepLabel}
      title={header.title}
      subtitle={header.subtitle}
    >
      {error && (
        <div
          role="alert"
          className="mb-4 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl p-3 flex items-center gap-2"
        >
          <AlertCircle className="size-4 shrink-0 text-rose-600" />
          <span className="font-medium">{error}</span>
        </div>
      )}

      {step === "email" && (
        <form onSubmit={handleRequestOtp} className="space-y-4" noValidate>
          <FormFieldWrapper label="Email Address" required htmlFor="recovery-email">
            <div className="relative">
              <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                id="recovery-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@business.com"
                autoComplete="email"
                className="pl-10 h-11 rounded-xl border-slate-200"
              />
            </div>
          </FormFieldWrapper>

          <Button
            type="submit"
            disabled={busy}
            className="w-full h-11 rounded-xl bg-[#4F46E5] hover:bg-indigo-700 text-white font-semibold"
          >
            {busy ? (
              <>
                <Spinner size="sm" className="mr-2" />
                Sending Recovery Code...
              </>
            ) : (
              "Send Recovery Code"
            )}
          </Button>

          <div className="text-center pt-2">
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-[#0F172A]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Sign In
            </Link>
          </div>
        </form>
      )}

      {step === "otp" && (
        <form onSubmit={handleVerifyOtp} className="space-y-5" noValidate>
          <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl p-3">
            If an account exists for{" "}
            <span className="font-semibold text-[#0F172A]">{maskEmail(email)}</span>, a
            6-digit recovery code has been sent.
          </p>

          <OtpCodeInput
            value={otpCode}
            onChange={setOtpCode}
            disabled={busy}
            error={Boolean(error)}
            idPrefix="recovery-otp"
            ariaLabel="Password recovery 6-digit email code"
          />

          <Button
            type="submit"
            disabled={busy || otpCode.length !== 6}
            className="w-full h-11 rounded-xl bg-[#4F46E5] hover:bg-indigo-700 text-white font-semibold"
          >
            {busy ? (
              <>
                <Spinner size="sm" className="mr-2" />
                Verifying...
              </>
            ) : (
              "Verify Recovery Code"
            )}
          </Button>

          <div className="flex items-center justify-between text-xs pt-1">
            <button
              type="button"
              onClick={() => setStep("email")}
              className="inline-flex items-center gap-1 text-slate-500 hover:text-[#0F172A]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Change email
            </button>
            <button
              type="button"
              onClick={handleResendOtp}
              disabled={cooldown > 0 || busy}
              className="inline-flex items-center gap-1.5 font-semibold text-[#4F46E5] hover:text-indigo-700 disabled:text-slate-400"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend Code"}
            </button>
          </div>
        </form>
      )}

      {step === "mfa" && (
        <form onSubmit={handleVerifyMfa} className="space-y-5" noValidate>
          <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-3.5 flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 text-[#4F46E5] shrink-0 mt-0.5" />
            <p className="text-xs text-slate-700 leading-relaxed">
              Your account is protected by Two-Factor Authentication. Enter your 6-digit
              authenticator code to continue password recovery.
            </p>
          </div>

          <OtpCodeInput
            value={totpCode}
            onChange={setTotpCode}
            disabled={busy}
            error={Boolean(error)}
            idPrefix="recovery-totp"
            ariaLabel="Authenticator 6-digit code"
          />

          <Button
            type="submit"
            disabled={busy || totpCode.length !== 6}
            className="w-full h-11 rounded-xl bg-[#4F46E5] hover:bg-indigo-700 text-white font-semibold"
          >
            {busy ? (
              <>
                <Spinner size="sm" className="mr-2" />
                Verifying...
              </>
            ) : (
              "Verify Authenticator Code"
            )}
          </Button>
        </form>
      )}

      {step === "password" && (
        <form onSubmit={handleResetPassword} className="space-y-4" noValidate>
          <FormFieldWrapper label="New Password" required htmlFor="recovery-new-password">
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                id="recovery-new-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                className="pl-10 pr-10 h-11 rounded-xl border-slate-200"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </FormFieldWrapper>

          <FormFieldWrapper label="Confirm New Password" required htmlFor="recovery-confirm-password">
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                id="recovery-confirm-password"
                type={showPassword ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                className="pl-10 h-11 rounded-xl border-slate-200"
              />
            </div>
          </FormFieldWrapper>

          <ul className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-500 pt-1">
            {passwordChecks.map((check) => (
              <li
                key={check.label}
                className={`flex items-center gap-1.5 ${check.met ? "text-emerald-700 font-medium" : ""}`}
              >
                <Check className={`h-3 w-3 ${check.met ? "text-emerald-600" : "text-slate-300"}`} />
                {check.label}
              </li>
            ))}
          </ul>

          <Button
            type="submit"
            disabled={busy}
            className="w-full h-11 rounded-xl bg-[#4F46E5] hover:bg-indigo-700 text-white font-semibold"
          >
            {busy ? (
              <>
                <Spinner size="sm" className="mr-2" />
                Updating Password...
              </>
            ) : (
              "Reset Password"
            )}
          </Button>
        </form>
      )}

      {step === "done" && (
        <div className="py-6 text-center space-y-3">
          <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
          <p className="text-sm font-medium text-slate-700">
            Your password has been updated. Redirecting to login...
          </p>
        </div>
      )}
    </AuthLayout>
  );
}
