// Pure rule for deleting a wrong file (invoice-delete.ts). Objective I.

/** A transaction's status once a document is removed — the same as taking an
 *  invoice off: another document left = still matched, none = open again.
 *  Statuses nobody's documents decided (not_needed …) are left alone. */
export function statusAfterRemoval(status: string, documentsLeft: number): string {
  if (!["identified", "matched", "done"].includes(status)) return status;
  return documentsLeft > 0 ? "matched" : "open";
}
