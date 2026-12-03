import Link from "next/link";
import { ArrowLeft, ShieldCheck, AlertTriangle, Key, Lock, ExternalLink } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

const CHANNEL_CONFIGS: Record<string, {
  name: string;
  portalUrl: string;
  portalName: string;
  instructions: string[];
  fields: { id: string; label: string; placeholder: string; isSecret?: boolean }[];
}> = {
  amazon: {
    name: "Amazon India (SP-API)",
    portalUrl: "https://sellercentral.amazon.in",
    portalName: "Amazon Seller Central India",
    instructions: [
      "Log in to your Amazon Seller Central account with admin permissions.",
      "Navigate to Partner Network > Develop Apps > Add new app client.",
      "Grant permissions for Orders, Pricing, Listings, and Fulfillment by Amazon.",
      "Enter the generated LWA Client ID and Client Secret in the vault fields below.",
    ],
    fields: [
      { id: "seller_id", label: "Merchant / Seller ID", placeholder: "e.g. A2XXXXXXXXXXXX" },
      { id: "client_id", label: "LWA App Client ID", placeholder: "amzn1.application-oa2-client.xxxx" },
      { id: "client_secret", label: "LWA Client Secret", placeholder: "••••••••••••••••••••••••", isSecret: true },
      { id: "refresh_token", label: "SP-API Refresh Token", placeholder: "Atzr|IwEBIxxxx", isSecret: true },
    ],
  },
  flipkart: {
    name: "Flipkart Marketplace",
    portalUrl: "https://seller.flipkart.com",
    portalName: "Flipkart Seller Hub",
    instructions: [
      "Access your Flipkart Seller Hub dashboard and open Developer Settings.",
      "Create an application under API Self-Serve to obtain API credentials.",
      "Authorize OMS application access with Orders & Logistics permissions.",
      "Copy your App ID and App Secret into the secure fields below.",
    ],
    fields: [
      { id: "seller_id", label: "Flipkart Seller Location ID", placeholder: "e.g. loc_xxxxxxxxx" },
      { id: "app_id", label: "Application ID", placeholder: "e.g. 52f9xxxx-xxxx-xxxx-xxxx" },
      { id: "app_secret", label: "Application Secret", placeholder: "••••••••••••••••••••••••", isSecret: true },
    ],
  },
  meesho: {
    name: "Meesho Supplier Hub",
    portalUrl: "https://supplier.meesho.com",
    portalName: "Meesho Supplier Panel",
    instructions: [
      "Access your registered Meesho Supplier account.",
      "Direct developer API and ingestion mechanisms are currently pending official technical confirmation with the platform.",
      "Connection credentials and sync protocols will be enabled upon Phase 3 integration rollout.",
    ],
    fields: [
      { id: "supplier_id", label: "Meesho Registered Supplier ID / Mobile", placeholder: "e.g. Registered supplier identifier" },
    ],
  },
};

interface ChannelDetailPageProps {
  params: Promise<{ channel: string }>;
}

export default async function ChannelDetailPage({ params }: ChannelDetailPageProps) {
  const session = await requireWorkspace();
  const shellContext = toWorkspaceShellContext(session);
  const { channel } = await params;
  const channelKey = channel.toLowerCase();
  const config = CHANNEL_CONFIGS[channelKey];

  if (!config) {
    return (
      <AppShell shellContext={shellContext}>
        <ContentContainer>
          <div className="py-16 text-center max-w-md mx-auto">
            <div className="h-12 w-12 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600 mx-auto mb-4">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900">Marketplace Channel Not Supported</h2>
            <p className="text-sm text-slate-600 mt-2 mb-6">
              The requested channel &quot;{channel}&quot; is not part of the initial approved OMS release. Only Amazon, Flipkart, and Meesho are supported.
            </p>
            <Button asChild>
              <Link href="/integrations">
                <ArrowLeft className="mr-2 h-4 w-4" />
                Return to Marketplace Connections
              </Link>
            </Button>
          </div>
        </ContentContainer>
      </AppShell>
    );
  }

  return (
    <AppShell shellContext={shellContext}>
      <ContentContainer>
        <PageHeader
          title={`${config.name} Connection`}
          description={
            channelKey === "meesho"
              ? "Official technical integration specifications and connection protocols will be enabled upon Phase 3 rollout."
              : "Configure API credentials, webhook endpoints, and synchronization intervals for this sales channel."
          }
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Integrations", href: "/integrations" },
            { label: config.name },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/integrations">
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  Back to Integrations
                </Link>
              </Button>
              <Button size="sm" variant="outline" disabled className="text-slate-400">
                <Key className="mr-2 h-4 w-4" />
                Save Credentials (Phase 3)
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Status banner */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="h-12 w-12 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-600 font-bold text-lg">
                {config.name[0]}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-semibold text-slate-900 text-lg">{config.name}</h3>
                  <StatusBadge
                    status="PENDING"
                    label={channelKey === "meesho" ? "Planned (Phase 3)" : "Not Connected"}
                  />
                </div>
                <p className="text-sm text-slate-500">
                  {channelKey === "meesho"
                    ? "Planned Initial Marketplace Scope &bull; Technical Confirmation Pending"
                    : "Official Merchant API &bull; Last Synced: Never"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <Button size="sm" variant="outline" asChild>
                <a href={config.portalUrl} target="_blank" rel="noopener noreferrer">
                  Open {config.portalName}
                  <ExternalLink className="ml-2 h-3.5 w-3.5" />
                </a>
              </Button>
            </div>
          </div>

          {/* Credentials Form & Integration Settings */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              <div className="bg-white border border-slate-200 rounded-lg p-6">
                <div className="flex items-center gap-2 mb-4">
                  <Lock className="h-5 w-5 text-blue-600" />
                  <h3 className="font-semibold text-slate-900 text-base">API Vault Credentials</h3>
                </div>
                <p className="text-xs text-slate-500 mb-6">
                  {channelKey === "meesho"
                    ? "Official developer API access for Meesho is pending platform confirmation. Vault fields will be finalized upon architectural verification."
                    : "Enter your official seller credentials below. Values are securely encrypted at rest using AES-256-GCM."}
                </p>

                <div className="space-y-4">
                  {config.fields.map((field) => (
                    <div key={field.id} className="space-y-1.5">
                      <label className="text-xs font-semibold text-slate-700">
                        {field.label}
                      </label>
                      <input
                        type={field.isSecret ? "password" : "text"}
                        disabled
                        placeholder={field.placeholder}
                        className="w-full h-10 px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-500 placeholder:text-slate-400 cursor-not-allowed focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                <div className="mt-6 pt-5 border-t border-slate-100 flex items-center justify-between">
                  <span className="text-xs text-slate-500">Live marketplace credential verification and sync pipelines are scheduled for Phase 3.</span>
                  <Button size="sm" variant="outline" disabled className="text-slate-400">
                    Validate &amp; Connect Account (Phase 3)
                  </Button>
                </div>
              </div>

              {/* Sync Settings */}
              <DetailSection
                title="Target Sync Architecture (Phase 3)"
                subtitle="Planned ingestion frequencies and sync controls"
                items={[
                  { label: "Order Ingestion Frequency", value: "Webhook + Polling Fallback (Phase 3)" },
                  { label: "Inventory Stock Push", value: "Transactional on stock movement (Phase 3)" },
                  { label: "Settlement Report Sync", value: "Daily automated ingestion (Phase 3)" },
                  { label: "Listing Price Protection", value: "Safety buffer enabled (Phase 3)" },
                ]}
              />
            </div>

            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <h4 className="text-sm font-semibold text-slate-900 mb-3">Onboarding Instructions</h4>
                <div className="space-y-3">
                  {config.instructions.map((step, idx) => (
                    <div key={idx} className="flex items-start gap-2.5 text-xs text-slate-600">
                      <span className="h-5 w-5 rounded-full bg-blue-50 text-blue-600 font-semibold flex items-center justify-center shrink-0 text-[11px]">
                        {idx + 1}
                      </span>
                      <span className="leading-relaxed">{step}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-blue-50/50 border border-blue-200 rounded-lg p-5">
                <div className="flex items-start gap-3">
                  <ShieldCheck className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">Rate Limit Protection</h4>
                    <p className="text-xs text-slate-600 mt-1">
                      OMS architecture incorporates built-in token-bucket rate limiters matching Amazon, Flipkart, and planned marketplace API throttling quotas to prevent account suspension.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
