import { ActivityHistoryItem } from "./ActivityHistoryItem"

/**
 * The Activity rows. Every row opens its detail drawer (`onExpandItem`), including a private entry restored from
 * this device without its amount (never stored, see localActivity.ts): the drawer shows "Amount hidden" and still
 * gives the date, addresses, hash and explorer link.
 */
export const ActivityList = ({
  items,
  onExpandItem,
  renderingAllTokens,
}: {
  items: readonly ActivityHistoryItem[]
  onExpandItem: (item: ActivityHistoryItem) => () => void
  renderingAllTokens: boolean
}) => (
  <div>
    {items.map((item, index) => (
      <ActivityHistoryItem
        key={index}
        historyItem={item}
        onClick={onExpandItem(item)}
        renderingAllTokens={renderingAllTokens}
      />
    ))}
  </div>
)
