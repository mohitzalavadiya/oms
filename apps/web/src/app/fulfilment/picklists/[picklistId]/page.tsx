import { notFound } from "next/navigation";
import {
  DomainNotFoundError,
  getWorkspacePicklistBatchById,
} from "@oms/database";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { serializePicklistBatch } from "@/lib/fulfilment/serializers";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import PicklistDetailClient from "./PicklistDetailClient";

export const dynamic = "force-dynamic";

interface PicklistDetailPageProps {
  params: Promise<{ picklistId: string }>;
}

export default async function PicklistDetailPage({
  params,
}: PicklistDetailPageProps) {
  const session = await requireWorkspace();
  const { picklistId } = await params;

  let batch;
  try {
    batch = await getWorkspacePicklistBatchById(
      session.tenantContext,
      decodeURIComponent(picklistId)
    );
  } catch (err: unknown) {
    if (err instanceof DomainNotFoundError) {
      notFound();
    }
    throw err;
  }

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <PicklistDetailClient batch={serializePicklistBatch(batch)} />
    </ShellContextProvider>
  );
}
