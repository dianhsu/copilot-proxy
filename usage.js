import { DatabaseSync } from 'node:sqlite'
import { StreamUsageCollector, reportedUsage } from './usage-parser.js'

export class UsageCapture {
  constructor(type) {
    this.stream = type?.includes('text/event-stream') ? new StreamUsageCollector() : null
    this.chunks = []
    this.size = 0
  }

  write(chunk) {
    if (this.stream) return this.stream.write(chunk)
    this.size += chunk.length
    if (this.size <= 32 * 1024 * 1024) this.chunks.push(chunk)
    else this.chunks.length = 0
  }

  finish() {
    if (this.stream) return this.stream.finish()
    try { return reportedUsage(JSON.parse(Buffer.concat(this.chunks).toString('utf8'))) }
    catch { return null }
  }
}

const periods = new Map([['hour', 13], ['day', 10], ['month', 7], ['total', 0]])
const pageSize = 24
export class UsageStore {
  constructor(path) {
    this.db = new DatabaseSync(path)
    this.db.exec(`CREATE TABLE IF NOT EXISTS usage (
      hour TEXT NOT NULL, model TEXT NOT NULL, requests INTEGER NOT NULL,
      failed INTEGER NOT NULL, missing INTEGER NOT NULL, input INTEGER, output INTEGER, tokens INTEGER,
      PRIMARY KEY(hour,model))`)
    // NULL means that no request in this bucket has reported that field yet.
    const sums = ['input','output','tokens'].map(col =>
      `${col}=CASE WHEN ${col} IS NULL THEN excluded.${col} ELSE ${col}+coalesce(excluded.${col},0) END`)
    this.insert = this.db.prepare(`INSERT INTO usage VALUES(?,?,1,?,?,?,?,?)
      ON CONFLICT(hour,model) DO UPDATE SET requests=requests+1, failed=failed+excluded.failed,
      missing=missing+excluded.missing, ${sums.join(', ')}`)
  }

  record(model, success, usage, date = new Date()) {
    const pad = n => String(n).padStart(2, '0')
    const hour = date.getFullYear() + '-' + pad(date.getMonth()+1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours())
    this.insert.run(hour, model, Number(!success), Number(usage?.total_tokens == null),
      usage?.input_tokens ?? null, usage?.output_tokens ?? null, usage?.total_tokens ?? null)
  }

  report(period = 'day', model = '', page = 0) {
    if (!periods.has(period) || typeof model !== 'string' || !Number.isSafeInteger(page) || page < 0) throw Error('无效的统计条件')
    const rows = this.db.prepare(`SELECT substr(hour,1,?) AS period, sum(requests) AS requests,
      sum(failed) AS failed, sum(missing) AS missing, sum(input) AS input, sum(output) AS output,
      sum(tokens) AS tokens FROM usage WHERE (?='' OR model=?) GROUP BY 1 ORDER BY 1 DESC LIMIT ? OFFSET ?`)
      .all(periods.get(period), model, model, pageSize+1, page*pageSize)
    return { rows: rows.slice(0,pageSize), more: rows.length > pageSize,
      models: this.db.prepare('SELECT DISTINCT model FROM usage ORDER BY model').all().map(row => row.model) }
  }
}
