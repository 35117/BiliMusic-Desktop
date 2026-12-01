// Executed inside the website container. The database connection stays in its environment.
import pg from 'pg'
import {feedbackStatusTimestamp} from './feedback-tracking.mjs'

export async function resolveReleaseFeedback(pool, {id, replyId, reply, dryRun}) {
  const client = await pool.connect()
  try {
    await client.query(dryRun ? 'BEGIN READ ONLY' : 'BEGIN')
    const existing = await client.query(`SELECT id, (tracking_key_hash IS NOT NULL AND anonymous=false) AS tracked FROM feedback WHERE id=$1${dryRun ? '' : ' FOR UPDATE'}`, [id])
    if (!existing.rows[0]?.tracked) throw Error('Feedback is missing or cannot receive an in-app reply')
    if (!dryRun) {
      // eslint-disable-next-line sonarjs/sql-queries -- the timestamp expression uses constant column names
      const result = await client.query(
        `WITH updated AS (UPDATE feedback SET status='resolved',
        status_changed_at=${feedbackStatusTimestamp('status', "'resolved'", 'status_changed_at')},
        updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 microsecond'),
        last_user_reply_at=GREATEST(clock_timestamp(),last_user_reply_at+interval '1 microsecond',status_changed_at+interval '1 microsecond')
        WHERE id=$2 AND NOT EXISTS (SELECT 1 FROM feedback_user_replies WHERE id=$1) RETURNING id,last_user_reply_at)
        INSERT INTO feedback_user_replies(id,feedback_id,body,created_at) SELECT $1,id,$3,last_user_reply_at FROM updated`,
        [replyId, id, reply]
      )
      await client.query('COMMIT')
      return result.rowCount ? 'resolved' : 'already-resolved-by-this-release'
    }
    await client.query('ROLLBACK')
    return 'read-only'
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

// The verified publishing workstation supplies a JSON literal after this source.
async function runFeedback(payload) {
  const pool = new pg.Pool({connectionString: process.env.DATABASE_URL})
  try {
    console.log(JSON.stringify({feedback: await resolveReleaseFeedback(pool, payload)}))
  } catch {
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}

export {runFeedback}
