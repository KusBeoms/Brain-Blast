import AdmZip from 'adm-zip';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { inTransaction } from './database';
import { isImage, parseMock, questionImagePaths, validateContents, legacyCourse } from './course-validation';
import { CourseManifest, ImportPreview, ImportResult, MODE_NAMES, UnitDocument } from '../shared/contracts';

const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 500 * 1024 * 1024;
const MAX_ENTRY_BYTES = 100 * 1024 * 1024;
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

export type ParsedCourse = ImportPreview & { unitDocuments: UnitDocument[]; assets: Array<{ path: string; mime: string; data: Buffer }> };

function fail(message: string): never { throw new Error(`과목 ZIP 검사 실패: ${message}`); }
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeArchivePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  return !normalized.startsWith('/') && !/^[a-zA-Z]:/.test(normalized) &&
    normalized.split('/').every(part => part !== '..' && part !== '.');
}

function parseJson(buffer: Buffer, label: string): unknown {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)); }
  catch { return fail(`${label} 파일이 유효한 UTF-8 JSON이 아닙니다.`); }
}

function parseManifest(value: unknown): CourseManifest {
  if (!isObject(value)) return fail('manifest.json 최상위 값은 객체여야 합니다.');
  const subject = value.subject;
  if (typeof value.datasetId !== 'string' || !ID_PATTERN.test(value.datasetId)) return fail('datasetId가 없거나 형식이 올바르지 않습니다.');
  if (!Number.isInteger(value.revision) || Number(value.revision) < 1) return fail('revision은 1 이상의 정수여야 합니다.');
  if (!isObject(subject) || typeof subject.name !== 'string' || !subject.name.trim()) return fail('subject.name이 필요합니다.');
  if (!Array.isArray(value.unitFiles) || value.unitFiles.length === 0) return fail('unitFiles에 단원 파일을 하나 이상 지정해야 합니다.');
  const unitFiles = value.unitFiles.map((row, index) => {
    if (!isObject(row) || typeof row.id !== 'string' || !ID_PATTERN.test(row.id) || typeof row.path !== 'string') {
      return fail(`unitFiles[${index}]의 id 또는 path가 올바르지 않습니다.`);
    }
    const archivePath = row.path.replace(/\\/g, '/');
    if (!archivePath.startsWith('units/') || !archivePath.endsWith('.json') || !safeArchivePath(archivePath)) {
      return fail(`unitFiles[${index}].path는 안전한 units/*.json 경로여야 합니다.`);
    }
    return { id: row.id, path: archivePath };
  });
  if (new Set(unitFiles.map(row => row.id)).size !== unitFiles.length || new Set(unitFiles.map(row => row.path)).size !== unitFiles.length) {
    return fail('unitFiles의 id와 경로는 서로 고유해야 합니다.');
  }
  if (value.modePlan !== undefined && !isObject(value.modePlan)) fail('modePlan은 객체여야 합니다.');
  if (value.mocks !== undefined && !Array.isArray(value.mocks)) fail('mocks는 배열이어야 합니다.');
  if (value.knownGaps !== undefined && (!Array.isArray(value.knownGaps) || value.knownGaps.some(gap=>typeof gap!=='string'))) fail('knownGaps는 문자열 배열이어야 합니다.');
  const modePlan = isObject(value.modePlan) ? value.modePlan as CourseManifest['modePlan'] : undefined;
  if (modePlan) for (const [mode, plan] of Object.entries(modePlan)) {
    if (!MODE_NAMES.includes(mode as (typeof MODE_NAMES)[number])) return fail(`지원하지 않는 학습 모드 ${mode}가 있습니다.`);
    if (!isObject(plan) || !['primary', 'optional', 'off'].includes(String(plan.status))) return fail(`${mode} 모드의 status는 primary, optional, off 중 하나여야 합니다.`);
  }
  return {
    ...value,
    datasetId: value.datasetId,
    revision: Number(value.revision),
    subject: { ...subject, name: subject.name.trim(), ...(typeof subject.field === 'string' ? { field: subject.field } : {}), ...(typeof subject.level === 'string' ? { level: subject.level } : {}), ...(typeof subject.language === 'string' ? { language: subject.language } : {}) },
    unitFiles,
    ...(modePlan ? { modePlan } : {}),
    ...(Array.isArray(value.mocks) ? { mocks: value.mocks.map(parseMock) } : {}),
    ...(Array.isArray(value.knownGaps) ? { knownGaps: value.knownGaps.filter((v): v is string => typeof v === 'string') } : {})
  };
}

export function inspectCourseZip(zipPath: string): ParsedCourse {
  const stat = fs.statSync(zipPath);
  if (/\.json$/i.test(zipPath) && stat.isFile() && stat.size <= MAX_ENTRY_BYTES) {
    return legacyCourse(parseJson(fs.readFileSync(zipPath), path.basename(zipPath)));
  }
  if (!stat.isFile()) return fail('선택한 경로가 파일이 아닙니다.');
  if (stat.size > MAX_ARCHIVE_BYTES) return fail('ZIP 파일이 250MB 제한을 초과했습니다.');
  let zip: AdmZip;
  try { zip = new AdmZip(zipPath); } catch { return fail('ZIP 파일을 열 수 없습니다.'); }
  const entries = zip.getEntries();
  let expanded = 0;
  for (const entry of entries) {
    if (!safeArchivePath(entry.entryName)) return fail(`안전하지 않은 ZIP 경로가 있습니다: ${entry.entryName}`);
    if (entry.header.size > MAX_ENTRY_BYTES) return fail(`파일이 100MB 제한을 초과했습니다: ${entry.entryName}`);
    expanded += entry.header.size;
    if (expanded > MAX_EXPANDED_BYTES) return fail('압축 해제 후 전체 크기가 500MB 제한을 초과했습니다.');
  }
  const byName = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replace(/\\/g, '/');
    if (byName.has(name)) fail(`중복 파일 경로가 있습니다: ${name}`);
    byName.set(name, entry);
  }
  const manifestEntry = byName.get('manifest.json');
  if (!manifestEntry) return fail('루트에 manifest.json이 없습니다.');
  const manifest = parseManifest(parseJson(manifestEntry.getData(), 'manifest.json'));
  const unitDocuments: UnitDocument[] = [];
  const unitPreview: ImportPreview['units'] = [];
  const questionIds = new Set<string>();
  for (const unitFile of manifest.unitFiles) {
    const entry = byName.get(unitFile.path);
    if (!entry) return fail(`${unitFile.path} 파일이 없습니다.`);
    const raw = parseJson(entry.getData(), unitFile.path);
    if (!isObject(raw) || raw.id !== unitFile.id || typeof raw.title !== 'string' || !raw.title.trim()) {
      return fail(`${unitFile.path}의 id 또는 title이 manifest와 맞지 않습니다.`);
    }
    const concepts = Array.isArray(raw.concepts) ? raw.concepts : [];
    const questions = Array.isArray(raw.questions) ? raw.questions : [];
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!isObject(q) || typeof q.id !== 'string' || !ID_PATTERN.test(q.id)) return fail(`${unitFile.path} questions[${i}]에 유효한 id가 없습니다.`);
      if (questionIds.has(q.id)) return fail(`문항 id가 중복됩니다: ${q.id}`);
      questionIds.add(q.id);
    }
    unitDocuments.push(raw as UnitDocument);
    unitPreview.push({ id: unitFile.id, title: raw.title, conceptCount: concepts.length, questionCount: questions.length });
  }
  const warnings: string[] = [];
  if (!manifest.modePlan) warnings.push('modePlan이 없어 모드별 추천 여부는 표시되지 않습니다.');
  const assets: ParsedCourse['assets'] = [];
  for (const [name, entry] of byName) {
    if (!name.startsWith('assets/')) {
      if (name !== 'manifest.json' && !manifest.unitFiles.some(u=>u.path===name)) fail(`과목 ZIP에 등록되지 않은 파일이 있습니다: ${name}`);
      continue;
    }
    const extension = path.extname(name).toLowerCase();
    if (!IMAGE_MIME[extension]) return fail(`지원하지 않는 asset 형식입니다: ${name}`);
    if (entry.header.size === 0) return fail(`빈 asset 파일입니다: ${name}`);
    const data = entry.getData();
    if (!isImage(data, IMAGE_MIME[extension])) fail(`그림 파일의 형식이 올바르지 않습니다: ${name}`);
    assets.push({ path: name, mime: IMAGE_MIME[extension], data });
  }
  if (manifest.modePlan?.image && manifest.modePlan.image.status !== 'off' && assets.length === 0) {
    warnings.push('이미지 모드가 활성화되어 있지만 이미지 asset이 없습니다.');
  }
  validateContents(manifest, unitDocuments, new Set(assets.map(asset=>asset.path)), warnings);
  return { manifest, units: unitPreview, assetCount: assets.length, warnings, unitDocuments, assets };
}

export class CourseImporter {
  constructor(private readonly db: DatabaseSync) {}

  preview(zipPath: string): ImportPreview {
    const { unitDocuments: _units, assets: _assets, ...preview } = inspectCourseZip(zipPath);
    const row = this.db.prepare(`SELECT revision, (SELECT count(*) FROM exam_subjects WHERE dataset_id=datasets.dataset_id) exams
      FROM datasets WHERE dataset_id=?`).get(preview.manifest.datasetId) as { revision: number; exams: number } | undefined;
    return { ...preview, ...(row ? { replacement: row } : {}) };
  }

  import(zipPath: string): ImportResult {
    return this.persist(inspectCourseZip(zipPath));
  }

  persist(course: ParsedCourse): ImportResult {
    const existing = this.db.prepare('SELECT revision FROM datasets WHERE dataset_id = ?').get(course.manifest.datasetId) as { revision: number } | undefined;
    if (existing && course.manifest.revision <= existing.revision) {
      fail(`기존 revision ${existing.revision}보다 큰 revision을 가져와야 합니다.`);
    }
    const previousUnits = existing
      ? this.db.prepare('SELECT document_json FROM units WHERE dataset_id=?').all(course.manifest.datasetId) as Array<{ document_json: string }>
      : [];
    const fingerprints = (assets: Array<{ path: string; data: Uint8Array }>) =>
      new Map(assets.map(asset => [asset.path,createHash('sha256').update(asset.data).digest('hex')]));
    const previousAssets = existing ? this.db.prepare('SELECT asset_path,content FROM assets WHERE dataset_id=?').all(course.manifest.datasetId)
      .map(row=>({ path:String(row.asset_path),data:row.content as Uint8Array })) : [];
    const questionSignatures = (units: UnitDocument[], assetSignatures: Map<string,string>) => {
      const result = new Map<string, string>();
      const concepts = new Map(units.flatMap(unit=>Array.isArray(unit.concepts) ? unit.concepts : [])
        .filter((concept): concept is Record<string, unknown> => isObject(concept) && typeof concept.id === 'string')
        .map(concept => [concept.id as string, JSON.stringify(concept)]));
      for (const unit of units) {
        for (const question of Array.isArray(unit.questions) ? unit.questions : []) {
          if (!isObject(question) || typeof question.id !== 'string') continue;
          const refs = Array.isArray(question.conceptIds) ? question.conceptIds.filter((id): id is string => typeof id === 'string')
            : typeof question.conceptId === 'string' ? [question.conceptId] : [];
          const images = questionImagePaths(question).map(file => assetSignatures.get(file));
          result.set(question.id, JSON.stringify({ question, images, concepts: refs.sort().map(id => [id, concepts.get(id) ?? null]) }));
        }
      }
      return result;
    };
    const oldQuestions = questionSignatures(previousUnits.map(row => JSON.parse(row.document_json) as UnitDocument),fingerprints(previousAssets));
    const newQuestions = questionSignatures(course.unitDocuments,fingerprints(course.assets));
    const staleQuestionIds = [...oldQuestions].filter(([id, content]) => newQuestions.get(id) !== content).map(([id]) => id);
    const now = new Date().toISOString();
    inTransaction(this.db, () => {
      const deleteAnswers = this.db.prepare('DELETE FROM answers WHERE dataset_id=? AND question_id=?');
      for (const questionId of staleQuestionIds) deleteAnswers.run(course.manifest.datasetId, questionId);
      this.db.prepare(`INSERT INTO datasets(dataset_id, name, revision, manifest_json, created_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(dataset_id) DO UPDATE SET name=excluded.name, revision=excluded.revision,
        manifest_json=excluded.manifest_json, created_at=excluded.created_at`).run(
        course.manifest.datasetId, course.manifest.subject.name, course.manifest.revision, JSON.stringify(course.manifest), now
      );
      this.db.prepare('DELETE FROM units WHERE dataset_id = ?').run(course.manifest.datasetId);
      this.db.prepare('DELETE FROM assets WHERE dataset_id = ?').run(course.manifest.datasetId);
      const insertUnit = this.db.prepare('INSERT INTO units(dataset_id, unit_id, title, document_json) VALUES (?, ?, ?, ?)');
      for (let i = 0; i < course.unitDocuments.length; i++) {
        const unit = course.unitDocuments[i];
        insertUnit.run(course.manifest.datasetId, unit.id, unit.title, JSON.stringify(unit));
      }
      const insertAsset = this.db.prepare('INSERT INTO assets(dataset_id, asset_path, mime_type, content) VALUES (?, ?, ?, ?)');
      for (const asset of course.assets) insertAsset.run(course.manifest.datasetId, asset.path, asset.mime, asset.data);
    });
    const { unitDocuments: _units, assets: _assets, ...preview } = course;
    return { ...preview, imported: true };
  }
}
