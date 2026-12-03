import Link from "next/link";
import { Building2, ArrowLeft, Ban, ShieldCheck } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

interface BusinessDetailPageProps {
  params: Promise<{ businessId: string }>;
}

export default async function AdminBusinessDetailPage({ params }: BusinessDetailPageProps) {
  await requirePlatformAdmin();
  const { businessId } = await params;

  return (
    <ContentContainer>
      <PageHeader
        title={`Business ${businessId}`}
        description="Tenant audit, registered legal identity, subscription plan quotas, and administrative override actions."
        breadcrumbs={[
          { label: "Platform Admin", href: "/admin" },
          { label: "Businesses", href: "/admin/businesses" },
          { label: businessId },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" asChild>
              <Link href="/admin/businesses">
                <ArrowLeft className="mr-2 h-3.5 w-3.5" />
                Back to Businesses
              </Link>
            </Button>
            <Button size="sm" variant="destructive" disabled>
              <Ban className="mr-2 h-3.5 w-3.5" />
              Suspend Workspace
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        {/* Status Header Banner */}
        <div className="bg-card border border-border rounded-lg p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="h-10 w-10 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-foreground text-base">Tenant #{businessId}</h3>
                <StatusBadge status="ACTIVE" label="Active Workspace" />
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">Tier: Standard Launch Scope &bull; Architecture: Single Business Owner</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled className="text-muted-foreground">
              Impersonate Workspace (Read-Only)
            </Button>
          </div>
        </div>

        {/* Details Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <DetailSection
              title="Workspace Specifications"
              subtitle="Tenant metadata and legal identity"
              items={[
                { label: "Workspace ID", value: businessId },
                { label: "Business Legal Name", value: "—" },
                { label: "Workspace Slug", value: "—" },
                { label: "GSTIN", value: "—" },
                { label: "PAN", value: "—" },
                { label: "Registered State", value: "—" },
              ]}
            />

            <DetailSection
              title="Channel Connections & Integration Health"
              subtitle="Status of active marketplace API tokens"
              items={[
                { label: "Amazon SP-API", value: "Not Connected" },
                { label: "Flipkart Seller API", value: "Not Connected" },
                { label: "Meesho Integration", value: "Pending Specification" },
              ]}
            />
          </div>

          <div className="space-y-6">
            <DetailSection
              title="Subscription & Limits"
              subtitle="Resource allowances"
              items={[
                { label: "Active Plan", value: "Standard Launch Scope" },
                { label: "Monthly Order Limit", value: "Standard Launch Tier" },
                { label: "Master SKU Cap", value: "Standard Launch Tier" },
                { label: "Rate Limit Slab", value: "Standard Platform Slab" },
              ]}
            />

            <div className="bg-card border border-border rounded-lg p-4 shadow-xs">
              <div className="flex items-start gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0 mt-0.5">
                  <ShieldCheck className="h-4 w-4" />
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-foreground">Tenant Isolation Guard</h4>
                  <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                    Every database query strictly binds to `workspaceId = &apos;{businessId}&apos;`. Data is fully isolated and inaccessible to other tenant workspaces.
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
