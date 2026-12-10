import fs from 'node:fs';
import path from 'node:path';
import knex from 'knex';
import { importDirectories } from './services/directories.js';

export function createDb(cfg) {
  if (cfg.databaseClient === 'mssql') {
    let url, database, user, password;
    try {
      url = new URL(cfg.databaseUrl);
      database = decodeURIComponent(url.pathname.slice(1));
      user = decodeURIComponent(url.username);
      password = decodeURIComponent(url.password);
      if (!url.hostname || !user || !password || !database || database.includes('/') || url.hash) throw new Error();
    } catch {
      throw new Error('Проверьте DATABASE_URL для SQL Server: mssql://логин:пароль@сервер:порт/база');
    }
    return knex({
      client: 'mssql',
      connection: {
        server: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port ? Number(url.port) : 1433,
        database,
        user,
        password,
        options: {
          encrypt: true,
          trustServerCertificate: url.searchParams.get('trustServerCertificate') === 'true',
          appName: 'TaskFlow',
        },
      },
      pool: { min: 0, max: 10 },
    });
  }
  if (cfg.databaseUrl) {
    return knex({ client: 'pg', connection: cfg.databaseUrl, pool: { min: 0, max: 10 } });
  }
  fs.mkdirSync(path.dirname(cfg.sqliteFile), { recursive: true });
  return knex({
    client: 'better-sqlite3',
    connection: { filename: cfg.sqliteFile },
    useNullAsDefault: true,
    pool: {
      afterCreate(connection, done) {
        connection.function('taskflow_fold', { deterministic: true },
          (value) => String(value ?? '').toLowerCase().replaceAll('ё', 'е'));
        done(null, connection);
      },
    },
  });
}

async function addNullableReference(db, table, column, target) {
  if (db.client.config.client === 'mssql') {
    await db.schema.alterTable(table, (t) => t.integer(column).nullable().references('id').inTable(target));
  } else {
    // Inline REFERENCES lets SQLite add the column without rebuilding the table.
    await db.raw('alter table ?? add column ?? integer references ?? (??)', [table, column, target, 'id']);
  }
}

/**
 * Схема создаётся версионными миграциями. Даты хранятся ISO-строками,
 * JSON хранится в текстовых столбцах во всех поддерживаемых СУБД.
 */
const MIGRATIONS = [
  async (db) => {
    await db.schema.createTable('users', (t) => {
      t.increments('id');
      t.string('email', 200).notNullable().unique();
      t.string('name', 200).notNullable();
      t.string('password_hash', 200).notNullable();
      t.string('role', 20).notNullable();
      t.string('department', 200).defaultTo('');
      t.boolean('active').notNullable().defaultTo(true);
      t.string('created_at', 32).notNullable();
    });

    await db.schema.createTable('plan_items', (t) => {
      t.increments('id');
      t.integer('year').notNullable().index();
      t.integer('parent_id').nullable().index();
      t.string('title', 300).notNullable();
      t.text('description').defaultTo('');
      t.string('kind', 20).notNullable().defaultTo('project');
      t.integer('owner_id').nullable();
      t.string('start_date', 10).notNullable();
      t.string('end_date', 10).notNullable();
      t.string('status', 20).notNullable().defaultTo('planned');
      t.string('progress_mode', 10).notNullable().defaultTo('auto');
      t.integer('manual_progress').nullable();
      t.float('planned_hours').nullable();
      t.string('priority', 10).notNullable().defaultTo('normal');
      t.string('created_at', 32).notNullable();
      t.string('updated_at', 32).notNullable();
    });

    await db.schema.createTable('tasks', (t) => {
      t.increments('id');
      t.string('title', 300).notNullable();
      t.text('description').defaultTo('');
      t.string('type', 20).notNullable().defaultTo('task');
      t.string('status', 20).notNullable().defaultTo('new').index();
      t.string('priority', 10).notNullable().defaultTo('normal');
      t.string('requester_department', 200).defaultTo('');
      t.integer('reporter_id').nullable().index();
      t.integer('assignee_id').nullable().index();
      t.integer('plan_item_id').nullable().index();
      t.integer('parent_id').nullable().index();
      t.integer('merged_into_id').nullable();
      t.float('estimate_hours').nullable();
      t.integer('complexity').nullable();
      t.string('due_date', 10).nullable();
      t.string('created_at', 32).notNullable();
      t.string('updated_at', 32).notNullable();
      t.string('started_at', 32).nullable();
      t.string('closed_at', 32).nullable().index();
    });

    await db.schema.createTable('task_links', (t) => {
      t.increments('id');
      t.integer('from_id').notNullable().index();
      t.integer('to_id').notNullable().index();
      t.string('type', 20).notNullable();
      t.string('created_at', 32).notNullable();
    });

    await db.schema.createTable('comments', (t) => {
      t.increments('id');
      t.integer('task_id').notNullable().index();
      t.integer('user_id').nullable();
      t.text('body').notNullable();
      t.string('created_at', 32).notNullable();
    });

    await db.schema.createTable('attachments', (t) => {
      t.increments('id');
      t.integer('task_id').notNullable().index();
      t.integer('user_id').nullable();
      t.string('filename', 400).notNullable();
      t.string('stored_name', 200).notNullable();
      t.string('mime', 200).defaultTo('application/octet-stream');
      t.integer('size').defaultTo(0);
      t.string('created_at', 32).notNullable();
    });

    await db.schema.createTable('time_entries', (t) => {
      t.increments('id');
      t.integer('task_id').notNullable().index();
      t.integer('user_id').notNullable().index();
      t.string('started_at', 32).notNullable().index();
      t.string('ended_at', 32).nullable();
      t.integer('seconds').nullable();
      t.string('source', 10).notNullable().defaultTo('timer');
      t.text('note').defaultTo('');
      t.string('created_at', 32).notNullable();
    });

    await db.schema.createTable('activity', (t) => {
      t.increments('id');
      t.integer('task_id').notNullable().index();
      t.integer('user_id').nullable();
      t.string('action', 30).notNullable();
      t.text('details').defaultTo('{}');
      t.string('created_at', 32).notNullable();
    });

    await db.schema.createTable('ai_reviews', (t) => {
      t.increments('id');
      t.integer('task_id').notNullable().index();
      t.integer('created_by').nullable();
      t.string('created_at', 32).notNullable();
      t.string('source', 20).notNullable();
      t.string('model', 100).defaultTo('');
      t.integer('complexity').nullable();
      t.float('hours_low').nullable();
      t.float('hours_high').nullable();
      t.float('logged_hours').nullable();
      t.string('verdict', 30).notNullable();
      t.text('summary').defaultTo('');
      t.text('risks').defaultTo('[]');
      t.text('similar').defaultTo('[]');
    });
  },
  async (db) => {
    await db.schema.createTable('task_assignees', (t) => {
      t.integer('task_id').notNullable().references('id').inTable('tasks').onDelete('CASCADE');
      t.integer('user_id').notNullable().references('id').inTable('users').index();
      t.primary(['task_id', 'user_id']);
    });
    await db('task_assignees').insert(db('tasks').select('tasks.id', 'tasks.assignee_id')
      .join('users', 'users.id', 'tasks.assignee_id'));
  },
  async (db) => {
    await db.schema.createTable('directory_entries', (t) => {
      t.increments('id');
      t.string('kind', 20).notNullable();
      t.string('code', 20).nullable();
      t.string('name', 200).notNullable();
      t.string('name_key', 450).notNullable();
      t.string('state', 10).notNullable();
      t.unique(['kind', 'code']);
      t.unique(['kind', 'name_key']);
    });
    for (const table of ['users', 'tasks']) {
      await addNullableReference(db, table, 'department_id', 'directory_entries');
      await db.schema.alterTable(table, (t) => t.index('department_id'));
    }
    await importDirectories(db);
  },
  async (db) => {
    await db.schema.alterTable('tasks', (t) => {
      t.string('triage_state', 16).index();
      t.string('triage_waiting_at', 32);
      t.text('work_result').defaultTo('');
      t.string('template_type', 20);
      t.text('template_fields').defaultTo('[]');
      t.text('form_values').defaultTo('{}');
    });
    await db('tasks').where({ type: 'request', status: 'new' }).update({
      triage_state: 'waiting', triage_waiting_at: db.ref('created_at'),
    });
    await db('tasks').where({ type: 'request' }).whereNull('triage_state').update({ triage_state: 'accepted' });
    await db.schema.alterTable('ai_reviews', (t) => t.text('analysis').defaultTo('{}'));
    await db.schema.createTable('task_templates', (t) => {
      t.string('type', 20).primary();
      t.text('fields').notNullable();
    });
    await db('task_templates').insert([
      { type: 'bug', fields: JSON.stringify([
        { id: 'steps', label: 'Шаги воспроизведения', required: true },
        { id: 'expected', label: 'Ожидаемый результат', required: true },
        { id: 'actual', label: 'Фактический результат', required: false },
      ]) },
      { type: 'improvement', fields: JSON.stringify([
        { id: 'goal', label: 'Цель доработки', required: true },
        { id: 'criteria', label: 'Критерии приёмки', required: true },
      ]) },
    ]);
    await db.schema.createTable('notifications', (t) => {
      t.increments('id');
      t.integer('user_id').notNullable().index();
      t.integer('task_id').notNullable();
      t.integer('actor_id');
      t.string('kind', 24).notNullable();
      t.string('created_at', 32).notNullable();
      t.string('read_at', 32);
      t.string('dedupe_key', 100).unique();
    });
    await db.schema.createTable('task_views', (t) => {
      t.increments('id');
      t.integer('user_id').notNullable().index();
      t.string('name', 100).notNullable();
      t.string('path', 12).notNullable();
      t.text('query').notNullable();
      t.unique(['user_id', 'name', 'path']);
    });
  },
];

// Вход через Active Directory и настройки, редактируемые из интерфейса
MIGRATIONS.push(async (db) => {
  await db.schema.alterTable('users', (t) => {
    t.string('auth_source', 10).notNullable().defaultTo('local'); // local | ldap
    t.string('username', 200).nullable();       // sAMAccountName
    t.string('ad_guid', 64).nullable().unique(); // objectGUID — устойчивый ключ, не меняется при переименовании
    t.string('ad_dn', 500).nullable();
    t.string('title', 200).defaultTo('');
    t.string('phone', 100).defaultTo('');
    t.string('manager_name', 200).defaultTo('');
    t.string('last_login_at', 32).nullable();
    t.string('last_sync_at', 32).nullable();
    t.boolean('ad_disabled').notNullable().defaultTo(false); // отключён/удалён в AD (active — блокировка администратором системы)
  });
  await db.schema.createTable('settings', (t) => {
    t.string('key', 100).primary();
    t.text('value').notNullable();
    t.string('updated_at', 32).notNullable();
    t.integer('updated_by').nullable();
  });
});

MIGRATIONS.push(async (db) => {
  await addNullableReference(db, 'tasks', 'applied_ai_review_id', 'ai_reviews');
});

MIGRATIONS.push(async (db) => {
  await addNullableReference(db, 'plan_items', 'root_task_id', 'tasks');
  await db.schema.alterTable('plan_items', (t) => t.unique('root_task_id'));
  await db.schema.createTable('plan_imports', (t) => {
    t.string('fingerprint', 64).primary();
    t.string('created_at', 32).notNullable();
    t.text('result').defaultTo('{}');
  });
});

async function schemaVersion(db) {
  if (!(await db.schema.hasTable('schema_version'))) {
    await db.schema.createTable('schema_version', (t) => {
      t.integer('version').notNullable();
    });
    await db('schema_version').insert({ version: 0 });
  }
  return (await db('schema_version').first()).version;
}

export async function migrate(db) {
  if (db.client.config.client === 'mssql') {
    return db.transaction(async (trx) => {
      await trx.raw(`
        DECLARE @lock_result int;
        EXEC @lock_result = sys.sp_getapplock
          @Resource = N'TaskFlow schema migrations', @LockMode = 'Exclusive', @LockOwner = 'Transaction';
        IF @lock_result < 0 THROW 51000, 'Could not lock TaskFlow schema for migration', 1;
      `);
      for (let i = await schemaVersion(trx); i < MIGRATIONS.length; i++) {
        await MIGRATIONS[i](trx);
        await trx('schema_version').update({ version: i + 1 });
      }
    });
  }
  const version = await schemaVersion(db);
  for (let i = version; i < MIGRATIONS.length; i++) {
    await db.transaction(async (trx) => {
      await MIGRATIONS[i](trx);
      await trx('schema_version').update({ version: i + 1 });
    });
  }
}
