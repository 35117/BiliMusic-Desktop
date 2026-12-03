import {useQueryClient} from '@tanstack/react-query'
import {ConfirmRemovalDialog} from '../../shared/ConfirmRemovalDialog'
import {changeCollection, type Collection} from '../../services/collections'
import {accountQueryKey} from '../../services/queryKeys'

export function CollectionRemovalDialog({item, onClose}: {readonly item: Pick<Collection, 'title' | 'bvid'>; readonly onClose: () => void}) {
  const client = useQueryClient()
  const creator = item.bvid.startsWith('up:')
  const label = item.title || item.bvid
  return (
    <ConfirmRemovalDialog
      title={creator ? '取消关注 UP 主' : '取消收藏合集'}
      confirmLabel={creator ? '取消关注' : '取消收藏'}
      onClose={onClose}
      onConfirm={async current => {
        await changeCollection('remove', item.bvid)
        if (current()) await client.invalidateQueries({queryKey: accountQueryKey('collections')})
      }}
    >
      {creator ? `取消在 BiliMusic 中关注「${label}」？` : `取消收藏「${label}」？`}
    </ConfirmRemovalDialog>
  )
}
