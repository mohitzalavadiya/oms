import { notFound } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { toAdminShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { DomainNotFoundError, getBusinessDetailAdmin } from "@oms/database";
import { serializeAdminBusinessDetail } from "@/lib/admin/serializers";
import AdminBusinessDetailClient from "./AdminBusinessDetailClient";

export const dynamic = "force-dynamic";

export default async function AdminBusinessDetailPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const session = await requirePlatformAdmin();
  const { businessId } = await params;

  let detail;
  try {
    detail = await getBusinessDetailAdmin(session.platformAdminContext, businessId);
  } catch (err) {
    if (err instanceof DomainNotFoundError) {
      notFound();
    }
    throw err;
  }

  return (
    <ShellContextProvider value={toAdminShellContext(session)}>
      <AdminBusinessDetailClient initialDetail={serializeAdminBusinessDetail(detail)} />
    </ShellContextProvider>
  );
}
