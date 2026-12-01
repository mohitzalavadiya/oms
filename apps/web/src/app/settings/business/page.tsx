"use client";

import { useState } from "react";
import { useFormik } from "formik";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  updateBusinessProfileSchema,
  INDIAN_STATES,
  type UpdateBusinessProfileInput,
} from "@oms/shared";
import { updateBusinessProfileAction } from "@/actions/business";
import { toast } from "sonner";
import { Building2, MapPin, Receipt, Globe, ShieldCheck } from "lucide-react";

export default function BusinessProfilePage() {
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const formik = useFormik<UpdateBusinessProfileInput>({
    initialValues: {
      name: "Surat Merchant Hub",
      legalName: "Surat Merchant Hub Private Limited",
      email: "contact@suratmerchanthub.com",
      phone: "9876543210",
      address: "Ring Road Textile Market, Near Sahara Gate",
      city: "Surat",
      state: "Gujarat",
      pincode: "395002",
      gstin: "24AAACA1234A1Z5",
      timezone: "Asia/Kolkata",
      currency: "INR",
      dateFormat: "DD/MM/YYYY",
    },
    validationSchema: updateBusinessProfileSchema,
    onSubmit: async (values, { setSubmitting }) => {
      setSuccessMessage(null);
      try {
        const result = await updateBusinessProfileAction(values);
        if (result.success) {
          toast.success("Business profile updated!", {
            description: "Changes have been committed to your workspace.",
          });
          setSuccessMessage("Business profile saved successfully. Operational settings updated.");
        } else {
          toast.error(result.error || "Failed to update business profile.");
        }
      } catch {
        toast.error("Failed to update business profile.");
      } finally {
        setSubmitting(false);
      }
    },
  });

  return (
    <AppShell>
      <ContentContainer className="space-y-6">
        <PageHeader
          title="Business Profile"
          description="Manage your business legal identity, tax information, contact details and regional preferences."
          badge={
            <Badge variant="outline" className="text-xs font-mono text-primary gap-1">
              <ShieldCheck className="size-3 text-emerald-600 inline" />
              Active Workspace
            </Badge>
          }
        />

        <form onSubmit={formik.handleSubmit} className="max-w-4xl space-y-6" noValidate>
          {successMessage && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-50/50 p-3 text-xs text-emerald-800 dark:bg-emerald-950/20 dark:text-emerald-300">
              {successMessage}
            </div>
          )}

          {/* Section 1: Business Identity */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Building2 className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Business Identity</CardTitle>
                  <CardDescription>
                    Display name and legal business identification used across invoice generation and shipping manifests.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormFieldWrapper
                  label="Business display name"
                  required
                  htmlFor="name"
                  error={formik.touched.name ? formik.errors.name : undefined}
                  helperText="Primary workspace name displayed in navigation"
                >
                  <Input
                    id="name"
                    name="name"
                    value={formik.values.name}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                  />
                </FormFieldWrapper>

                <FormFieldWrapper
                  label="Legal business name"
                  htmlFor="legalName"
                  error={formik.touched.legalName ? formik.errors.legalName : undefined}
                  helperText="Official registered entity name for tax invoices"
                >
                  <Input
                    id="legalName"
                    name="legalName"
                    value={formik.values.legalName}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                  />
                </FormFieldWrapper>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormFieldWrapper
                  label="Business contact email"
                  htmlFor="email"
                  error={formik.touched.email ? formik.errors.email : undefined}
                >
                  <Input
                    id="email"
                    name="email"
                    type="email"
                    value={formik.values.email}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                  />
                </FormFieldWrapper>

                <FormFieldWrapper
                  label="Business phone number"
                  htmlFor="phone"
                  error={formik.touched.phone ? formik.errors.phone : undefined}
                >
                  <Input
                    id="phone"
                    name="phone"
                    value={formik.values.phone}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                  />
                </FormFieldWrapper>
              </div>
            </CardContent>
          </Card>

          {/* Section 2: Tax & Legal (GSTIN) */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Receipt className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Taxation & Compliance (India)</CardTitle>
                  <CardDescription>
                    Goods and Services Tax (GSTIN) configuration for marketplace reconciliation and HSN reporting.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormFieldWrapper
                  label="GSTIN (Goods and Services Tax ID)"
                  htmlFor="gstin"
                  error={formik.touched.gstin ? formik.errors.gstin : undefined}
                  helperText="15-character identifier (e.g. 24AAACA1234A1Z5 for Gujarat)"
                >
                  <Input
                    id="gstin"
                    name="gstin"
                    value={formik.values.gstin}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                    className="uppercase font-mono"
                  />
                </FormFieldWrapper>

                <div className="rounded-md border border-border bg-muted/30 p-3 flex flex-col justify-center text-xs">
                  <span className="font-medium text-foreground">Single Workspace Scope</span>
                  <span className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">
                    GSTIN applies to all connected marketplace seller accounts in this workspace. Multi-GSTIN dispatch centers are scheduled for future phases.
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Section 3: Registered Address */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <MapPin className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Registered Address & Location</CardTitle>
                  <CardDescription>
                    Physical dispatch and registered address for shipping label manifests.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormFieldWrapper
                label="Street address"
                htmlFor="address"
                error={formik.touched.address ? formik.errors.address : undefined}
              >
                <Input
                  id="address"
                  name="address"
                  value={formik.values.address}
                  onChange={formik.handleChange}
                  onBlur={formik.handleBlur}
                />
              </FormFieldWrapper>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <FormFieldWrapper
                  label="City"
                  htmlFor="city"
                  error={formik.touched.city ? formik.errors.city : undefined}
                >
                  <Input
                    id="city"
                    name="city"
                    value={formik.values.city}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                  />
                </FormFieldWrapper>

                <FormFieldWrapper
                  label="State"
                  htmlFor="state"
                  error={formik.touched.state ? formik.errors.state : undefined}
                >
                  <Select
                    value={formik.values.state}
                    onValueChange={(val) => formik.setFieldValue("state", val)}
                  >
                    <SelectTrigger id="state">
                      <SelectValue placeholder="Select state" />
                    </SelectTrigger>
                    <SelectContent className="max-h-56">
                      {INDIAN_STATES.map((st) => (
                        <SelectItem key={st} value={st}>
                          {st}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormFieldWrapper>

                <FormFieldWrapper
                  label="Pincode"
                  htmlFor="pincode"
                  error={formik.touched.pincode ? formik.errors.pincode : undefined}
                >
                  <Input
                    id="pincode"
                    name="pincode"
                    value={formik.values.pincode}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                    className="font-mono"
                  />
                </FormFieldWrapper>
              </div>
            </CardContent>
          </Card>

          {/* Section 4: Regional & Localization Preferences */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Globe className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Regional & Operational Defaults</CardTitle>
                  <CardDescription>
                    Standard localization parameters for currency, date formats, and order timestamps.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <FormFieldWrapper
                  label="Operating Currency"
                  htmlFor="currency"
                  helperText="Base reporting currency"
                >
                  <Input
                    id="currency"
                    value="INR (Indian Rupee · ₹)"
                    disabled
                    className="bg-muted/30 cursor-not-allowed border-dashed"
                  />
                </FormFieldWrapper>

                <FormFieldWrapper
                  label="Timezone"
                  htmlFor="timezone"
                  helperText="Timestamps and order cut-off"
                >
                  <Input
                    id="timezone"
                    value="Asia/Kolkata (IST · UTC+05:30)"
                    disabled
                    className="bg-muted/30 cursor-not-allowed border-dashed"
                  />
                </FormFieldWrapper>

                <FormFieldWrapper
                  label="Date Format"
                  htmlFor="dateFormat"
                  helperText="Invoice & packing slip format"
                >
                  <Input
                    id="dateFormat"
                    value="DD/MM/YYYY"
                    disabled
                    className="bg-muted/30 cursor-not-allowed border-dashed"
                  />
                </FormFieldWrapper>
              </div>
            </CardContent>
          </Card>

          {/* Action Footer */}
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              type="submit"
              size="sm"
              disabled={formik.isSubmitting}
            >
              {formik.isSubmitting ? (
                <span className="flex items-center gap-1.5">
                  <Spinner size="xs" />
                  Saving profile...
                </span>
              ) : (
                "Save Business Profile"
              )}
            </Button>
          </div>
        </form>
      </ContentContainer>
    </AppShell>
  );
}
