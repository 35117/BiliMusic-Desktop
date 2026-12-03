import {AudioLines} from './icons'

export function PlayingMark() {
  return (
    <span className="playing-mark" aria-hidden="true">
      <AudioLines size={14} />
    </span>
  )
}
