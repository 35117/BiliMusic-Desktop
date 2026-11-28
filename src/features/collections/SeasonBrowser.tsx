import {seasonCollection, type SeasonSummary} from '../../services/mediaSources'
import {MobilePage} from '../../shared/MobilePage'
import {CollectionDetail} from './CollectionDetail'

export function SeasonBrowser({summary, onClose, locateCurrent = true}: {readonly summary: SeasonSummary; readonly onClose: () => void; readonly locateCurrent?: boolean}) {
  return (
    <MobilePage title="B 站合集" onBack={onClose}>
      <CollectionDetail embedded locateCurrent={locateCurrent} item={seasonCollection(summary)} onBack={onClose} />
    </MobilePage>
  )
}
