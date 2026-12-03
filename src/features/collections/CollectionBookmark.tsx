import {CollectionRemovalDialog} from './CollectionRemovalDialog'
import {accountEpoch} from '../../services/accountScope'
import {accountQueryKey} from '../../services/queryKeys'
import {useState} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {Bookmark} from '../../shared/icons'
import {changeCollection, listCollections, type Collection} from '../../services/collections'
import {commandErrorMessage} from '../../services/desktopApi'
const useCollections = () => useQuery({queryKey: accountQueryKey('collections'), queryFn: listCollections})
type CollectionInfo = Omit<Collection, 'folderId'>
export function CollectionBookmark({item}: {readonly item: CollectionInfo}) {
  const query = useCollections(),
    client = useQueryClient(),
    [removing, setRemoving] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [optimistic, setOptimistic] = useState<boolean>()
  const saved = query.data?.items.find(i => i.bvid === item.bvid)
  const active = optimistic ?? Boolean(saved)
  const toggle = async () => {
    if (busy) return
    const epoch = accountEpoch()
    setOptimistic(true)
    setBusy(true)
    setError('')
    try {
      await changeCollection('save', item.bvid, '', {...item, folderId: ''})
      if (epoch !== accountEpoch()) return
      await client.invalidateQueries({queryKey: accountQueryKey('collections')})
      if (epoch === accountEpoch()) setOptimistic(undefined)
    } catch (e) {
      if (epoch !== accountEpoch()) return
      setOptimistic(active)
      setError(`收藏失败，已恢复原状态：${commandErrorMessage(e)}`)
    } finally {
      if (epoch === accountEpoch()) setBusy(false)
    }
  }
  return (
    <>
      <button className={`icon-action collection-bookmark ${active ? 'saved' : ''}`} aria-busy={busy} disabled={query.isLoading} aria-label={active ? '取消收藏合集' : '收藏整个合集'} aria-pressed={active} title={active ? '取消收藏合集' : '收藏整个合集'} onClick={() => (active ? setRemoving(true) : void toggle())}>
        <Bookmark size={18} fill={active ? 'currentColor' : 'none'} />
      </button>
      {removing && <CollectionRemovalDialog item={item} onClose={() => setRemoving(false)} />}
      {error && (
        <span role="alert" className="inline-error">
          {error}
        </span>
      )}
    </>
  )
}
