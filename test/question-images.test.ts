import AdmZip from 'adm-zip';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CourseImporter, inspectCourseZip } from '../src/services/course-importer';
import { openDatabase } from '../src/services/database';

const temporaryDirectories: string[] = [];
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a/QAAAAASUVORK5CYII=', 'base64');
const picture = { file: 'assets/graph.png', alt: 'y축에 표시된 점' };

function temporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-blast-images-'));
  temporaryDirectories.push(directory);
  return directory;
}

function courseZip(directory: string, revision: number, images: unknown = [picture], bytes = pixel): string {
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({
    datasetId: 'test-images', revision, subject: { name: '그림 문제' },
    unitFiles: [{ id: 'graphs', path: 'units/graphs.json' }]
  })));
  zip.addFile('units/graphs.json', Buffer.from(JSON.stringify({
    id: 'graphs', title: '그래프', questions: [
      { id: 'card', mode: 'flashcard', prompt: '점의 위치는?', accepted: ['원점'], images },
      { id: 'quiz', mode: 'mcq', prompt: '점의 위치는?', choices: [{ id: 'a' }, { id: 'b' }], correctId: 'a', images: [picture, picture] },
      { id: 'masked', mode: 'image', prompt: '가려진 글자는?', file: 'assets/graph.png',
        alt: '그래프', accepted: ['x'], region: { x: 0, y: 0, w: 0.2, h: 0.2 } },
      { id: 'plain', mode: 'numeric', prompt: '2+2는?', numeric: { answer: 4, tolerance: 0 } }
    ]
  })));
  zip.addFile(picture.file, bytes);
  const filename = path.join(directory, `images-${revision}.zip`);
  zip.writeZip(filename);
  return filename;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe('문항의 이미지 첨부', () => {
  it('accepts local attachments on cards and quizzes alongside masked images', () => {
    const course = inspectCourseZip(courseZip(temporaryDirectory(), 1));
    expect(course.assets.map(asset => asset.path)).toEqual([picture.file]);
    expect(course.unitDocuments[0].questions?.map(question => question.images))
      .toEqual([[picture], [picture, picture], undefined, undefined]);
  });

  it.each([
    [{ file: picture.file, alt: '그래프' }, /images는/],
    [[{ file: 'assets/missing.png', alt: '그래프' }], /파일 경로/],
    [[{ file: 'https://example.test/graph.png', alt: '그래프' }], /파일 경로/],
    [[{ file: picture.file, alt: '  ' }], /대체 설명/]
  ])('rejects malformed or unavailable attachments', (images, message) => {
    expect(() => inspectCourseZip(courseZip(temporaryDirectory(), 1, images))).toThrow(message);
  });

  it('resets only results for questions whose referenced image changes', () => {
    const directory = temporaryDirectory();
    const db = openDatabase(path.join(directory, 'test.sqlite'));
    try {
      const importer = new CourseImporter(db);
      importer.import(courseZip(directory, 1));
      db.exec(`INSERT INTO exams (id,name,created_at,updated_at) VALUES ('exam','시험','today','today');
        INSERT INTO study_sessions (id,exam_id,started_at) VALUES ('session','exam','today');`);
      const answer = db.prepare(`INSERT INTO answers(session_id,dataset_id,question_id,answer_json,max_score,answered_at)
        VALUES ('session','test-images',?,'null',1,'today')`);
      for (const id of ['card','quiz','masked','plain']) answer.run(id);

      importer.import(courseZip(directory, 2));
      expect(db.prepare('SELECT count(*) AS count FROM answers').get()?.count).toBe(4);

      const replacement = Buffer.concat([pixel, Buffer.from('changed')]);
      importer.import(courseZip(directory, 3, [picture], replacement));
      expect(db.prepare('SELECT question_id FROM answers').all().map(row => row.question_id)).toEqual(['plain']);
    } finally {
      db.close();
    }
  });
});
