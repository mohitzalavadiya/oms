import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { WORKSPACE_DEFAULTS } from "@oms/shared";
import { BusinessProfileClient } from "./BusinessProfileClient";

export const dynamic = "force-dynamic";

export default async function BusinessProfilePage() {
  const session = await requireWorkspace();
  const { workspace } = session;

  return (
    <BusinessProfileClient
      shellContext={toWorkspaceShellContext(session)}
      initialWorkspace={{
        name: workspace.name,
        legalName: workspace.legalName ?? "",
        email: workspace.email ?? "",
        phone: workspace.phone ?? "",
        address: workspace.address ?? "",
        city: workspace.city ?? "",
        state: workspace.state ?? "",
        pincode: workspace.pincode ?? "",
        gstin: workspace.gstin ?? "",
        timezone: workspace.timezone || WORKSPACE_DEFAULTS.TIMEZONE,
        currency: workspace.currency || WORKSPACE_DEFAULTS.CURRENCY,
        dateFormat: workspace.dateFormat || WORKSPACE_DEFAULTS.DATE_FORMAT,
      }}
    />
  );
}
