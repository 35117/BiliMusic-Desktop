import {useEffect, useId, useLayoutEffect, useRef, useState} from 'react'
import {Activity, Plus, X} from '../../shared/icons'
import {diagnosticsRecent, type DiagnosticArea, type DiagnosticRecord} from '../../services/diagnostics'
import type {FeedbackDiagnostic} from '../../services/feedback'
import {DiagnosticFilters, DiagnosticTimeline, diagnosticHeading} from './DiagnosticTimeline'

const formatDate = (at: number) => new Date(at).toLocaleString('zh-CN', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false})

function diagnosticChoices(records: DiagnosticRecord[]) {
  const byOperation = new Map<string, DiagnosticRecord>()
  for (const record of records) {
    const previous = byOperation.get(record.event.operation)
    if (!previous || (record.event.outcome === 'failed' && previous.event.outcome !== 'failed')) {
      byOperation.set(record.event.operation, record)
    }
  }
  return Array.from(byOperation.values())
}

export function FeedbackDiagnosticAttachment({diagnostic, busy, error, onSelect, onRemove}: {readonly diagnostic?: FeedbackDiagnostic; readonly busy: boolean; readonly error: string; readonly onSelect: (operation: string) => void; readonly onRemove: () => void}) {
  const [open, setOpen] = useState(false)
  const section = useRef<HTMLElement>(null)
  const action = useRef<HTMLButtonElement>(null)
  const id = useId()
  const selectedRecord = diagnostic?.records.find(record => record.event.outcome === 'failed') ?? diagnostic?.records[0]
  useLayoutEffect(() => {
    if (open) section.current?.scrollIntoView({block: 'nearest'})
  }, [open])

  return (
    <section ref={section} className="feedback-diagnostic" aria-label="诊断附件" aria-busy={busy}>
      <div className="feedback-diagnostic-row">
        <Activity size={20} aria-hidden="true" />
        <div className="feedback-diagnostic-caption">
          <strong>{selectedRecord ? diagnosticHeading(selectedRecord) : '诊断附件'}</strong>
          {selectedRecord && <small>{[selectedRecord.event.code, formatDate(selectedRecord.at)].filter(Boolean).join(' · ')}</small>}
          {busy && <small role="status">正在读取诊断…</small>}
        </div>
        <button
          type="button"
          ref={action}
          className="feedback-policy-link"
          aria-controls={open ? id : undefined}
          aria-expanded={open}
          onClick={() => {
            if (!busy) setOpen(value => !value)
          }}
        >
          {!diagnostic && !open && <Plus size={15} aria-hidden="true" />}
          {open ? '收起' : diagnostic ? '预览' : '添加诊断'}
        </button>
        {diagnostic && (
          <button
            type="button"
            className="feedback-policy-link feedback-diagnostic-remove"
            aria-label="移除诊断"
            onClick={() => {
              setOpen(false)
              onRemove()
              action.current?.focus()
            }}
          >
            <X size={17} aria-hidden="true" />
          </button>
        )}
      </div>
      {error && (
        <small className="feedback-diagnostic-error" role="status">
          {error}
        </small>
      )}
      {open && (
        <div className="feedback-diagnostic-panel" id={id}>
          {diagnostic ? (
            <>
              <small className="feedback-diagnostic-id">诊断编号 {diagnostic.operation}</small>
              <DiagnosticTimeline records={diagnostic.records} detailed />
            </>
          ) : (
            <DiagnosticPicker
              onSelect={operation => {
                setOpen(false)
                onSelect(operation)
                action.current?.focus()
              }}
            />
          )}
        </div>
      )}
    </section>
  )
}

function DiagnosticPicker({onSelect}: {readonly onSelect: (operation: string) => void}) {
  const [area, setArea] = useState<DiagnosticArea>()
  const [records, setRecords] = useState<DiagnosticRecord[]>()
  const [error, setError] = useState(false)
  const [revision, reload] = useState(0)

  useEffect(() => {
    let active = true
    setRecords(undefined)
    setError(false)
    void diagnosticsRecent(undefined, area).then(
      value => {
        if (active) setRecords(diagnosticChoices(value))
      },
      () => {
        if (active) setError(true)
      }
    )
    return () => {
      active = false
    }
  }, [area, revision])

  return (
    <>
      <DiagnosticFilters area={area} onSelect={setArea} />
      <div className="feedback-diagnostic-choices" aria-label="可附加的诊断">
        {error ? (
          <p role="status">
            暂时无法读取诊断{' '}
            <button type="button" className="feedback-policy-link" onClick={() => reload(value => value + 1)}>
              重试
            </button>
          </p>
        ) : !records ? (
          <p role="status">正在读取诊断…</p>
        ) : !records.length ? (
          <p>暂无诊断记录</p>
        ) : (
          records.map(record => (
            <button key={record.event.operation} type="button" onClick={() => onSelect(record.event.operation)}>
              <span>
                <strong>{diagnosticHeading(record)}</strong>
                {record.event.code && <small>{record.event.code}</small>}
              </span>
              <time dateTime={new Date(record.at).toISOString()}>{formatDate(record.at)}</time>
            </button>
          ))
        )}
      </div>
    </>
  )
}
