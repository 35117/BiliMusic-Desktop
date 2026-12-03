import {LocateFixed} from './icons'

export function LocateCurrentButton({playingIndex, onLocate}: {readonly playingIndex: number; readonly onLocate: () => void}) {
  if (playingIndex < 0) return null
  return (
    <button type="button" className="ui-btn ui-btn-ghost locate-current-button" aria-label="定位当前播放" title="定位当前播放" data-focus="locate-current" onClick={() => onLocate()}>
      <LocateFixed size={18} />
    </button>
  )
}
