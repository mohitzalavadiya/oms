"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormik } from "formik";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { resetPasswordSchema, PASSWORD_REGEX, type ResetPasswordInput } from "@oms/shared";
import { resetPasswordAction } from "@/actions/auth";
import { toast } from "sonner";
import { Eye, EyeOff, AlertCircle, CheckCircle2, Check, Lock } from "lucide-react";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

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
          setTimeout(() => {
            router.push(result.redirectUrl || "/");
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
          <div className="size-12 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto shadow-2xs">
            <CheckCircle2 className="size-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-sm font-semibold text-foreground">Password Changed Successfully</h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Your password has been updated and other active device sessions have been revoked. Redirecting you to your workspace...
            </p>
          </div>
        </div>
      ) : (
        <form onSubmit={formik.handleSubmit} className="space-y-4" noValidate>
          {serverError && (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive flex items-start gap-2.5">
              <AlertCircle className="size-4 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{serverError}</span>
            </div>
          )}

          {/* New Password */}
          <FormFieldWrapper
            label="New password"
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
                className="h-10 text-xs pl-9 pr-10"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-foreground focus:outline-none cursor-pointer"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </FormFieldWrapper>

          {/* Password Requirements Checklist */}
          <div className="rounded-xl border border-border/70 bg-slate-50/70 p-3 space-y-2">
            <p className="text-[11px] font-semibold text-foreground">Password Requirements</p>
            <div className="grid grid-cols-2 gap-1.5 text-[10px]">
              {passwordChecks.map((item) => (
                <div
                  key={item.label}
                  className={`flex items-center gap-1.5 ${
                    item.met ? "text-emerald-700 font-medium" : "text-slate-400"
                  }`}
                >
                  <div
                    className={`size-3.5 rounded-full flex items-center justify-center ${
                      item.met ? "bg-emerald-100 text-emerald-700" : "bg-slate-200/80 text-slate-400"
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
            label="Confirm new password"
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
                className="h-10 text-xs pl-9"
              />
            </div>
          </FormFieldWrapper>

          {/* Submit Button */}
          <Button
            type="submit"
            className="w-full h-10.5 font-bold cursor-pointer bg-primary hover:bg-[#1E40AF] text-white shadow-md shadow-blue-600/20 text-xs rounded-xl transition-all"
            disabled={formik.isSubmitting}
          >
            {formik.isSubmitting ? (
              <span className="flex items-center gap-2">
                <Spinner size="sm" />
                Resetting password...
              </span>
            ) : (
              "Save New Password"
            )}
          </Button>

          <div className="text-center pt-2 border-t border-border/60">
            <Link
              href="/login"
              className="text-xs text-muted-foreground hover:text-foreground font-medium transition-colors"
            >
              Cancel and return to sign in
            </Link>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
