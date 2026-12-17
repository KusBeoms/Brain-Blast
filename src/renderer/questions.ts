import type { GradeResult, ModeName, StudyQuestion } from '../shared/contracts';
import { action, arr, esc, icon, iconButton, obj, shuffle, str } from './ui.js';

export function answerText(question: Record<string, unknown>): string {
  const correct = arr(question.choices).map(obj).find(choice => choice.id === question.correctId);
  const numeric = obj(question.numeric);
  if (correct) return str(correct.text ?? correct.label ?? correct.id);
  if (typeof question.correct === 'boolean') return question.correct ? 'O' : 'X';
  if (question.mode === 'matching') return arr(question.pairs).map(pair => { const p = pairValues(pair); return p.join(' → '); }).join('\n');
  if (question.mode === 'ordering') return arr(question.correctSteps).map(stepText).join(' → ');
  if (question.mode === 'compare') {
    return arr(question.rows ?? question.criteria).map(row => { const r = obj(row); return [str(r.label ?? r.criterion ?? r.name), ...arr(r.cells ?? r.answers).map(stepText)].join(' · '); }).join('\n') || str(question.modelAnswer ?? question.answer);
  }
  return str(arr(question.accepted)[0] ?? question.modelAnswer ?? question.answer ?? question.finalAnswer ?? numeric.answer ?? question.numericAnswer);
}
export function explanation(question: Record<string, unknown>): string {
  return str(question.explanation ?? question.solution ?? question.corrected ?? question.feedback) ||
    arr(question.solution).map(stepText).filter(Boolean).join('\n');
}
export function stepText(step: unknown): string {
  const record = obj(step);
  return str(record.text ?? record.action ?? record.label ?? record.answer ?? record.value ?? step);
}
export function pairValues(pair: unknown): [string, string] {
  if (Array.isArray(pair)) return [str(pair[0]), str(pair[1])];
  const p = obj(pair);
  return [str(p.left ?? p.term), str(p.right ?? p.match)];
}

export interface QuestionState {
  grade?: GradeResult;
  choice?: unknown;
  formAnswer?: unknown;
  steps: number;
  finished: boolean;
  ordered: number[];
  rightMatches: string[];
  draftSaved?: boolean;
  draftError?: boolean;
  cardAssessment?: 'known' | 'later';
}

const submit = '<button type="submit" class="button primary">제출</button>';

export function questionInput(question: StudyQuestion, state: QuestionState, mock = false, canCheck = false): string {
  const q = question.data, mode = q.mode as ModeName;
  const locked = state.finished || (!mock && state.grade !== undefined);
  if (mode === 'mcq' || mode === 'ox') {
    const choices = mode === 'ox' ? [{ id: 'true', text: 'O · 맞아요' }, { id: 'false', text: 'X · 틀려요' }] :
      arr(q.choices).map(obj).map(c => ({ id: str(c.id), text: str(c.text ?? c.label ?? c.id) }));
    const correct = mode === 'ox' ? String(q.correct) : q.correctId;
    const selected = mode === 'ox' ? String(state.choice) : obj(state.choice).choiceId;
    return `<div class="options">${choices.map((choice, i) => {
      const showCorrect = state.grade && choice.id === correct;
      const showWrong = state.grade && !state.grade.correct && choice.id === selected;
      const chosen = choice.id === selected;
      return `<button type="button" class="choice action-row ${showCorrect ? 'correct' : showWrong ? 'wrong' : chosen ? 'selected' : ''}" data-action="choose-answer" data-value="${esc(choice.id)}" aria-pressed="${chosen}" ${locked ? 'disabled' : ''}><span class="choice-index">${i+1}</span>${esc(choice.text)}${showCorrect ? icon('checkQuiz') : ''}</button>`;
    }).join('')}</div>`;
  }
  const freeze = locked ? 'disabled' : '';
  const submitButton = locked || (mock && !canCheck && mode !== 'ordering') ? '' : mock ?
    `<button type="submit" class="button">${canCheck ? '답안 확인' : '이 순서로 답하기'}</button>` : submit;
  const current = str(obj(state.formAnswer).text ?? obj(state.formAnswer).value ?? state.formAnswer);
  if (mode === 'numeric' || mode === 'cloze' || mode === 'flashcard' || mode === 'image') {
    const numeric = mode === 'numeric';
    const unit = str(obj(q.numeric).unit ?? q.unit);
    const picture = mode === 'image' ? `<div class="image-question"><img id="study-image" alt="${esc(q.alt ?? q.altText ?? '문제 그림')}"><canvas id="image-mask" aria-hidden="true"></canvas></div>` : '';
    const inputType = numeric ? mock ? 'inputmode="decimal"' : 'type="number" step="any"' : '';
    return `<form class="answer-form" data-form="answer">${picture}<div class="inline"><input name="value" aria-label="답안" placeholder="답안을 입력하세요" value="${esc(current)}" required ${inputType} ${freeze}>${esc(unit)}${submitButton}</div></form>`;
  }
  if (mode === 'matching') {
    const pairs = arr(q.pairs).map(pairValues);
    const submitted = arr(state.formAnswer).map(pairValues);
    return `<form class="answer-form" data-form="answer">${pairs.map(([left], i) =>
      `<label class="inline"><span>${esc(left)}</span><select name="match" required ${freeze}><option value="">연결할 답 선택</option>${state.rightMatches.map(right => `<option ${submitted[i]?.[1] === right ? 'selected' : ''} value="${esc(right)}">${esc(right)}</option>`).join('')}</select></label>`).join('')}${submitButton}</form>`;
  }
  if (mode === 'ordering') {
    const steps = arr(q.correctSteps).map(stepText);
    return `<form class="answer-form" data-form="answer"><ol>${state.ordered.map((index, i) =>
      `<li class="worked-step"><span>${esc(steps[index])}</span> ${locked ? '' : [
        iconButton('up', '위로', 'order-up', '', `data-index="${i}" ${i === 0 ? 'disabled' : ''}`),
        iconButton('down', '아래로', 'order-down', '', `data-index="${i}" ${i === steps.length - 1 ? 'disabled' : ''}`)
      ].join(' ')}</li>`).join('')}</ol>${submitButton}</form>`;
  }
  if (mode === 'worked') {
    const steps = arr(q.steps ?? q.solution);
    return `<div class="answer-form">${steps.slice(0, state.finished ? steps.length : state.steps).map((step, i) =>
      `<div class="worked-step"><b>${i + 1}. ${esc(stepText(step))}</b><p class="muted">${esc(obj(step).reason)}</p></div>`).join('')}${!state.finished && state.steps < steps.length ?
      action('다음 단계', 'worked-step', 'button primary') : `<form data-form="answer"><textarea name="value" aria-label="확인 답안" placeholder="풀이 결과를 적어 보세요" ${freeze}>${esc(current)}</textarea>${submitButton}</form>`}</div>`;
  }
  const rows = mode === 'compare' ? arr(q.rows ?? q.criteria) : [];
  const targets = arr(q.targets);
  return `<form class="answer-form" data-form="answer">${rows.length && targets.length ?
    `<table class="compare-table"><thead><tr><th>비교 기준</th>${targets.map(target => `<th>${esc(stepText(target))}</th>`).join('')}</tr></thead><tbody>${rows.map((row, i) => {
      const r = obj(row);
      return `<tr><th>${esc(r.label ?? r.criterion ?? r.name)}</th>${targets.map((target, j) =>
        `<td><input name="cell" required aria-label="${esc(r.label ?? r.criterion)} · ${esc(stepText(target))}" value="${esc(arr(state.formAnswer)[i * targets.length + j])}" ${freeze}></td>`).join('')}</tr>`;
    }).join('')}</tbody></table>` :
    `<textarea name="value" aria-label="답안" placeholder="답안을 입력하세요" required ${freeze}>${esc(current)}</textarea>`}${submitButton}</form>`;
}

export function feedbackFor(question: StudyQuestion, state: QuestionState, next: boolean, review = false, canScore = true): string {
  const g = state.grade;
  if (!g) return '';
  const q = question.data;
  const feedback = g.correct === true ? '정답이에요!' : g.correct === false ? '정답을 확인해 보세요.' : canScore ? '직접 채점해 보세요.' : '모범 답안을 확인해 보세요.';
  const choiceReason = arr(q.choices).map(obj).find(c => c.id === obj(state.choice).choiceId)?.reason;
  const details = [g.correct === false || g.needsSelfGrading ? answerText(q) : '', str(choiceReason), explanation(q) || g.feedback].filter(Boolean);
  const rubric = g.needsSelfGrading ? arr(q.rubric ?? q.criteria).map(entry => {
    const item = obj(entry);
    return [str(item.label ?? item.criterion ?? item.text ?? entry), str(item.points) && `(${str(item.points)}점)`].filter(Boolean).join(' ');
  }).filter(Boolean) : [];
  return `<div class="feedback ${g.correct === true ? 'is-correct' : ''}">
    <div><h3 tabindex="-1" data-feedback>${feedback}</h3>${details.map(line => `<p class="preserve">${esc(line)}</p>`).join('')}
    ${rubric.length ? `<ul>${rubric.map(line => `<li>${esc(line)}</li>`).join('')}</ul>` : ''}
    ${canScore && g.needsSelfGrading && g.score === null ? `<form data-form="score" class="inline"><input type="number" aria-label="획득 점수" name="score" min="0" max="${g.maxScore}" step="any" required><span>/ ${g.maxScore}점</span>${submit}</form>` : ''}</div>
    ${review || (g.needsSelfGrading && g.score === null) ? '' : action(next ? '다음 문항' : '결과 보기', 'next-question', 'button primary')}</div>`;
}

export function initialQuestionState(question: StudyQuestion): QuestionState {
  const q = question.data;
  const indexes = arr(q.correctSteps).map((_, index) => index);
  const order = shuffle(indexes);
  if (order.length > 1 && order.every((item, i) => item === i)) order.push(order.shift()!);
  return { steps: 0, finished: false, ordered: order, rightMatches: shuffle(arr(q.pairs).map(pair => pairValues(pair)[1])) };
}
