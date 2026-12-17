import { Suspense } from "react";
import { requireWorkspace } from "@/lib/auth/session";
import MfaChallengeClient from "./MfaChallengeClient";

export const dynamic = "force-dynamic";

export default async function MfaChallengePage() {
  await requireWorkspace({ allowUnverifiedMfa: true });
  return (
    <Suspense fallback={<div className="py-8 text-center text-xs text-slate-500">Loading...</div>}>
      <MfaChallengeClient />
    </Suspense>
  );
}
