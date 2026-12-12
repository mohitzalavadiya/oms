"use client";

import { useState } from "react";
import Link from "next/link";
import { useFormik } from "formik";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { forgotPasswordSchema, type ForgotPasswordInput } from "@oms/shared";
import { forgotPasswordAction } from "@/actions/auth";
import { MailCheck, ArrowLeft, AlertCircle, Mail } from "lucide-react";

export default function ForgotPasswordPage() {
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const formik = useFormik<ForgotPasswordInput>({
    initialValues: {
      email: "",
    },
    validationSchema: forgotPasswordSchema,
    onSubmit: async (values, { setSubmitting }) => {
      setServerError(null);
      try {
        const result = await forgotPasswordAction(values);
        if (result.success) {
          setSubmitted(true);
        } else {
          setServerError(result.error || "Failed to process recovery request.");
        }
      } catch {
        setServerError("Failed to send reset link. Please check your network and try again.");
      } finally {
        setSubmitting(false);
      }
    },
  });

  return (
    <AuthLayout
      title="Reset your password"
      subtitle="Enter your registered account email to receive a secure recovery link"
    >
      {submitted ? (
        <div className="space-y-4 text-center py-2">
          <div className="size-12 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto shadow-xs">
            <MailCheck className="size-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-sm font-bold text-slate-900">Password Recovery Sent</h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              If an active account exists for <strong className="text-slate-800">{formik.values.email}</strong>, we have sent instructions to reset your password.
            </p>
          </div>
          <div className="pt-2">
            <Link
              href="/login"
              className="inline-flex items-center justify-center gap-1.5 text-xs text-indigo-600 font-bold hover:text-indigo-700"
            >
              <ArrowLeft className="size-3.5" />
              Return to login
            </Link>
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

          <FormFieldWrapper
            label="Email Address"
            required
            htmlFor="email"
            error={formik.touched.email ? formik.errors.email : undefined}
            helperText="We will send a secure password recovery link to this address"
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

          <Button
            type="submit"
            className="w-full h-10 font-bold cursor-pointer text-xs rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
            disabled={formik.isSubmitting}
          >
            {formik.isSubmitting ? (
              <span className="flex items-center gap-2">
                <Spinner size="sm" />
                Sending recovery link...
              </span>
            ) : (
              "Send Recovery Link"
            )}
          </Button>

          <div className="text-center pt-3 border-t border-slate-100">
            <Link
              href="/login"
              className="inline-flex items-center justify-center gap-1.5 text-xs text-slate-500 hover:text-slate-800 font-semibold transition-colors"
            >
              <ArrowLeft className="size-3.5" />
              Back to sign in
            </Link>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
