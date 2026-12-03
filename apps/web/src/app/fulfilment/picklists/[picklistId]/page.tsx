import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import {
  ArrowLeft,
  Printer,
  Barcode,
  CheckCircle2,
  ClipboardList,
} from "lucide-react";

export const dynamic = "force-dynamic";

interface PicklistDetailsPageProps {
  params: Promise<{ picklistId: string }>;
}

export default async function PicklistDetailsPage({ params }: PicklistDetailsPageProps) {
  const session = await requireWorkspace();
  const { picklistId } = await params;

  return (
    <AppShell shellContext={toWorkspaceShellContext(session)}>
      <ContentContainer className="space-y-6">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs">
            <Link href="/fulfilment/picklists">
              <ArrowLeft className="size-3.5 mr-1" />
              Back to Picklists
            </Link>
          </Button>
        </div>

        <PageHeader
          title={`Picklist Batch ${picklistId}`}
          description="Warehouse item picking checklist with barcode scanning verification."
          badge={<StatusBadge status="DRAFT" label="Draft Batch" />}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled>
                <Printer className="size-3.5 mr-1.5 text-muted-foreground" />
                Print Picklist
              </Button>
              <Button size="sm" disabled>
                <CheckCircle2 className="size-3.5 mr-1.5" />
                Complete Batch
              </Button>
            </div>
          }
        />

        {/* 2-Column Responsive Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <DetailSection
              title="Items in Batch"
              description="Aggregated SKU counts across orders in this picking wave"
              icon={Barcode}
            >
              <div className="rounded-lg border border-border bg-card overflow-hidden shadow-xs">
                <table className="w-full text-xs text-left">
                  <thead className="bg-muted/40 border-b border-border text-muted-foreground font-medium">
                    <tr>
                      <th className="py-2.5 px-3.5">Bin / Location</th>
                      <th className="py-2.5 px-3.5">Master SKU / Product Title</th>
                      <th className="py-2.5 px-3.5 text-center">Required Qty</th>
                      <th className="py-2.5 px-3.5 text-center">Picked Qty</th>
                      <th className="py-2.5 px-3.5 text-right">Verification</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-muted-foreground">
                        <div className="space-y-1">
                          <p className="font-medium text-foreground">No items allocated to Batch {picklistId}</p>
                          <p className="text-[11px] text-muted-foreground">Picklists populate dynamically from confirmed unfulfilled orders.</p>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </DetailSection>
          </div>

          <div className="space-y-6">
            <DetailSection
              title="Batch Parameters"
              icon={ClipboardList}
              columns={1}
              items={[
                { label: "Batch Identifier", value: picklistId },
                { label: "Batch Status", value: "Pending Allocation" },
                { label: "Total Orders Included", value: "0 Orders" },
                { label: "Total Units to Pick", value: "0 Units" },
                { label: "Created Timestamp", value: "Awaiting Generation" },
              ]}
            />
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
