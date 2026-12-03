import { redirect } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function SettingsIndexPage() {
  await requireWorkspace();
  redirect("/settings/business");
}
