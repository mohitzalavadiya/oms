import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { getAmazonOperationalReport } from "@oms/database";
import AmazonReportClient from "./AmazonReportClient";

export const dynamic = "force-dynamic";

interface AmazonReportPageProps {
  searchParams?: Promise<{ from?: string; to?: string }>;
}

export default async function AmazonReportPage({ searchParams }: AmazonReportPageProps) {
  const session = await requireWorkspace();
  const params = searchParams ? await searchParams : {};
  const report = await getAmazonOperationalReport(session.tenantContext, {
    from: params.from ?? null,
    to: params.to ?? null,
  });

  return (
    <ShellContextProvider value={toWorkspaceShellContext(session)}>
      <AmazonReportClient report={report} />
    </ShellContextProvider>
  );
}
