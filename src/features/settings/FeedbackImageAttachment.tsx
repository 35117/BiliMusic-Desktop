import {useRef} from 'react'
import {ImagePlus, LoaderCircle, X} from '../../shared/icons'
import {FEEDBACK_IMAGE_ACCEPT, FEEDBACK_IMAGE_MAX_COUNT, feedbackImagePreview, type FeedbackImage} from '../../services/feedbackImages'

type Props = {
  readonly images: FeedbackImage[]
  readonly reading: boolean
  readonly error: string
  readonly pasteHint?: boolean
  readonly onAdd: (files: File[]) => void
  readonly onRemove: (index: number) => void
}

export function FeedbackImageAttachment({images, reading, error, pasteHint, onAdd, onRemove}: Props) {
  const fileInput = useRef<HTMLInputElement>(null)
  const canAdd = images.length < FEEDBACK_IMAGE_MAX_COUNT

  return (
    <div className="feedback-attachments">
      <div className="feedback-section-heading">
        <strong>截图</strong>
        <small>
          {images.length} / {FEEDBACK_IMAGE_MAX_COUNT}
        </small>
        {pasteHint && canAdd && <small>可直接粘贴图片</small>}
      </div>
      <input
        ref={fileInput}
        type="file"
        accept={FEEDBACK_IMAGE_ACCEPT}
        multiple
        hidden
        onChange={event => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          onAdd(files)
        }}
      />
      <div className="feedback-image-list">
        {images.map((image, index) => (
          <div className="feedback-image" key={index}>
            <img src={feedbackImagePreview(image)} alt={image.name} />
            <button type="button" aria-label={`移除 ${image.name}`} onClick={() => onRemove(index)}>
              <X size={15} />
            </button>
          </div>
        ))}
        {canAdd && (
          <button type="button" className="feedback-image-add" disabled={reading} onClick={() => fileInput.current?.click()}>
            {reading ? <LoaderCircle className="spin" size={18} /> : <ImagePlus size={18} />}
            <span>{reading ? '读取中' : '添加图片'}</span>
          </button>
        )}
      </div>
      {error && (
        <p className="feedback-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
