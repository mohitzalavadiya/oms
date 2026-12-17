import { Suspense } from "react";
import { requireWorkspace } from "@/lib/auth/session";
import MfaEnrollClient from "./MfaEnrollClient";

export const dynamic = "force-dynamic";

export default async function MfaEnrollPage() {
  await requireWorkspace({ allowUnverifiedMfa: true });
  return (
    <Suspense fallback={<div className="py-8 text-center text-xs text-slate-500">Loading...</div>}>
      <MfaEnrollClient />
    </Suspense>
  );
}
