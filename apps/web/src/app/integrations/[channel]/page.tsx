import Link from "next/link";
import { ArrowLeft, AlertTriangle } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/session";
import { toWorkspaceShellContext } from "@/lib/auth/shell-context";
import {
  DEFAULT_MEESHO_COLUMN_MAPPING,
  DEFAULT_MEESHO_IMPORT_OPTIONS,
  getMeeshoManualImportProfile,
  listSyncJobDiagnostics,
  listSyncJobs,
  listWorkspaceMarketplaceConnections,
} from "@oms/database";
import {
  serializeMarketplaceConnectionAccount,
  serializeSyncHistoryJob,
} from "@/lib/integrations/serializers";
import { isAmazonOAuthConfigured } from "@/lib/integrations/amazon-handlers";
import { serializeMeeshoManualProfile } from "@/lib/integrations/meesho-handlers";
import { AppShell } from "@/components/layout/AppShell";
import { ShellContextProvider } from "@/components/layout/ShellContextProvider";
import { ContentContainer } from "@/components/layout/ContentContainer";
import { Button } from "@/components/ui/button";
import AmazonIntegrationClient from "./AmazonIntegrationClient";
import ChannelDetailClient from "./ChannelDetailClient";
import MeeshoImportClient from "./MeeshoImportClient";

export const dynamic = "force-dynamic";

const SLUG_TO_CHANNEL = {
  amazon: "AMAZON",
  flipkart: "FLIPKART",
  meesho: "MEESHO",
} as const;

interface ChannelDetailPageProps {
  params: Promise<{ channel: string }>;
  searchParams?: Promise<{ connected?: string; oauth_error?: string }>;
}

export default async function ChannelDetailPage({
  params,
  searchParams,
}: ChannelDetailPageProps) {
  const session = await requireWorkspace();
  const shellContext = toWorkspaceShellContext(session);
  const { channel } = await params;
  const channelKey = channel.toLowerCase();

  if (channelKey !== "amazon" && channelKey !== "flipkart" && channelKey !== "meesho") {
    return (
      <AppShell shellContext={shellContext}>
        <ContentContainer>
          <div className="py-16 text-center max-w-md mx-auto">
            <div className="h-12 w-12 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600 mx-auto mb-4">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900">Marketplace Channel Not Supported</h2>
            <p className="text-sm text-slate-600 mt-2 mb-6">
              The requested channel &quot;{channel}&quot; is not part of the OMS marketplace catalog. Only Amazon, Flipkart, and Meesho exist.
            </p>
            <Button asChild>
              <Link href="/integrations">
                <ArrowLeft className="mr-2 h-4 w-4" />
                Return to Marketplace Connections
              </Link>
            </Button>
          </div>
        </ContentContainer>
      </AppShell>
    );
  }

  const targetChannel = SLUG_TO_CHANNEL[channelKey];
  if (channelKey === "meesho") {
    const meeshoProfile = await getMeeshoManualImportProfile(session.tenantContext);
    return (
      <ShellContextProvider value={shellContext}>
        <MeeshoImportClient
          profile={meeshoProfile ? serializeMeeshoManualProfile(meeshoProfile) : null}
          defaultMapping={DEFAULT_MEESHO_COLUMN_MAPPING}
          defaultOptions={DEFAULT_MEESHO_IMPORT_OPTIONS}
        />
      </ShellContextProvider>
    );
  }

  const data = await listWorkspaceMarketplaceConnections(session.tenantContext);
  const capability = data.channelCapabilities.find((c) => c.channel === targetChannel)!;

  const serializedAccounts = data.accounts
    .filter((acct) => acct.channel === targetChannel)
    .map(serializeMarketplaceConnectionAccount);

  if (channelKey === "amazon") {
    const [jobs, resolvedSearch] = await Promise.all([
      listSyncJobs(session.tenantContext, { limit: 50 }),
      searchParams
        ? searchParams
        : Promise.resolve({} as { connected?: string; oauth_error?: string }),
    ]);
    const amazonAccountMap = new Map(
      serializedAccounts.map((a) => [a.id, { channel: a.channel, displayName: a.displayName }])
    );
    const filteredAmazonJobs = jobs.filter((j) =>
      amazonAccountMap.has(j.marketplaceAccountId)
    );
    const diagnosticsByJobId = await listSyncJobDiagnostics(
      session.tenantContext,
      filteredAmazonJobs.map((j) => j.id)
    );
    const amazonJobs = filteredAmazonJobs.map((j) =>
      serializeSyncHistoryJob(
        j,
        amazonAccountMap.get(j.marketplaceAccountId),
        diagnosticsByJobId[j.id] ?? null
      )
    );

    const oauthStatus =
      resolvedSearch.connected === "1"
        ? { connected: true, errorCode: null }
        : resolvedSearch.oauth_error
        ? { connected: false, errorCode: resolvedSearch.oauth_error }
        : null;

    return (
      <ShellContextProvider value={shellContext}>
        <AmazonIntegrationClient
          amazonConfigured={isAmazonOAuthConfigured()}
          accounts={serializedAccounts}
          recentJobs={amazonJobs}
          oauthStatus={oauthStatus}
        />
      </ShellContextProvider>
    );
  }

  return (
    <ChannelDetailClient
      channelKey={channelKey}
      capability={capability}
      accounts={serializedAccounts}
    />
  );
}
