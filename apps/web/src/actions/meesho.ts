"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/session";
import { ensureMeeshoManualImportProfile } from "@oms/database";
import type { EnsureMeeshoManualImportProfileInput } from "@oms/shared";
import {
  executeSaveMeeshoProfile,
  type MeeshoActionResult,
  type MeeshoProfileHandlerDeps,
  type SerializedMeeshoManualProfile,
} from "@/lib/integrations/meesho-handlers";

export type { MeeshoActionResult, SerializedMeeshoManualProfile };

function revalidateMeeshoPaths(): void {
  revalidatePath("/integrations");
  revalidatePath("/integrations/meesho");
}

const SERVER_DEPS: MeeshoProfileHandlerDeps = {
  requireWorkspace,
  ensureMeeshoManualImportProfile,
  revalidateMeeshoPaths,
};

export async function saveMeeshoManualProfileAction(
  input: EnsureMeeshoManualImportProfileInput
): Promise<MeeshoActionResult<SerializedMeeshoManualProfile>> {
  return executeSaveMeeshoProfile(input, SERVER_DEPS);
}
