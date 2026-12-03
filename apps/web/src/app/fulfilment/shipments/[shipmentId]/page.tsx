import Link from "next/link";
import { Truck, ArrowLeft, Printer, ShieldCheck } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/shared/PageHeader";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

interface ShipmentDetailPageProps {
  params: Promise<{ shipmentId: string }>;
}

export default async function ShipmentDetailPage({ params }: ShipmentDetailPageProps) {
  const session = await requireWorkspace();
  const { shipmentId } = await params;

  return (
    <AppShell shellContext={toWorkspaceShellContext(session)}>
      <ContentContainer>
        <PageHeader
          title={`Shipment ${shipmentId}`}
          description="Detailed dispatch audit, logistics carrier tracking, physical weight measurements, and proof-of-delivery details."
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Fulfilment", href: "/fulfilment/picklists" },
            { label: "Shipments", href: "/fulfilment/shipments" },
            { label: shipmentId },
          ]}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href="/fulfilment/shipments">
                  <ArrowLeft className="mr-2 h-3.5 w-3.5" />
                  Back to Shipments
                </Link>
              </Button>
              <Button variant="outline" size="sm" disabled className="text-muted-foreground">
                <Printer className="mr-2 h-3.5 w-3.5" />
                Reprint Label
              </Button>
            </div>
          }
        />

        <div className="space-y-6">
          {/* Status Header Banner */}
          <div className="bg-card border border-border rounded-lg p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="h-10 w-10 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                <Truck className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-semibold text-foreground text-base">AWB: {shipmentId}</h3>
                  <StatusBadge status="PENDING" label="Manifested" />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Carrier: Awaiting First Mile Scan &bull; Service Type: Standard Surface</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled className="text-muted-foreground">
                Track on Carrier Portal
              </Button>
            </div>
          </div>

          {/* Details Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              <DetailSection
                title="Consignment Details"
                subtitle="Carrier allocation, routing and dimension specifications"
                items={[
                  { label: "Airway Bill (AWB)", value: shipmentId },
                  { label: "Courier Partner", value: "Awaiting Carrier Handover" },
                  { label: "Dead Weight", value: "—" },
                  { label: "Volumetric Weight", value: "—" },
                  { label: "Package Dimensions", value: "— cm (L x W x H)" },
                  { label: "Order Reference", value: "Awaiting Order Association" },
                ]}
              />

              <DetailSection
                title="Logistics Journey & Milestones"
                subtitle="Real-time courier tracking telemetry from pickup to final delivery"
              >
                <div className="py-8 text-center bg-muted/20 border border-dashed border-border rounded-lg">
                  <Truck className="h-7 w-7 text-muted-foreground mx-auto mb-2 opacity-50" />
                  <p className="text-xs font-medium text-foreground">No tracking milestones received yet</p>
                  <p className="text-[11px] text-muted-foreground mt-1 max-w-sm mx-auto">
                    Tracking checkpoints will stream automatically once the courier partner performs the first warehouse dispatch scan.
                  </p>
                </div>
              </DetailSection>
            </div>

            <div className="space-y-6">
              <DetailSection
                title="Delivery Address"
                subtitle="Customer destination"
                items={[
                  { label: "Recipient", value: "—" },
                  { label: "Destination Pincode", value: "—" },
                  { label: "City & State", value: "—" },
                  { label: "Delivery Type", value: "Prepaid / COD" },
                ]}
              />

              <div className="bg-card border border-border rounded-lg p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0 mt-0.5">
                    <ShieldCheck className="h-4 w-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-semibold text-foreground">Weight Discrepancy Guard</h4>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                      Volumetric weights are audited against the courier&apos;s billed weight to identify freight overcharges automatically before invoice reconciliation.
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
