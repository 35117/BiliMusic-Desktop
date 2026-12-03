import {useEffect, useLayoutEffect, useRef, useState, type SyntheticEvent} from 'react'
import {LoaderCircle, MessageSquarePlus} from '../../shared/icons'
import {accountEpoch} from '../../services/accountScope'
import {previewFeedbackDiagnostic, type FeedbackDiagnostic, type FeedbackFollowUpInput} from '../../services/feedback'
import {feedbackClipboardImages, readFeedbackImages, type FeedbackImage} from '../../services/feedbackImages'
import {commandErrorMessage} from '../../services/userErrors'
import {requireRandomUuid} from '../../shared/randomUuid'
import {FeedbackDiagnosticAttachment} from './FeedbackDiagnosticAttachment'
import {FeedbackImageAttachment} from './FeedbackImageAttachment'

type Props = {
  readonly accountSession: string
  readonly busy: boolean
  readonly pasteHint?: boolean
  readonly onSubmit: (input: FeedbackFollowUpInput) => Promise<void>
}

export function FeedbackFollowUpComposer({accountSession, busy, pasteHint, onSubmit}: Props) {
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [images, setImages] = useState<FeedbackImage[]>([])
  const [readingImages, setReadingImages] = useState(false)
  const [imageError, setImageError] = useState('')
  const [diagnostic, setDiagnostic] = useState<FeedbackDiagnostic>()
  const [readingDiagnostic, setReadingDiagnostic] = useState(false)
  const [diagnosticError, setDiagnosticError] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState(false)
  const epoch = useRef(accountEpoch())
  const mounted = useRef(false)
  const operation = useRef<'images' | 'diagnostic' | 'submit' | undefined>(undefined)
  const previousSubmission = useRef<FeedbackFollowUpInput | undefined>(undefined)
  const action = useRef<HTMLButtonElement>(null)
  const label = useRef<HTMLLabelElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const keyboardAction = useRef(false)
  const restoreFocus = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      operation.current = undefined
    }
  }, [])

  useLayoutEffect(() => {
    if (open) (keyboardAction.current ? input : label).current?.focus()
    else if (restoreFocus.current) {
      restoreFocus.current = false
      action.current?.focus()
    }
  }, [open])

  const isCurrent = () => mounted.current && epoch.current === accountEpoch()
  const addImages = async (files: File[]) => {
    if (!files.length || operation.current || busy || !isCurrent()) return
    operation.current = 'images'
    setReadingImages(true)
    setImageError('')
    try {
      const result = await readFeedbackImages(files, images.length)
      if (!isCurrent()) return
      setImages(current => [...current, ...result.images])
      setImageError(result.errors.join('。'))
    } catch {
      if (isCurrent()) setImageError('无法读取图片，请重试')
    } finally {
      if (isCurrent()) {
        operation.current = undefined
        setReadingImages(false)
      }
    }
  }
  const attachDiagnostic = async (id: string) => {
    if (operation.current || busy || !isCurrent()) return
    operation.current = 'diagnostic'
    setReadingDiagnostic(true)
    setDiagnosticError('')
    try {
      const selected = await previewFeedbackDiagnostic(accountSession, id)
      if (isCurrent()) setDiagnostic(selected)
    } catch (cause) {
      if (isCurrent()) setDiagnosticError(commandErrorMessage(cause, '无法读取这次诊断，可以选择其他记录'))
    } finally {
      if (isCurrent()) {
        operation.current = undefined
        setReadingDiagnostic(false)
      }
    }
  }

  const trimmed = message.trim() || undefined
  const hasContent = !!(trimmed || images.length || diagnostic)
  const close = () => {
    setError('')
    restoreFocus.current = true
    setOpen(false)
  }
  const send = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!hasContent || operation.current || busy || !isCurrent()) return
    operation.current = 'submit'
    setSending(true)
    setError('')
    try {
      const previous = previousSubmission.current
      const submission = previous && previous.message === trimmed && previous.images === images && previous.diagnostic === diagnostic ? previous : {requestId: requireRandomUuid(), message: trimmed, images, diagnostic}
      previousSubmission.current = submission
      await onSubmit(submission)
      if (!isCurrent()) return
      setMessage('')
      setImages([])
      setDiagnostic(undefined)
      setImageError('')
      setDiagnosticError('')
      previousSubmission.current = undefined
      setReceipt(true)
      close()
    } catch (cause) {
      if (isCurrent()) setError(commandErrorMessage(cause, '补充反馈暂未发送，请重试'))
    } finally {
      if (isCurrent()) {
        operation.current = undefined
        setSending(false)
      }
    }
  }

  return (
    <div className="feedback-follow-up">
      {open ? (
        <form
          aria-label="补充反馈"
          className="feedback-form feedback-follow-up-form"
          onSubmit={event => void send(event)}
          onPaste={event => {
            const files = feedbackClipboardImages(event.clipboardData)
            if (!files.length) return
            event.preventDefault()
            void addImages(files)
          }}
        >
          <fieldset className="feedback-fieldset" disabled={sending}>
            <label ref={label} tabIndex={-1} className="feedback-field">
              <span>补充反馈</span>
              <textarea ref={input} tabIndex={0} rows={3} value={message} maxLength={2000} placeholder="回复开发者，或补充问题的最新情况" onChange={event => setMessage(event.target.value)} />
            </label>
            <FeedbackImageAttachment
              images={images}
              reading={readingImages}
              error={imageError}
              pasteHint={pasteHint}
              onAdd={files => void addImages(files)}
              onRemove={index => {
                setImages(current => current.filter((_, position) => position !== index))
                setImageError('')
              }}
            />
            <FeedbackDiagnosticAttachment
              diagnostic={diagnostic}
              busy={readingDiagnostic}
              error={diagnosticError}
              onSelect={id => void attachDiagnostic(id)}
              onRemove={() => {
                setDiagnostic(undefined)
                setDiagnosticError('')
              }}
            />
            {error && (
              <p className="feedback-error" role="alert">
                {error}
              </p>
            )}
          </fieldset>
          <div className="feedback-history-confirmation-actions">
            <button type="button" className="collection-flat-button" disabled={sending} onClick={close}>
              收起
            </button>
            <button type="submit" className="collection-primary feedback-primary" disabled={busy || sending || readingImages || readingDiagnostic || !hasContent}>
              {sending && <LoaderCircle size={15} className="spin" aria-hidden="true" />}
              {sending ? '正在发送…' : '发送补充'}
            </button>
          </div>
        </form>
      ) : (
        <div className="feedback-follow-up-entry">
          <button
            type="button"
            className="collection-flat-button"
            ref={action}
            disabled={busy}
            onClick={event => {
              keyboardAction.current = event.detail === 0
              setReceipt(false)
              setOpen(true)
            }}
          >
            <MessageSquarePlus size={16} aria-hidden="true" />
            补充反馈
          </button>
          {receipt && <span role="status">已发送</span>}
        </div>
      )}
    </div>
  )
}
