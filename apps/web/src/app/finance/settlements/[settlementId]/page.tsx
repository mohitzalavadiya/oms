import Link from "next/link";
import { Landmark, ArrowLeft, Download, FileText, ShieldCheck } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

interface SettlementDetailPageProps {
  params: Promise<{ settlementId: string }>;
}

export default async function SettlementDetailPage({ params }: SettlementDetailPageProps) {
  const session = await requireWorkspace();
  const { settlementId } = await params;

  return (
    <AppShell shellContext={toWorkspaceShellContext(session)}>
      <ContentContainer>
        <PageHeader
          title={`Settlement ${settlementId}`}
          description="Detailed remittance breakdown, bank UTR reference, marketplace deductions, and tax withholding audit."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Finance", href: "/finance/settlements" },
            { label: "Settlements", href: "/finance/settlements" },
            { label: settlementId },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/finance/settlements">
                  <ArrowLeft className="mr-2 h-3.5 w-3.5" />
                  Back to Settlements
                </Link>
              </Button>
              <Button size="sm" variant="outline" disabled className="text-muted-foreground">
                <Download className="mr-2 h-3.5 w-3.5" />
                Download GST Summary
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Status Header Banner */}
          <div className="bg-card border border-border rounded-lg p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="h-10 w-10 rounded-md bg-emerald-500/10 flex items-center justify-center text-emerald-600 shrink-0">
                <Landmark className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-semibold text-foreground text-base">Batch: {settlementId}</h3>
                  <StatusBadge status="ACTIVE" label="Remitted to Account" />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Bank Reference (UTR): — &bull; Remittance Cycle: Semi-Monthly</p>
              </div>
            </div>
            <div className="text-right">
              <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">Net Disbursed</span>
              <p className="text-xl font-bold font-mono text-emerald-600">₹0.00</p>
            </div>
          </div>

          {/* Details Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              <DetailSection
                title="Remittance Breakdown"
                subtitle="Gross sales less channel commissions and logistics fees"
                items={[
                  { label: "Settlement Batch ID", value: settlementId },
                  { label: "Marketplace Channel", value: "—" },
                  { label: "Gross Merchandise Value (GMV)", value: "₹0.00" },
                  { label: "Total Marketplace Deductions", value: "- ₹0.00" },
                  { label: "Net Bank Deposit Amount", value: "₹0.00" },
                  { label: "Bank Account Transferred To", value: "•••• •••• —" },
                ]}
              />

              <DetailSection
                title="Tax Withholding & Regulatory Compliance"
                subtitle="Statutory deductions filed directly with tax authorities"
                items={[
                  { label: "GST TCS (1% Section 52)", value: "₹0.00" },
                  { label: "Income Tax TDS (0.1% Section 194-O)", value: "₹0.00" },
                  { label: "GST on Marketplace Services (18%)", value: "₹0.00" },
                  { label: "Input Tax Credit (ITC) Claimable", value: "₹0.00" },
                ]}
              />

              <DetailSection
                title="Included Orders & Adjustments"
                subtitle="All order transactions settled within this remittance cycle"
              >
                <div className="py-8 text-center bg-muted/20 border border-dashed border-border rounded-lg">
                  <FileText className="h-7 w-7 text-muted-foreground mx-auto mb-2 opacity-50" />
                  <p className="text-xs font-medium text-foreground">No order line items reconciled yet</p>
                  <p className="text-[11px] text-muted-foreground mt-1 max-w-sm mx-auto">
                    When the marketplace settlement API report finishes parsing, all associated customer orders and reverse adjustment debits will appear in this ledger.
                  </p>
                </div>
              </DetailSection>
            </div>

            <div className="space-y-6">
              <DetailSection
                title="Fee Audit & Safety"
                subtitle="Verification status"
                items={[
                  { label: "Commission Verification", value: "Pending" },
                  { label: "Shipping Weight Audit", value: "Pending" },
                  { label: "Penalties / Chargebacks", value: "₹0.00" },
                ]}
              />

              <div className="bg-card border border-border rounded-lg p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="h-8 w-8 rounded-md bg-emerald-500/10 flex items-center justify-center text-emerald-600 shrink-0 mt-0.5">
                    <ShieldCheck className="h-4 w-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-semibold text-foreground">Statutory Tax Reporting</h4>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                      Export GSTR-8 matching sheets with a single click to reconcile GSTR-2B Input Tax Credit against marketplace service invoices effortlessly.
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
