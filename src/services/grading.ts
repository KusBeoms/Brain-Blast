import type { GradeResult } from '../shared/contracts';
import { object, pair, step } from './course-validation';

const normalize = (value: unknown) => String(value ?? '').trim().normalize('NFKC').toLocaleLowerCase('ko-KR');
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

export function gradeAnswer(q: Record<string, unknown>, answer: unknown): GradeResult {
  const maxScore = finite(q.points) && q.points > 0 ? q.points : 1;
  const result = (correct: boolean, feedback = correct ? '정답입니다.' : '정답을 확인하세요.'): GradeResult =>
    ({ correct,score:correct ? maxScore : 0,maxScore,feedback,needsSelfGrading:false });
  const a = object(answer);
  switch (q.mode) {
    case 'mcq': {
      const reason = list(q.choices).map(object).find(choice=>choice.id===a.choiceId)?.reason;
      return result(typeof a.choiceId==='string' && a.choiceId===q.correctId,typeof reason==='string' ? reason : undefined);
    }
    case 'ox': return result(typeof answer==='boolean' && answer===q.correct,typeof q.corrected==='string' ? q.corrected : undefined);
    case 'flashcard':
      if (a.selfAssessment === 'known' || a.selfAssessment === 'later' || a.reviewed === true) {
        const feedback = a.selfAssessment === 'known' ? '알고 있는 카드로 기록했어요.'
          : a.selfAssessment === 'later' ? '나중에 다시 볼 카드로 기록했어요.' : '카드를 확인했어요.';
        return { correct:null,score:null,maxScore,feedback,needsSelfGrading:false };
      }
      return result(list(q.accepted).some(value=>normalize(value)===normalize(a.text ?? answer)));
    case 'cloze':
    case 'image': return result(list(q.accepted).some(value=>normalize(value)===normalize(a.text ?? answer)));
    case 'numeric': {
      const input = a.value ?? answer, n = object(q.numeric);
      const number = typeof input==='string' && input.trim() ? Number(input) : input;
      const target=n.answer ?? q.numericAnswer;
      return result(finite(number) && finite(target) && Math.abs(number-target)<=Number(n.tolerance ?? 0)+Number.EPSILON*Math.max(1,Math.abs(target))*4);
    }
    case 'matching': {
      const expected=list(q.pairs).map(pair), submitted=list(answer).map(pair);
      const submittedMap=new Map(submitted);
      return result(submitted.length===expected.length && submittedMap.size===expected.length && expected.every(([l,r])=>submittedMap.get(l)===r));
    }
    case 'ordering': {
      const expected=list(q.correctSteps).map(step);
      return result(Array.isArray(answer) && answer.length===expected.length && answer.every((s,i)=>s===expected[i]));
    }
    default: {
      const score=finite(a.score) ? Math.max(0,Math.min(maxScore,a.score)) : null;
      return { correct:score===null ? null : score===maxScore,score,maxScore,feedback:'모범 답안과 채점 기준을 확인하세요.',needsSelfGrading:true };
    }
  }
}
