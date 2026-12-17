"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormik } from "formik";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  resetPasswordSchema,
  sanitizeInternalRedirectPath,
  PASSWORD_REGEX,
  type ResetPasswordInput,
} from "@oms/shared";
import { resetPasswordAction } from "@/actions/auth";
import { toast } from "sonner";
import { Eye, EyeOff, AlertCircle, CheckCircle2, Check, Lock } from "lucide-react";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  const formik = useFormik<ResetPasswordInput>({
    initialValues: {
      password: "",
      confirmPassword: "",
    },
    validationSchema: resetPasswordSchema,
    onSubmit: async (values, { setSubmitting }) => {
      setServerError(null);
      try {
        const result = await resetPasswordAction(values);
        if (result.success) {
          setSuccess(true);
          toast.success("Password reset successfully!", {
            description: "Your new credentials are now active.",
          });
          const target = sanitizeInternalRedirectPath(result.redirectUrl, "/login?reset=success");
          redirectTimerRef.current = setTimeout(() => {
            router.push(target);
            router.refresh();
          }, 1500);
        } else {
          setServerError(result.error || "Failed to reset password.");
        }
      } catch {
        setServerError("Failed to reset password. Your recovery link may have expired.");
      } finally {
        setSubmitting(false);
      }
    },
  });

  const pwd = formik.values.password;
  const passwordChecks = [
    { label: "8+ characters", met: pwd.length >= PASSWORD_REGEX.MIN_LENGTH },
    { label: "Uppercase letter", met: PASSWORD_REGEX.HAS_UPPERCASE.test(pwd) },
    { label: "Lowercase letter", met: PASSWORD_REGEX.HAS_LOWERCASE.test(pwd) },
    { label: "Numeric digit", met: PASSWORD_REGEX.HAS_NUMBER.test(pwd) },
    { label: "Special character", met: PASSWORD_REGEX.HAS_SPECIAL.test(pwd) },
  ];

  return (
    <AuthLayout
      title="Set a new password"
      subtitle="Choose a strong, unique password to secure your OMS business account"
    >
      {success ? (
        <div className="space-y-4 text-center py-2">
          <div className="size-12 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto shadow-xs">
            <CheckCircle2 className="size-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-sm font-bold text-slate-900">Password Changed Successfully</h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Your password has been updated and other active device sessions have been revoked. Redirecting you to sign in...
            </p>
          </div>
        </div>
      ) : (
        <form onSubmit={formik.handleSubmit} className="space-y-4" noValidate>
          {serverError && (
            <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl p-3 flex items-center gap-2">
              <AlertCircle className="size-4 shrink-0 text-rose-600" />
              <span className="leading-relaxed font-medium">{serverError}</span>
            </div>
          )}

          {/* New Password */}
          <FormFieldWrapper
            label="New Password"
            required
            htmlFor="password"
            error={formik.touched.password ? formik.errors.password : undefined}
          >
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-slate-400 pointer-events-none" />
              <Input
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                placeholder="••••••••"
                value={formik.values.password}
                onChange={formik.handleChange}
                onBlur={formik.handleBlur}
                disabled={formik.isSubmitting}
                className="pl-9 pr-10 h-10 text-xs font-medium rounded-xl border-slate-200 focus:border-indigo-500 bg-white/70"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 focus:outline-none cursor-pointer"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </FormFieldWrapper>

          {/* Password Requirements Checklist */}
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 space-y-2">
            <p className="text-[11px] font-bold text-slate-700">Password Requirements</p>
            <div className="grid grid-cols-2 gap-1.5 text-[10px]">
              {passwordChecks.map((item) => (
                <div
                  key={item.label}
                  className={`flex items-center gap-1.5 ${
                    item.met ? "text-emerald-700 font-semibold" : "text-slate-400"
                  }`}
                >
                  <div
                    className={`size-3.5 rounded-full flex items-center justify-center ${
                      item.met ? "bg-emerald-50 text-emerald-600" : "bg-slate-200 text-slate-400"
                    }`}
                  >
                    {item.met ? <Check className="size-2.5 stroke-[3]" /> : "•"}
                  </div>
                  <span>{item.label}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Confirm Password */}
          <FormFieldWrapper
            label="Confirm New Password"
            required
            htmlFor="confirmPassword"
            error={formik.touched.confirmPassword ? formik.errors.confirmPassword : undefined}
          >
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-slate-400 pointer-events-none" />
              <Input
                id="confirmPassword"
                name="confirmPassword"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                placeholder="••••••••"
                value={formik.values.confirmPassword}
                onChange={formik.handleChange}
                onBlur={formik.handleBlur}
                disabled={formik.isSubmitting}
                className="pl-9 pr-10 h-10 text-xs font-medium rounded-xl border-slate-200 focus:border-indigo-500 bg-white/70"
              />
            </div>
          </FormFieldWrapper>

          <Button
            type="submit"
            className="w-full h-10 font-bold cursor-pointer text-xs rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
            disabled={formik.isSubmitting}
          >
            {formik.isSubmitting ? (
              <span className="flex items-center gap-2">
                <Spinner size="sm" />
                Updating password...
              </span>
            ) : (
              "Set New Password"
            )}
          </Button>

          <div className="text-center pt-3 border-t border-slate-100">
            <Link
              href="/login"
              className="text-xs text-indigo-600 font-bold hover:text-indigo-700"
            >
              Return to sign in
            </Link>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
