import Link from "next/link";
import { RotateCcw, ArrowLeft, ShieldAlert, FileText, Camera } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

interface ReturnDetailPageProps {
  params: Promise<{ returnId: string }>;
}

export default async function ReturnDetailPage({ params }: ReturnDetailPageProps) {
  const session = await requireWorkspace();
  const { returnId } = await params;

  return (
    <AppShell shellContext={toWorkspaceShellContext(session)}>
      <ContentContainer>
        <PageHeader
          title={`Return Case ${returnId}`}
          description="Inspect customer return reason, physical package inward verification, QC grading notes, and claim documentation."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "After Sales", href: "/returns" },
            { label: "Returns", href: "/returns" },
            { label: returnId },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/returns">
                  <ArrowLeft className="mr-2 h-3.5 w-3.5" />
                  Back to Returns
                </Link>
              </Button>
              <Button size="sm" variant="outline" disabled className="text-muted-foreground">
                <FileText className="mr-2 h-3.5 w-3.5" />
                File Channel Dispute
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Status Header Banner */}
          <div className="bg-card border border-border rounded-lg p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="h-10 w-10 rounded-md bg-warning/10 flex items-center justify-center text-warning shrink-0">
                <RotateCcw className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-semibold text-foreground text-base">Case #{returnId}</h3>
                  <StatusBadge status="PENDING" label="Awaiting Inward Scan" />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Initiated via Marketplace Reverse Logistics &bull; Reverse AWB: —</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled className="text-muted-foreground">
                QC Grading (Phase 3)
              </Button>
            </div>
          </div>

          {/* Details Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              <DetailSection
                title="Return Specifications"
                subtitle="Marketplace claim details and customer reported issue"
                items={[
                  { label: "Return ID", value: returnId },
                  { label: "Order Reference", value: "—" },
                  { label: "Sales Channel", value: "—" },
                  { label: "Customer Reason", value: "—" },
                  { label: "Reverse Courier", value: "—" },
                  { label: "Tracking Number", value: "—" },
                ]}
              />

              <DetailSection
                title="Quality Control (QC) & Inspection Record"
                subtitle="Verification of received item condition before refund approval or restock"
              >
                <div className="py-8 text-center bg-muted/20 border border-dashed border-border rounded-lg">
                  <Camera className="h-7 w-7 text-muted-foreground mx-auto mb-2 opacity-50" />
                  <p className="text-xs font-medium text-foreground">Physical package not yet inwarded</p>
                  <p className="text-[11px] text-muted-foreground mt-1 max-w-sm mx-auto">
                    When the return package arrives at the warehouse, scan the reverse barcode to upload unboxing photos and record physical item QC grades.
                  </p>
                </div>
              </DetailSection>
            </div>

            <div className="space-y-6">
              <DetailSection
                title="Financial Impact"
                subtitle="Refund calculation and fees"
                items={[
                  { label: "Original Sale Value", value: "₹0.00" },
                  { label: "Reverse Shipping Fee", value: "₹0.00" },
                  { label: "Customer Refund Status", value: "Pending Inspection" },
                  { label: "Net Payout Adjustment", value: "₹0.00" },
                ]}
              />

              <div className="bg-card border border-border rounded-lg p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="h-8 w-8 rounded-md bg-warning/10 flex items-center justify-center text-warning shrink-0 mt-0.5">
                    <ShieldAlert className="h-4 w-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-semibold text-foreground">Fraud Protection Audit</h4>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                      If wrong or damaged goods are received, record serial numbers and photographic evidence to initiate automated SPF (Seller Protection Fund) claims within 72 hours.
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
