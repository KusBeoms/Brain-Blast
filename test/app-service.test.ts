import { afterEach, describe, expect, it, vi } from 'vitest';
import AdmZip from 'adm-zip';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/services/database';
import { AppService } from '../src/services/app-service';

const temporaryDirectories: string[] = [];
const openService = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-blast-test-'));
  temporaryDirectories.push(dir);
  return { db: openDatabase(path.join(dir, 'db.sqlite')), service: null as unknown as AppService, dir };
};
function createZip(filePath: string, revision = 1, changeMcqAnswer = false): void {
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({
    datasetId: 'stats-basics', revision, subject: { name: '기초통계학' },
    unitFiles: [{ id: 'central-tendency', path: 'units/central-tendency.json' }],
    modePlan: { mcq: { status: 'primary' }, numeric: { status: 'optional' }, image: { status: 'off' } }
  })));
  zip.addFile('units/central-tendency.json', Buffer.from(JSON.stringify({
    id: 'central-tendency', title: '대표값', concepts: [{ id: 'mean', summary: '평균' }],
    questions: [
      { id: 'q-mcq', mode: 'mcq', points: 2, correctId: changeMcqAnswer ? 'a' : 'b', choices: [{ id: 'a' }, { id: 'b' }] },
      { id: 'q-numeric', mode: 'numeric', numeric: { answer: 4.5, tolerance: 0.01 } },
      { id: 'q-recall', mode: 'recall', answer: '중앙값 설명' }
    ]
  })));
  zip.writeZip(filePath);
}

afterEach(() => {
  for (const dir of temporaryDirectories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('AppService offline workflows', () => {
  it('imports and validates a course archive, then attaches it to an exam', () => {
    const { db, dir } = openService();
    const service = new AppService(db);
    const zipPath = path.join(dir, 'course.zip');
    createZip(zipPath);
    const preview = service.previewZip(zipPath);
    expect(preview.units).toEqual([{ id: 'central-tendency', title: '대표값', conceptCount: 1, questionCount: 3 }]);
    expect(service.importZip(zipPath).imported).toBe(true);
    const exam = service.createExam({ name: '기말고사', startsAt: '2026-12-20T01:00:00.000Z' });
    service.attachSubject(exam.id, 'stats-basics');
    expect(service.listSubjects()[0].questionCount).toBe(3);
    expect(service.listExams()).toHaveLength(1);
    db.close();
  });

  it('rejects same or lower revisions and malformed course data', () => {
    const { db, dir } = openService();
    const service = new AppService(db);
    const zipPath = path.join(dir, 'course.zip');
    createZip(zipPath, 2);
    service.importZip(zipPath);
    expect(() => service.importZip(zipPath)).toThrow(/큰 revision/);
    const malformed = new AdmZip();
    malformed.addFile('manifest.json', Buffer.from('{}'));
    const badPath = path.join(dir, 'bad.zip');
    malformed.writeZip(badPath);
    expect(() => service.previewZip(badPath)).toThrow(/datasetId/);
    db.close();
  });

  it('starts a study session, grades objective answers, and records self-grading answers', () => {
    const { db, dir } = openService();
    const service = new AppService(db);
    const zipPath = path.join(dir, 'course.zip');
    createZip(zipPath);
    service.importZip(zipPath);
    const exam = service.createExam({ name: '기말고사' });
    service.attachSubject(exam.id, 'stats-basics');
    const { sessionId, questions } = service.startStudy(exam.id, { limit: 3 });
    expect(questions).toHaveLength(3);
    expect(service.answer(sessionId, 'q-mcq', { choiceId: 'b' }).score).toBe(2);
    expect(service.answer(sessionId, 'q-numeric', 4.5).correct).toBe(true);
    expect(service.answer(sessionId, 'q-recall', { score: 0.5 }).needsSelfGrading).toBe(true);
    service.finishStudy(sessionId);
    expect(() => service.finishStudy(sessionId)).toThrow(/진행 중/);
    db.close();
  });

  it('keeps progress for unchanged questions and clears it when answer criteria change', () => {
    const { db, dir } = openService();
    const service = new AppService(db);
    const zipPath = path.join(dir, 'course.zip');
    createZip(zipPath);
    service.importZip(zipPath);
    const exam = service.createExam({ name: '기말고사' });
    service.attachSubject(exam.id, 'stats-basics');
    const { sessionId } = service.startStudy(exam.id, { limit: 3 });
    service.answer(sessionId, 'q-mcq', { choiceId: 'b' });
    service.answer(sessionId, 'q-numeric', 4.5);
    createZip(zipPath, 2, true);
    service.importZip(zipPath);
    const subject = service.subjectsForExam(exam.id)[0];
    expect(subject.answeredQuestions).toBe(1);
    expect(subject.correctAnswers).toBe(1);
    db.close();
  });
});

describe('Completed study workflows', () => {
  it('prioritizes cards marked for later without changing quiz accuracy', () => {
    const {db} = openService();
    vi.useFakeTimers({toFake:['Date']});
    const start = Date.now();
    try {
      const app = new AppService(db);
      const exam = app.addSample();
      const options = { mode:'flashcard', limit:3 } as const;
      const questionId = 'card-1';
      for (let round = 0; round < 3; round++) {
        const session = app.startStudy(exam.id,options);
        expect(app.answer(session.sessionId,questionId,{selfAssessment:'known'}).correct).toBeNull();
        app.finishStudy(session.sessionId);
      }
      expect(Date.parse(app.overview(exam.id).nextDue!)).toBe(start + 180 * 60_000);
      const session = app.startStudy(exam.id,options);
      expect(app.answer(session.sessionId,questionId,{selfAssessment:'later'}).correct).toBeNull();
      app.finishStudy(session.sessionId);
      expect(Date.parse(app.overview(exam.id).nextDue!)).toBe(start + 10 * 60_000);
      expect(app.subjectsForExam(exam.id)[0]).toMatchObject({answeredQuestions:1,gradedQuestions:0});
      const review = app.startStudy(exam.id,{...options,limit:1});
      expect(review.questions[0].id).toBe(questionId);
      app.finishStudy(review.sessionId);
      vi.setSystemTime(start + 10 * 60_000);
      expect(app.overview(exam.id).due).toBe(1);
      const due = app.startStudy(exam.id,{review:true});
      expect(due.questions.map(question=>question.id)).toEqual([questionId]);
      app.finishStudy(due.sessionId);
    } finally { vi.useRealTimers(); db.close(); }
  });

  it('keeps duplicate exam progress independent and confines answers to selected items', () => {
    const {db} = openService();
    try {
      const app=new AppService(db), exam=app.addSample(), subject=app.subjectsForExam(exam.id)[0];
      const copied=app.duplicateExam(exam.id,{name:'다음 시험'});
      const session=app.startStudy(exam.id,{mode:'matching',datasetId:subject.datasetId});
      expect(()=>app.answer(session.sessionId,'quiz-1',{choiceId:'b'})).toThrow(/세션의 문항/);
      expect(app.answer(session.sessionId,session.questions[0].id,[['a > 0','위로 열림'],['a < 0','아래로 열림']]).correct).toBe(true);
      expect(app.subjectsForExam(exam.id)[0].correctAnswers).toBe(1);
      expect(app.subjectsForExam(copied.id)[0].answeredQuestions).toBe(0);
    } finally {db.close();}
  });

  it('round-trips course content and retains the declared mock order', () => {
    const {db,dir} = openService();
    try {
      const app=new AppService(db), exam=app.addSample(), subject=app.subjectsForExam(exam.id)[0];
      const file=path.join(dir,'exported.zip');
      app.exportZip(subject.datasetId,file);
      const preview=app.previewZip(file);
      expect(preview.manifest.mocks?.[0].questionIds).toEqual(['quiz-1','ox-1','numeric-1']);
      expect(new AdmZip(file).getEntries().map(e=>e.entryName)).toEqual(['manifest.json','units/quadratic.json']);
      const session=app.startStudy(exam.id,{mode:'mock',mockId:'practice',datasetId:subject.datasetId});
      expect(session.questions.map(q=>q.id)).toEqual(['quiz-1','ox-1','numeric-1']);
      expect(session.deadline).toBeGreaterThan(Date.now());
      app.finishStudy(session.sessionId);
      expect(()=>app.answer(session.sessionId,'ox-1',false)).toThrow(/세션의 문항/);
    } finally {db.close();}
  });

  it('keeps editable mock drafts out of progress until submission and submits the latest answers after time expires', () => {
    const {db} = openService();
    vi.useFakeTimers({toFake:['Date']});
    try {
      const app = new AppService(db), exam = app.addSample();
      const subject = app.subjectsForExam(exam.id)[0];
      const session = app.startStudy(exam.id,{mode:'mock',mockId:'practice',datasetId:subject.datasetId});
      expect(app.saveMockDraft(session.sessionId,'numeric-1',{value:5},true)).toBeNull();
      app.saveMockDraft(session.sessionId,'numeric-1',{value:6});
      app.saveMockDraft(session.sessionId,'quiz-1',{choiceId:'b'});
      app.saveMockDraft(session.sessionId,'quiz-1',null);
      app.saveMockDraft(session.sessionId,'ox-1',false);
      expect(app.subjectsForExam(exam.id)[0].answeredQuestions).toBe(0);

      const reopened = new AppService(db);
      vi.setSystemTime(session.deadline!);
      expect(() => reopened.saveMockDraft(session.sessionId,'numeric-1',{value:5})).toThrow(/남은 시간/);
      const submitted = reopened.submitMock(session.sessionId);
      expect(submitted.map(item=>[item.questionId,item.answer,item.grade.correct])).toEqual([
        ['ox-1',false,true], ['numeric-1',{value:6},true]
      ]);
      expect(reopened.submitMock(session.sessionId)).toEqual(submitted);
      expect(reopened.subjectsForExam(exam.id)[0]).toMatchObject({answeredQuestions:2,correctAnswers:2});
      expect(db.prepare('SELECT count(*) AS count FROM study_items WHERE draft_json IS NOT NULL').get()?.count).toBe(0);
    } finally { vi.useRealTimers(); db.close(); }
  });

  it('reveals mock feedback only on request when the reveal policy allows it and restores a saved draft from backup', async () => {
    const {db,dir} = openService();
    try {
      const {saveBackup,restoreBackup} = await import('../src/services/backup');
      const app = new AppService(db), exam = app.addSample();
      const subject = app.subjectsForExam(exam.id)[0];
      const session = app.startStudy(exam.id,{mode:'mock',mockId:'practice',datasetId:subject.datasetId});
      db.prepare("UPDATE study_timing SET reveal='after_question' WHERE session_id=?").run(session.sessionId);
      expect(app.saveMockDraft(session.sessionId,'quiz-1',{choiceId:'b'})).toBeNull();
      expect(app.saveMockDraft(session.sessionId,'quiz-1',{choiceId:'b'},true)?.correct).toBe(true);
      expect(app.subjectsForExam(exam.id)[0].answeredQuestions).toBe(0);
      const file = path.join(dir,'mock-backup.sqlite3');
      await saveBackup(db,file);
      app.saveMockDraft(session.sessionId,'quiz-1',{choiceId:'a'});
      restoreBackup(db,file);
      expect(app.submitMock(session.sessionId)[0].grade.correct).toBe(true);
    } finally { db.close(); }
  });

  it('separates due flashcards from due questions and ignores modes disabled for the subject', () => {
    const {db} = openService();
    vi.useFakeTimers({toFake:['Date']});
    try {
      const app = new AppService(db), exam = app.addSample();
      const subject = app.subjectsForExam(exam.id)[0];
      const flashcards = app.startStudy(exam.id,{mode:'flashcard'});
      const cardId = flashcards.questions[0].id;
      app.answer(flashcards.sessionId,cardId,{selfAssessment:'later'});
      app.finishStudy(flashcards.sessionId);

      const mcq = app.startStudy(exam.id,{mode:'mcq'});
      vi.setSystemTime(Date.now() + 60_000);
      app.answer(mcq.sessionId,mcq.questions[0].id,{choiceId:'b'});
      app.finishStudy(mcq.sessionId);
      vi.setSystemTime(Date.now() + 9 * 60_000);
      const overview = app.overview(exam.id);
      expect(overview).toMatchObject({due:1,dueCards:1});
      expect(Date.parse(overview.nextDue!)).toBe(Date.now());
      expect(Date.parse(overview.nextUpcomingDue!)).toBe(Date.now() + 60_000);

      vi.setSystemTime(Date.now() + 60_000);
      expect(app.overview(exam.id)).toMatchObject({due:2,dueCards:1,nextUpcomingDue:null});
      const cardReview = app.startStudy(exam.id,{review:true,mode:'flashcard'});
      expect(cardReview.questions.map(question=>question.id)).toEqual([cardId]);
      app.finishStudy(cardReview.sessionId);
      const questionReview = app.startStudy(exam.id,{review:'questions'});
      expect(questionReview.questions.map(question=>question.id)).toEqual([mcq.questions[0].id]);
      app.finishStudy(questionReview.sessionId);
      app.setSubjectOptions(exam.id,subject.datasetId,{name:'',examNotes:'',disabledModes:['flashcard']});
      expect(app.overview(exam.id)).toMatchObject({due:1,dueCards:0});
    } finally { vi.useRealTimers(); db.close(); }
  });

  it('backs up and atomically restores persisted preferences and results', async () => {
    const {db,dir} = openService();
    const {saveBackup,restoreBackup}=await import('../src/services/backup');
    try {
      const app=new AppService(db), exam=app.addSample();
      app.setPreferences({theme:'dark',reminderMinutes:10,sleepStart:'01:00',sleepEnd:'06:00'});
      const session=app.startStudy(exam.id,{mode:'ordering'});
      expect(app.answer(session.sessionId,session.questions[0].id,session.questions[0].data.correctSteps).correct).toBe(true);
      app.finishStudy(session.sessionId);
      const file=path.join(dir,'backup.sqlite3');
      await saveBackup(db,file);
      app.removeExam(exam.id);
      restoreBackup(db,file);
      expect(app.preferences().theme).toBe('dark');
      expect(app.subjectsForExam(exam.id)[0].correctAnswers).toBe(1);
    } finally {db.close();}
  });
});
