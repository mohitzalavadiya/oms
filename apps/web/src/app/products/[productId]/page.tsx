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
  Edit,
  Package,
  Layers,
  Store,
} from "lucide-react";

export const dynamic = "force-dynamic";

interface ProductDetailsPageProps {
  params: Promise<{ productId: string }>;
}

export default async function ProductDetailsPage({ params }: ProductDetailsPageProps) {
  const session = await requireWorkspace();
  const { productId } = await params;

  return (
    <AppShell shellContext={toWorkspaceShellContext(session)}>
      <ContentContainer className="space-y-6">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs">
            <Link href="/products">
              <ArrowLeft className="size-3.5 mr-1" />
              Back to Catalog
            </Link>
          </Button>
        </div>

        <PageHeader
          title={`Product: ${productId}`}
          description="Master SKU specifications, multi-channel pricing, and inventory synchronization rules."
          badge={<StatusBadge status="ACTIVE" label="Master Catalog SKU" />}
          actions={
            <div className="flex items-center gap-2">
              <Button size="sm" asChild>
                <Link href={`/products/${productId}/edit`}>
                  <Edit className="size-3.5 mr-1.5" />
                  <span>Edit SKU</span>
                </Link>
              </Button>
            </div>
          }
        />

        {/* 2-Column Responsive Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main Left Column (2 spans): Primary Specs & Channel Mapping */}
          <div className="lg:col-span-2 space-y-6">
            <DetailSection
              title="SKU Master Specifications"
              icon={Package}
              columns={2}
              items={[
                { label: "Master SKU Code", value: productId },
                { label: "Category", value: "Textiles & Apparel" },
                { label: "HSN Code", value: "5208 (Cotton Fabric)" },
                { label: "GST Rate Slab", value: "5% Standard Rate" },
                { label: "Maximum Retail Price (MRP)", value: "₹ 1,499.00" },
                { label: "Base Selling Price", value: "₹ 899.00" },
                { label: "Barcode / EAN", value: "8901234567890" },
                { label: "Dead Weight", value: "350 grams" },
              ]}
            />

            <DetailSection
              title="Marketplace Channel Mappings"
              description="Linked listings across Amazon, Flipkart, and Meesho"
              icon={Store}
            >
              <div className="rounded-lg border border-border bg-card overflow-hidden shadow-xs">
                <table className="w-full text-xs text-left">
                  <thead className="bg-muted/40 border-b border-border text-muted-foreground font-medium">
                    <tr>
                      <th className="py-2.5 px-3.5">Sales Channel</th>
                      <th className="py-2.5 px-3.5">Marketplace SKU / ASIN</th>
                      <th className="py-2.5 px-3.5">Channel Listing Price</th>
                      <th className="py-2.5 px-3.5">Sync Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    <tr>
                      <td className="py-3 px-3.5 font-medium text-foreground">Amazon India</td>
                      <td className="py-3 px-3.5 font-mono text-muted-foreground">Pending ASIN Mapping</td>
                      <td className="py-3 px-3.5 font-mono">₹ 899.00</td>
                      <td className="py-3 px-3.5">
                        <StatusBadge status="DISCONNECTED" label="Awaiting Channel Auth" />
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 px-3.5 font-medium text-foreground">Flipkart</td>
                      <td className="py-3 px-3.5 font-mono text-muted-foreground">Pending FSN Mapping</td>
                      <td className="py-3 px-3.5 font-mono">₹ 899.00</td>
                      <td className="py-3 px-3.5">
                        <StatusBadge status="DISCONNECTED" label="Awaiting Channel Auth" />
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 px-3.5 font-medium text-foreground">Meesho</td>
                      <td className="py-3 px-3.5 font-mono text-muted-foreground">Pending Product ID</td>
                      <td className="py-3 px-3.5 font-mono">₹ 899.00</td>
                      <td className="py-3 px-3.5">
                        <StatusBadge status="DISCONNECTED" label="Awaiting Channel Auth" />
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </DetailSection>
          </div>

          {/* Right Column (1 span): Inventory Summary & Logistics */}
          <div className="space-y-6">
            <DetailSection
              title="Inventory Allocation"
              icon={Layers}
              columns={1}
              items={[
                { label: "Physical On-Hand Stock", value: "0 Units" },
                { label: "Reserved for Pending Orders", value: "0 Units" },
                { label: "Available to Sell (ATS)", value: "0 Units" },
                { label: "Low Stock Alert Threshold", value: "10 Units" },
              ]}
            />

            <DetailSection
              title="Packaging Dimensions"
              icon={Package}
              columns={1}
              items={[
                { label: "Length × Width × Height", value: "25 × 20 × 3 cm" },
                { label: "Volumetric Weight (Carrier)", value: "300 grams" },
                { label: "Dead Weight", value: "350 grams" },
                { label: "Billable Courier Weight", value: "350 grams (Dead Weight applied)" },
              ]}
            />
          </div>
        </div>
      </ContentContainer>
    </AppShell>
  );
}
