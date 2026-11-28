import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { generateDrizzleJson } from 'drizzle-kit/api';
import * as drizzleSchema from './schema/index';
import { MigrationValidationError, defaultMigrationsDir, readMigrationSet } from './migration-gate';

export class SchemaDriftError extends MigrationValidationError {}

export interface CanonicalColumn {
  name: string;
  type: string;
  notNull: boolean;
  default: string | null;
  primaryKey: boolean;
}

export interface CanonicalIndex {
  name: string;
  method: string;
  unique: boolean;
  columns: string[];
  predicate: string;
}

export interface CanonicalTable {
  columns: Record<string, CanonicalColumn>;
  primaryKey: string[];
  uniqueConstraints: Record<string, { columns: string[]; nullsNotDistinct: boolean }>;
  foreignKeys: Record<string, string>;
  checkConstraints: Record<string, string>;
  indexes: Record<string, CanonicalIndex>;
  exclusionConstraints: Record<string, string>;
}

export interface CanonicalSchema {
  enums: Record<string, string[]>;
  tables: Record<string, CanonicalTable>;
  extensions: Record<string, string>;
}

interface ExpectedExclusion {
  table: string;
  name: string;
  statement: string;
}

const EXPECTED_EXTENSIONS: Record<string, string> = {
  btree_gist: 'public',
};

const EXPECTED_EXCLUSIONS: ExpectedExclusion[] = [
  {
    table: 'timetable_entry',
    name: 'timetable_faculty_no_overlap',
    statement:
      "alter table timetable_entry add constraint timetable_faculty_no_overlap exclude using gist(faculty_id with=,weekday with=,academic_term with=,tsrange('2000-01-01'::timestamp + start_time,'2000-01-01'::timestamp + end_time,'[)')with &&)",
  },
  {
    table: 'timetable_entry',
    name: 'timetable_room_no_overlap',
    statement:
      "alter table timetable_entry add constraint timetable_room_no_overlap exclude using gist(room with=,weekday with=,academic_term with=,tsrange('2000-01-01'::timestamp + start_time,'2000-01-01'::timestamp + end_time,'[)')with &&)",
  },
  {
    table: 'timetable_entry',
    name: 'timetable_cohort_null_no_overlap',
    statement:
      "alter table timetable_entry add constraint timetable_cohort_null_no_overlap exclude using gist(course_id with=,semester with=,weekday with=,academic_term with=,tsrange('2000-01-01'::timestamp + start_time,'2000-01-01'::timestamp + end_time,'[)')with &&)where(section is null)",
  },
  {
    table: 'timetable_entry',
    name: 'timetable_cohort_section_no_overlap',
    statement:
      "alter table timetable_entry add constraint timetable_cohort_section_no_overlap exclude using gist(course_id with=,semester with=,weekday with=,academic_term with=,section with=,tsrange('2000-01-01'::timestamp + start_time,'2000-01-01'::timestamp + end_time,'[)')with &&)where(section is not null)",
  },
  {
    table: 'exam_entry',
    name: 'exam_published_no_overlap',
    statement:
      "alter table exam_entry add constraint exam_published_no_overlap exclude using gist(course_id with=,semester with=,exam_date with=,academic_term with=,tsrange(exam_date + start_time,exam_date + end_time,'[)')with &&)where(publication_state='published')",
  },
];

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SchemaDriftError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new SchemaDriftError(`${label} must be a string`);
  return value;
}

function asBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new SchemaDriftError(`${label} must be a boolean`);
  return value;
}

function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new SchemaDriftError(`${label} must be an array`);
  return value;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function diffValues(actual: unknown, expected: unknown, path: string, output: string[]) {
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(actual) || !Array.isArray(expected)) {
      output.push(`${path}: type mismatch`);
      return;
    }
    if (actual.length !== expected.length) {
      output.push(`${path}: length ${actual.length} != expected ${expected.length}`);
      return;
    }
    for (let index = 0; index < expected.length; index += 1) {
      diffValues(actual[index], expected[index], `${path}[${index}]`, output);
    }
    return;
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object') {
      output.push(`${path}: missing`);
      return;
    }
    const actualRecord = actual as Record<string, unknown>;
    const expectedRecord = expected as Record<string, unknown>;
    const keys = new Set([...Object.keys(actualRecord), ...Object.keys(expectedRecord)]);
    for (const key of [...keys].sort()) {
      diffValues(actualRecord[key], expectedRecord[key], path ? `${path}.${key}` : key, output);
    }
    return;
  }
  if (stable(actual) !== stable(expected)) {
    output.push(`${path}: ${stable(actual)} != expected ${stable(expected)}`);
  }
}

function normalizeSqlStatement(value: string): string {
  return value
    .replace(/-->/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),=])\s*/g, '$1')
    .replace(/"/g, '')
    .toLowerCase()
    .trim()
    .replace(/;$/, '');
}

function stripOuterParentheses(value: string): string {
  let result = value.trim();
  while (result.startsWith('(') && result.endsWith(')')) {
    let depth = 0;
    let balanced = true;
    for (let index = 0; index < result.length; index += 1) {
      if (result[index] === '(') depth += 1;
      if (result[index] === ')') depth -= 1;
      if (depth === 0 && index !== result.length - 1) {
        balanced = false;
        break;
      }
    }
    if (!balanced) break;
    result = result.slice(1, -1).trim();
  }
  return result;
}

function canonicalType(value: string): string {
  let result = value.toLowerCase().replace(/\s+/g, ' ').trim();
  result = result.replace(/timestamp without time zone/g, 'timestamp');
  result = result.replace(/time without time zone/g, 'time');
  result = result.replace(/character varying/g, 'varchar');
  result = result.replace(/\s*,\s*/g, ',');
  result = result.replace(/\s*\(\s*/g, '(').replace(/\s*\)\s*/g, ')');
  return result;
}

function canonicalDefault(value: string | null): string | null {
  if (value === null) return null;
  let result = value.toLowerCase().replace(/\s+/g, ' ').trim();
  result = stripOuterParentheses(result);
  result = result.replace(/'2000-01-01 00:00:00'::timestamp without time zone/g, "'2000-01-01'::timestamp");
  result = result.replace(/\(([a-z_][a-z0-9_]*)\)::interval/g, '$1');
  result = result.replace(/([a-z_][a-z0-9_]*)(?:\([^)]*\))?::interval/g, '$1');
  result = result.replace(/::[a-z_][a-z0-9_]*(\[\])?/g, '');
  result = result.replace(/\s*,\s*/g, ',');
  return result;
}

function canonicalExpression(value: string | null): string {
  if (!value) return '';
  let result = value.toLowerCase().replace(/"/g, '');
  result = result.replace(/\bpublic\./g, '');
  result = result.replace(/'2000-01-01 00:00:00'::timestamp without time zone/g, "'2000-01-01'::timestamp");
  result = result.replace(/\(([a-z_][a-z0-9_]*)\)::interval/g, '$1');
  result = result.replace(/([a-z_][a-z0-9_]*)(?:\([^)]*\))?::interval/g, '$1');
  result = result.replace(/::[a-z_][a-z0-9_]*(\[\])?/g, '');
  result = result.replace(/\b[a-z_][a-z0-9_]*\./g, '');
  result = result.replace(/\s+/g, '');
  let previous = '';
  while (previous !== result) {
    previous = result;
    result = result.replace(/\(([^()]*)\)/g, '$1');
  }
  return result;
}

function canonicalCheck(value: string): string {
  let result = value.toLowerCase().replace(/\s+/g, ' ').trim();
  result = result.replace(/^check\s*/i, '');
  return canonicalExpression(result);
}

function canonicalExclusion(value: string): string {
  let result = value.toLowerCase().replace(/"/g, '');
  result = result.replace(/^.*?\bexclude\b/s, 'exclude');
  result = result.replace(/'2000-01-01 00:00:00'::timestamp without time zone/g, "'2000-01-01'::timestamp");
  result = result.replace(/\(([a-z_][a-z0-9_]*)\)::interval/g, '$1');
  result = result.replace(/([a-z_][a-z0-9_]*)(?:\([^)]*\))?::interval/g, '$1');
  result = result.replace(/::[a-z_][a-z0-9_]*(\[\])?/g, '');
  result = result.replace(/\bpublic\./g, '');
  result = result.replace(/\s+/g, '');
  let previous = '';
  while (previous !== result) {
    previous = result;
    result = result.replace(/\(([^()]*)\)/g, '$1');
  }
  return result;
}

function canonicalIndexExpression(value: string): string {
  let result = value.toLowerCase().replace(/\s+/g, ' ').trim();
  result = result.replace(/\s+(asc|desc)$/i, '');
  result = result.replace(/\s+nulls\s+(first|last)$/i, '');
  result = result.replace(/^"|"$/g, '');
  return canonicalExpression(result);
}

function canonicalIndex(index: CanonicalIndex): string {
  return stable({
    columns: index.columns,
    method: index.method,
    predicate: canonicalExpression(index.predicate),
    unique: index.unique,
  });
}

function canonicalForeignKey(
  fromTable: string,
  fromColumns: string[],
  toTable: string,
  toColumns: string[],
  onDelete: string,
  onUpdate: string,
): string {
  return stable({
    fromColumns,
    fromTable,
    onDelete,
    onUpdate,
    toColumns,
    toTable,
  });
}

function emptyTable(): CanonicalTable {
  return {
    columns: {},
    primaryKey: [],
    uniqueConstraints: {},
    foreignKeys: {},
    checkConstraints: {},
    indexes: {},
    exclusionConstraints: {},
  };
}

function expectedSchemaFromSnapshot(snapshot: Record<string, unknown>): CanonicalSchema {
  const schemaResult: CanonicalSchema = { enums: {}, tables: {}, extensions: { ...EXPECTED_EXTENSIONS } };

  const enums = asRecord(snapshot.enums ?? {}, 'snapshot enums');
  for (const [key, value] of Object.entries(enums)) {
    const enumRecord = asRecord(value, `snapshot enum ${key}`);
    schemaResult.enums[key] = asArray(enumRecord.values, `snapshot enum ${key} values`).map((label) =>
      asString(label, `snapshot enum ${key} label`),
    );
  }

  const tables = asRecord(snapshot.tables ?? {}, 'snapshot tables');
  for (const [tableKey, tableValue] of Object.entries(tables)) {
    const tableRecord = asRecord(tableValue, `snapshot table ${tableKey}`);
    const tableName = asString(tableRecord.name, `snapshot table ${tableKey} name`);
    const table = emptyTable();
    const columns = asRecord(tableRecord.columns ?? {}, `snapshot table ${tableName} columns`);
    for (const [columnKey, columnValue] of Object.entries(columns)) {
      const columnRecord = asRecord(columnValue, `snapshot column ${tableName}.${columnKey}`);
      const type = asString(columnRecord.type, `snapshot column ${tableName}.${columnKey} type`);
      const typeSchema = columnRecord.typeSchema;
      const canonical =
        typeSchema === 'public' ? `public.${type}` : canonicalType(type);
      table.columns[columnKey] = {
        name: asString(columnRecord.name, `snapshot column ${tableName}.${columnKey} name`),
        type: canonical,
        notNull: asBoolean(columnRecord.notNull, `snapshot column ${tableName}.${columnKey} notNull`),
        default: canonicalDefault(
          columnRecord.default === undefined || columnRecord.default === null
            ? null
            : String(columnRecord.default),
        ),
        primaryKey: asBoolean(
          columnRecord.primaryKey,
          `snapshot column ${tableName}.${columnKey} primaryKey`,
        ),
      };
      if (table.columns[columnKey].primaryKey) table.primaryKey.push(columnKey);
    }

    const uniqueConstraints = asRecord(
      tableRecord.uniqueConstraints ?? {},
      `snapshot table ${tableName} unique constraints`,
    );
    for (const [key, value] of Object.entries(uniqueConstraints)) {
      const constraint = asRecord(value, `snapshot unique constraint ${key}`);
      table.uniqueConstraints[key] = {
        columns: asArray(constraint.columns, `snapshot unique constraint ${key} columns`).map((item) =>
          asString(item, `snapshot unique constraint ${key} column`),
        ),
        nullsNotDistinct: asBoolean(
          constraint.nullsNotDistinct,
          `snapshot unique constraint ${key} nullsNotDistinct`,
        ),
      };
    }

    const foreignKeys = asRecord(tableRecord.foreignKeys ?? {}, `snapshot table ${tableName} FKs`);
    for (const [key, value] of Object.entries(foreignKeys)) {
      const fk = asRecord(value, `snapshot FK ${key}`);
      table.foreignKeys[key] = canonicalForeignKey(
        tableName,
        asArray(fk.columnsFrom, `snapshot FK ${key} columnsFrom`).map((item) =>
          asString(item, `snapshot FK ${key} columnFrom`),
        ),
        asString(fk.tableTo, `snapshot FK ${key} tableTo`),
        asArray(fk.columnsTo, `snapshot FK ${key} columnsTo`).map((item) =>
          asString(item, `snapshot FK ${key} columnTo`),
        ),
        asString(fk.onDelete, `snapshot FK ${key} onDelete`),
        asString(fk.onUpdate, `snapshot FK ${key} onUpdate`),
      );
    }

    const checks = asRecord(tableRecord.checkConstraints ?? {}, `snapshot table ${tableName} checks`);
    for (const [key, value] of Object.entries(checks)) {
      const check = asRecord(value, `snapshot check ${key}`);
      table.checkConstraints[key] = canonicalCheck(asString(check.value, `snapshot check ${key} value`));
    }

    const indexes = asRecord(tableRecord.indexes ?? {}, `snapshot table ${tableName} indexes`);
    for (const [key, value] of Object.entries(indexes)) {
      const index = asRecord(value, `snapshot index ${key}`);
      const columns = asArray(index.columns, `snapshot index ${key} columns`).map((item) => {
        const column = asRecord(item, `snapshot index ${key} column`);
        const expression = asString(column.expression, `snapshot index ${key} expression`);
        return `${canonicalIndexExpression(expression)}|${column.asc === false ? 'desc' : 'asc'}|${
          typeof column.nulls === 'string' ? column.nulls : 'last'
        }`;
      });
      table.indexes[key] = {
        name: asString(index.name, `snapshot index ${key} name`),
        method: typeof index.method === 'string' ? index.method : 'btree',
        unique: asBoolean(index.isUnique, `snapshot index ${key} isUnique`),
        columns,
        predicate: canonicalExpression(null),
      };
    }

    schemaResult.tables[`public.${tableName}`] = table;
  }

  for (const exclusion of EXPECTED_EXCLUSIONS) {
    const tableKey = `public.${exclusion.table}`;
    schemaResult.tables[tableKey] ??= emptyTable();
    schemaResult.tables[tableKey].exclusionConstraints[exclusion.name] = canonicalExclusion(
      exclusion.statement,
    );
  }

  return schemaResult;
}

function expectedSchemaForMigrations(migrationsDir: string): CanonicalSchema {
  const migrationSet = readMigrationSet(migrationsDir);
  const last = migrationSet.journal.entries[migrationSet.journal.entries.length - 1];
  const snapshotPath = join(migrationsDir, 'meta', `${last.tag.split('_')[0]}_snapshot.json`);
  const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')) as unknown;
  return expectedSchemaFromSnapshot(asRecord(snapshot, 'latest migration snapshot'));
}

export function assertSqlOnlySchemaObjects(migrationsDir = defaultMigrationsDir()) {
  const migrationSet = readMigrationSet(migrationsDir);
  const statements = migrationSet.files
    .flatMap((file) => file.sql.split('--> statement-breakpoint'))
    .map(normalizeSqlStatement);
  const joined = statements.join('\n');

  for (const extension of Object.keys(EXPECTED_EXTENSIONS)) {
    const pattern = `create extension if not exists ${extension}`;
    if (!joined.includes(pattern)) {
      throw new SchemaDriftError(`required extension ${extension} is missing from migration SQL`);
    }
  }

  for (const exclusion of EXPECTED_EXCLUSIONS) {
    const statement = normalizeSqlStatement(exclusion.statement);
    if (!statements.includes(statement)) {
      throw new SchemaDriftError(`SQL-only exclusion constraint ${exclusion.name} drifted`);
    }
  }
}

export function assertCurrentSchemaMatchesMigrations(migrationsDir = defaultMigrationsDir()) {
  const generated = generateDrizzleJson(drizzleSchema as Record<string, unknown>);
  const generatedRecord = asRecord(generated, 'generated Drizzle snapshot');
  delete generatedRecord.id;
  delete generatedRecord.prevId;

  const migrationSet = readMigrationSet(migrationsDir);
  const last = migrationSet.journal.entries[migrationSet.journal.entries.length - 1];
  const snapshotPath = join(migrationsDir, 'meta', `${last.tag.split('_')[0]}_snapshot.json`);
  const committed = JSON.parse(readFileSync(snapshotPath, 'utf8')) as unknown;
  const committedRecord = asRecord(committed, 'committed Drizzle snapshot');
  delete committedRecord.id;
  delete committedRecord.prevId;

  const differences: string[] = [];
  diffValues(generatedRecord, committedRecord, '', differences);
  if (differences.length > 0) {
    throw new SchemaDriftError(`current Drizzle schema drifted: ${differences.slice(0, 12).join('; ')}`);
  }
  assertSqlOnlySchemaObjects(migrationsDir);
}

function int2Vector(value: unknown): number[] {
  if (Array.isArray(value)) return value.map((item) => Number(item));
  if (typeof value !== 'string') return [];
  return value
    .replace(/[{}]/g, '')
    .split(/[\s,]+/)
    .filter((item) => item.length > 0)
    .map(Number);
}

function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value !== 'string') return [];
  return value
    .replace(/[{}]/g, '')
    .split(',')
    .filter((item) => item.length > 0)
    .map((item) => item.replace(/^"|"$/g, ''));
}

export async function introspectPostgresSchema(pool: Pool, migrationsDir = defaultMigrationsDir()) {
  const expected = expectedSchemaForMigrations(migrationsDir);
  const actual: CanonicalSchema = { enums: {}, tables: {}, extensions: {} };

  const tableResult = await pool.query<{ table_name: string }>(`
    select c.relname as table_name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
    order by c.relname
  `);
  for (const row of tableResult.rows) actual.tables[`public.${row.table_name}`] = emptyTable();

  const enumResult = await pool.query<{ typname: string; labels: string[] }>(`
    select t.typname, array_agg(e.enumlabel order by e.enumsortorder) as labels
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    join pg_enum e on e.enumtypid = t.oid
    where n.nspname = 'public'
    group by t.typname
    order by t.typname
  `);
  for (const row of enumResult.rows) actual.enums[`public.${row.typname}`] = stringArray(row.labels as unknown);

  const extensionResult = await pool.query<{ extname: string; schema_name: string }>(`
    select e.extname, n.nspname as schema_name
    from pg_extension e
    join pg_namespace n on n.oid = e.extnamespace
  `);
  for (const row of extensionResult.rows) {
    if (row.extname === 'plpgsql') continue;
    actual.extensions[row.extname] = row.schema_name;
  }

  const columnResult = await pool.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    type_name: string;
    type_schema: string;
    is_enum: boolean;
    not_null: boolean;
    default_expr: string | null;
  }>(`
    select
      c.relname as table_name,
      a.attname as column_name,
      format_type(a.atttypid, a.atttypmod) as data_type,
      t.typname as type_name,
      tn.nspname as type_schema,
      t.typtype = 'e' as is_enum,
      a.attnotnull as not_null,
      pg_get_expr(d.adbin, d.adrelid) as default_expr
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    join pg_type t on t.oid = a.atttypid
    join pg_namespace tn on tn.oid = t.typnamespace
    left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
    order by c.relname, a.attnum
  `);
  for (const row of columnResult.rows) {
    const table = actual.tables[`public.${row.table_name}`];
    if (!table) continue;
    table.columns[row.column_name] = {
      name: row.column_name,
      type: row.is_enum ? `${row.type_schema}.${row.type_name}` : canonicalType(row.data_type),
      notNull: row.not_null,
      default: canonicalDefault(row.default_expr),
      primaryKey: false,
    };
  }

  const constraintResult = await pool.query<{
    name: string;
    contype: string;
    table_name: string;
    columns: string[] | null;
    ref_table: string | null;
    ref_columns: string[] | null;
    on_delete: string | null;
    on_update: string | null;
    definition: string;
    method: string | null;
    nulls_not_distinct: boolean | null;
  }>(`
    select
      con.conname as name,
      con.contype as contype,
      src.relname as table_name,
      (
        select array_agg(att.attname order by keys.ord)
        from unnest(con.conkey) with ordinality as keys(attnum, ord)
        join pg_attribute att on att.attrelid = con.conrelid and att.attnum = keys.attnum
      ) as columns,
      ref.relname as ref_table,
      (
        select array_agg(att.attname order by keys.ord)
        from unnest(con.confkey) with ordinality as keys(attnum, ord)
        join pg_attribute att on att.attrelid = con.confrelid and att.attnum = keys.attnum
      ) as ref_columns,
      case con.confdeltype when 'a' then 'no action' when 'r' then 'restrict' when 'c' then 'cascade' when 'n' then 'set null' when 'd' then 'set default' end as on_delete,
      case con.confupdtype when 'a' then 'no action' when 'r' then 'restrict' when 'c' then 'cascade' when 'n' then 'set null' when 'd' then 'set default' end as on_update,
      pg_get_constraintdef(con.oid, false) as definition,
      am.amname as method,
      idx.indnullsnotdistinct as nulls_not_distinct
    from pg_constraint con
    join pg_class src on src.oid = con.conrelid
    join pg_namespace n on n.oid = src.relnamespace
    left join pg_class ref on ref.oid = con.confrelid
    left join pg_index idx on idx.indexrelid = con.conindid
    left join pg_class index_class on index_class.oid = con.conindid
    left join pg_am am on am.oid = index_class.relam
    where n.nspname = 'public' and con.contype <> 'n'
    order by con.conname
  `);
  for (const row of constraintResult.rows) {
    const table = actual.tables[`public.${row.table_name}`];
    if (!table) continue;
    const columns = stringArray(row.columns as unknown);
    if (row.contype === 'p') {
      table.primaryKey = columns;
      for (const column of columns) {
        if (table.columns[column]) table.columns[column].primaryKey = true;
      }
    } else if (row.contype === 'u') {
      table.uniqueConstraints[row.name] = {
        columns,
        nullsNotDistinct: Boolean(row.nulls_not_distinct),
      };
    } else if (row.contype === 'f') {
      table.foreignKeys[row.name] = canonicalForeignKey(
        row.table_name,
        columns,
        row.ref_table ?? '',
        stringArray(row.ref_columns as unknown),
        row.on_delete ?? 'no action',
        row.on_update ?? 'no action',
      );
    } else if (row.contype === 'c') {
      table.checkConstraints[row.name] = canonicalCheck(row.definition);
    } else if (row.contype === 'x') {
      table.exclusionConstraints[row.name] = canonicalExclusion(row.definition);
    }
  }

  const indexResult = await pool.query<{
    table_name: string;
    index_name: string;
    method: string;
    unique: boolean;
    indoption: unknown;
    predicate: string | null;
    columns: string[] | null;
  }>(`
    select
      src.relname as table_name,
      idx_rel.relname as index_name,
      am.amname as method,
      idx.indisunique as unique,
      idx.indoption,
      pg_get_expr(idx.indpred, idx.indrelid) as predicate,
      (
        select array_agg(pg_get_indexdef(idx.indexrelid, ord.ord, true) order by ord.ord)
        from generate_series(1, idx.indnatts) as ord(ord)
      ) as columns
    from pg_index idx
    join pg_class src on src.oid = idx.indrelid
    join pg_namespace n on n.oid = src.relnamespace
    join pg_class idx_rel on idx_rel.oid = idx.indexrelid
    join pg_am am on am.oid = idx_rel.relam
    where n.nspname = 'public'
      and not exists (select 1 from pg_constraint con where con.conindid = idx.indexrelid)
    order by idx_rel.relname
  `);
  for (const row of indexResult.rows) {
    const table = actual.tables[`public.${row.table_name}`];
    if (!table) continue;
    const options = int2Vector(row.indoption);
    const columns = stringArray(row.columns as unknown).map((expression, position) => {
      const option = options[position] ?? 0;
      const direction = (option & 1) === 1 ? 'desc' : 'asc';
      const nulls = (option & 2) === 2 ? 'first' : 'last';
      return `${canonicalIndexExpression(expression)}|${direction}|${nulls}`;
    });
    table.indexes[row.index_name] = {
      name: row.index_name,
      method: row.method,
      unique: row.unique,
      columns,
      predicate: canonicalExpression(row.predicate),
    };
  }

  return { actual, expected };
}

export async function assertPostgresSchemaMatchesMigrations(
  pool: Pool,
  migrationsDir = defaultMigrationsDir(),
) {
  assertCurrentSchemaMatchesMigrations(migrationsDir);
  const { actual, expected } = await introspectPostgresSchema(pool, migrationsDir);
  const differences: string[] = [];
  diffValues(actual, expected, '', differences);
  if (differences.length > 0) {
    throw new SchemaDriftError(`database schema drifted: ${differences.slice(0, 16).join('; ')}`);
  }
}

export function inspectSchemaDifferences(actual: unknown, expected: unknown): string[] {
  const differences: string[] = [];
  diffValues(actual, expected, '', differences);
  return differences;
}

export function canonicalizeSnapshotForComparison(snapshot: unknown): Record<string, unknown> {
  const record = asRecord(snapshot, 'snapshot');
  delete record.id;
  delete record.prevId;
  return record;
}
