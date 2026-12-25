import initSqlJs, { type SqlValue } from 'sql.js'

// The public bundle substitutes only the SQLite methods used by Store and ledger.
const SQL = await initSqlJs(
  typeof window === 'undefined' ? {} : { locateFile: (file) => new URL(file, import.meta.url).href },
)
export class DatabaseSync {
  private db = new SQL.Database()
  exec(sql: string) {
    this.db.exec(sql)
  }
  close() {
    this.db.close()
  }
  prepare(sql: string) {
    const db = this.db
    function* iterate(...params: SqlValue[]) {
      const stmt = db.prepare(sql, params)
      try {
        while (stmt.step()) yield stmt.getAsObject()
      } finally {
        stmt.free()
      }
    }
    return {
      iterate,
      all: (...params: SqlValue[]) => [...iterate(...params)],
      get(...params: SqlValue[]) {
        for (const row of iterate(...params)) return row
      },
      run(...params: SqlValue[]) {
        db.run(sql, params)
        return { changes: db.getRowsModified() }
      },
    }
  }
}
