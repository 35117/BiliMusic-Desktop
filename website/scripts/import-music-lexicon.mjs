import pg from 'pg'
import {syncLexiconCatalogToPg} from '../music-lexicon-pg.mjs'

if (!process.env.DATABASE_URL) {
  console.error('Set DATABASE_URL before importing the music lexicon.')
  process.exitCode = 1
} else {
  const pool = new pg.Pool({connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000})
  try {
    const {version, imported} = await syncLexiconCatalogToPg(pool, process.argv[2])
    console.log(`Music lexicon ${version} ${imported ? 'imported' : 'already current'}.`)
  } catch (error) {
    console.error(`Music lexicon import failed (${error.code || error.message}).`)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
