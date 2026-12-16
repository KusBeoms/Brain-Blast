import { backup, DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { inTransaction } from './database';

const tables = [
  'exams','datasets','units','assets','exam_subjects','study_sessions',
  'answers','study_items','study_timing','preferences','notifications','subject_options'
];

export async function saveBackup(db: DatabaseSync,file: string): Promise<void> {
  const temporary=path.join(path.dirname(file),`.brain-blast-${randomUUID()}.sqlite3`);
  try {
    await backup(db,temporary);
    await fs.rename(temporary,file);
  } finally { await fs.rm(temporary,{force:true}); }
}

export function restoreBackup(db: DatabaseSync,file: string): void {
  const source=new DatabaseSync(file,{readOnly:true});
  try {
    const integrity=source.prepare('PRAGMA quick_check').get();
    if (integrity?.quick_check!=='ok') throw new Error('백업의 무결성 검사에 실패했어요.');
    const present=new Set(source.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name));
    if (tables.slice(0,7).some(table=>!present.has(table))) throw new Error('기억폭탄 백업에서 필수 데이터가 누락됐어요.');
    inTransaction(db,()=>{
      for (const table of [...tables].reverse()) db.exec(`DELETE FROM ${table}`);
      for (const table of tables) {
        if (!present.has(table)) continue;
        const existingColumns=new Set(source.prepare(`PRAGMA table_info(${table})`).all().map(row=>row.name));
        const columns=db.prepare(`PRAGMA table_info(${table})`).all().map(row=>String(row.name)).filter(column=>existingColumns.has(column));
        const fields=columns.join(',');
        const read=source.prepare(`SELECT ${fields} FROM ${table}`);
        const write=db.prepare(`INSERT INTO ${table}(${fields}) VALUES (${columns.map(()=>'?').join(',')})`);
        for (const row of read.iterate()) write.run(...columns.map(column=>row[column]));
      }
    });
  } finally { source.close(); }
}
