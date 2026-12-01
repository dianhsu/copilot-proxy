// Only known upstream codes are persisted. Free-form error messages can echo prompts.
const codes = new Set(['invalid_request_error', 'context_length_exceeded', 'model_not_found',
  'model_not_supported', 'unsupported_api_for_model', 'insufficient_quota', 'rate_limit_exceeded',
  'invalid_api_key', 'content_filter', 'server_error', 'billing_hard_limit_reached',
  'permission_denied', 'unauthorized', 'forbidden', 'invalid_value', 'unsupported_parameter'])

export function upstreamCode(detail) {
  return [detail?.code, detail?.type].find(code => codes.has(code))
}

export class RequestLog {
  constructor(db) {
    this.db = db
    db.exec(`CREATE TABLE IF NOT EXISTS request_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, started INTEGER NOT NULL,
      method TEXT NOT NULL, path TEXT NOT NULL, model TEXT, status INTEGER,
      duration INTEGER NOT NULL, upstream TEXT, attempts INTEGER NOT NULL, reason TEXT);
      CREATE TRIGGER IF NOT EXISTS trim_request_log AFTER INSERT ON request_log BEGIN
        DELETE FROM request_log WHERE seq <= NEW.seq - 10000;
      END;`)
    this.insert = db.prepare('INSERT INTO request_log(id,started,method,path,model,status,duration,upstream,attempts,reason) VALUES(?,?,?,?,?,?,?,?,?,?)')
  }

  record(row) {
    this.insert.run(row.id,row.started,row.method,row.path,row.model,row.status,row.duration,row.upstream,row.attempts,row.reason)
  }

  list(errors = true, before = 0) {
    if (typeof errors !== 'boolean' || !Number.isSafeInteger(before) || before < 0) throw Error('无效的日志筛选条件')
    const rows = this.db.prepare(`SELECT * FROM request_log WHERE (?=0 OR reason IS NOT NULL)
      AND (?=0 OR seq<?) ORDER BY seq DESC LIMIT 51`).all(Number(errors),before,before)
    return {rows:rows.slice(0,50), more:rows.length > 50}
  }
}
