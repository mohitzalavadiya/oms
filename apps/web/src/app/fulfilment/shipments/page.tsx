import { listShipments } from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { serializeShipmentSummary } from "@/lib/fulfilment/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import ShipmentsListClient from "./ShipmentsListClient";

export const dynamic = "force-dynamic";

export default async function ShipmentsListPage() {
  const session = await requireWorkspace();
  const shipments = await listShipments(session.tenantContext, { limit: 200 });

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <ShipmentsListClient shipments={shipments.map(serializeShipmentSummary)} />
    </ShellContextProvider>
  );
}
