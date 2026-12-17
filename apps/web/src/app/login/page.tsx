"use client";

import { useState, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useFormik } from "formik";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { loginSchema, sanitizeInternalRedirectPath, type LoginInput } from "@oms/shared";
import { loginAction } from "@/actions/auth";
import { resolvePostLoginRedirect } from "@/lib/auth/redirect";
import { toast } from "sonner";
import { Eye, EyeOff, AlertCircle, Mail, Lock } from "lucide-react";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState<string | null>(() => {
    const errorParam = searchParams.get("error");
    if (errorParam === "account_suspended") {
      return "Your account has been suspended. Please contact platform support.";
    }
    if (errorParam === "incomplete_provisioning") {
      return "Workspace provisioning is incomplete. Please log in again to recover.";
    }
    if (errorParam === "session_expired") {
      return "Your session expired due to inactivity. Please log in again.";
    }
    if (errorParam === "auth_callback_failed") {
      return "Authentication link is invalid or has expired. Please try logging in again.";
    }
    if (errorParam === "forbidden") {
      return "You do not have permission to access that area.";
    }
    if (searchParams.get("reset") === "success") {
      return null;
    }
    if (
      errorParam === "amazon_callback_invalid" ||
      errorParam === "amazon_state_invalid" ||
      errorParam === "amazon_seller_invalid" ||
      errorParam === "amazon_version_invalid" ||
      errorParam === "amazon_oauth_unavailable"
    ) {
      return "Amazon authorization parameters are invalid or expired. Please restart authorization from Amazon Seller Central.";
    }
    return null;
  });

  const formik = useFormik<LoginInput>({
    initialValues: {
      email: "",
      password: "",
    },
    validationSchema: loginSchema,
    onSubmit: async (values, { setSubmitting }) => {
      setServerError(null);
      try {
        const result = await loginAction(values);
        if (result.success) {
          toast.success("Welcome back!", {
            description: "Redirecting to your workspace...",
          });
          const safeDefault = sanitizeInternalRedirectPath(result.redirectUrl, "/");
          const hasAmazonPendingFlow = Boolean(searchParams.get("amazon_callback_uri"));
          let redirectTo: string;
          if (hasAmazonPendingFlow) {
            if (safeDefault.startsWith("/settings/account") || safeDefault.startsWith("/mfa")) {
              const targetPath = safeDefault.includes("mfaRequired=1")
                ? "/mfa/challenge"
                : safeDefault;
              const targetUrl = new URL(targetPath, window.location.origin);
              targetUrl.searchParams.set("next", "/api/integrations/amazon/login-uri/continue");
              redirectTo = `${targetUrl.pathname}${targetUrl.search}`;
            } else {
              redirectTo = "/api/integrations/amazon/login-uri/continue";
            }
          } else if (safeDefault === "/settings/account?mfaRequired=1") {
            const nextAfterMfa = sanitizeInternalRedirectPath(searchParams.get("redirectTo"), "/");
            redirectTo =
              nextAfterMfa && nextAfterMfa !== "/"
                ? `/mfa/challenge?next=${encodeURIComponent(nextAfterMfa)}`
                : "/mfa/challenge";
          } else {
            redirectTo = resolvePostLoginRedirect(
              safeDefault,
              searchParams.get("redirectTo")
            );
          }
          router.push(redirectTo);
          router.refresh();
        } else {
          setServerError(result.error || "Invalid email address or password.");
        }
      } catch {
        setServerError("Failed to sign in. Please check your network and try again.");
      } finally {
        setSubmitting(false);
      }
    },
  });

  const resetSuccess = searchParams.get("reset") === "success";

  return (
    <form onSubmit={formik.handleSubmit} className="space-y-4" noValidate>
      {resetSuccess && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl p-3 font-medium">
          Your password has been reset. Please sign in with your new password and authenticator code.
        </div>
      )}
      {serverError && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl p-3 flex items-center gap-2">
          <AlertCircle className="size-4 shrink-0 text-rose-600" />
          <span className="leading-relaxed font-medium">{serverError}</span>
        </div>
      )}

      {/* Email */}
      <FormFieldWrapper
        label="Email Address"
        required
        htmlFor="email"
        error={formik.touched.email ? formik.errors.email : undefined}
      >
        <div className="relative">
          <Mail className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-slate-400 pointer-events-none" />
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="merchant@example.com"
            value={formik.values.email}
            onChange={formik.handleChange}
            onBlur={formik.handleBlur}
            disabled={formik.isSubmitting}
            className="pl-9 h-10 text-xs font-medium rounded-xl border-slate-200 focus:border-indigo-500 bg-white/70"
          />
        </div>
      </FormFieldWrapper>

      {/* Password */}
      <FormFieldWrapper
        label="Password"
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
            autoComplete="current-password"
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

      {/* Forgot Password Link */}
      <div className="flex items-center justify-end">
        <Link
          href="/forgot-password"
          className="text-xs text-indigo-600 hover:text-indigo-700 font-semibold"
        >
          Forgot password?
        </Link>
      </div>

      {/* Submit Button */}
      <Button
        type="submit"
        className="w-full h-10 font-bold cursor-pointer text-xs rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
        disabled={formik.isSubmitting}
      >
        {formik.isSubmitting ? (
          <span className="flex items-center gap-2">
            <Spinner size="sm" />
            Signing in...
          </span>
        ) : (
          "Sign In to Workspace"
        )}
      </Button>

      {/* Registration Link */}
      <div className="text-center pt-3 border-t border-slate-100">
        <p className="text-xs text-slate-500">
          Don&apos;t have a workspace yet?{" "}
          <Link href="/register" className="text-indigo-600 font-bold hover:text-indigo-700">
            Register business
          </Link>
        </p>
      </div>
    </form>
  );
}

export default function LoginPage() {
  return (
    <AuthLayout
      title="Sign in to your workspace"
      subtitle="Enter your business credentials to access your OMS dashboard"
    >
      <Suspense
        fallback={
          <div className="flex items-center justify-center py-12">
            <Spinner size="lg" />
          </div>
        }
      >
        <LoginForm />
      </Suspense>
    </AuthLayout>
  );
}
