import {SearchHistoryStrip} from './SearchHistoryStrip'
import {ExploreExtensionSlots, ExploreRankings} from '../plugins/Contributions'
import {useDesktopExtensions} from '../plugins/host'
import './explore.css'

type Props = {
  readonly active?: boolean
  readonly history: string[]
  readonly onClearHistory: () => Promise<void>
  readonly clearingHistory: boolean
  readonly onSearch: (keyword: string) => void
}

export function ExploreLanding({active = true, history, onClearHistory, clearingHistory, onSearch}: Props) {
  const pluginCards = useDesktopExtensions(state => state.extensions.some(({manifest}) => manifest.contributes?.slots?.some(slot => slot.placement === 'explore.cards')))
  return (
    <section className="explore-landing" hidden={!active} aria-label="搜索首页">
      {active && <SearchHistoryStrip history={history} onClear={onClearHistory} clearing={clearingHistory} onSearch={onSearch} />}
      {pluginCards && (
        <div className="explore-recommendations">
          <ExploreExtensionSlots placement="explore.cards" active={active} />
        </div>
      )}
      <ExploreRankings active={active} />
    </section>
  )
}
