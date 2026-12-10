function sqliteQueries(db) {
  const bind = values => Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
  return {
    all: (sql, ...values) => db.prepare(sql).all(bind(values)),
    get: (sql, ...values) => db.prepare(sql).get(bind(values)),
    run: (sql, ...values) => db.prepare(sql).run(bind(values)),
  };
}

function postgresQueries(client) {
  return {
    all: async (sql, ...values) => (await client.query(sql, values)).rows,
    get: async (sql, ...values) => (await client.query(sql, values)).rows[0],
    run: async (sql, ...values) => ({ changes: (await client.query(sql, values)).rowCount }),
  };
}

export function createStorage(db) {
  if (typeof db.prepare === 'function') {
    const queries = sqliteQueries(db);
    let pending = Promise.resolve();
    const enqueue = work => {
      const next = pending.then(work);
      pending = next.catch(() => {});
      return next;
    };
    return {
      all: (...args) => enqueue(() => queries.all(...args)),
      get: (...args) => enqueue(() => queries.get(...args)),
      run: (...args) => enqueue(() => queries.run(...args)),
      transaction: work => enqueue(async () => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = await work(queries);
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      }),
    };
  }

  return {
    ...postgresQueries(db),
    async transaction(work) {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        // Serialize turn admission across API processes for the shared quota.
        await client.query('SELECT pg_advisory_xact_lock(58160323)');
        const result = await work(postgresQueries(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
