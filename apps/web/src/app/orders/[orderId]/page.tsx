import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { AppShell } from "@/components/layout/AppShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { DetailSection } from "@/components/shared/DetailSection";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  Printer,
  PackageCheck,
  Truck,
  MapPin,
  CreditCard,
  Clock,
  Store,
} from "lucide-react";

export const dynamic = "force-dynamic";

interface OrderDetailsPageProps {
  params: Promise<{ orderId: string }>;
}

export default async function OrderDetailsPage({ params }: OrderDetailsPageProps) {
  const session = await requireWorkspace();
  const { orderId } = await params;

  return (
    <AppShell shellContext={toWorkspaceShellContext(session)}>
      <ContentContainer className="space-y-6">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs">
            <Link href="/orders">
              <ArrowLeft className="size-3.5 mr-1" />
              Back to Orders
            </Link>
          </Button>
        </div>

        <PageHeader
          title={`Order ${orderId}`}
          description="Detailed order lifecycle tracking, item manifests, customer delivery, and financial breakdown."
          badge={<StatusBadge status="PENDING" label="Awaiting Ingest" />}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled>
                <Printer className="size-3.5 mr-1.5 text-muted-foreground" />
                Print Invoice
              </Button>
              <Button size="sm" disabled>
                <PackageCheck className="size-3.5 mr-1.5" />
                Confirm Order
              </Button>
            </div>
          }
        />

        {/* Order Lifecycle Pipeline Notice */}
        <div className="p-3.5 rounded-lg border border-border bg-card shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-foreground">
          <div className="flex items-center gap-2.5">
            <Clock className="size-4 text-primary shrink-0" />
            <span className="text-muted-foreground">
              <strong className="font-medium text-foreground">Order Lifecycle Preview:</strong> This page renders the production state machine layout for Order #{orderId}. When orders sync from Amazon, Flipkart, or Meesho, live line items and courier tracking populate automatically.
            </span>
          </div>
          <Badge variant="outline" className="text-[11px] shrink-0 font-mono">
            Channels: Amazon / Flipkart / Meesho
          </Badge>
        </div>

        {/* 2-Column Responsive Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main Left Column (2 spans): Order Items & Timeline */}
          <div className="lg:col-span-2 space-y-6">
            {/* Order Items Table Section */}
            <DetailSection
              title="Ordered Items"
              description="SKU breakdown, quantities, and GST compliance"
              icon={PackageCheck}
            >
              <div className="rounded-lg border border-border bg-card overflow-hidden shadow-xs">
                <table className="w-full text-xs text-left">
                  <thead className="bg-muted/40 border-b border-border text-muted-foreground font-medium">
                    <tr>
                      <th className="py-2.5 px-3.5">Item / SKU</th>
                      <th className="py-2.5 px-3.5">HSN Code</th>
                      <th className="py-2.5 px-3.5 text-center">Qty</th>
                      <th className="py-2.5 px-3.5 text-right">Unit Price</th>
                      <th className="py-2.5 px-3.5 text-right">GST Rate</th>
                      <th className="py-2.5 px-3.5 text-right">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-muted-foreground">
                        <div className="space-y-1">
                          <p className="font-medium text-foreground">No items loaded for Order {orderId}</p>
                          <p className="text-[11px] text-muted-foreground">Live order items are populated automatically upon marketplace API webhook ingestion.</p>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </DetailSection>

            {/* Fulfilment & Dispatch Details */}
            <DetailSection
              title="Fulfilment & Shipping Parameters"
              icon={Truck}
              columns={2}
              items={[
                { label: "Assigned Courier Carrier", value: "Allocated upon marketplace manifest generation" },
                { label: "AWB Tracking Number", value: "Allocated upon marketplace label generation" },
                { label: "Fulfilment Model", value: "Merchant Direct / Marketplace Fulfilled" },
                { label: "Dispatch SLA Window", value: "Within 24 Hours of Order Confirmation" },
              ]}
            />
          </div>

          {/* Right Column (1 span): Customer, Channel, and Settlement Summary */}
          <div className="space-y-6">
            {/* Marketplace Channel Info */}
            <DetailSection
              title="Marketplace Channel"
              icon={Store}
              columns={1}
              items={[
                { label: "Source Sales Channel", value: "Amazon / Flipkart / Meesho" },
                { label: "Marketplace Order ID", value: orderId },
                { label: "Order Placement Timestamp", value: "Awaiting Sync" },
              ]}
            />

            {/* Customer & Destination Address */}
            <DetailSection
              title="Delivery Destination"
              icon={MapPin}
              columns={1}
              items={[
                { label: "Customer Name", value: "Recipient details protected" },
                { label: "Shipping Address", value: "Verified address provided by channel" },
                { label: "Postal Pincode", value: "India Pincode (6 Digits)" },
                { label: "Payment Type", value: "Prepaid / Cash on Delivery (COD)" },
              ]}
            />

            {/* Financial Summary */}
            <DetailSection
              title="Financial Settlement Preview"
              icon={CreditCard}
              columns={1}
              items={[
                { label: "Gross Order Total", value: "₹ 0.00" },
                { label: "Estimated Marketplace Commission", value: "₹ 0.00" },
                { label: "GST TCS / TDS Deductions", value: "₹ 0.00" },
                { label: "Net Expected Settlement", value: "₹ 0.00" },
              ]}
            />
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
