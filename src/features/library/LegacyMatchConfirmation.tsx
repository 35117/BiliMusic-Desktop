import {useEffect, useRef, useState} from 'react'
import {countLegacyMatches} from '../../services/batchMatching'
import {accountEpoch} from '../../services/accountScope'
import {CollectionDialog} from '../../shared/CollectionDialog'

type Choice = boolean | undefined
type Confirmation = {reply?: (choice: Choice) => void}

export function useLegacyMatchConfirmation() {
  const active = useRef<Confirmation | null>(null)
  const [pending, setPending] = useState(false)
  const [count, setCount] = useState(0)
  useEffect(() => {
    const dispose = () => {
      const operation = active.current
      active.current = null
      operation?.reply?.(undefined)
    }
    const reset = () => {
      dispose()
      setCount(0)
      setPending(false)
    }
    window.addEventListener('bilimusic-account-changing', reset)
    return () => {
      dispose()
      window.removeEventListener('bilimusic-account-changing', reset)
    }
  }, [])

  const confirm = async (getTrackIds: () => string[] | Promise<string[]>): Promise<Choice> => {
    if (active.current) return
    const operation: Confirmation = {}
    const epoch = accountEpoch()
    const current = () => active.current === operation && epoch === accountEpoch()
    active.current = operation
    setPending(true)
    try {
      const ids = await getTrackIds()
      if (!current()) return
      const legacyCount = await countLegacyMatches(ids)
      if (!current()) return
      if (!legacyCount) return false
      return await new Promise<Choice>(resolve => {
        operation.reply = resolve
        setCount(legacyCount)
      })
    } catch (error) {
      if (current()) throw error
    } finally {
      if (active.current === operation) {
        active.current = null
        setCount(0)
        setPending(false)
      }
    }
  }
  const cancel = () => {
    const operation = active.current
    active.current = null
    operation?.reply?.(undefined)
    setCount(0)
    setPending(false)
  }
  const dialog = count > 0 && (
    <CollectionDialog title={`发现 ${count} 首旧版本已匹配曲目`} mobileSheet stacked onClose={cancel} className="confirm-removal-dialog legacy-match-dialog">
      <p>这些曲目来自旧版本，无法区分是手动修改还是自动匹配。已手动选过歌词或调过时间偏移的曲目始终会保留。</p>
      <footer>
        <button type="button" className="ui-btn ui-btn-ghost" data-focus="legacy-match-cancel" onClick={cancel}>
          取消
        </button>
        <button type="button" className="ui-btn ui-btn-secondary" data-focus="legacy-match-skip" onClick={() => active.current?.reply?.(false)}>
          跳过旧记录
        </button>
        <button type="button" className="ui-btn ui-btn-primary" data-focus="legacy-match-overwrite" data-dialog-autofocus onClick={() => active.current?.reply?.(true)}>
          重新匹配旧记录
        </button>
      </footer>
    </CollectionDialog>
  )
  return {confirm, cancel, dialog, pending}
}
