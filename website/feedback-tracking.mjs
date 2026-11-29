import {createHash} from 'node:crypto'
import {HttpError} from './validation.mjs'

export const feedbackStatuses = ['new', 'in_progress', 'resolved', 'closed']
export const feedbackStatusTimestamp = (status, next, timestamp) =>
  `CASE WHEN ${status} IS DISTINCT FROM ${next}
    THEN GREATEST(clock_timestamp(),${timestamp}+interval '1 microsecond') ELSE ${timestamp} END`
const LOOKUP_LIMIT = 120
const CONFIRMATION_LIMIT = 30
const REPLY_LIMIT = 20
const RESOLUTION_HISTORY_LIMIT = 20
const MAX_RESOLUTION_REASON_LENGTH = 500
const trackingKeyFormat = /^[A-Za-z0-9_-]{43}$/
const completionRevisionFormat = /^(?!0000-)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/
const revisionTimestamp = `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`
const displayTimestamp = `YYYY-MM-DD"T"HH24:MI:SS.MS"Z"`
const completedTimestamp = 'COALESCE(f.status_changed_at,f.created_at)'
const completionRevisionSql = `to_char(${completedTimestamp} AT TIME ZONE 'UTC','${revisionTimestamp}')`
export const feedbackResolutionHistory = `COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'completionRevision',to_char(answer.completed_at AT TIME ZONE 'UTC','${revisionTimestamp}'),
      'completedAt',to_char(answer.completed_at AT TIME ZONE 'UTC','${displayTimestamp}'),
      'answer',answer.answer,'answeredAt',to_char(answer.created_at AT TIME ZONE 'UTC','${displayTimestamp}'),
      'reason',answer.reason)) ORDER BY answer.completed_at)
    FROM (SELECT completed_at,answer,reason,created_at FROM feedback_resolution_answers
      WHERE feedback_id=f.id ORDER BY completed_at DESC LIMIT ${RESOLUTION_HISTORY_LIMIT}) answer),'[]'::jsonb)`

export async function initializeFeedbackTracking(pool) {
  await pool.query(`ALTER TABLE feedback
    ADD COLUMN IF NOT EXISTS anonymous boolean,
    ADD COLUMN IF NOT EXISTS tracking_key_hash text CHECK (tracking_key_hash ~ '^[0-9a-f]{64}$'),
    ADD COLUMN IF NOT EXISTS status_changed_at timestamptz,
    ADD COLUMN IF NOT EXISTS last_user_reply_at timestamptz;
    CREATE UNIQUE INDEX IF NOT EXISTS feedback_tracking_key_idx ON feedback(tracking_key_hash);
    CREATE TABLE IF NOT EXISTS feedback_user_replies (
      id uuid PRIMARY KEY,
      feedback_id uuid NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
      body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX IF NOT EXISTS feedback_user_replies_feedback_idx
      ON feedback_user_replies(feedback_id,created_at DESC,id DESC);
    CREATE TABLE IF NOT EXISTS feedback_resolution_answers (
      feedback_id uuid NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
      completed_at timestamptz NOT NULL,
      answer text NOT NULL CHECK (answer IN ('resolved','unresolved')),
      reason text CHECK (reason IS NULL OR (answer='unresolved' AND char_length(reason) <= ${MAX_RESOLUTION_REASON_LENGTH})),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (feedback_id,completed_at)
    );
    CREATE TABLE IF NOT EXISTS feedback_lookup_limits (
      address_hash text PRIMARY KEY, count integer NOT NULL, window_start timestamptz NOT NULL
    );`)
}

export async function removeExpiredFeedback(pool) {
  await pool.query(`DELETE FROM feedback f WHERE f.created_at < now() - interval '180 days'
    AND f.category <> 'copyright' AND f.original_category IS DISTINCT FROM 'copyright' AND f.status <> 'in_progress'
    AND (f.status NOT IN ('closed','resolved') OR
      GREATEST(f.created_at,f.status_changed_at,f.last_user_reply_at) < now() - interval '180 days')`)
}

export function admitFeedbackLookup(pool, addressHash) {
  return admitFeedbackAccess(pool, addressHash, LOOKUP_LIMIT, '查询反馈过于频繁，请稍后再试。')
}

export function admitFeedbackResolution(pool, addressHash) {
  return admitFeedbackAccess(pool, `resolution:${addressHash}`, CONFIRMATION_LIMIT, '确认结果过于频繁，请稍后再试。')
}

async function admitFeedbackAccess(pool, addressHash, maxAttempts, message) {
  const {
    rows: [allowed]
  } = await pool.query(
    `INSERT INTO feedback_lookup_limits AS limits
    (address_hash,count,window_start) VALUES($1,1,statement_timestamp())
    ON CONFLICT(address_hash) DO UPDATE SET
      count=CASE WHEN limits.window_start <= EXCLUDED.window_start - interval '1 hour' THEN 1 ELSE limits.count+1 END,
      window_start=CASE WHEN limits.window_start <= EXCLUDED.window_start - interval '1 hour' THEN EXCLUDED.window_start ELSE limits.window_start END
    WHERE limits.window_start <= EXCLUDED.window_start - interval '1 hour' OR limits.count < $2
    RETURNING 1`,
    [addressHash, maxAttempts]
  )
  if (allowed) return
  const {
    rows: [limit]
  } = await pool.query(
    `SELECT
    CEIL(EXTRACT(epoch FROM window_start + interval '1 hour' - statement_timestamp()))::integer AS wait
    FROM feedback_lookup_limits WHERE address_hash=$1`,
    [addressHash]
  )
  const error = new HttpError(429, message, 'feedback_rate_limited')
  error.retryAfter = Math.max(1, limit?.wait ?? 0)
  throw error
}

export async function lookupFeedback(pool, input) {
  const trackingKey = input?.trackingKey
  if (typeof trackingKey !== 'string' || !trackingKeyFormat.test(trackingKey) || Object.keys(input).length !== 1) throw new HttpError(400, '反馈查询凭据格式不正确。')
  return lookupFeedbackByHash(pool, hashTrackingKey(trackingKey))
}

const hashTrackingKey = key => createHash('sha256').update(key).digest('hex')
const feedbackNotFound = () => new HttpError(404, '没有找到这条反馈。', 'feedback_not_found')

async function lookupFeedbackByHash(db, hash) {
  const {
    rows: [item]
  } = await db.query(
    `SELECT f.id,f.status,f.created_at,f.status_changed_at,
    CASE WHEN f.status='resolved' THEN ${completionRevisionSql} END AS completion_revision,
    ${feedbackResolutionHistory} AS resolutions,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',reply.id,'body',reply.body,
      'createdAt',to_char(reply.created_at AT TIME ZONE 'UTC','${displayTimestamp}'))
      ORDER BY reply.created_at,reply.id)
      FROM (SELECT id,body,created_at FROM feedback_user_replies
        WHERE feedback_id=f.id ORDER BY created_at DESC,id DESC LIMIT $2) reply),'[]'::jsonb) AS replies
    FROM feedback f WHERE f.tracking_key_hash=$1 AND f.anonymous=false`,
    [hash, REPLY_LIMIT]
  )
  if (!item) throw feedbackNotFound()
  const {id, status, created_at: createdAt, status_changed_at: statusChangedAt, replies, completion_revision: completionRevision, resolutions} = item
  const confirmation = completionRevision && resolutions.find(entry => entry.completionRevision === completionRevision)
  return {
    id,
    status,
    createdAt,
    ...(statusChangedAt && {statusChangedAt}),
    replies,
    ...(completionRevision && {
      completedAt: statusChangedAt ?? createdAt,
      resolutionCheck: {
        completionRevision,
        ...(confirmation && {answer: confirmation.answer, answeredAt: confirmation.answeredAt})
      }
    }),
    ...(resolutions.length && {resolutionHistory: resolutions})
  }
}

function validateResolution(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['trackingKey', 'completionRevision', 'answer', 'reason'].includes(key))) {
    throw new HttpError(400, '反馈确认格式不正确。')
  }
  const {trackingKey, completionRevision, answer, reason} = input
  if (typeof trackingKey !== 'string' || !trackingKeyFormat.test(trackingKey) || typeof completionRevision !== 'string' || !completionRevisionFormat.test(completionRevision) || !['resolved', 'unresolved'].includes(answer)) {
    throw new HttpError(400, '反馈确认格式不正确。')
  }
  const displayRevision = `${completionRevision.slice(0, 23)}Z`
  const completedDate = new Date(displayRevision)
  if (!Number.isFinite(completedDate.getTime()) || completedDate.toISOString() !== displayRevision) {
    throw new HttpError(400, '反馈完成时间不正确。')
  }
  // eslint-disable-next-line no-control-regex -- Reject non-text control characters before saving the explanation.
  if (reason !== undefined && (answer !== 'unresolved' || typeof reason !== 'string' || reason.length > MAX_RESOLUTION_REASON_LENGTH || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(reason))) {
    throw new HttpError(400, '请填写 500 字以内的说明。')
  }
  return {hash: hashTrackingKey(trackingKey), completionRevision, answer, reason: reason?.trim() || null}
}

export async function confirmFeedbackResolution(pool, input) {
  const {hash, completionRevision, answer, reason} = validateResolution(input)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const {
      rows: [item]
    } = await client.query(
      `SELECT f.id,f.status,${completionRevisionSql} AS completion_revision
      FROM feedback f WHERE f.tracking_key_hash=$1 AND f.anonymous=false FOR UPDATE`,
      [hash]
    )
    if (!item) throw feedbackNotFound()

    // Check the recorded response first, since a successful reopen already changed the status.
    const {
      rows: [existing]
    } = await client.query(
      `SELECT answer FROM feedback_resolution_answers
      WHERE feedback_id=$1 AND completed_at=$2::timestamptz`,
      [item.id, completionRevision]
    )
    if (existing ? existing.answer !== answer : item.status !== 'resolved' || item.completion_revision !== completionRevision) {
      throw new HttpError(409, '反馈状态已更新，请刷新后再操作。', 'feedback_resolution_stale')
    }
    if (!existing) {
      await client.query(
        `INSERT INTO feedback_resolution_answers(feedback_id,completed_at,answer,reason)
        VALUES($1,$2::timestamptz,$3,$4)`,
        [item.id, completionRevision, answer, reason]
      )
      const status = answer === 'unresolved' ? 'in_progress' : 'resolved'
      await client.query(
        `UPDATE feedback SET status=$2,
        status_changed_at=${feedbackStatusTimestamp('status', '$2', 'status_changed_at')},
        updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 microsecond') WHERE id=$1`,
        [item.id, status]
      )
    }
    const result = await lookupFeedbackByHash(client, hash)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
