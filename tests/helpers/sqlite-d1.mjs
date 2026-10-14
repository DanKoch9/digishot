import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

/** Execute the production SQL on actual SQLite, with D1's async result shape. */
export class SqliteD1 {
    constructor(sqlite, beforeExecute) {
        this.sqlite = sqlite;
        this.beforeExecute = beforeExecute;
    }

    prepare(query) {
        const db = this;
        function statement(values = []) {
            function execute(method) {
                db.beforeExecute?.(query, values, method);
                const prepared = db.sqlite.prepare(query);
                if (method === 'first') return prepared.get(...values) ?? null;
                if (method === 'all') return { results: prepared.all(...values) };
                const result = prepared.run(...values);
                return { success: true, meta: { changes: Number(result.changes) } };
            }
            return {
                bind: (...parameters) => statement(parameters),
                first: async column => {
                    const row = execute('first');
                    return column ? row?.[column] ?? null : row;
                },
                all: async () => execute('all'),
                run: async () => execute('run'),
                _execute: () => {
                    db.beforeExecute?.(query, values, 'batch');
                    const prepared = db.sqlite.prepare(query);
                    if (prepared.columns().length) {
                        return { success: true, results: prepared.all(...values) };
                    }
                    const result = prepared.run(...values);
                    return { success: true, results: [], meta: { changes: Number(result.changes) } };
                },
            };
        }
        return statement();
    }

    async batch(statements) {
        this.sqlite.exec('BEGIN');
        try {
            const results = statements.map(statement => statement._execute());
            this.sqlite.exec('COMMIT');
            return results;
        } catch (error) {
            this.sqlite.exec('ROLLBACK');
            throw error;
        }
    }
}

export function createDatabase({ path = ':memory:', bootstrap = true, beforeExecute } = {}) {
    const sqlite = new DatabaseSync(path);
    sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    if (bootstrap) sqlite.exec(readFileSync(new URL('../../schema.sql', import.meta.url), 'utf8'));
    return { sqlite, DB: new SqliteD1(sqlite, beforeExecute), close: () => sqlite.close() };
}
