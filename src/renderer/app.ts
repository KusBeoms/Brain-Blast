import type {
  CourseDetails, ExamRecord, ExamSubjectSummary, ImportPreview, ModeName, Preferences, StudyOptions, StudyOverview, StudySession, UpdateStatus
} from '../shared/contracts';
import { action, arr, clock, esc, examDate, icon, iconButton, modeNames, modes, obj, remaining, str } from './ui.js';
import { answerText, explanation, feedbackFor, initialQuestionState, pairValues, questionInput, stepText } from './questions.js';
import type { QuestionState } from './questions.js';
import { questionImages, populateQuestionImages } from './question-images.js';

const api = window.brainBlast;
const view = document.querySelector<HTMLElement>('#view')!;
const overlays = document.querySelector<HTMLElement>('#overlays')!;
const modal = document.querySelector<HTMLDialogElement>('#modal')!;
const status = document.querySelector<HTMLElement>('#status')!;
const leftButton = document.querySelector<HTMLButtonElement>('#exam-toggle')!;
const rightButton = document.querySelector<HTMLButtonElement>('#study-toggle')!;

let preferences: Preferences = { theme: 'light', reminderMinutes: null, sleepStart: null, sleepEnd: null };
let updateStatus: UpdateStatus | undefined;
let exams: ExamRecord[] = [];
let subjects = new Map<string, ExamSubjectSummary[]>();
let selectedExamId = '';
let selectedDatasetId = '';
let details: CourseDetails | null = null;
let overview: StudyOverview | null = null;
type Page = 'home' | 'flashcard' | 'quiz' | 'summary' | 'settings' | 'complete';
type Side = 'left' | 'right';
let page: Page = 'home';
let settingsBack: Page = 'home';
let drawer: Side | null = null;
let drawerMotion = '';
let drawerFocus: HTMLElement | null = null;
let showArchived = false;
let search = '';
let study: StudySession | null = null;
let studyFinished = false;
let mockTimeoutRequested = false;
let studyOptions: StudyOptions = {};
let questionStates: QuestionState[] = [];
let questionIndex = 0;
let summaryIndex = 0;
const cardRoundSize = 20;
let cardRound = 1;
let cardRoundItems: number[] = [];
let cardBack = false;
let cardMotion = '';
let finished = 0;
let mockSolution = false;
let pausedPage: 'quiz' | 'flashcard' | null = null;
let imageUrl: string | undefined;
let statusTimeout: number;
const mockWrites = new Map<QuestionState, Promise<void>>();
let importingFor = '';
let replacing = '';
let pendingZip: { path: string; preview: ImportPreview } | undefined;
let pendingMockExit: HTMLElement | null = null;
let busy = false;
let dragStart: { x: number; y: number; target: string } | null = null;
let suppressClickUntil = 0;

const currentExam = () => exams.find(e => e.id === selectedExamId);
const currentSubjects = () => subjects.get(selectedExamId) ?? [];
const currentSubject = () => currentSubjects().find(s => s.datasetId === selectedDatasetId);
const currentQuestion = () => study?.questions[questionIndex];
const currentState = () => questionStates[questionIndex];
const dark = () => preferences.theme === 'dark';
const labels = (q: Record<string, unknown>) => str(q.topic ?? q.conceptName);
const summaryItems = () => (details?.units ?? []).flatMap(unit =>
  (unit.concepts ?? []).map(concept => ({ concept, unit: unit.title }))
);

function notify(message: unknown): void {
  status.textContent = message instanceof Error ? message.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : str(message);
  window.clearTimeout(statusTimeout);
  statusTimeout = window.setTimeout(() => { status.textContent = ''; }, 5100);
}

async function run(work: () => void | Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  try { await work(); } catch (error) { notify(error); } finally { busy = false; }
}

async function refresh(): Promise<void> {
  exams = await api.exams.list();
  subjects = new Map(await Promise.all(exams.map(async e => [e.id, await api.exams.subjects(e.id)] as const)));
  if (!currentExam()) selectedExamId = exams.find(e => !e.archived)?.id ?? '';
  if (!currentSubject()) selectedDatasetId = currentSubjects()[0]?.datasetId ?? '';
  [details, overview] = await Promise.all([
    selectedDatasetId ? api.subjects.details(selectedDatasetId,selectedExamId) : Promise.resolve(null),
    selectedExamId ? api.study.overview(selectedExamId) : Promise.resolve(null)
  ]);
}

function setDrawer(side: Side | null, source = ''): void {
  const previous = drawer;
  if (!previous && side) drawerFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  drawer = side === previous ? null : side;
  drawerMotion = previous && drawer ? 'swap' : source;
  renderDrawer();
  if (drawer) overlays.querySelector<HTMLElement>('[data-action="close-drawer"]:not(.shade)')?.focus();
  else if (previous) {
    drawerFocus?.focus();
    drawerFocus = null;
  }
}

function paintHeader(): void {
  document.documentElement.dataset.theme = preferences.theme;
  leftButton.innerHTML = `${icon(dark() ? 'leftDark' : 'left')}<span>시험과 과목</span>`;
  rightButton.innerHTML = `<span>학습 방법</span>${icon(dark() ? 'rightDark' : 'right')}`;
  leftButton.setAttribute('aria-expanded', String(drawer === 'left'));
  rightButton.setAttribute('aria-expanded', String(drawer === 'right'));
}

function examCountdown(startsAt: string | null | undefined): string {
  if (!startsAt) return '일정 미정';
  const seconds = Math.ceil((Date.parse(startsAt) - Date.now()) / 1000);
  if (seconds <= 0) return '시험 시작 시간이 지났어요';
  const days = Math.floor(seconds / 86400);
  return `${days ? `${days}일 ` : ''}${clock(seconds % 86400)}`;
}

function countdownClock(): string {
  const positions = [[139.6,82.92],[165.09,94.81],[181.22,117.85],[183.68,145.87],[171.79,171.37],[148.75,187.5],[120.72,189.96],[95.23,178.07],[79.09,155.03],[76.64,127],[88.53,101.51],[111.57,85.37]];
  return `<div class="countdown-clock"><div class="stopwatch" aria-hidden="true">
    ${icon('orbit', 'stopwatch-orbit')}${icon(dark() ? 'clockDark' : 'clock', 'stopwatch-face')}
    <span class="dial-numbers" aria-hidden="true">${positions.map(([x,y], i) => `<span data-x="${x}" data-y="${y}">${i * 5 || 60}</span>`).join('')}</span>
    </div><span class="time-label">시험까지 남은 시간</span>
    <strong id="exam-countdown" role="timer" aria-label="시험까지 남은 시간">${examCountdown(currentExam()?.startsAt)}</strong></div>`;
}

function reviewActions(): string {
  const dueCards = overview?.dueCards ?? 0;
  const dueQuestions = (overview?.due ?? 0) - dueCards;
  return `${dueCards ? action(`카드 복습 ${dueCards}장`, 'due-cards', 'button') : ''}
    ${dueQuestions ? action(`문제 복습 ${dueQuestions}개`, 'due-study', 'button') : ''}
    ${overview?.recent ? action('최근 학습 다시 보기', 'recent-study', 'text-button') : ''}`;
}

function dashboard(): string {
  const e = currentExam();
  const [correct, answered, total, graded] = currentSubjects().reduce(([a,b,c,d], s) =>
    [a + s.correctAnswers, b + s.answeredQuestions, c + s.questionCount, d + s.gradedQuestions], [0,0,0,0]);
  const understanding = graded ? Math.round(correct / graded * 100) : null;
  const subject = currentSubject();
  return `<section class="page dashboard">
    <div class="heading"><h1>시험 준비 현황</h1></div>
    <div class="hero"><div class="hero-copy">
    <h2>${esc(e?.name ?? '다가오는 시험이 없어요')}</h2>
    <div class="date">${icon(dark() ? 'calendarDark' : 'calendar')} ${e ? esc(examDate(e.startsAt,true)) : '시험과 과목을 추가해 학습을 시작하세요.'}</div>
    ${subject ? `<p class="hero-subject">${esc(subject.name)}</p>` : ''}
    <div class="hero-actions tools">${e ? pausedPage ? action('이어서 학습', 'continue-study', 'button primary') : subject ?
      action('학습 시작', 'open-study-modes', 'button primary') : action('과목 추가', 'add-subject', 'button primary', `data-id="${esc(e.id)}"`) :
      `${action('새 시험', 'new-exam', 'button primary')}${action('예시 과목 열기', 'sample')}`}</div>
    </div>${countdownClock()}</div>
    <div class="metrics">
      <section class="metric"><div class="metric-name">${icon(dark() ? 'targetDark' : 'target')} 현재 이해도</div>
      ${understanding === null ? '<p class="metric-empty muted">채점 기록 없음</p>' : `<div class="metric-count"><b>${understanding}%</b></div><progress class="bar" value="${understanding}" max="100" aria-label="현재 이해도"></progress>`}</section>
      <section class="metric"><div class="metric-name">${icon(dark() ? 'progressDark' : 'progress')} 학습 진도</div>
      ${total === 0 ? '<p class="metric-empty muted">등록된 학습 자료 없음</p>' : `<div class="metric-count"><b>${answered} / ${total}</b><span class="muted">개</span></div><progress class="bar" value="${answered}" max="${total}" aria-label="학습 진도"></progress>`}</section>
    </div>
    <div class="recent">${icon(dark() ? 'cardsDark' : 'cards')} <small class="muted">최근 학습</small>
    <b>${overview?.recent ? `${esc(overview.recent.subject)} · ${esc(overview.recent.unit)}` : '학습 기록 없음'}</b>
    <div class="recent-actions tools">${reviewActions()}</div></div>
    ${e && preferences.sleepStart && preferences.sleepEnd ? `<div class="session-nav"><small class="muted">수면 ${esc(preferences.sleepStart)}–${esc(preferences.sleepEnd)} · 시험 30분 전 최종 점검</small></div>` : ''}
    </section>`;
}

function examRows(): string {
  const query = search.trim().toLocaleLowerCase();
  return exams.filter(e => e.archived === showArchived &&
    (!query || [e.name, ...(subjects.get(e.id) ?? []).map(s => s.name)].some(name => name.toLocaleLowerCase().includes(query))))
    .map(e => {
      const h = remaining(e.startsAt);
      return `<section class="drawer-exam"><div class="exam-name">${icon('exam')}
        <button type="button" data-action="pick-exam" data-id="${esc(e.id)}">${e.pinned ? '★ ' : ''}${esc(e.name)}<small>${esc(examDate(e.startsAt))}</small></button>
        <span class="remaining">${h === null ? '' : h ? h + '시간' : '종료'}</span></div>
        ${(subjects.get(e.id) ?? []).map(s => `<button type="button" class="drawer-row action-row" data-action="pick-subject" data-exam="${esc(e.id)}" data-id="${esc(s.datasetId)}" ${e.id === selectedExamId && s.datasetId === selectedDatasetId ? 'aria-current="true"' : ''}><i class="dot"></i>${esc(s.name)}${icon('subjectArrow')}</button>`).join('')}
        <div class="tools">${action('과목 추가', 'add-subject', 'text-button', `data-id="${esc(e.id)}"`)}
        ${action('관리', 'manage-exam', 'text-button', `data-id="${esc(e.id)}"`)}</div></section>`;
    }).join('') || '<p class="empty">표시할 시험이 없어요.</p>';
}

function modeRows(): string {
  if (!details) return currentExam() ? `<div class="mode-empty">${action('과목 추가','add-subject','button primary',`data-id="${esc(selectedExamId)}"`)}</div>` :
    `<div class="mode-empty">${action('새 시험','new-exam','button primary')}</div>`;
  const row = (label: string, key: string, iconName: 'cardMode' | 'quizMode' | 'noteMode', count: number, amount: string) =>
    `<button type="button" class="drawer-row mode action-row" data-action="start-mode" data-mode="${key}" ${count ? '' : 'disabled'}>
    ${icon(iconName)}<span class="mode-row-label"><b>${esc(label)}</b><small>${count ? amount : '학습 자료 없음'}</small></span>${icon('drawerChevron')}</button>`;
  const counts = details.modes;
  const cards = counts.flashcard ?? 0;
  const quick = ['mcq','ox','cloze','numeric'].reduce((sum, m) => sum + (counts[m as ModeName] ?? 0), 0);
  const extra = modeNames.filter(mode => !['flashcard','summary'].includes(mode) && counts[mode]);
  return row('플래시카드', 'flashcard', 'cardMode', cards, `한 라운드 최대 ${Math.min(cardRoundSize,cards)}장 · 전체 ${cards}장`)
    + row('빠른 퀴즈', 'quick', 'quizMode', quick, `한 세션 최대 ${Math.min(5,quick)}문항`)
    + row('핵심 요약', 'summary', 'noteMode', counts.summary ?? 0, `${counts.summary}개 요약`)
    + (extra.length ? `<details class="mode-details"><summary>다른 학습 모드</summary>${extra.map(mode =>
      row(modes[mode], mode, mode === 'mock' ? 'noteMode' : 'quizMode', counts[mode] ?? 0,
        mode === 'mock' ? `모의고사 ${counts[mode]}회` : `전체 ${counts[mode]}문항`)).join('')}</details>` : '');
}

function renderDrawer(): void {
  paintHeader();
  view.inert = !!drawer;
  if (!drawer) { overlays.replaceChildren(); return; }
  const left = drawer === 'left';
  overlays.innerHTML = `<button class="shade ${drawerMotion}" type="button" tabindex="-1" data-action="close-drawer" aria-label="사이드바 닫기"></button>
    <aside class="drawer ${drawer} ${drawerMotion}" aria-label="${left ? '시험과 과목' : '학습 방법'}">
    <div class="drawer-title"><h2>${left ? '시험과 과목' : '학습 방법'}</h2>${iconButton('close','사이드바 닫기','close-drawer')}</div>
    <div class="drawer-scroll">${left ? `<div class="add-bar">${action('+ 새 시험','new-exam','text-button')}
      ${action(showArchived ? '진행 중 시험' : '보관함','toggle-archive','text-button')}</div>
      <input id="exam-search" class="search" type="search" aria-label="시험명 또는 과목명 검색" placeholder="시험명 또는 과목명 검색" value="${esc(search)}"><div id="exam-rows">${examRows()}</div>`
      : `<div class="drawer-meta"><span class="muted">선택 과목</span><b>${esc(currentSubject()?.name ?? '미선택')}</b></div>${modeRows()}`}</div>
    ${left ? `<button type="button" class="drawer-row action-row" data-action="open-course-request">${icon('noteMode')} 과목 제작 요청문 ${icon('drawerChevron')}</button>
    <button type="button" class="drawer-row settings-link action-row" data-action="settings">${icon('settings')} 설정 ${icon('drawerChevron')}</button>` : ''}
    <div class="drawer-footer">${icon('keyboard')}<kbd>${left ? '⌘ B' : '⌘ ⌥ B'}</kbd></div>
    </aside>`;
  drawerMotion = '';
}

function breadcrumb(): string {
  const subject = studyOptions.review && page === 'quiz' ? currentSubjects().find(item => item.datasetId === currentQuestion()?.datasetId) : currentSubject();
  return `<div class="crumb"><span>${esc(currentExam()?.name)}</span>${icon('chevron')}<b>${esc(subject?.name ?? '전체 과목')}</b></div>`;
}

function flashcard(): string {
  const question = currentQuestion()!;
  const q = question.data;
  const subject = currentSubjects().find(item => item.datasetId === question.datasetId)?.name ?? '';
  const total = cardRoundItems.length;
  const position = cardRoundItems.indexOf(questionIndex) + 1;
  const detail = cardBack ? explanation(q) : '';
  const control = (label: string, handler: string, shortcut: string, classes = '') =>
    `<button type="button" class="button card-control ${classes}" data-action="${handler}" aria-keyshortcuts="${shortcut}">
    <span>${label}</span><kbd aria-hidden="true">${shortcut}</kbd></button>`;
  return `<section class="flashcards" aria-labelledby="flashcards-title">
    <header class="flashcard-header">
      <div class="flashcard-title"><h1 id="flashcards-title">플래시카드</h1><div class="flashcard-meta">
      <small class="muted" title="${esc(subject)}">${esc(subject)}</small>${action('학습 마치기','finish-cards','text-button')}</div></div>
      <nav class="flashcard-nav" aria-label="카드 이동">
        ${iconButton('up','이전 카드','previous-card','card-previous',`aria-keyshortcuts="ArrowLeft ArrowUp" ${position === 1 ? 'disabled' : ''}`)}
        <div class="flashcard-position"><span>${cardRound}회차 · ${position} / ${total}</span>
          <progress class="bar" value="${position}" max="${total}" aria-label="카드 위치"></progress></div>
        ${iconButton('down','다음 카드','next-card','card-next',`aria-keyshortcuts="ArrowRight ArrowDown" ${cardBack ? '' : 'disabled'}`)}
      </nav>
    </header>
    <article class="card-face ${cardBack ? 'back' : ''} ${cardMotion}" data-action="flip" data-card>
      <div class="card-label"><span id="card-side">${cardBack ? '정답' : '질문'}</span>${icon(cardBack ? 'check' : 'bolt')}</div>
      <div class="card-text"><div class="card-copy">
        <p class="card-topic preserve">${esc(labels(q) || question.unitTitle)}</p>
        <h2 id="card-content" class="preserve" tabindex="-1" aria-labelledby="card-side card-content">${esc(cardBack ? answerText(q) : q.prompt ?? q.question)}</h2>
        ${questionImages(q)}
        ${detail ? `<p class="card-explanation preserve">${esc(detail)}</p>` : ''}
      </div></div>
    </article>
    <div class="card-actions">
      ${control('나중에 다시 보기', 'card-later', 'Space')}
      ${control(cardBack ? '질문 다시 보기' : '정답 보기', 'flip', 'F')}
      ${control('알고 있는 카드', 'card-known', 'Enter', 'primary')}
    </div>
    </section>`;
}

function studyTitle(): string {
  if (study?.mock) return study.mock.title;
  if (studyOptions.mode) return modes[studyOptions.mode];
  if (studyOptions.review) return '문제 복습';
  if (studyOptions.quick) return '빠른 퀴즈';
  const mode = currentQuestion()?.data.mode as ModeName;
  return modes[mode] ?? '빠른 퀴즈';
}

function draftStatus(state: QuestionState): string {
  if (state.draftError) return '답안을 저장하지 못했어요.';
  if (state.draftSaved) return '임시 답안 저장됨';
  return '미응답';
}

function quiz(): string {
  const question = currentQuestion()!, q = question.data, state = currentState();
  const hints = arr(q.hints).map(stepText).filter(Boolean);
  const canShowHints = !study?.mock && !state.grade;
  const activeMock = !!study?.mock && !mockSolution;
  const canCheck = activeMock && study?.mock?.reveal === 'after_question';
  const displayState = mockSolution ? { ...state, finished: true } : state;
  return `<section class="page narrow">${breadcrumb()}<div class="mode-title"><span class="mode-icon">${icon('quiz')}</span><h1>${esc(studyTitle())}</h1>
    <small>${activeMock ? '<b id="mock-countdown" aria-label="남은 시간"></b> · ' : ''}${study!.questions.length > 1 ? `${questionIndex+1} / ${study!.questions.length}` : ''}</small></div>
    <div class="quiz"><div class="prompt"><p class="topic">${esc(labels(q) || question.unitTitle)}</p>
    <h2 id="question-title" tabindex="-1" class="preserve">${esc(q.prompt ?? q.question ?? q.title)}</h2>${questionImages(q)}</div>
    ${questionInput(question, displayState, activeMock, canCheck)}
    ${canShowHints && hints.length ? `<details class="answer-form"><summary>힌트</summary><ol>${hints.map(h => `<li>${esc(h)}</li>`).join('')}</ol></details>` : ''}
    ${mockSolution && state.grade?.needsSelfGrading ? feedbackFor(question,displayState,false,true) : mockSolution ? `<div class="feedback"><div><h3>${state.grade ? (state.grade.correct === true ? '정답이에요!' : '정답을 확인해 보세요.') : '미응답'}</h3><p class="preserve">${esc(answerText(q))}</p><p class="preserve">${esc(explanation(q))}</p></div></div>`
      : feedbackFor(question, displayState, questionIndex+1 < study!.questions.length, activeMock, !activeMock)}
    </div>
    ${activeMock ? `<div class="mock-status"><span id="mock-draft-status" role="status">${draftStatus(state)}</span><span id="mock-remaining">미응답 ${questionStates.filter(item=>!item.draftSaved).length}문항</span></div>
    <div class="session-nav">${action('이전 문항','mock-prev','button',questionIndex === 0 ? 'disabled' : '')}${action('다음 문항','mock-next','button',questionIndex+1 === study!.questions.length ? 'disabled' : '')}${action('모의고사 제출','finish-mock','button primary')}</div>` : ''}
    ${mockSolution ? `<div class="session-nav">${action('이전 해설','mock-prev','button',questionIndex === 0 ? 'disabled' : '')}${action('다음 해설','mock-next','button',questionIndex+1 === study!.questions.length ? 'disabled' : '')}${action('결과','mock-result','button')}</div>` : ''}
    </section>`;
}

function summary(): string {
  const items = summaryItems();
  const item = items[summaryIndex];
  if (!item) return `<section class="page narrow"><h1>핵심 요약</h1><p class="empty">요약할 개념이 없어요.</p></section>`;
  const c = item.concept;
  return `<section class="page narrow">${breadcrumb()}<div class="mode-title"><span class="mode-icon">${icon('note')}</span><h1>핵심 요약</h1><small>${items.length > 1 ? `${summaryIndex+1} / ${items.length}` : ''}</small></div>
    <article class="summary"><div class="summary-main"><div class="topic inline">${icon('noteSmall')}${esc(c.name ?? c.title ?? item.unit)}</div>
    <h2 class="preserve">${esc(c.summary ?? c.name)}</h2>${c.explanation ? `<p class="preserve">${esc(c.explanation)}</p>` : ''}
    ${c.example ? `<p class="muted preserve">${esc(c.example)}</p>` : ''}</div>
    <div class="summary-note"><p class="note-label">기억할 점</p><p class="preserve">${esc(c.finalNote ?? c.commonMistake ?? c.summary)}</p></div></article>
    <div class="summary-actions">${summaryIndex > 0 ? iconButton('up','이전 요약','summary-prev') : ''}
    ${summaryIndex+1 < items.length ? iconButton('down','다음 요약','summary-next') : ''}${iconButton('quizStart','퀴즈로 복습','quick-study','primary')}</div></section>`;
}

function updatePanel(): string {
  if (!updateStatus) return '';
  const state = updateStatus;
  let message: string;
  let control = '';
  switch (state.phase) {
    case 'unavailable': message = '이 빌드는 GitHub 업데이트에 연결되어 있지 않아요.'; break;
    case 'idle': message = 'GitHub Releases에서 새 버전을 확인할 수 있어요.'; break;
    case 'checking': message = '새 버전을 확인하고 있어요.'; break;
    case 'up-to-date': message = '최신 버전을 사용 중이에요.'; break;
    case 'error': message = '업데이트를 완료하지 못했어요. 인터넷 연결을 확인하고 다시 시도하세요.'; break;
    case 'downloading':
      message = `v${state.version} 다운로드 중${state.percent === undefined ? '' : ` · ${state.percent}%`}`;
      break;
    case 'ready':
      message = `v${state.version} 설치 준비가 끝났어요.`;
      control = action('재시작해 설치', 'confirm-update-install', 'button primary');
      break;
    case 'installing': message = `v${state.version} 설치를 시작하고 있어요.`; break;
  }
  if (['idle', 'up-to-date', 'error'].includes(state.phase)) {
    control = action('업데이트 확인', 'check-updates');
  }
  const autoCheck = preferences.autoCheckUpdates !== false;
  const toggle = state.phase === 'unavailable' ? '' : action(
    '자동 확인', 'toggle-update-checks', 'button', `aria-pressed="${autoCheck}" title="${autoCheck ? '자동 확인 켜짐' : '자동 확인 꺼짐'}"`
  );
  return `<section class="setting-row update-setting">
    <div><h3>앱 업데이트 <small class="muted">v${esc(state.currentVersion)}</small></h3>
    <p class="muted update-message" role="status">${esc(message)}</p></div>
    <div class="tools">${toggle}${control}</div>
  </section>`;
}

function setUpdateStatus(status: UpdateStatus): void {
  const wasReady = updateStatus?.phase === 'ready';
  updateStatus = status;
  const panel = document.querySelector('#updates-panel');
  if (panel) {
    const active = document.activeElement;
    const focusedAction = active instanceof HTMLElement && panel.contains(active) ? active.dataset.action : undefined;
    panel.innerHTML = updatePanel();
    if (focusedAction) {
      Array.from(panel.querySelectorAll<HTMLButtonElement>('button'))
        .find(button=>button.dataset.action===focusedAction)?.focus({preventScroll:true});
    }
  }
  if (!wasReady && status.phase === 'ready' && page !== 'settings') {
    notify(`v${status.version} 설치 준비가 끝났어요. 설정에서 재시작할 수 있어요.`);
  }
}

function settings(): string {
  return `<section class="page narrow settings"><h1>설정</h1><div class="settings-stack">
    <div class="setting-row"><b>화면 테마</b><div class="tools">${action('라이트 모드','theme-light',`button ${dark() ? '' : 'primary'}`,`aria-pressed="${!dark()}"`)}
    ${action('다크 모드','theme-dark',`button ${dark() ? 'primary' : ''}`,`aria-pressed="${dark()}"`)}</div></div>
    <div class="setting-row"><b>시험 알림</b>${action(preferences.reminderMinutes === null ? '설정' : `시험 ${preferences.reminderMinutes}분 전`,'reminder','text-button')}</div>
    <div class="shortcuts"><h3>사이드바 단축키</h3><div class="shortcut">시험 · 과목 <kbd>⌘ B</kbd></div><div class="shortcut">학습 방법 <kbd>⌘ ⌥ B</kbd></div></div>
    <div class="setting-row"><b>로컬 데이터</b><div class="tools">${action('백업','backup','button')}${action('복원','restore-confirm','button')}</div></div>
    <div id="updates-panel">${updatePanel()}</div>
    </div>${action('이전 화면으로','settings-back')}</section>`;
}

function completion(): string {
  const isCard = studyOptions.mode === 'flashcard';
  const score = questionStates.reduce((sum,s) => sum+(s.grade?.score ?? 0),0);
  const maxScore = study?.questions.reduce((sum, question, i) => sum + (questionStates[i].grade?.maxScore ?? (Number(question.data.points) || 1)),0) ?? 0;
  const total = study?.questions.length ?? finished;
  const pendingScores = questionStates.filter(state => state.grade?.needsSelfGrading && state.grade.score === null).length;
  const known = questionStates.filter(state=>state.cardAssessment === 'known').length;
  const later = questionStates.filter(state=>state.cardAssessment === 'later').length;
  const seen = finished - known - later;
  return `<section class="page"><div class="heading"><h1>${esc(studyTitle())}</h1><small class="muted">${esc(studyOptions.review ? '전체 과목' : currentSubject()?.name)}</small></div>
    <div class="completion"><div class="completion-mark">${icon('complete')}</div><h2 id="completion-title" tabindex="-1">학습 완료</h2>
    <p class="completion-count">${isCard ? `확인한 카드 ${finished} / ${total}장` : `답한 문항 ${finished} / ${total}`}</p>
    ${isCard ? `<p class="muted">알고 있음 ${known}장 · 다시 보기 ${later}장${seen ? ` · 답만 확인 ${seen}장` : ''}</p>` :
      study?.mock?.reveal === 'never' ? '' : `<p class="muted">${pendingScores ? '채점된 점수' : '획득 점수'} ${score} / ${maxScore}점${pendingScores ? ` · 자가 채점 ${pendingScores}문항 남음` : ''}</p>`}
    <div class="completion-actions">${isCard || !studyOptions.review ? action(isCard ? '새 카드 학습' : '다시 풀기','again') : ''}${action('홈으로','home','button primary')}</div>
    ${study?.mock && study.mock.reveal !== 'never' ? action('해설 보기','mock-solutions','text-button') : ''}</div></section>`;
}

function render(focus = false): void {
  if (imageUrl) { URL.revokeObjectURL(imageUrl); imageUrl = undefined; }
  const pages = { home: dashboard, flashcard, quiz, summary, settings, complete: completion };
  view.innerHTML = pages[page]();
  for (const n of view.querySelectorAll<HTMLElement>('.dial-numbers [data-x]')) {
    n.style.left = `${n.dataset.x}px`;
    n.style.top = `${n.dataset.y}px`;
  }
  cardMotion = '';
  paintHeader();
  if (focus && !drawer) (view.querySelector<HTMLElement>('#card-content, #question-title, #completion-title') ?? view).focus({ preventScroll: true });
  if (page === 'quiz') void populateImage().catch(notify);
  const question = currentQuestion();
  if (question && (page === 'quiz' || page === 'flashcard')) void populateQuestionImages(view,question);
  tick();
}

function showPage(next: Page): void {
  const entering = page !== next;
  if (entering && page === 'flashcard') {
    window.clearTimeout(statusTimeout);
    status.textContent = '';
  }
  page = next;
  if (drawer) setDrawer(null);
  view.scrollIntoView({ block: 'start' });
  render(true);
  if (entering) view.querySelector(':scope > section')?.classList.add('page-enter');
  window.scrollTo(0,0);
}

async function populateImage(): Promise<void> {
  const q = currentQuestion();
  const image = document.querySelector<HTMLImageElement>('#study-image');
  const canvas = document.querySelector<HTMLCanvasElement>('#image-mask');
  if (!q || !image || !canvas) return;
  const data = q.data;
  const result = await api.subjects.image(q.datasetId,str(data.file ?? data.asset ?? data.imagePath));
  if (!image.isConnected) return;
  imageUrl = URL.createObjectURL(new Blob([Uint8Array.from(result.bytes)],{ type: result.mime }));
  const mask = obj(data.region ?? data.mask ?? data);
  image.onload = () => {
    if (currentState()?.grade || mockSolution) return;
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#081229';
    context.fillRect(Number(mask.x)*canvas.width,Number(mask.y)*canvas.height,Number(mask.w)*canvas.width,Number(mask.h)*canvas.height);
  };
  image.src = imageUrl;
}

function dialog(title: string, content: string): void {
  modal.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title" tabindex="-1">${esc(title)}</h2>${iconButton('close','닫기','close-modal')}</div><div class="dialog-content">${content}</div>`;
  if (!modal.open) modal.showModal();
  (modal.querySelector<HTMLElement>('[autofocus]') ?? modal.querySelector<HTMLElement>('#dialog-title'))?.focus({preventScroll:true});
}

function examForm(id = '', copy = false): void {
  const e = exams.find(exam => exam.id === id);
  const initial = e?.startsAt && !copy ? new Date(Date.parse(e.startsAt) - new Date(e.startsAt).getTimezoneOffset()*60000).toISOString().slice(0,16) : '';
  dialog(copy ? '시험 복제' : e ? '시험 편집' : '새 시험',
    `<form data-form="exam" data-id="${esc(id)}" data-copy="${copy}"><label>시험 이름<input name="name" required maxlength="150" autofocus value="${esc(e ? e.name + (copy ? ' 복제' : '') : '')}"></label>
    <label>시험 일시<input name="startsAt" type="datetime-local" value="${esc(initial)}"></label>
    ${copy ? '<p class="muted">과목 구성이 새 시험에 연결됩니다. 새 시험은 진도 0부터 시작해요.</p>' : ''}
    <div class="dialog-actions"><button class="button primary" type="submit">저장</button></div></form>`);
}

function manageExam(id: string): void {
  const e = exams.find(exam => exam.id === id);
  if (!e) return;
  const data = `data-id="${esc(id)}"`;
  dialog(e.name, `<p class="muted">${esc(examDate(e.startsAt,true))}</p><div class="tools">
    ${action('편집','edit-exam','button',data)}${action(e.pinned ? '고정 해제' : '고정','pin-exam','button',data)}${action('복제','copy-exam','button',data)}
    ${action(e.archived ? '보관 해제' : '보관','archive-exam','button',data)}${action('삭제','delete-exam-confirm','text-button',data)}</div>
    <ul class="list">${(subjects.get(id) ?? []).map(s => `<li><b>${esc(s.name)} v${s.revision}</b><small class="muted"> · 정답 ${s.correctAnswers} / ${s.questionCount} · 오답 ${s.incorrectQuestions}</small>
      ${s.examNotes ? `<p class="muted preserve">${esc(s.examNotes)}</p>` : ''}<div class="tools">${action('과목 정보','subject-options','text-button',dataAttributes(id,s.datasetId))}${action('자료 교체','replace-subject','text-button',`${data} data-dataset="${esc(s.datasetId)}"`)}
      ${action('내보내기','export-subject','text-button',`data-dataset="${esc(s.datasetId)}"`)}
      ${action('연결 해제','detach-confirm','text-button',`${data} data-dataset="${esc(s.datasetId)}"`)}</div></li>`).join('')}</ul>
    <div class="dialog-actions">${action('+ 과목 추가','add-subject','button primary',data)}</div>`);
}

async function importDialog(id: string, datasetId = ''): Promise<void> {
  importingFor = id;
  replacing = datasetId;
  pendingZip = undefined;
  const library = datasetId ? [] : (await api.subjects.list()).filter(s => !(subjects.get(id) ?? []).some(s2 => s.datasetId === s2.datasetId));
  dialog(datasetId ? '학습 자료 교체' : '과목 추가',
    `<div class="drop-zone" id="drop-zone"><p>과목 ZIP 또는 플래시카드 JSON을 여기에 놓으세요.</p>${action('파일 선택','choose-zip','button primary')}</div>
    <div class="course-request-link">${action('과목 제작 요청문', 'open-course-request', 'text-button', 'data-return-to-import="true"')}</div>
    ${library.length ? `<ul class="list">${library.map(s => `<li class="inline"><b>${esc(s.name)} v${s.revision}</b>${action('연결','attach-existing','button',`data-dataset="${esc(s.datasetId)}"`)}</li>`).join('')}</ul>` : ''}`);
}

async function showCourseRequest(returnToImport: boolean): Promise<void> {
  const request = await api.subjects.courseRequest();
  // The request is bundled as Markdown for copying. Render it as selectable text.
  dialog('과목 제작 요청문', `
    <p class="muted">요청문과 두 스키마를 강의자료와 함께 AI에 전달하세요.</p>
    <textarea id="course-request-text" class="course-request-text" aria-label="과목 제작 요청문 본문" spellcheck="false" readonly>${esc(request)}</textarea>
    <p class="muted course-request-feedback" id="course-request-feedback" role="status"></p>
    <div class="dialog-actions">
      ${returnToImport ? action('돌아가기', 'back-to-import') : ''}
      ${action('요청문 복사', 'copy-course-request')}
      ${action('요청문과 스키마 ZIP 저장', 'save-course-kit', 'button primary')}
    </div>`);
}

async function previewZip(path: string): Promise<void> {
  pendingZip = undefined;
  if (modal.open) dialog('과목 파일 검사 중','<p role="status">파일과 학습 자료를 확인하고 있어요.</p>');
  let preview: ImportPreview;
  try { preview = await api.subjects.previewZip(path); }
  catch (error) {
    dialog('파일 검사 실패', `<p>ZIP에는 <code>manifest.json</code>과 단원 파일이 필요해요. 플래시카드 JSON에는 질문과 답을 담은 <code>cards</code> 배열을 넣어 주세요.</p>
      <p class="accent preserve">${esc(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /,'') : error)}</p>
      <div class="dialog-actions">${action('과목 추가로 돌아가기','back-to-import')}${action('다른 파일 선택','choose-zip','button primary')}</div>`);
    return;
  }
  pendingZip = { path, preview };
  const { manifest,units,assetCount,warnings,replacement } = preview;
  const plans = Object.entries(manifest.modePlan ?? {}).filter(([, plan]) => plan.status !== 'off');
  dialog(manifest.subject.name, `<p><b>파일 검사 통과</b> <span class="muted">· v${manifest.revision}</span></p>
    <p class="muted">${esc([manifest.subject.field,manifest.subject.level,manifest.subject.language].filter(Boolean).join(' · '))}</p>
    <div class="inline"><span>${units.length}개 단원</span><span>${units.reduce((n,u)=>n+u.conceptCount,0)}개 개념</span><span>${units.reduce((n,u)=>n+u.questionCount,0)}문항</span><span>그림 ${assetCount}개</span></div>
    ${replacement ? `<p class="accent">기존 자료 v${replacement.revision}를 사용하는 시험 ${replacement.exams}개에 개정판이 적용돼요.</p>` : ''}
    <ul class="list">${units.map(u=>`<li>${esc(u.title)} · ${u.questionCount}문항</li>`).join('')}</ul>
    ${plans.length ? `<details><summary>추천 학습 모드</summary><ul>${plans.map(([mode, plan])=>`<li>${esc(modes[mode as ModeName])}${plan.reason ? ' · '+esc(plan.reason) : ''}</li>`).join('')}</ul></details>` : ''}
    ${[...warnings,...(manifest.knownGaps ?? [])].map(w=>`<p class="muted">${esc(w)}</p>`).join('')}
    <div class="dialog-actions">${action('취소','close-modal')}${action(replacing || replacement ? '자료 교체' : '이 과목 추가하기','commit-zip','button primary')}</div>`);
}

async function leaveStudy(): Promise<void> {
  if (study && !studyFinished) {
    await Promise.all(mockWrites.values());
    await api.study.finish(study.sessionId);
  }
  study = null;
  studyFinished = false;
  pausedPage = null;
  mockSolution = false;
}
async function chooseExam(examId: string, datasetId = ''): Promise<void> {
  await leaveStudy();
  selectedExamId = examId;
  selectedDatasetId = datasetId;
  await refresh();
}
async function startStudy(options: StudyOptions): Promise<void> {
  if (!currentExam()) { setDrawer('left'); return; }
  if (!currentSubject() && !options.review) { await importDialog(selectedExamId); return; }
  if (options.mode === 'summary' && !details?.modes.summary) { notify('이 과목에 요약할 개념이 없습니다.'); return; }
  if (options.mode === 'summary') { await leaveStudy(); summaryIndex=0; showPage('summary'); return; }
  if (options.mode === 'mock' && !options.mockId) {
    dialog('모의고사', `<ul class="list">${(details?.manifest.mocks ?? []).map(m=>`<li class="inline"><span><b>${esc(m.title)}</b><br><small>${m.questionIds.length}문항 · ${m.durationSeconds}초</small></span>${action('시작','mock-start','button primary',`data-id="${esc(m.id)}"`)}</li>`).join('')}</ul>`);
    return;
  }
  if (study && page === 'flashcard' && options.mode === 'flashcard' && !options.review && studyOptions.datasetId === selectedDatasetId) { if (drawer) setDrawer(null); return; }
  const scoped = { ...options, ...(options.review ? {} : { datasetId: selectedDatasetId }), ...(options.mode === 'flashcard' ? { limit: options.limit ?? cardRoundSize } : {}) };
  const next = await api.study.start(selectedExamId,scoped);
  const previous = study;
  try { await leaveStudy(); } catch (error) {
    await api.study.finish(next.sessionId);
    study = previous;
    throw error;
  }
  study = next;
  studyFinished = false;
  mockTimeoutRequested = false;
  studyOptions = scoped;
  cardBack = false;
  finished = 0;
  questionIndex = 0;
  questionStates = study.questions.map(initialQuestionState);
  cardRound = 1;
  cardRoundItems = study.questions.map((_, index) => index);
  if (modal.open) modal.close();
  showPage(options.mode === 'flashcard' ? 'flashcard' : 'quiz');
}
async function submitAnswer(answer: unknown, score?: number): Promise<void> {
  const q = currentQuestion(), state = currentState();
  if (!study || !q || !state || (state.grade && score === undefined)) return;
  const result = await api.study.answer(study.sessionId,q.id,score === undefined ? answer : { text: answer,score });
  state.grade = result;
  state.choice = answer;
  state.formAnswer = answer;
  render();
  focusFeedback();
}

function focusFeedback(): void {
  view.querySelector<HTMLElement>('[data-feedback]')?.focus();
}

function paintDraftStatus(): void {
  const message = view.querySelector('#mock-draft-status');
  const remaining = view.querySelector('#mock-remaining');
  const state = currentState();
  if (!message || !remaining || !state) return;
  const text = mockWrites.has(state) ? '답안을 저장하고 있어요' : draftStatus(state);
  if (message.textContent !== text) message.textContent = text;
  remaining.textContent = `미응답 ${questionStates.filter(item=>!item.draftSaved).length}문항`;
}

function saveMockResponse(answer: unknown, check = false): Promise<void> {
  const session = study, question = currentQuestion(), state = currentState();
  if (!session?.mock || !question || !state || studyFinished) return Promise.resolve();
  state.draftError = false;
  const saving = api.study.saveMockDraft(session.sessionId,question.id,answer,check).then(grade => {
    if (mockWrites.get(state) !== saving) return;
    state.draftSaved = answer !== null;
    if (grade) state.grade = grade;
  }).catch(() => {
    if (mockWrites.get(state) === saving) state.draftError = true;
  }).finally(() => {
    if (mockWrites.get(state) !== saving) return;
    mockWrites.delete(state);
    if (check && state.grade && currentState() === state && page === 'quiz') {
      render();
      focusFeedback();
    } else {
      paintDraftStatus();
    }
  });
  mockWrites.set(state,saving);
  paintDraftStatus();
  return saving;
}

function readAnswer(form: HTMLFormElement): { draft: unknown; answer: unknown } {
  const q = currentQuestion()!.data;
  const data = new FormData(form);
  const value = str(data.get('value'));
  if (q.mode === 'numeric') {
    const number = Number(value);
    return {draft:value,answer:value.trim() && Number.isFinite(number) ? {value:number} : null};
  }
  if (q.mode === 'ordering') {
    const order = currentState().ordered.map(i=>stepText(arr(q.correctSteps)[i]));
    return {draft:order,answer:order};
  }
  if (q.mode === 'matching') {
    const pairs = arr(q.pairs).map((pair,i)=>[pairValues(pair)[0],str(data.getAll('match')[i])]);
    return {draft:pairs,answer:pairs.every(([,right])=>right) ? pairs : null};
  }
  if (data.has('cell')) {
    const cells = data.getAll('cell').map(str);
    return {draft:cells,answer:cells.every(cell=>cell.trim()) ? cells : null};
  }
  return {draft:value,answer:value.trim() ? value : null};
}

async function showMockConfirmation(): Promise<void> {
  await Promise.all(mockWrites.values());
  if (questionStates.some(state=>state.draftError)) {
    notify('저장하지 못한 문항이 있어요. 해당 문항의 답안을 다시 입력해 주세요.');
    moveQuestion(questionStates.findIndex(state=>state.draftError));
    return;
  }
  const unanswered = questionStates.flatMap((state,index)=>state.draftSaved ? [] : [index]);
  dialog('모의고사 최종 제출', `<p>${unanswered.length ? `아직 답하지 않은 문항이 ${unanswered.length}개 있어요.` : '모든 문항에 답했어요.'}</p>
    ${unanswered.length ? `<div class="mock-unanswered" aria-label="미응답 문항">${unanswered.map(i=>action(`${i+1}번`,'mock-goto','button',`data-index="${i}"`)).join('')}</div>` : ''}
    <div class="dialog-actions">${action('계속 풀기','close-modal')}${action('최종 제출','confirm-finish-mock','button primary')}</div>`);
}

function moveQuestion(index: number): void {
  if (!study || index < 0 || index >= study.questions.length) return;
  questionIndex = index;
  render(true);
  window.scrollTo(0,0);
}

async function finishSession(): Promise<void> {
  if (!study || studyFinished) return;
  if (study.mock) {
    await Promise.all(mockWrites.values());
    const results = await api.study.submitMock(study.sessionId);
    const byId = new Map(results.map(result=>[result.questionId,result]));
    study.questions.forEach((question,index) => {
      const result = byId.get(question.id);
      const state = questionStates[index];
      state.grade = result?.grade;
      state.formAnswer = result?.answer;
      state.choice = result?.answer;
    });
    if (modal.open) modal.close();
  } else {
    await api.study.finish(study.sessionId);
  }
  studyFinished = true;
  pausedPage = null;
  finished = questionStates.filter(state=>state.grade).length;
  showPage('complete');
}
function flipCard(): void {
  cardBack = !cardBack;
  cardMotion = 'flip';
  render(true);
}
function previousCard(): void {
  const position = cardRoundItems.indexOf(questionIndex);
  if (position <= 0) return;
  questionIndex = cardRoundItems[position - 1];
  cardBack = false;
  cardMotion = 'prev';
  render(true);
}
async function advanceCard(selfAssessment?: 'known' | 'later'): Promise<void> {
  const q = currentQuestion();
  if (!study || !q || (!selfAssessment && !cardBack)) return;
  const state = currentState();
  if (selfAssessment || !state.grade) {
    state.grade = await api.study.answer(study.sessionId,q.id,selfAssessment ? { selfAssessment } : { reviewed:true });
    state.cardAssessment = selfAssessment;
  }
  const next = cardRoundItems[cardRoundItems.indexOf(questionIndex) + 1];
  if (next === undefined) {
    const later = cardRoundItems.filter(index=>questionStates[index].cardAssessment === 'later');
    if (!later.length) { await finishSession(); return; }
    cardRoundItems = later;
    cardRound++;
    questionIndex = cardRoundItems[0];
    notify(`${cardRound}회차 · 다시 볼 카드 ${cardRoundItems.length}장`);
  } else {
    questionIndex = next;
    if (selfAssessment) notify(state.grade?.feedback);
  }
  cardBack = false;
  cardMotion = 'next';
  render(true);
}
function tick(): void {
  const timer = view.querySelector('#exam-countdown');
  if (timer) {
    const next = examCountdown(currentExam()?.startsAt);
    if (timer.textContent !== next) timer.textContent = next;
  }
  const nextDue = overview?.nextUpcomingDue;
  if (page === 'home' && nextDue && Date.parse(nextDue) <= Date.now() && !modal.open && !drawer) {
    void run(async () => {
      overview = await api.study.overview(selectedExamId);
      const actions = view.querySelector('.recent-actions');
      if (actions) {
        const focused = document.activeElement?.getAttribute('data-action');
        const restore = actions.contains(document.activeElement);
        actions.innerHTML = reviewActions();
        if (restore) Array.from(actions.querySelectorAll<HTMLButtonElement>('button'))
          .find(button=>button.dataset.action === focused)?.focus({preventScroll:true});
      }
    });
  }
  const count = document.querySelector<HTMLElement>('#mock-countdown');
  if (study?.deadline && !studyFinished) {
    const rest = Math.max(0,Math.ceil((study.deadline-Date.now())/1000));
    const time = clock(rest).replace(/^00:/,'');
    if (count && count.textContent !== time) count.textContent = time;
    if (rest === 0 && !busy && !mockTimeoutRequested) {
      mockTimeoutRequested = true;
      void run(finishSession);
    }
  }
}

function confirm(title: string, content: string, button: string, handler: string, attributes = ''): void {
  dialog(title,`<p>${esc(content)}</p><div class="dialog-actions">${action('취소','close-modal')}${action(button,handler,'button primary',attributes)}</div>`);
}
function dataAttributes(id: string,dataset: string): string { return `data-id="${esc(id)}" data-dataset="${esc(dataset)}"`; }

function leavesMock(element: HTMLElement): boolean {
  const {action, id, exam, mode} = element.dataset;
  if (action === 'pick-exam') return id !== selectedExamId;
  if (action === 'pick-subject') return exam !== selectedExamId || id !== selectedDatasetId;
  if (action === 'start-mode') return mode !== 'mock';
  return ['quick-study','due-cards','due-study','recent-study','mock-start','sample'].includes(action ?? '');
}

async function handleAction(element: HTMLElement, confirmed = false): Promise<void> {
  const { action: name,id='',dataset='',exam='',value='',mode='',index='0' } = element.dataset;
  if (!confirmed && study?.mock && !studyFinished && leavesMock(element)) {
    pendingMockExit = element;
    dialog('진행 중인 모의고사', `<p>다른 학습을 시작하면 이 모의고사가 종료되고 임시 답안이 삭제돼요.</p>
      <div class="dialog-actions">${action('계속 풀기','return-to-mock','button primary')}${action('모의고사 종료','confirm-mock-exit')}</div>`);
    return;
  }
  switch (name) {
    case 'home': await openHome(); break;
    case 'close-drawer': setDrawer(null); break;
    case 'toggle-archive': showArchived=!showArchived; renderDrawer(); break;
    case 'new-exam': examForm(); break;
    case 'sample': {
      const e = await api.system.sample();
      await chooseExam(e.id); showPage('home'); break;
    }
    case 'edit-exam': examForm(id); break;
    case 'copy-exam': examForm(id,true); break;
    case 'pick-exam': if (id !== selectedExamId) await chooseExam(id); await openHome(); break;
    case 'pick-subject': if (exam !== selectedExamId || id !== selectedDatasetId) await chooseExam(exam,id); await openHome(); break;
    case 'manage-exam': manageExam(id); break;
    case 'pin-exam':
    case 'archive-exam': {
      const e = exams.find(exam=>exam.id===id)!;
      await api.exams.update(id,name==='pin-exam' ? {pinned:!e.pinned} : {archived:!e.archived});
      if (e.id===selectedExamId && name==='archive-exam' && !e.archived) selectedExamId='';
      await refresh(); render(); renderDrawer(); manageExam(id); break;
    }
    case 'delete-exam-confirm': confirm('시험 삭제','시험과 연결된 개인 학습 기록을 삭제할까요?','삭제','delete-exam',dataAttributes(id,'')); break;
    case 'delete-exam':
      if (id===selectedExamId) await leaveStudy();
      await api.exams.remove(id); modal.close(); await refresh(); showPage('home'); break;
    case 'add-subject': await importDialog(id); break;
    case 'replace-subject': await importDialog(id,dataset); break;
    case 'open-course-request': await showCourseRequest(element.dataset.returnToImport === 'true'); break;
    case 'back-to-import': await importDialog(importingFor,replacing); break;
    case 'copy-course-request':
      await api.subjects.copyCourseRequest();
      modal.querySelector('#course-request-feedback')!.textContent = '요청문을 복사했어요.';
      break;
    case 'save-course-kit':
      if (await api.subjects.saveCourseKit()) {
        modal.querySelector('#course-request-feedback')!.textContent = '요청문과 스키마를 저장했어요.';
      }
      break;
    case 'choose-zip': { const path = await api.subjects.chooseZip(); if (path) await previewZip(path); break; }
    case 'commit-zip':
      if (pendingZip) {
        const result=await api.subjects.addZip(importingFor,pendingZip.path,replacing || undefined);
        modal.close(); pendingZip=undefined; await chooseExam(importingFor,result.manifest.datasetId); showPage('home'); notify('과목 자료를 저장했어요.');
      } break;
    case 'attach-existing': await api.exams.attachSubject(importingFor,dataset); modal.close(); await chooseExam(importingFor,dataset); showPage('home'); break;
    case 'subject-options': {
      const course=await api.subjects.details(dataset,id);
      const options=course.options;
      dialog('과목 정보 수정',`<form data-form="subject-options" ${dataAttributes(id,dataset)}>
        <label>과목 표시 이름<input name="name" maxlength="150" value="${esc(options?.name)}" placeholder="${esc(course.manifest.subject.name)}"></label>
        <label>시험 조건 및 출제 범위<textarea name="examNotes" maxlength="1200">${esc(options?.examNotes)}</textarea></label>
        <fieldset><legend>학습 모드</legend>${modeNames.filter(mode=>course.availableModes[mode]).map(mode=>`<label class="inline"><input type="checkbox" name="enabled" value="${mode}" ${options?.disabledModes.includes(mode) ? '' : 'checked'}>${esc(modes[mode])}</label><input type="hidden" name="available" value="${mode}">`).join('')}</fieldset>
        <div class="dialog-actions"><button class="button primary" type="submit">저장</button></div></form>`);
      break;
    }
    case 'export-subject': if (await api.subjects.exportZip(dataset)) notify('과목 ZIP을 내보냈어요.'); break;
    case 'detach-confirm': confirm('과목 연결 해제','이 시험에서 과목을 연결 해제할까요?','연결 해제','detach-subject',dataAttributes(id,dataset)); break;
    case 'detach-subject': await leaveStudy(); await api.exams.detachSubject(id,dataset); modal.close(); await refresh(); showPage('home'); break;
    case 'settings': settingsBack=page==='settings' ? settingsBack : page; showPage('settings'); break;
    case 'settings-back': showPage(settingsBack); break;
    case 'theme-dark':
    case 'theme-light':
      preferences=await api.system.setPreferences({...preferences,theme:name==='theme-dark'?'dark':'light'});
      render(); view.querySelector<HTMLElement>(`[data-action="${name}"]`)?.focus({preventScroll:true}); break;
    case 'reminder':
      dialog('시험 알림',`<form data-form="preferences"><label>시험 시작 전 알림(분)<input type="number" min="1" max="1440" name="reminder" value="${preferences.reminderMinutes ?? ''}" placeholder="비워 두면 알림 끄기"></label>
      <label>취침 시각<input name="sleepStart" type="time" value="${esc(preferences.sleepStart)}"></label><label>기상 시각<input name="sleepEnd" type="time" value="${esc(preferences.sleepEnd)}"></label>
      <div class="dialog-actions"><button class="button primary" type="submit">저장</button></div></form>`); break;
    case 'backup': if (await api.system.backup()) notify('백업 파일을 저장했어요.'); break;
    case 'check-updates': await api.system.checkForUpdates(); break;
    case 'toggle-update-checks':
      preferences = await api.system.setPreferences({ ...preferences, autoCheckUpdates: preferences.autoCheckUpdates === false });
      if (updateStatus) setUpdateStatus(updateStatus);
      break;
    case 'confirm-update-install':
      confirm('앱 업데이트', '설치하려면 앱을 재시작해야 합니다. 제출하지 않은 답안이 있다면 먼저 저장해 주세요.', '재시작해 설치', 'install-update');
      break;
    case 'install-update':
      await api.system.installUpdate();
      modal.close();
      break;
    case 'restore-confirm': confirm('백업 복원','선택한 백업으로 이 Mac의 시험과 학습 기록을 교체할까요?','백업 선택','restore'); break;
    case 'restore':
      if (await api.system.restore()) { study=null; preferences=await api.system.preferences(); modal.close(); await refresh(); showPage('home'); notify('백업을 복원했어요.'); } break;
    case 'start-mode': await startStudy(mode==='quick' ? {quick:true} : {mode:mode as ModeName}); break;
    case 'open-study-modes': setDrawer('right'); break;
    case 'continue-study': if (study && pausedPage) {const resume=pausedPage;pausedPage=null;showPage(resume);} else setDrawer('right'); break;
    case 'quick-study': await startStudy({quick:true}); break;
    case 'due-cards': await startStudy({review:true,mode:'flashcard'}); break;
    case 'due-study': await startStudy({review:'questions'}); break;
    case 'recent-study':
      if (overview?.recent) { selectedDatasetId=overview.recent.datasetId; await refresh(); await startStudy({mode:overview.recent.mode}); } break;
    case 'mock-start': await startStudy({mode:'mock',mockId:id}); break;
    case 'flip':
      if (element.hasAttribute('data-card') && window.getSelection()?.isCollapsed === false) break;
      flipCard(); break;
    case 'card-later': await advanceCard('later'); break;
    case 'card-known': await advanceCard('known'); break;
    case 'finish-cards': await finishSession(); break;
    case 'next-card': await advanceCard(); break;
    case 'previous-card': previousCard(); break;
    case 'choose-answer': {
      const answer = currentQuestion()?.data.mode==='ox' ? value==='true' : {choiceId:value};
      if (study?.mock && !studyFinished) {
        const state = currentState();
        state.choice = answer;
        state.grade = undefined;
        const check = study.mock.reveal === 'after_question';
        render();
        Array.from(view.querySelectorAll<HTMLButtonElement>('[data-action="choose-answer"]'))
          .find(button=>button.dataset.value===value)?.focus({preventScroll:true});
        await saveMockResponse(answer,check);
      } else await submitAnswer(answer);
      break;
    }
    case 'next-question':
      if (study && questionIndex+1<study.questions.length) moveQuestion(questionIndex+1); else await finishSession(); break;
    case 'mock-prev': moveQuestion(questionIndex-1); break;
    case 'mock-next': moveQuestion(questionIndex+1); break;
    case 'mock-goto': modal.close(); moveQuestion(Number(index)); break;
    case 'finish-mock': await showMockConfirmation(); break;
    case 'confirm-finish-mock': await finishSession(); break;
    case 'return-to-mock': modal.close(); pausedPage=null; showPage('quiz'); break;
    case 'confirm-mock-exit': {
      const destination = pendingMockExit;
      pendingMockExit = null;
      modal.close();
      if (destination) await handleAction(destination,true);
      break;
    }
    case 'mock-solutions': mockSolution=true; questionIndex=0; showPage('quiz'); break;
    case 'mock-result': showPage('complete'); break;
    case 'worked-step':
      currentState().steps++; render();
      view.querySelector<HTMLElement>('[data-action="worked-step"], [data-form="answer"] textarea')?.focus({preventScroll:true}); break;
    case 'order-up':
    case 'order-down': {
      const order=currentState().ordered, at=Number(index), to=at+(name==='order-up'?-1:1);
      if (to>=0 && to<order.length) [order[at],order[to]]=[order[to],order[at]];
      const activeMock = !!study?.mock && !studyFinished;
      if (activeMock) currentState().grade = undefined;
      render();
      const row = view.querySelectorAll<HTMLElement>('.worked-step')[to];
      (row?.querySelector<HTMLButtonElement>(`[data-action="${name}"]:not(:disabled)`) ?? row?.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus({preventScroll:true});
      const form = view.querySelector<HTMLFormElement>('[data-form="answer"]');
      if (activeMock && form) await saveMockResponse(readAnswer(form).answer);
      break;
    }
    case 'summary-prev': summaryIndex--; render(); break;
    case 'summary-next': summaryIndex++; render(); break;
    case 'again': await startStudy(studyOptions.mode === 'flashcard' ? {mode:'flashcard'} : studyOptions); break;
    case 'close-modal': modal.close(); break;

  }
}

leftButton.addEventListener('click',()=>setDrawer('left'));
rightButton.addEventListener('click',()=>setDrawer('right'));
async function openHome(): Promise<void> {
  const leaving = page === 'settings' ? settingsBack : page;
  if (study && !studyFinished && (leaving === 'quiz' || leaving === 'flashcard')) {
    pausedPage=leaving;
  } else if (studyFinished) {
    await leaveStudy();
  }
  await refresh();
  showPage('home');
}
document.querySelector('#home-toggle')!.addEventListener('click',()=>{ void run(openHome); });
document.addEventListener('click',event=>{
  if (!(event.target instanceof Element) || performance.now()<suppressClickUntil) return;
  const element=event.target.closest<HTMLElement>('[data-action]');
  if (element) void run(()=>handleAction(element));
});
document.addEventListener('input',event=>{
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)) return;
  if (field.id === 'exam-search') {
    search=field.value;
    const rows=document.querySelector('#exam-rows');
    if (rows) rows.innerHTML=examRows();
    return;
  }
  if (page !== 'quiz' || !study?.mock || studyFinished || !field.form || field.form.dataset.form !== 'answer') return;
  const response = readAnswer(field.form);
  const state = currentState();
  state.formAnswer = response.draft;
  state.grade = undefined;
  view.querySelector('.feedback')?.remove();
  void saveMockResponse(response.answer);
});
document.addEventListener('submit',event=>{
  if (!(event.target instanceof HTMLFormElement)) return;
  event.preventDefault();
  const form=event.target, data=new FormData(form);
  void run(async()=>{
    switch(form.dataset.form) {
      case 'exam': {
        const raw=str(data.get('startsAt'));
        const input={name:str(data.get('name')),startsAt:raw ? new Date(raw).toISOString() : null};
        const id=form.dataset.id;
        const e=id ? (form.dataset.copy==='true' ? await api.exams.duplicate(id,input) : await api.exams.update(id,input)) : await api.exams.create(input);
        modal.close(); await chooseExam(e.id); showPage('home');
        break;
      }
      case 'subject-options': {
        const active=new Set(data.getAll('enabled').map(str));
        const disabledModes=data.getAll('available').map(str).filter(mode=>!active.has(mode)) as ModeName[];
        await api.subjects.setOptions(form.dataset.id!,form.dataset.dataset!,{name:str(data.get('name')),examNotes:str(data.get('examNotes')),disabledModes});
        await refresh(); render(); renderDrawer(); manageExam(form.dataset.id!);
        break;
      }
      case 'preferences':
        preferences=await api.system.setPreferences({...preferences,reminderMinutes:data.get('reminder') ? Number(data.get('reminder')) : null,sleepStart:str(data.get('sleepStart')) || null,sleepEnd:str(data.get('sleepEnd')) || null});
        modal.close(); render(); break;
      case 'answer': {
        if (!currentQuestion()) break;
        const response = readAnswer(form);
        if (response.answer === null) { notify('답안 형식을 확인해 주세요.'); break; }
        if (study?.mock && !studyFinished) {
          currentState().formAnswer = response.draft;
          await saveMockResponse(response.answer,study.mock.reveal === 'after_question');
        } else await submitAnswer(response.answer);
        break;
      }
      case 'score': await submitAnswer(currentState().formAnswer,Number(data.get('score'))); break;
    }
  });
});

document.addEventListener('keydown',event=>{
  if (modal.open) return;
  if (event.metaKey && event.code==='KeyB') {event.preventDefault();setDrawer(event.altKey?'right':'left');return;}
  if (event.key==='Escape' && drawer) {event.preventDefault();setDrawer(null);return;}
  if (drawer || page!=='flashcard' || event.defaultPrevented || event.isComposing ||
      event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, select, [contenteditable]')) return;
  const isSpace = event.code === 'Space' || event.key === ' ';
  const selectsCard = isSpace || event.key === 'Enter';
  if (selectsCard && target?.closest('button, a[href]')) {
    if (event.repeat) event.preventDefault();
    return;
  }
  const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
  const scroller = target?.closest('.card-text');
  if (vertical && scroller && scroller.scrollHeight > scroller.clientHeight) return;
  const shortcuts: Record<string, () => void | Promise<void>> = {
    ArrowLeft: previousCard, ArrowUp: previousCard,
    ArrowRight: advanceCard, ArrowDown: advanceCard
  };
  const work = isSpace ? () => advanceCard('later')
    : event.key === 'Enter' ? () => advanceCard('known')
    : event.code === 'KeyF' ? flipCard : shortcuts[event.key];
  if (!work) return;
  event.preventDefault();
  if (!event.repeat) void run(work);
});

document.addEventListener('pointerdown',event=>{
  if (modal.open || drawer || event.button!==0 || !(event.target instanceof Element)) return;
  const target=event.target.closest<HTMLElement>('[data-edge],[data-card]');
  if (!target || event.target.closest('button')) return;
  dragStart={x:event.clientX,y:event.clientY,target:target.dataset.edge ?? 'card'};
});
document.addEventListener('pointerup',event=>{
  const start=dragStart; dragStart=null;
  if (!start) return;
  const x=event.clientX-start.x,y=event.clientY-start.y;
  if (Math.abs(x)>Math.abs(y) && ((start.target==='left' && x>30) || (start.target==='right' && x< -30))) {
    suppressClickUntil=performance.now()+200; setDrawer(start.target,'drag');
  } else if (start.target==='card' && y< -35 && cardBack && page==='flashcard' && window.getSelection()?.isCollapsed !== false) {
    suppressClickUntil=performance.now()+200; void run(advanceCard);
  }
});
document.addEventListener('pointercancel',()=>{dragStart=null;});
let swipe=0,lastWheel=0,wheelSide: Side|null=null;
document.addEventListener('wheel',event=>{
  if (modal.open || drawer || Math.abs(event.deltaX)<Math.abs(event.deltaY)) return;
  const side=event.clientX<=32 ? 'left' : event.clientX>=window.innerWidth-32 ? 'right' : null;
  if (!side) return;
  event.preventDefault();
  const now=performance.now();
  if (side!==wheelSide || now-lastWheel>160) swipe=0;
  lastWheel=now; wheelSide=side; swipe+=event.deltaX;
  if ((side==='left' && swipe < -36) || (side==='right' && swipe>36)) {swipe=0;setDrawer(side,'drag');}
},{passive:false});
document.addEventListener('dragover',event=>{
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  document.querySelector('#drop-zone')?.classList.add('drag-over');
});
document.addEventListener('dragleave',event=>{
  if (event.target instanceof HTMLElement && event.target.id==='drop-zone') event.target.classList.remove('drag-over');
});
document.addEventListener('drop',event=>{
  event.preventDefault();
  document.querySelector('#drop-zone')?.classList.remove('drag-over');
  const file=event.dataTransfer?.files[0];
  if (!file) return;
  if (modal.querySelector('#course-request-text')) return;
  void run(async()=>{
    if (modal.open && !importingFor) return;
    if (!modal.open || !importingFor) {
      if (!selectedExamId) {notify('시험을 먼저 추가하세요.');return;}
      await importDialog(selectedExamId);
    }
    const path=api.subjects.pathForFile(file);
    if (path) await previewZip(path);
  });
});
modal.addEventListener('close',()=>{pendingZip=undefined;importingFor='';replacing='';pendingMockExit=null;});
window.setInterval(tick,500);
const stopWatchingUpdates = api.system.onUpdateStatus(setUpdateStatus);
window.addEventListener('pagehide', stopWatchingUpdates, { once: true });
void api.system.updateStatus().then(setUpdateStatus, () => {});
void run(async()=>{preferences=await api.system.preferences();await refresh();render();});
