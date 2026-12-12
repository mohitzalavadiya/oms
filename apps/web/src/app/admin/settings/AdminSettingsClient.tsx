"use client";

import { Shield, Save } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";

export default function AdminSettingsClient() {
  return (
    <ContentContainer>
      <PageHeader
        title="Platform Infrastructure Settings"
        description="Global system configuration, security rate-limiting policies, maintenance flags, and statutory tax parameters."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Platform Settings" },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled className="text-muted-foreground">
              <Save className="mr-2 h-3.5 w-3.5" />
              Save Configuration (Phase 4)
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <DetailSection
              title="Security & Rate-Limiting Policy"
              subtitle="AuthRateLimit parameters enforced across API routes"
              items={[
                { label: "Login Rate Window", value: "5 attempts per 15-minute sliding window" },
                { label: "Password Reset Window", value: "3 attempts per 60-minute window" },
                { label: "Session Inactivity Timeout", value: "7 Days (Rolling activity stamp)" },
                { label: "IP Block Duration", value: "15 minutes exponential cooldown" },
              ]}
            />

            <DetailSection
              title="Marketplace Synchronization Gateways"
              subtitle="Default sync timings and backpressure parameters"
              items={[
                { label: "Approved Marketplaces", value: "Amazon, Flipkart, Meesho (Strict Initial Scope)" },
                { label: "Order Polling Interval", value: "300 seconds (5 minutes)" },
                { label: "Max Batch Payload Size", value: "100 items per request" },
                { label: "Rate Limit Token Refill", value: "10 tokens / sec (Leaky Bucket)" },
              ]}
            />

            <DetailSection
              title="Statutory Tax Parameters (India GST)"
              subtitle="Default tax configurations applied across marketplace reconciliations"
              items={[
                { label: "GST TCS Rate (Section 52)", value: "1.0% (0.5% CGST + 0.5% SGST or 1.0% IGST)" },
                { label: "Income Tax TDS (Section 194-O)", value: "0.1% on Gross Sale Value" },
                { label: "Standard Marketplace GST", value: "18.0% on Commission and Logistics Fees" },
              ]}
            />
          </div>

          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Platform Maintenance Mode</CardTitle>
                <CardDescription>
                  Enabling maintenance mode pauses outbound sync jobs and shows a scheduled maintenance notice to business owners. API webhooks continue to queue without data loss.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button size="sm" variant="outline" className="w-full text-xs text-amber-600 border-amber-300 dark:border-amber-800" disabled>
                  Enable Maintenance Mode
                </Button>
              </CardContent>
            </Card>

            <div className="bg-card border border-border rounded-lg p-4 shadow-xs">
              <div className="flex items-start gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0 mt-0.5">
                  <Shield className="h-4 w-4" />
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-foreground">Immutable Architecture</h4>
                  <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                    Platform settings are version-controlled and validated on application startup. Environment configuration is sealed in production.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </ContentContainer>
  );
}
