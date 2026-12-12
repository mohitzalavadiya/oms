"use client";

import { useState } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { Button } from "@/components/ui/button";

const NOTIFICATION_TABS = [
  { id: "all", label: "All Notifications" },
  { id: "orders", label: "Orders & Shipping" },
  { id: "inventory", label: "Inventory & Stockouts" },
  { id: "payments", label: "Settlements & Finance" },
  { id: "system", label: "System & Security" },
];

export default function NotificationCenterClient() {
  const [activeTab, setActiveTab] = useState("all");

  return (
    <AppShell>
      <ContentContainer>
        <PageHeader
          title="Notification Center"
          description="Real-time alerts for critical business events: low-stock warnings, order dispatch deadlines, payment remittances, and security events."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Notifications" },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled>
                <CheckCheck className="mr-2 h-4 w-4" />
                Mark All as Read
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Navigation tabs */}
          <div className="flex border-b border-slate-200 overflow-x-auto">
            {NOTIFICATION_TABS.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                  activeTab === tab.id
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Empty state (Strictly zero fabricated fake notifications) */}
          <div className="bg-white border border-slate-200 rounded-lg p-12 text-center max-w-2xl mx-auto">
            <div className="h-12 w-12 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 mx-auto mb-4">
              <Bell className="h-6 w-6" />
            </div>
            <h3 className="text-base font-semibold text-slate-900">You are completely caught up!</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto leading-relaxed">
              No unread notifications at this time. Critical operational alerts, inventory thresholds, and dispatch deadline reminders will arrive here in real time.
            </p>
            <div className="mt-6 pt-6 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-3 text-left">
              <div className="p-3 bg-slate-50 rounded-md">
                <span className="text-[11px] font-semibold text-slate-700 block">Inventory Triggers</span>
                <span className="text-[11px] text-slate-500 mt-0.5 block">Alerts fire when ATS inventory falls below safety thresholds.</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-md">
                <span className="text-[11px] font-semibold text-slate-700 block">SLA Breaches</span>
                <span className="text-[11px] text-slate-500 mt-0.5 block">Notifies before EasyShip or Flipkart dispatch cut-offs.</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-md">
                <span className="text-[11px] font-semibold text-slate-700 block">Payment Drops</span>
                <span className="text-[11px] text-slate-500 mt-0.5 block">Notifies immediately when bank payouts are confirmed.</span>
              </div>
            </div>
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
