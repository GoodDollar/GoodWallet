export type ChainSelection = number | "all"

/**
 * Falls back to "all" when the selected chain no longer has any selectable
 * token (e.g. the spam/dust filter removed all of its holdings), so the drawer
 * never shows a blank list while other chains still have tokens.
 * The selection is kept while no chain is available yet (balances loading).
 */
export function resolveChainSelection(
  selectedChainId: ChainSelection,
  availableChainIds: ReadonlyArray<number>,
): ChainSelection {
  if (
    selectedChainId === "all" ||
    availableChainIds.length === 0 ||
    availableChainIds.includes(selectedChainId)
  ) {
    return selectedChainId
  }
  return "all"
}
