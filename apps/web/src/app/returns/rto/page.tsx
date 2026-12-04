import {
  getShipmentDeliveryCustodySummary,
  listShipments,
} from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import {
  serializeCustodySummary,
  serializeShipmentSummary,
  type SerializedCustodySummary,
} from "@/lib/fulfilment/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import RtoOverviewClient from "./RtoOverviewClient";

export const dynamic = "force-dynamic";

const RTO_VIEW_STATUSES = new Set([
  "DISPATCHED",
  "PARTIALLY_HANDED_OVER",
  "IN_TRANSIT",
  "DELIVERY_FAILED_AWAITING_RETRY",
  "PARTIALLY_DELIVERED",
  "RTO_IN_PROGRESS",
  "RTO_DELIVERED",
  "MIXED_DELIVERED_AND_RTO",
]);

export default async function RtoOverviewPage() {
  const session = await requireWorkspace();
  const allShipments = await listShipments(session.tenantContext, { limit: 200 });
  const relevant = allShipments.filter((s) =>
    RTO_VIEW_STATUSES.has(s.internalStatus)
  );

  const custodyEntries = await Promise.all(
    relevant.map(async (s) => {
      const summary = await getShipmentDeliveryCustodySummary(
        session.tenantContext,
        s.id
      );
      return [s.id, serializeCustodySummary(summary)] as const;
    })
  );

  const custodyByShipmentId: Record<string, SerializedCustodySummary> =
    Object.fromEntries(custodyEntries);

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <RtoOverviewClient
        shipments={relevant.map(serializeShipmentSummary)}
        custodyByShipmentId={custodyByShipmentId}
      />
    </ShellContextProvider>
  );
}
