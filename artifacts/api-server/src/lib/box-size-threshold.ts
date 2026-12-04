/**
 * Reads the large-box limit setting for the packing screens (issue #424).
 * The rule itself is lib/parcel-weight.ts boxSizeCategory. Reads only.
 */
import { eq } from "drizzle-orm";
import { db, appSettingsTable } from "@workspace/db";
import { LARGE_BOX_THRESHOLD_SETTING, largeBoxThresholdFrom } from "./parcel-weight";

export async function loadLargeBoxThresholdGrams(): Promise<number> {
  const [row] = await db
    .select({ value: appSettingsTable.value })
    .from(appSettingsTable)
    .where(eq(appSettingsTable.key, LARGE_BOX_THRESHOLD_SETTING));
  return largeBoxThresholdFrom(row?.value ?? null);
}
