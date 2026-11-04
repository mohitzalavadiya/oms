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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  registrationSchema,
  INDIAN_STATES,
  PASSWORD_REGEX,
  type RegistrationInput,
} from "@oms/shared";
import { registerAction } from "@/actions/auth";
import { toast } from "sonner";
import { Eye, EyeOff, AlertCircle, Check, ChevronDown, ChevronUp, Store, User, Mail, Phone, Lock } from "lucide-react";

export default function RegisterPage() {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const [showOptionalFields, setShowOptionalFields] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const formik = useFormik<RegistrationInput>({
    initialValues: {
      fullName: "",
      businessName: "",
      email: "",
      mobileNumber: "",
      password: "",
      confirmPassword: "",
      legalName: "",
      address: "",
      city: "",
      pincode: "",
      state: "Gujarat",
      gstin: "",
    },
    validationSchema: registrationSchema,
    onSubmit: async (values, { setSubmitting }) => {
      setServerError(null);
      try {
        const result = await registerAction(values);
        if (result.success) {
          toast.success("Workspace provisioned!", {
            description: "Redirecting to your new OMS dashboard...",
          });
          router.push(result.redirectUrl || "/");
          router.refresh();
        } else {
          setServerError(result.error || "Registration failed. Please check your details.");
        }
      } catch {
        setServerError("Failed to complete registration. Please check your network and try again.");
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
      title="Create your business workspace"
      subtitle="Register as Business Owner to manage orders across Amazon, Flipkart, Meesho, and Myntra"
    >
      <form onSubmit={formik.handleSubmit} className="space-y-4" noValidate>
        {serverError && (
          <div className="rounded-xl border border-destructive/30 bg-rose-50 p-3 text-xs text-destructive flex items-start gap-2.5">
            <AlertCircle className="size-4 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{serverError}</span>
          </div>
        )}

        {/* Business Name */}
        <FormFieldWrapper
          label="Business / Store name"
          required
          htmlFor="businessName"
          error={formik.touched.businessName ? formik.errors.businessName : undefined}
          helperText="Public display name for your business workspace"
        >
          <div className="relative">
            <Store className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-slate-400 pointer-events-none" />
            <Input
              id="businessName"
              name="businessName"
              placeholder="e.g., Surat Fabrics & Apparel"
              value={formik.values.businessName}
              onChange={formik.handleChange}
              onBlur={formik.handleBlur}
              disabled={formik.isSubmitting}
              className="h-10 text-xs pl-9"
            />
          </div>
        </FormFieldWrapper>

        {/* Full Name */}
        <FormFieldWrapper
          label="Your full name"
          required
          htmlFor="fullName"
          error={formik.touched.fullName ? formik.errors.fullName : undefined}
        >
          <div className="relative">
            <User className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-slate-400 pointer-events-none" />
            <Input
              id="fullName"
              name="fullName"
              placeholder="e.g., Mohit Patel"
              value={formik.values.fullName}
              onChange={formik.handleChange}
              onBlur={formik.handleBlur}
              disabled={formik.isSubmitting}
              className="h-10 text-xs pl-9"
            />
          </div>
        </FormFieldWrapper>

        {/* Email & Mobile Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <FormFieldWrapper
            label="Email address"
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
                placeholder="mohit@merchant.com"
                value={formik.values.email}
                onChange={formik.handleChange}
                onBlur={formik.handleBlur}
                disabled={formik.isSubmitting}
                className="h-10 text-xs pl-9"
              />
            </div>
          </FormFieldWrapper>

          <FormFieldWrapper
            label="Mobile number"
            required
            htmlFor="mobileNumber"
            error={formik.touched.mobileNumber ? formik.errors.mobileNumber : undefined}
          >
            <div className="relative">
              <Phone className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-slate-400 pointer-events-none" />
              <Input
                id="mobileNumber"
                name="mobileNumber"
                placeholder="9876543210"
                value={formik.values.mobileNumber}
                onChange={formik.handleChange}
                onBlur={formik.handleBlur}
                disabled={formik.isSubmitting}
                className="h-10 text-xs pl-9 font-mono"
              />
            </div>
          </FormFieldWrapper>
        </div>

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
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 focus:outline-none cursor-pointer"
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </FormFieldWrapper>

        {/* Password Requirements Badges */}
        <div className="rounded-xl border border-border/80 bg-slate-50/70 p-3 space-y-1.5">
          <p className="text-[11px] font-bold text-foreground">Password Security Policy</p>
          <div className="grid grid-cols-2 gap-1 text-[10px]">
            {passwordChecks.map((item) => (
              <div
                key={item.label}
                className={`flex items-center gap-1.5 ${
                  item.met ? "text-emerald-700 font-semibold" : "text-muted-foreground"
                }`}
              >
                <div
                  className={`size-3.5 rounded-full flex items-center justify-center ${
                    item.met ? "bg-emerald-100 text-emerald-700 font-bold" : "bg-slate-200 text-muted-foreground"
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
          label="Confirm password"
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

        {/* Optional Business Details Accordion */}
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setShowOptionalFields(!showOptionalFields)}
            className="w-full flex items-center justify-between text-xs text-primary font-bold py-2.5 px-3.5 rounded-xl border border-blue-200/80 bg-blue-50/40 hover:bg-blue-50 transition-colors cursor-pointer"
          >
            <span>Additional Business Information (Optional)</span>
            {showOptionalFields ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          </button>

          {showOptionalFields && (
            <div className="mt-3 space-y-3 p-3.5 rounded-2xl border border-border/80 bg-slate-50/60">
              <FormFieldWrapper
                label="Legal business name"
                htmlFor="legalName"
                error={formik.touched.legalName ? formik.errors.legalName : undefined}
                helperText="Registered business name for tax invoices (if different)"
              >
                <Input
                  id="legalName"
                  name="legalName"
                  placeholder="e.g., Surat Fabrics Private Limited"
                  value={formik.values.legalName}
                  onChange={formik.handleChange}
                  onBlur={formik.handleBlur}
                  className="h-9.5 text-xs bg-white"
                />
              </FormFieldWrapper>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <FormFieldWrapper
                  label="GSTIN"
                  htmlFor="gstin"
                  error={formik.touched.gstin ? formik.errors.gstin : undefined}
                  helperText="15-character GST identification number"
                >
                  <Input
                    id="gstin"
                    name="gstin"
                    placeholder="24AAACA1234A1Z5"
                    value={formik.values.gstin}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                    className="h-9.5 text-xs uppercase font-mono bg-white"
                  />
                </FormFieldWrapper>

                <FormFieldWrapper
                  label="State"
                  htmlFor="state"
                >
                  <Select
                    value={formik.values.state}
                    onValueChange={(val) => formik.setFieldValue("state", val)}
                  >
                    <SelectTrigger id="state" className="h-9.5 text-xs bg-white">
                      <SelectValue placeholder="Select state" />
                    </SelectTrigger>
                    <SelectContent className="max-h-56">
                      {INDIAN_STATES.map((st) => (
                        <SelectItem key={st} value={st} className="text-xs">
                          {st}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormFieldWrapper>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <FormFieldWrapper
                  label="City"
                  htmlFor="city"
                >
                  <Input
                    id="city"
                    name="city"
                    placeholder="e.g., Surat"
                    value={formik.values.city}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                    className="h-9.5 text-xs bg-white"
                  />
                </FormFieldWrapper>

                <FormFieldWrapper
                  label="Pincode"
                  htmlFor="pincode"
                  error={formik.touched.pincode ? formik.errors.pincode : undefined}
                >
                  <Input
                    id="pincode"
                    name="pincode"
                    placeholder="395003"
                    value={formik.values.pincode}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                    className="h-9.5 text-xs font-mono bg-white"
                  />
                </FormFieldWrapper>
              </div>

              <FormFieldWrapper
                label="Registered address"
                htmlFor="address"
              >
                <Input
                  id="address"
                  name="address"
                  placeholder="Ring Road Textile Market, Surat"
                  value={formik.values.address}
                  onChange={formik.handleChange}
                  onBlur={formik.handleBlur}
                  className="h-9.5 text-xs bg-white"
                />
              </FormFieldWrapper>
            </div>
          )}
        </div>

        {/* Submit Button */}
        <Button
          type="submit"
          className="w-full h-10.5 font-bold cursor-pointer bg-primary hover:bg-[#1E40AF] text-white shadow-md shadow-blue-600/20 text-xs rounded-xl mt-2"
          disabled={formik.isSubmitting}
        >
          {formik.isSubmitting ? (
            <span className="flex items-center gap-2">
              <Spinner size="sm" />
              Provisioning workspace...
            </span>
          ) : (
            "Create Business Workspace"
          )}
        </Button>

        {/* Login Link */}
        <div className="text-center pt-2 border-t border-border/80">
          <p className="text-xs text-muted-foreground">
            Already have an active account?{" "}
            <Link href="/login" className="text-primary font-bold hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </form>
    </AuthLayout>
  );
}
