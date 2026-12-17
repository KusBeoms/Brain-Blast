import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import AdmZip from 'adm-zip';
import type {
  CourseDetails, CourseManifest, ExamRecord, ExamSubjectSummary, GradeResult, ImportPreview, ImportResult,
  MockAnswerResult, ModeName, Preferences, StudyOptions, StudyOverview, StudyQuestion, StudySession, SubjectOptions, SubjectRecord, UnitDocument
} from '../shared/contracts';
import { object } from './course-validation';
import { MODE_NAMES } from '../shared/contracts';
import { CourseImporter, inspectCourseZip } from './course-importer';
import { inTransaction } from './database';
import { gradeAnswer } from './grading';
import { sampleCourse } from './sample';

const nowIso = () => new Date().toISOString();
const quickModes = new Set<ModeName>(['mcq','ox','cloze','numeric']);
const intervals = [10,60,180];
type ExamRow = { id: string; name: string; starts_at: string | null; archived: number; pinned: number; created_at: string; updated_at: string };
type SubjectRow = { dataset_id: string; name: string; revision: number; unit_count: number; question_count: number; created_at: string };
type UnitRow = { dataset_id: string; document_json: string; revision: number; manifest_json: string };
type History = { dataset_id: string; question_id: string; correct: number | null; card_assessment: 'known' | 'later' | null; answered_at: string; streak: number };
type Item = { id: string; revision: number; question: StudyQuestion; points: number; family: string; estimate: number };
type ItemRow = { item_json: string; dataset_id: string; question_id: string; revision: number };
type MockDraftRow = ItemRow & { draft_json: string; current_revision: number };
type MockResultRow = Pick<ItemRow, 'item_json'> & { item_id: string; answer_json: string };
const DEFAULTS: Preferences = { theme:'light',reminderMinutes:null,sleepStart:null,sleepEnd:null,autoCheckUpdates:true };

function examRecord(r: ExamRow): ExamRecord {
  return { id:r.id,name:r.name,startsAt:r.starts_at,archived:!!r.archived,pinned:!!r.pinned,createdAt:r.created_at,updatedAt:r.updated_at };
}
function subjectRecord(r: SubjectRow): SubjectRecord {
  return { datasetId:r.dataset_id,name:r.name,revision:r.revision,unitCount:r.unit_count,questionCount:r.question_count,createdAt:r.created_at };
}
function dueAt(row: History): number {
  return Date.parse(row.answered_at)+intervals[Math.min(Math.max(0,row.streak-1),2)]*60000;
}
function examTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed=Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error('시험 일시가 올바르지 않습니다.');
  return new Date(parsed).toISOString();
}
function examName(value: string): string {
  if (typeof value!=='string' || !value.trim() || value.trim().length>150) throw new Error('시험 이름은 1~150자로 입력해 주세요.');
  return value.trim();
}
function datasetQuestionKey(datasetId: string, questionId: string): string { return `${datasetId}/${questionId}`; }

export class AppService {
  private readonly importer: CourseImporter;
  constructor(private readonly db: DatabaseSync) { this.importer=new CourseImporter(db); }

  private exam(id: string): ExamRow {
    const found=this.db.prepare('SELECT * FROM exams WHERE id=?').get(id) as ExamRow | undefined;
    if (!found) throw new Error('시험을 찾을 수 없습니다.');
    return found;
  }
  listExams(): ExamRecord[] {
    return (this.db.prepare('SELECT * FROM exams ORDER BY archived, pinned DESC, starts_at IS NULL, starts_at, created_at DESC').all() as ExamRow[]).map(examRecord);
  }
  createExam(input: { name: string; startsAt?: string | null }): ExamRecord {
    const id=randomUUID(), now=nowIso();
    this.db.prepare('INSERT INTO exams(id,name,starts_at,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run(id,examName(input.name),examTime(input.startsAt),now,now);
    return examRecord(this.exam(id));
  }
  duplicateExam(id: string, input: { name: string; startsAt?: string | null }): ExamRecord {
    this.exam(id);
    return inTransaction(this.db,()=>{
      const duplicate=this.createExam(input);
      this.db.prepare('INSERT INTO exam_subjects(exam_id,dataset_id,attached_at) SELECT ?,dataset_id,? FROM exam_subjects WHERE exam_id=?')
        .run(duplicate.id,nowIso(),id);
      this.db.prepare('INSERT INTO subject_options SELECT ?,dataset_id,name,exam_notes,disabled_modes FROM subject_options WHERE exam_id=?').run(duplicate.id,id);
      return duplicate;
    });
  }
  updateExam(id: string, input: Partial<Pick<ExamRecord,'name'|'startsAt'|'archived'|'pinned'>>): ExamRecord {
    const e=this.exam(id);
    this.db.prepare('UPDATE exams SET name=?,starts_at=?,archived=?,pinned=?,updated_at=? WHERE id=?').run(
      input.name===undefined ? e.name : examName(input.name),input.startsAt===undefined ? e.starts_at : examTime(input.startsAt),
      input.archived===undefined ? e.archived : Number(!!input.archived),input.pinned===undefined ? e.pinned : Number(!!input.pinned),nowIso(),id
    );
    return examRecord(this.exam(id));
  }
  removeExam(id: string): void {
    this.exam(id);
    this.db.prepare('DELETE FROM exams WHERE id=?').run(id);
  }
  attachSubject(examId: string,datasetId: string): void {
    this.exam(examId);
    this.getManifest(datasetId);
    this.db.prepare('INSERT OR IGNORE INTO exam_subjects(exam_id,dataset_id,attached_at) VALUES (?,?,?)').run(examId,datasetId,nowIso());
  }
  detachSubject(examId: string,datasetId: string): void {
    this.exam(examId);
    this.db.prepare('DELETE FROM exam_subjects WHERE exam_id=? AND dataset_id=?').run(examId,datasetId);
  }
  subjectsForExam(examId: string): ExamSubjectSummary[] {
    this.exam(examId);
    type Counts = SubjectRow & { correct_count: number; graded_count: number; answered_count: number; incorrect_count: number; exam_notes: string | null; alias: string | null };
    const rows = this.db.prepare(`WITH ranked AS (
      SELECT a.dataset_id,a.correct,ROW_NUMBER() OVER (PARTITION BY a.dataset_id,a.question_id ORDER BY a.id DESC) seq
      FROM answers a JOIN study_sessions s ON s.id=a.session_id WHERE s.exam_id=?
    ) SELECT d.*,o.exam_notes,o.name alias,
      (SELECT count(*) FROM units u WHERE u.dataset_id=d.dataset_id) unit_count,
      (SELECT count(*) FROM units u,json_each(u.document_json,'$.questions') q WHERE u.dataset_id=d.dataset_id) question_count,
      (SELECT count(*) FROM ranked a WHERE a.dataset_id=d.dataset_id AND a.seq=1) answered_count,
      (SELECT count(*) FROM ranked a WHERE a.dataset_id=d.dataset_id AND a.seq=1 AND a.correct=1) correct_count,
      (SELECT count(*) FROM ranked a WHERE a.dataset_id=d.dataset_id AND a.seq=1 AND a.correct IS NOT NULL) graded_count,
      (SELECT count(*) FROM ranked a WHERE a.dataset_id=d.dataset_id AND a.seq=1 AND a.correct=0) incorrect_count
      FROM exam_subjects es JOIN datasets d ON d.dataset_id=es.dataset_id
      LEFT JOIN subject_options o ON o.exam_id=es.exam_id AND o.dataset_id=es.dataset_id
      WHERE es.exam_id=? ORDER BY es.attached_at,d.name`)
      .all(examId,examId) as Counts[];
    return rows.map(r=>({...subjectRecord(r),name:r.alias || r.name,examNotes:r.exam_notes ?? '',correctAnswers:r.correct_count,gradedQuestions:r.graded_count,answeredQuestions:r.answered_count,incorrectQuestions:r.incorrect_count}));
  }
  listSubjects(): SubjectRecord[] {
    return (this.db.prepare(`SELECT d.*,
      (SELECT count(*) FROM units u WHERE u.dataset_id=d.dataset_id) unit_count,
      (SELECT count(*) FROM units u,json_each(u.document_json,'$.questions') q WHERE u.dataset_id=d.dataset_id) question_count
      FROM datasets d ORDER BY d.name`).all() as SubjectRow[]).map(subjectRecord);
  }
  previewZip(zipPath: string): ImportPreview { return this.importer.preview(zipPath); }
  importZip(zipPath: string): ImportResult { return this.importer.import(zipPath); }
  addZip(examId: string,zipPath: string,replaceDatasetId?: string): ImportResult {
    const course=inspectCourseZip(zipPath);
    return inTransaction(this.db,()=>{
      this.exam(examId);
      if (replaceDatasetId && course.manifest.datasetId!==replaceDatasetId) {
        throw new Error('개정판의 datasetId가 기존 자료와 달라요. 다른 과목은 과목 추가에서 연결하세요.');
      }
      const result=this.importer.persist(course);
      this.attachSubject(examId,course.manifest.datasetId);
      return result;
    });
  }
  getManifest(datasetId: string): CourseManifest {
    const row=this.db.prepare('SELECT manifest_json FROM datasets WHERE dataset_id=?').get(datasetId);
    if (!row) throw new Error('과목 자료를 찾을 수 없습니다.');
    return JSON.parse(String(row.manifest_json)) as CourseManifest;
  }
  private subjectOptions(examId: string,datasetId: string): SubjectOptions | undefined {
    const row=this.db.prepare('SELECT name,exam_notes,disabled_modes FROM subject_options WHERE exam_id=? AND dataset_id=?').get(examId,datasetId);
    return row ? {name:String(row.name),examNotes:String(row.exam_notes),disabledModes:JSON.parse(String(row.disabled_modes))} : undefined;
  }
  setSubjectOptions(examId: string,datasetId: string,options: SubjectOptions): void {
    if (!this.db.prepare('SELECT 1 FROM exam_subjects WHERE exam_id=? AND dataset_id=?').get(examId,datasetId))
      throw new Error('시험에 연결된 과목을 찾을 수 없습니다.');
    if (typeof options.name!=='string' || options.name.trim().length>150 || typeof options.examNotes!=='string' || options.examNotes.length>1200
        || !Array.isArray(options.disabledModes) || options.disabledModes.some(mode=>!MODE_NAMES.includes(mode)))
      throw new Error('과목 정보 또는 학습 모드를 확인해 주세요.');
    this.db.prepare(`INSERT INTO subject_options(exam_id,dataset_id,name,exam_notes,disabled_modes) VALUES (?,?,?,?,?)
      ON CONFLICT(exam_id,dataset_id) DO UPDATE SET name=excluded.name,exam_notes=excluded.exam_notes,disabled_modes=excluded.disabled_modes`)
      .run(examId,datasetId,options.name.trim(),options.examNotes.trim(),JSON.stringify([...new Set(options.disabledModes)]));
  }
  details(datasetId: string,examId?: string): CourseDetails {
    const manifest=this.getManifest(datasetId);
    const units=this.db.prepare('SELECT document_json FROM units WHERE dataset_id=? ORDER BY rowid').all(datasetId)
      .map(row=>JSON.parse(String(row.document_json)) as UnitDocument);
    const modes: CourseDetails['modes']={};
    for (const u of units) {
      if (manifest.modePlan?.summary?.status!=='off') modes.summary=(modes.summary ?? 0)+(u.concepts ?? []).filter(c=>typeof c.summary==='string' && c.summary.trim()).length;
      for (const q of u.questions ?? []) {
        const mode=q.mode as ModeName;
        if (MODE_NAMES.includes(mode) && manifest.modePlan?.[mode]?.status!=='off') modes[mode]=(modes[mode] ?? 0)+1;
      }
    }
    if (manifest.modePlan?.mock?.status!=='off') modes.mock=manifest.mocks?.length ?? 0;
    const options=examId ? this.subjectOptions(examId,datasetId) : undefined;
    const availableModes={...modes};
    for (const mode of options?.disabledModes ?? []) delete modes[mode];
    return {manifest,units:units.map(u=>({...u,questions:undefined})),modes,availableModes,options};
  }
  image(datasetId: string,assetPath: string): { mime: string; bytes: Uint8Array } {
    const row=this.db.prepare('SELECT mime_type,content FROM assets WHERE dataset_id=? AND asset_path=?').get(datasetId,assetPath);
    if (!row || !(row.content instanceof Uint8Array)) throw new Error('과목 그림을 찾을 수 없습니다.');
    return { mime:String(row.mime_type),bytes:row.content };
  }
  exportZip(datasetId: string,out: string): void {
    const manifest=this.getManifest(datasetId);
    const zip=new AdmZip();
    const add=(p: string,value: unknown)=>zip.addFile(p,Buffer.from(JSON.stringify(value,null,2)+'\n'));
    add('manifest.json',manifest);
    const paths=new Map(manifest.unitFiles.map(u=>[u.id,u.path]));
    for (const unit of this.db.prepare('SELECT unit_id,document_json FROM units WHERE dataset_id=?').all(datasetId))
      add(paths.get(String(unit.unit_id))!,JSON.parse(String(unit.document_json)));
    for (const asset of this.db.prepare('SELECT asset_path,content FROM assets WHERE dataset_id=?').all(datasetId))
      zip.addFile(String(asset.asset_path),Buffer.from(asset.content as Uint8Array));
    fs.writeFileSync(out,zip.toBuffer());
  }
  addSample(): ExamRecord {
    return inTransaction(this.db,()=>{
      const course=sampleCourse();
      if (!this.db.prepare('SELECT 1 FROM datasets WHERE dataset_id=?').get(course.manifest.datasetId)) this.importer.persist(course);
      const e=this.createExam({name:'2학기 기말고사 · 예시',startsAt:new Date(Date.now()+144*3600000).toISOString()});
      this.attachSubject(e.id,course.manifest.datasetId);
      return e;
    });
  }

  private history(examId: string): History[] {
    return this.db.prepare(`WITH ranked AS (
      SELECT a.dataset_id,a.question_id,a.correct,a.answered_at,json_extract(a.answer_json,'$.selfAssessment') card_assessment,
        ROW_NUMBER() OVER (PARTITION BY a.dataset_id,a.question_id ORDER BY a.id DESC) rank,
        SUM(CASE WHEN a.correct=0 OR json_extract(a.answer_json,'$.selfAssessment')='later' THEN 1 ELSE 0 END) OVER (
          PARTITION BY a.dataset_id,a.question_id ORDER BY a.id DESC
          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) losses
      FROM answers a JOIN study_sessions s ON s.id=a.session_id
      JOIN exam_subjects es ON es.exam_id=s.exam_id AND es.dataset_id=a.dataset_id
      WHERE s.exam_id=?
    ) SELECT dataset_id,question_id,correct,card_assessment,answered_at,
      (SELECT count(*) FROM ranked r2 WHERE r2.dataset_id=r.dataset_id AND r2.question_id=r.question_id AND r2.losses=0) streak
      FROM ranked r WHERE rank=1 ORDER BY answered_at DESC`).all(examId) as History[];
  }
  overview(examId: string): StudyOverview {
    this.exam(examId);
    const history=this.history(examId);
    const recent=this.db.prepare(`SELECT a.dataset_id,d.name subject,u.title unit,json_extract(q.value,'$.mode') mode
      FROM answers a JOIN study_sessions s ON s.id=a.session_id
      JOIN exam_subjects es ON es.exam_id=s.exam_id AND a.dataset_id=es.dataset_id
      JOIN datasets d ON d.dataset_id=a.dataset_id JOIN units u ON u.dataset_id=d.dataset_id
      JOIN json_each(u.document_json,'$.questions') q ON json_extract(q.value,'$.id')=a.question_id
      WHERE s.exam_id=? ORDER BY a.id DESC LIMIT 1`).get(examId) as { dataset_id: string; subject: string; unit: string; mode: ModeName } | undefined;
    const eligible = new Map<string, ModeName>();
    const units = this.db.prepare(`SELECT u.dataset_id,u.document_json,d.manifest_json FROM exam_subjects es
      JOIN units u ON es.dataset_id=u.dataset_id JOIN datasets d ON d.dataset_id=u.dataset_id WHERE es.exam_id=?`).all(examId) as UnitRow[];
    const disabled = new Map([...new Set(units.map(unit => unit.dataset_id))]
      .map(id => [id, new Set(this.subjectOptions(examId,id)?.disabledModes)]));
    for (const unit of units) {
      const manifest = JSON.parse(unit.manifest_json) as CourseManifest;
      const document = JSON.parse(unit.document_json) as UnitDocument;
      for (const question of document.questions ?? []) {
        const mode = question.mode as ModeName;
        if (typeof question.id === 'string' && MODE_NAMES.includes(mode) &&
            manifest.modePlan?.[mode]?.status !== 'off' && !disabled.get(unit.dataset_id)?.has(mode)) {
          eligible.set(datasetQuestionKey(unit.dataset_id,question.id),mode);
        }
      }
    }
    let due = 0, dueCards = 0, nextDue = Infinity, nextUpcomingDue = Infinity;
    const now = Date.now();
    for (const state of history) {
      const mode = eligible.get(datasetQuestionKey(state.dataset_id,state.question_id));
      if (!mode) continue;
      const date = dueAt(state);
      nextDue = Math.min(nextDue,date);
      if (date > now) { nextUpcomingDue = Math.min(nextUpcomingDue,date); continue; }
      due++;
      if (mode === 'flashcard') dueCards++;
    }
    return {
      recent:recent ? {datasetId:recent.dataset_id,subject:recent.subject,unit:recent.unit,mode:recent.mode} : null,
      due,dueCards,nextDue:Number.isFinite(nextDue) ? new Date(nextDue).toISOString() : null,
      nextUpcomingDue:Number.isFinite(nextUpcomingDue) ? new Date(nextUpcomingDue).toISOString() : null
    };
  }
  startStudy(examId: string,options: StudyOptions={}): StudySession {
    const exam=this.exam(examId);
    const units=this.db.prepare(`SELECT u.dataset_id,u.document_json,d.revision,d.manifest_json FROM exam_subjects es
      JOIN units u ON es.dataset_id=u.dataset_id JOIN datasets d ON d.dataset_id=u.dataset_id WHERE es.exam_id=?
      AND (? IS NULL OR u.dataset_id=?) ORDER BY u.rowid`).all(examId,options.datasetId ?? null,options.datasetId ?? null) as UnitRow[];
    const manifests=new Map(units.map(row=>[row.dataset_id,JSON.parse(row.manifest_json) as CourseManifest]));
    const disabled=new Map([...manifests.keys()].map(id=>[id,new Set(this.subjectOptions(examId,id)?.disabledModes ?? [])]));
    const mock = options.mode==='mock' && options.datasetId ? manifests.get(options.datasetId)?.mocks?.find(m=>m.id===options.mockId) : undefined;
    if (options.mode==='mock' && (!mock || manifests.get(options.datasetId!)?.modePlan?.mock?.status==='off' || disabled.get(options.datasetId!)?.has('mock'))) throw new Error('선택한 모의고사를 찾을 수 없습니다.');
    const history=this.history(examId), states=new Map(history.map(r=>[datasetQuestionKey(r.dataset_id,r.question_id),r]));
    const remaining=exam.starts_at ? Date.parse(exam.starts_at)-Date.now() : Infinity;
    const finalCheck=remaining>=0 && remaining<=30*60000;
    const priorityFamilies=new Set<string>();
    const pool: Item[]=[];
    for (const row of units) {
      const course=manifests.get(row.dataset_id)!, unit=JSON.parse(row.document_json) as UnitDocument;
      for (const data of unit.questions ?? []) {
        const mode=data.mode as ModeName;
        if (typeof data.id!=='string' || !MODE_NAMES.includes(mode)) continue;
        if (!mock && (course.modePlan?.[mode]?.status==='off' || disabled.get(row.dataset_id)?.has(mode) || (options.mode && options.mode!==mode) || (options.quick && !quickModes.has(mode)) || (options.review==='questions' && mode==='flashcard'))) continue;
        const key=datasetQuestionKey(row.dataset_id,data.id), state=states.get(key);
        const family=typeof data.familyId==='string' ? datasetQuestionKey(row.dataset_id,data.familyId) : '';
        if (state?.correct===0 && family) priorityFamilies.add(family);
        if (!mock && (options.review || finalCheck) && (!state || (options.review && !finalCheck && dueAt(state)>Date.now()))) continue;
        pool.push({id:data.id,revision:row.revision,
          question:{id:data.id,datasetId:row.dataset_id,unitId:unit.id,unitTitle:unit.title,data},
          points:typeof data.importance==='number' ? data.importance : course.modePlan?.[mode]?.status==='primary' ? 1 : 0,
          family,estimate:Math.max(1,Math.min(300,Number(data.estimatedSeconds) || 45))});
      }
    }
    const limit=Number.isFinite(options.limit) ? Math.min(100,Math.max(1,Math.floor(options.limit!))) : 5;
    const rank=(i: Item)=>{
      const state=states.get(datasetQuestionKey(i.question.datasetId,i.id));
      if (state && dueAt(state)<=Date.now()) return state.card_assessment==='later' ? -1 : 0;
      if (!state && i.family && priorityFamilies.has(i.family)) return 1;
      if (state?.correct===0 || state?.card_assessment==='later') return 2;
      return state ? 4 : 3;
    };
    let selected: Item[];
    if (mock) {
      const byId=new Map(pool.map(i=>[i.id,i]));
      selected=mock.questionIds.map(id=>byId.get(id)).filter((i): i is Item=>!!i);
      if (selected.length!==mock.questionIds.length) throw new Error('모의고사의 일부 문항을 찾을 수 없습니다.');
    } else {
      const sorted=pool.map(i=>({i,random:Math.random()})).sort((a,b)=>rank(a.i)-rank(b.i) || b.i.points-a.i.points || a.random-b.random);
      selected=[];
      let budget=300;
      for (const {i} of sorted) {
        if (selected.length>=limit) break;
        if (i.estimate<=budget || options.mode==='flashcard') { selected.push(i); budget-=i.estimate; }
      }
    }
    if (!selected.length) throw new Error(finalCheck ? '시험 직전에는 학습한 문항을 복습할 수 있어요. 복습 기록이 없습니다.' : '선택한 조건에 맞는 학습 문항이 없습니다.');
    const sessionId=randomUUID(),deadline=mock ? Date.now()+mock.durationSeconds*1000 : undefined;
    const duplicateIds=new Set(selected.filter((item,i)=>selected.findIndex(other=>other.id===item.id)!==i).map(i=>i.id));
    inTransaction(this.db,()=>{
      this.db.prepare('INSERT INTO study_sessions(id,exam_id,started_at) VALUES (?,?,?)').run(sessionId,examId,nowIso());
      const insert=this.db.prepare('INSERT INTO study_items(session_id,item_id,dataset_id,question_id,unit_id,revision,item_json) VALUES (?,?,?,?,?,?,?)');
      for (const item of selected) {
        if (duplicateIds.has(item.id)) item.question.id=datasetQuestionKey(item.question.datasetId,item.id);
        insert.run(sessionId,item.question.id,item.question.datasetId,item.id,item.question.unitId,item.revision,JSON.stringify(item.question));
      }
      if (deadline) this.db.prepare('INSERT INTO study_timing(session_id,deadline,reveal) VALUES (?,?,?)').run(sessionId,deadline,mock!.reveal);
    });
    return {sessionId,questions:selected.map(i=>i.question),...(mock ? {mock,deadline} : {})};
  }
  answer(sessionId: string,questionId: string,answer: unknown): GradeResult {
    const row=this.db.prepare(`SELECT i.item_json,i.dataset_id,i.question_id,i.revision,t.deadline,t.reveal,s.finished_at,d.revision current_revision
      FROM study_items i JOIN study_sessions s ON s.id=i.session_id LEFT JOIN study_timing t ON t.session_id=s.id
      JOIN datasets d ON d.dataset_id=i.dataset_id WHERE i.session_id=? AND i.item_id=?`).get(sessionId,questionId) as
      (ItemRow & { deadline: number | null; reveal: string | null; finished_at: string | null; current_revision: number }) | undefined;
    if (!row) throw new Error('진행 중인 세션의 문항을 찾을 수 없습니다.');
    if (row.revision!==row.current_revision) throw new Error('학습 자료가 교체됐어요. 세션을 다시 시작하세요.');
    const question=JSON.parse(row.item_json) as StudyQuestion;
    let grade=gradeAnswer(question.data,answer);
    if (row.finished_at || (row.deadline && Date.now()>=row.deadline)) {
      const allowed=row.finished_at && row.reveal && row.reveal!=='never' && grade.needsSelfGrading && typeof object(answer).score==='number';
      const previous=allowed ? this.db.prepare('SELECT answer_json FROM answers WHERE session_id=? AND dataset_id=? AND question_id=?')
        .get(sessionId,row.dataset_id,row.question_id) : undefined;
      if (!previous) throw new Error(row.finished_at ? '진행 중인 세션의 문항을 찾을 수 없습니다.' : '모의고사의 제한 시간이 지났어요.');
      answer={text:JSON.parse(String(previous.answer_json)),score:object(answer).score};
      grade=gradeAnswer(question.data,answer);
    }
    this.recordAnswer(sessionId,row,answer,grade);
    return grade;
  }
  private recordAnswer(sessionId: string, row: ItemRow, answer: unknown, grade: GradeResult): void {
    this.db.prepare(`INSERT INTO answers(session_id,dataset_id,question_id,answer_json,correct,score,max_score,answered_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(session_id,dataset_id,question_id) DO UPDATE SET
      answer_json=excluded.answer_json,correct=excluded.correct,score=excluded.score,max_score=excluded.max_score,answered_at=excluded.answered_at`)
      .run(sessionId,row.dataset_id,row.question_id,JSON.stringify(answer ?? null),grade.correct===null ? null : Number(grade.correct),grade.score,grade.maxScore,nowIso());
  }
  saveMockDraft(sessionId: string, questionId: string, answer: unknown, check = false): GradeResult | null {
    return inTransaction(this.db, () => {
      const item = this.db.prepare(`SELECT i.item_json,i.revision,d.revision current_revision,t.reveal
        FROM study_items i JOIN study_sessions s ON s.id=i.session_id JOIN study_timing t ON t.session_id=s.id
        JOIN datasets d ON d.dataset_id=i.dataset_id
        WHERE i.session_id=? AND i.item_id=? AND s.finished_at IS NULL AND t.deadline>?`)
        .get(sessionId,questionId,Date.now());
      if (!item) throw new Error('답안을 저장할 수 없어요. 모의고사의 남은 시간을 확인해 주세요.');
      if (item.revision !== item.current_revision) throw new Error('학습 자료가 교체됐어요. 세션을 다시 시작하세요.');
      const draft = answer == null ? null : JSON.stringify(answer);
      this.db.prepare('UPDATE study_items SET draft_json=? WHERE session_id=? AND item_id=?').run(draft,sessionId,questionId);
      if (!check || item.reveal !== 'after_question' || draft === null) return null;
      return gradeAnswer((JSON.parse(String(item.item_json)) as StudyQuestion).data,JSON.parse(draft));
    });
  }
  submitMock(sessionId: string): MockAnswerResult[] {
    return inTransaction(this.db, () => {
      const session = this.db.prepare(`SELECT s.finished_at FROM study_timing t JOIN study_sessions s ON s.id=t.session_id
        WHERE s.id=?`).get(sessionId);
      if (!session) throw new Error('모의고사를 찾을 수 없습니다.');
      if (!session.finished_at) {
        const drafts = this.db.prepare(`SELECT i.item_json,i.dataset_id,i.question_id,i.revision,i.draft_json,d.revision current_revision
          FROM study_items i JOIN datasets d ON d.dataset_id=i.dataset_id
          WHERE i.session_id=? AND i.draft_json IS NOT NULL ORDER BY i.rowid`).all(sessionId) as MockDraftRow[];
        for (const row of drafts) {
          if (row.revision !== row.current_revision) throw new Error('학습 자료가 교체됐어요. 세션을 다시 시작하세요.');
          const answer: unknown = JSON.parse(row.draft_json);
          this.recordAnswer(sessionId,row,answer,gradeAnswer((JSON.parse(row.item_json) as StudyQuestion).data,answer));
        }
        this.finishStudy(sessionId);
      }
      const answers = this.db.prepare(`SELECT i.item_id,i.item_json,a.answer_json FROM study_items i JOIN answers a
        ON a.session_id=i.session_id AND a.dataset_id=i.dataset_id AND a.question_id=i.question_id
        WHERE i.session_id=? ORDER BY i.rowid`).all(sessionId) as MockResultRow[];
      return answers.map(row => {
        const answer: unknown = JSON.parse(row.answer_json);
        const grade = gradeAnswer((JSON.parse(row.item_json) as StudyQuestion).data,answer);
        return {questionId:row.item_id,answer,grade};
      });
    });
  }
  finishStudy(sessionId: string): void {
    inTransaction(this.db, () => {
      if (!this.db.prepare('UPDATE study_sessions SET finished_at=? WHERE id=? AND finished_at IS NULL').run(nowIso(),sessionId).changes)
        throw new Error('진행 중인 학습 세션을 찾을 수 없습니다.');
      this.db.prepare('UPDATE study_items SET draft_json=NULL WHERE session_id=? AND draft_json IS NOT NULL').run(sessionId);
    });
  }

  preferences(): Preferences {
    const row=this.db.prepare('SELECT document_json FROM preferences WHERE id=1').get();
    return row ? {...DEFAULTS,...JSON.parse(String(row.document_json))} : {...DEFAULTS};
  }
  setPreferences(p: Preferences): Preferences {
    const time = (value: string|null) => value===null || /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
    if (!['light','dark'].includes(p.theme) || !time(p.sleepStart) || !time(p.sleepEnd) || Boolean(p.sleepStart)!==Boolean(p.sleepEnd)
      || (p.reminderMinutes!==null && (!Number.isInteger(p.reminderMinutes) || p.reminderMinutes<1 || p.reminderMinutes>1440)))
      throw new Error('알림 또는 취침·기상 시각을 확인해 주세요.');
    const saved = {
      theme:p.theme,reminderMinutes:p.reminderMinutes,sleepStart:p.sleepStart,sleepEnd:p.sleepEnd,
      autoCheckUpdates:p.autoCheckUpdates === undefined ? this.preferences().autoCheckUpdates : p.autoCheckUpdates !== false
    };
    this.db.prepare('INSERT INTO preferences(id,document_json) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET document_json=excluded.document_json')
      .run(JSON.stringify(saved));
    return saved;
  }
  dueNotifications(at: Date): ExamRecord[] {
    const p=this.preferences();
    if (!p.reminderMinutes) return [];
    if (p.sleepStart && p.sleepEnd) {
      const local=[at.getHours(),at.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':');
      const asleep=p.sleepStart<p.sleepEnd ? local>=p.sleepStart && local<p.sleepEnd : local>=p.sleepStart || local<p.sleepEnd;
      if (asleep) return [];
    }
    const until=new Date(at.getTime()+p.reminderMinutes*60000).toISOString();
    const insert=this.db.prepare('INSERT OR IGNORE INTO notifications(exam_id,starts_at,reminder_minutes) VALUES (?,?,?)');
    return (this.db.prepare('SELECT * FROM exams WHERE archived=0 AND starts_at>? AND starts_at<=?').all(at.toISOString(),until) as ExamRow[])
      .filter(e=>insert.run(e.id,e.starts_at!,p.reminderMinutes!).changes!==0).map(examRecord);
  }
}
