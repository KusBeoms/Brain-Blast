import { createHash } from 'node:crypto';
import type { CourseManifest, MockExam, ModeName, UnitDocument } from '../shared/contracts';
import { MODE_NAMES } from '../shared/contracts';
import type { ParsedCourse } from './course-importer';

export const object = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {};
const array = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bad = (label: string, message: string): never => { throw new Error(`과목 ZIP 검사 실패: ${label} · ${message}`); };
export const step = (v: unknown) => {
  const r = object(v);
  return String(r.text ?? r.action ?? r.label ?? r.answer ?? r.value ?? v ?? '');
};
export const pair = (v: unknown): [unknown,unknown] => Array.isArray(v) ? [v[0],v[1]] : [object(v).left ?? object(v).term,object(v).right ?? object(v).match];

export function parseMock(value: unknown, index: number): MockExam {
  const m = object(value);
  const time = m.durationSeconds ?? m.timeLimitSeconds;
  const reveal = m.reveal ?? m.explanations ?? 'after_submit';
  if (!nonempty(m.id) || !Array.isArray(m.questionIds) || !m.questionIds.length ||
      m.questionIds.some(id=>!nonempty(id)) || new Set(m.questionIds).size!==m.questionIds.length ||
      !finite(time) || !Number.isInteger(time) || time < 1 || time > 86400 || !['after_submit','after_question','never'].includes(String(reveal))) {
    return bad(`manifest.json mocks[${index}]`,'모의고사 ID, 고유 문항 목록, 제한 시간과 해설 공개 시점을 확인하세요.');
  }
  return { ...m, id:m.id,title:nonempty(m.title)?m.title:m.id,questionIds:m.questionIds,durationSeconds:time,reveal:reveal as MockExam['reveal'] };
}

export function imagePath(q: Record<string, unknown>): string {
  const ref = q.file ?? q.asset ?? q.imagePath;
  return typeof ref === 'string' ? ref : '';
}

export function questionImagePaths(q: Record<string, unknown>): string[] {
  return [imagePath(q), ...array(q.images).map(ref => object(ref).file)].filter(nonempty);
}

export function isImage(data: Buffer, mime: string): boolean {
  if (mime === 'image/png') return data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (mime === 'image/jpeg') return data.length > 3 && data[0]===255 && data[1]===216 && data[2]===255;
  return mime === 'image/webp' && data.subarray(0,4).toString()==='RIFF' && data.subarray(8,12).toString()==='WEBP';
}

function validateQuestion(q: Record<string,unknown>, label: string, assets: Set<string>): void {
  const accepted = () => array(q.accepted).length > 0 && array(q.accepted).every(nonempty);
  const mode = q.mode as ModeName;
  if (!MODE_NAMES.includes(mode) || mode === 'summary' || mode === 'mock') bad(label,'유효한 문항 mode가 필요합니다.');
  if (q.points !== undefined && (!finite(q.points) || q.points <= 0)) bad(label,'배점은 0보다 커야 합니다.');
  if (q.images !== undefined) {
    if (!Array.isArray(q.images)) bad(label,'images는 그림 파일과 대체 설명을 담은 배열이어야 합니다.');
    for (const [index, value] of array(q.images).entries()) {
      const { file, alt } = object(value);
      const ref = `${label} / images[${index}]`;
      if (!nonempty(file) || !file.startsWith('assets/') || !assets.has(file)) {
        bad(ref,'ZIP의 assets 안에 있는 PNG·JPEG·WebP 파일 경로를 file에 넣어 주세요.');
      }
      if (!nonempty(alt)) bad(ref,'그림의 대체 설명을 alt에 넣어 주세요.');
    }
  }
  switch (mode) {
    case 'mcq': {
      const ids = array(q.choices).map(c=>object(c).id);
      if (ids.length<2 || !ids.every(nonempty) || new Set(ids).size!==ids.length || !nonempty(q.correctId) || !ids.includes(q.correctId)) bad(label,'선택지 ID 또는 정답 ID가 올바르지 않습니다.');
      break;
    }
    case 'ox': if (typeof q.correct!=='boolean') bad(label,'OX 정답은 참 또는 거짓이어야 합니다.'); break;
    case 'cloze':
      if (!nonempty(q.prompt) || (q.prompt.match(/___/g) ?? []).length !== 1) bad(label,'문제에 빈칸 ___ 하나를 넣어 주세요.');
      if (!accepted()) bad(label,'인정 답안 accepted가 필요합니다.');
      break;
    case 'flashcard': if (!accepted()) bad(label,'인정 답안 accepted가 필요합니다.'); break;
    case 'image': {
      const region = object(q.region ?? q.mask ?? q);
      const [x,y,w,h] = [region.x,region.y,region.w,region.h];
      if (!assets.has(imagePath(q)) || !nonempty(q.alt ?? q.altText) || !accepted() ||
          !finite(x) || !finite(y) || !finite(w) || !finite(h) || x<0 || y<0 || w<=0 || h<=0 || x+w>1.000001 || y+h>1.000001)
        bad(label,'그림, 대체 설명, 인정 답안, 또는 가림 좌표가 올바르지 않습니다.');
      break;
    }
    case 'numeric': {
      const n = object(q.numeric), target = n.answer ?? q.numericAnswer;
      if (!finite(target) || (q.numeric!==undefined && (!finite(n.tolerance) || n.tolerance<0))) bad(label,'숫자 정답과 0 이상의 허용 오차를 확인하세요.');
      break;
    }
    case 'matching': {
      const pairs = array(q.pairs).map(pair);
      if (pairs.length<2 || pairs.some(p=>!p.every(nonempty)) || [0,1].some(i=>new Set(pairs.map(p=>p[i])).size!==pairs.length))
        bad(label,'중복 없는 매칭 쌍이 두 개 이상 필요합니다.');
      break;
    }
    case 'ordering': {
      const steps = array(q.correctSteps).map(step);
      if (steps.length<2 || !steps.every(nonempty) || new Set(steps).size!==steps.length) bad(label,'순서 배열의 정답 단계가 비어 있거나 중복됩니다.');
      break;
    }
    case 'recall':
      if (!nonempty(q.modelAnswer ?? q.answer)) bad(label,'서술형 모범 답안이 필요합니다.');
      if (Array.isArray(q.rubric) && q.rubric.length) {
        const points=q.rubric.map(r=>object(r).points);
        if (!points.every(v=>finite(v)&&v>=0) || Math.abs(points.reduce<number>((sum,v)=>sum+Number(v),0)-Number(q.points ?? 1))>1e-6)
          bad(label,'채점 기준 점수 합계가 문항 배점과 달라요.');
      }
      break;
    case 'compare': {
      const rows = array(q.rows ?? q.criteria);
      const targets = array(q.targets);
      if (targets.length < 2 || !rows.length || rows.some(r=>array(object(r).cells ?? object(r).answers).length!==targets.length))
        bad(label,'비교 대상과 기준별 정답 셀을 확인하세요.');
      break;
    }
    case 'worked':
      if (!array(q.steps ?? q.solution).length || !nonempty(q.finalAnswer ?? q.answer)) bad(label,'단계별 풀이와 최종 정답이 필요합니다.');
      break;
  }
}

export function validateContents(manifest: CourseManifest, units: UnitDocument[], assets: Set<string>, warnings: string[]): void {
  const concepts = new Map<string, Record<string,unknown>>();
  const questions = new Map<string, Record<string,unknown>>();
  const available = new Set<ModeName>();
  for (const u of units) {
    for (const key of ['concepts','questions'] as const) {
      if (u[key] !== undefined && !Array.isArray(u[key])) bad(u.id,`${key}는 배열이어야 합니다.`);
    }
    for (const c of u.concepts ?? []) {
      if (!nonempty(c?.id) || concepts.has(c.id)) bad(u.id,'개념 ID가 없거나 중복돼요.');
      concepts.set(String(c.id),c);
      if (nonempty(c.summary)) available.add('summary');
    }
    for (const q of u.questions ?? []) {
      validateQuestion(q,`${u.id} / ${q.id}`,assets);
      questions.set(String(q.id),q);
      available.add(q.mode as ModeName);
    }
  }
  for (const [id,q] of questions) {
    for (const ref of array(q.conceptIds ?? (q.conceptId ? [q.conceptId] : []))) {
      if (!concepts.has(String(ref))) bad(id,`연결 개념 ${String(ref)}을 찾을 수 없습니다.`);
    }
  }
  const visited = new Set<string>(), stack = new Set<string>();
  function prerequisites(id: string): void {
    if (stack.has(id)) bad(id,'선수 개념 연결이 순환합니다.');
    if (visited.has(id)) return;
    const c = concepts.get(id);
    if (!c) return bad(id,'연결한 선수 개념을 찾을 수 없습니다.');
    stack.add(id);
    for (const ref of array(c.prerequisiteIds)) prerequisites(String(ref));
    for (const ref of array(c.relatedConceptIds ?? c.confusableConceptIds)) if (!concepts.has(String(ref))) bad(id,`연결 개념 ${String(ref)}을 찾을 수 없습니다.`);
    stack.delete(id);
    visited.add(id);
  }
  for (const id of concepts.keys()) prerequisites(id);
  const mockIds = new Set<string>();
  for (const mock of manifest.mocks ?? []) {
    if (mockIds.has(mock.id)) bad(mock.id,'모의고사 ID가 중복돼요.');
    for (const id of mock.questionIds) if (!questions.has(id)) bad(mock.id,`문항 ${id}을 찾을 수 없습니다.`);
    mockIds.add(mock.id);
    available.add('mock');
  }
  for (const mode of MODE_NAMES) {
    const plan=manifest.modePlan?.[mode];
    if (plan && plan.status!=='off' && !available.has(mode)) warnings.push(`${mode} 모드에 연결된 학습 자료가 없습니다.`);
  }
}

export function legacyCourse(raw: unknown): ParsedCourse {
  const data = object(raw);
  const cards = Array.isArray(raw) ? raw : data.cards;
  if (!Array.isArray(cards) || !cards.length) return bad('1.0 JSON','cards 배열을 찾을 수 없습니다.');
  const name = String(data.name ?? data.title ?? data.subject ?? '가져온 플래시카드');
  const hash = createHash('sha256').update(JSON.stringify(raw)).digest('hex').slice(0,20);
  const questions = cards.map((row,index) => {
    const card = object(row);
    const prompt = card.front ?? card.question ?? card.prompt;
    const back = card.back ?? card.answer ?? card.accepted;
    const accepted = (Array.isArray(back) ? back : [back]).filter(nonempty);
    if (!nonempty(prompt) || !accepted.length) bad(`1.0 카드 ${index+1}`,'질문과 정답을 확인하세요.');
    return { id:`card-${index+1}`,mode:'flashcard',prompt,accepted,...(nonempty(card.explanation)?{explanation:card.explanation}:{}) };
  });
  const manifest: CourseManifest = {
    datasetId:`legacy-${hash}`,revision:1,subject:{name},unitFiles:[{id:'cards',path:'units/cards.json'}],
    modePlan:{flashcard:{status:'primary',reason:'1.0 카드 자료'}}
  };
  return {
    manifest,units:[{id:'cards',title:name,conceptCount:0,questionCount:questions.length}],assetCount:0,
    warnings:['1.0 카드를 플래시카드로 변환했습니다.'],assets:[],unitDocuments:[{id:'cards',title:name,questions}]
  };
}
