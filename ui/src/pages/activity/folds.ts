/**
 * Which long blocks of the activity page the reader folded away, remembered.
 *
 * The page is a stack of lists read at different distances: the ledger's two
 * cuts, the rows of imported history, the budget rows. A block a reader has
 * finished with should stay folded while the page keeps polling and across
 * visits, so each block keeps its own state in local storage under the
 * application's namespace (the same `zroutery-` prefix the theme, language and
 * mode use).
 *
 * Expanded is the default and the only value that ever means folded is
 * "closed": an absent, unreadable or unknown entry keeps the block open,
 * because hiding content by default would make the page look shorter than it
 * is. Storage can be refused (private mode, an embedded webview with no
 * origin); a refused read is an open block and a refused write is a lost
 * preference, never a broken page.
 */
export type FoldStorage = Pick<Storage, "getItem" | "setItem">;

export const FOLD_PREFIX = "zroutery-activity-fold:";

/** The storage key for one block. Blocks are independent: ids never nest. */
export function foldKey(id: string): string {
  return `${FOLD_PREFIX}${id}`;
}

/** Whether the block is open. Only a stored "closed" folds it. */
export function foldOpen(storage: FoldStorage | null, id: string): boolean {
  try {
    return storage?.getItem(foldKey(id)) !== "closed";
  } catch {
    return true;
  }
}

/** Remember the block's state; a storage that refuses loses the preference. */
export function storeFold(storage: FoldStorage | null, id: string, open: boolean): void {
  try {
    storage?.setItem(foldKey(id), open ? "open" : "closed");
  } catch {
    // A remembered fold is a convenience, not a requirement.
  }
}
