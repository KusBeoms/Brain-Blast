import type {
  CourseDetails, ExamRecord, ExamSubjectSummary, ImportPreview, ModeName, Preferences, StudyOptions, StudyOverview, StudySession, UpdateStatus
} from '../shared/contracts';
import { action, arr, clock, esc, examDate, icon, iconButton, modeNames, modes, obj, remaining, str } from './ui.js';
import { answerText, explanation, feedbackFor, initialQuestionState, pairValues, questionInput, stepText } from './questions.js';
import type { QuestionState } from './questions.js';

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
let studyOptions: StudyOptions = {};
let questionStates: QuestionState[] = [];
let questionIndex = 0;
let summaryIndex = 0;
let cardBack = false;
let cardMotion = '';
let finished = 0;
let mockSolution = false;
let pausedPage: 'quiz' | 'flashcard' | null = null;
let imageUrl: string | undefined;
let statusTimeout: number;
let timerStarted: number | null = null;
let timerElapsed = 0;
let importingFor = '';
let replacing = '';
let pendingZip: { path: string; preview: ImportPreview } | undefined;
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
  leftButton.innerHTML = icon(dark() ? 'leftDark' : 'left');
  rightButton.innerHTML = icon(dark() ? 'rightDark' : 'right');
  leftButton.setAttribute('aria-expanded', String(drawer === 'left'));
  rightButton.setAttribute('aria-expanded', String(drawer === 'right'));
}

function stopwatch(): string {
  const positions = [[139.6,82.92],[165.09,94.81],[181.22,117.85],[183.68,145.87],[171.79,171.37],[148.75,187.5],[120.72,189.96],[95.23,178.07],[79.09,155.03],[76.64,127],[88.53,101.51],[111.57,85.37]];
  return `<button type="button" class="stopwatch" data-action="stopwatch" aria-label="실시간 스톱워치">
    ${icon('orbit', 'stopwatch-orbit')}${icon(dark() ? 'clockDark' : 'clock', 'stopwatch-face')}
    <span class="dial-numbers" aria-hidden="true">${positions.map(([x,y], i) => `<span data-x="${x}" data-y="${y}">${i * 5 || 60}</span>`).join('')}</span>
    <span class="stopwatch-hint">실시간 시계 보기</span>
    </button>`;
}

function dashboard(): string {
  const e = currentExam();
  const h = remaining(e?.startsAt);
  const [correct, answered, total, graded] = currentSubjects().reduce(([a,b,c,d], s) =>
    [a + s.correctAnswers, b + s.answeredQuestions, c + s.questionCount, d + s.gradedQuestions], [0,0,0,0]);
  const understanding = graded ? Math.round(correct / graded * 100) : 0;
  return `<section class="page dashboard">
    <div class="heading"><h1>시험 준비 현황</h1></div>
    <div class="hero"><div class="hero-copy">
    <h2>${esc(e?.name ?? '다가오는 시험이 없어요')}</h2>
    <div class="date">${icon(dark() ? 'calendarDark' : 'calendar')} ${e ? esc(examDate(e.startsAt,true)) : '시험과 과목을 추가해 학습을 시작하세요.'}</div>
    ${e ? `<div class="countdown">${h === null ? '<span class="no-date">일정 미정</span>' : h === 0 ?
      '<span class="no-date">시험 시작 시간이 지났어요</span>' : `<strong data-hours>${h}</strong><span class="time-label">시간 남음</span>`}
      ${iconButton('play', '이어서 학습', 'continue-study', 'primary')}</div>` :
      `<div class="hero-actions tools">${action('새 시험', 'new-exam', 'button primary')}${action('예시 과목 열기', 'sample')}</div>`}
    </div>${stopwatch()}</div>
    <div class="metrics">
      <section class="metric"><div class="metric-name">${icon(dark() ? 'targetDark' : 'target')} 현재 이해도</div><div class="metric-count"><b>${understanding}%</b></div>
      <progress class="bar" value="${understanding}" max="100" aria-label="현재 이해도"></progress></section>
      <section class="metric"><div class="metric-name">${icon(dark() ? 'progressDark' : 'progress')} 학습 진도</div><div class="metric-count"><b>${answered} / ${total}</b><span class="muted">개</span></div>
      <progress class="bar" value="${answered}" max="${Math.max(total,1)}" aria-label="학습 진도"></progress></section>
    </div>
    <div class="recent">${icon(dark() ? 'cardsDark' : 'cards')} <small class="muted">최근 학습</small>
    <b>${overview?.recent ? `${esc(overview.recent.subject)} · ${esc(overview.recent.unit)}` : '학습 기록 없음'}</b>
    ${overview?.due ? action(`복습 ${overview.due}개`, 'due-study', 'text-button') : ''}
    ${iconButton(dark() ? 'repeatDark' : 'repeat', '최근 학습 복습', 'recent-study', '', overview?.recent ? '' : 'disabled')}</div>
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
  if (!details) return '<p class="empty">시험과 과목에서 과목을 선택하세요.</p>';
  const row = (label: string, key: string, iconName: 'cardMode' | 'quizMode' | 'noteMode', count: number) =>
    `<button type="button" class="drawer-row mode action-row" data-action="start-mode" data-mode="${key}" ${count ? '' : 'disabled title="학습 자료가 부족합니다"'}>${icon(iconName)}${esc(label)}${icon('drawerChevron')}</button>`;
  const counts = details.modes;
  const quick = ['mcq','ox','cloze','numeric'].reduce((sum, m) => sum + (counts[m as ModeName] ?? 0), 0);
  return row('플래시카드', 'flashcard', 'cardMode', counts.flashcard ?? 0)
    + row('빠른 퀴즈', 'quick', 'quizMode', quick)
    + row('핵심 요약', 'summary', 'noteMode', counts.summary ?? 0)
    + modeNames.filter(mode => !['flashcard','summary'].includes(mode) && counts[mode])
      .map(mode => row(modes[mode], mode, mode === 'mock' ? 'noteMode' : 'quizMode', counts[mode] ?? 0)).join('');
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
  return `<div class="crumb"><span>${esc(currentExam()?.name)}</span>${icon('chevron')}<b>${esc(currentSubject()?.name ?? '전체 과목')}</b></div>`;
}

function flashcard(): string {
  const question = currentQuestion()!;
  const q = question.data;
  const subject = currentSubject()?.name ?? '';
  const number = study!.questions.length;
  return `<section class="page"><div class="heading"><h1>플래시카드</h1><small class="muted">${esc(subject)}</small></div>
    <div class="deck ${cardMotion === 'flip' ? '' : cardMotion}"><div class="deck-count">${questionIndex+1} / ${number}</div>
    <div class="card-stack"><div class="card-face ${cardBack ? 'back' : ''} ${cardMotion === 'flip' ? 'flip' : ''}" data-action="flip" data-card>
    <div class="card-label">${cardBack ? '정답' : '질문'} ${icon(cardBack ? 'check' : 'bolt')}</div>
    <div class="card-topic">${esc(labels(q) || question.unitTitle)}</div>
    <div class="card-text preserve"><p>${esc(cardBack ? answerText(q) : q.prompt ?? q.question)}</p>
    ${cardBack && explanation(q) ? `<p>${esc(explanation(q))}</p>` : ''}</div>
    <div class="card-foot">${iconButton(cardBack ? 'flipBack' : 'flip', cardBack ? '질문 다시 보기' : '정답 보기', 'flip', cardBack ? '' : 'primary')}</div>
    </div></div>
    <div class="deck-nav"><span>${questionIndex > 0 && !cardBack ? iconButton('up','이전 카드','previous-card') : ''}</span>
    <div class="deck-dots" aria-label="덱 진행">${Array.from({ length: Math.min(20,number) }, (_,i) => `<i class="${i === Math.min(questionIndex,19) ? 'current' : ''}"></i>`).join('')}</div>
    <span>${cardBack ? iconButton(questionIndex+1 === number ? 'last' : 'down', questionIndex+1 === number ? '플래시카드 완료' : '다음 카드', 'next-card', 'primary') : ''}</span></div>
    </div></section>`;
}

function quiz(): string {
  const question = currentQuestion()!, q = question.data, state = currentState();
  const mode = q.mode as ModeName;
  const title = study?.mock?.title ?? (studyOptions.quick ? '빠른 퀴즈' : studyOptions.mode ? modes[studyOptions.mode] : modes[mode] ?? '빠른 퀴즈');
  const hints = arr(q.hints).map(stepText).filter(Boolean);
  const canShowHints = !study?.mock && !state.grade;
  const activeMock = study?.mock && !mockSolution;
  const displayState = mockSolution ? { ...state, finished: true, hiddenResult: false } : state;
  return `<section class="page narrow">${breadcrumb()}<div class="mode-title"><span class="mode-icon">${icon('quiz')}</span><h1>${esc(title)}</h1>
    <small>${activeMock ? '<b id="mock-countdown" aria-label="남은 시간"></b> · ' : ''}${study!.questions.length > 1 ? `${questionIndex+1} / ${study!.questions.length}` : ''}</small></div>
    <div class="quiz"><div class="prompt"><p class="topic">${esc(labels(q) || question.unitTitle)}</p>
    <h2 class="preserve">${esc(q.prompt ?? q.question ?? q.title)}</h2></div>
    ${questionInput(question, displayState)}
    ${canShowHints && hints.length ? `<details class="answer-form"><summary>힌트</summary><ol>${hints.map(h => `<li>${esc(h)}</li>`).join('')}</ol></details>` : ''}
    ${mockSolution && state.grade?.needsSelfGrading ? feedbackFor(question,displayState,false,true) : mockSolution ? `<div class="feedback"><div><h3>${state.grade ? (state.grade.correct === true ? '정답이에요!' : '정답을 확인해 보세요.') : '미응답'}</h3><p class="preserve">${esc(answerText(q))}</p><p class="preserve">${esc(explanation(q))}</p></div></div>`
      : feedbackFor(question, displayState, questionIndex+1 < study!.questions.length)}
    </div>
    ${activeMock ? `<div class="session-nav">${action('이전 문항','mock-prev','button',questionIndex === 0 ? 'disabled' : '')}${action('다음 문항','mock-next','button',questionIndex+1 === study!.questions.length ? 'disabled' : '')}${action('모의고사 제출','finish-mock','button primary')}</div>` : ''}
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
    <div class="setting-row"><b>화면 테마</b><div class="tools">${iconButton('sun','라이트 모드','theme-light',dark() ? '' : 'primary',`aria-pressed="${!dark()}"`)}
    ${iconButton('moon','다크 모드','theme-dark',dark() ? 'primary' : '',`aria-pressed="${dark()}"`)}</div></div>
    <div class="setting-row"><b>시험 알림</b>${action(preferences.reminderMinutes === null ? '설정' : `시험 ${preferences.reminderMinutes}분 전`,'reminder','text-button')}</div>
    <div class="shortcuts"><h3>사이드바 단축키</h3><div class="shortcut">시험 · 과목 <kbd>⌘ B</kbd></div><div class="shortcut">학습 방법 <kbd>⌘ ⌥ B</kbd></div></div>
    <div class="setting-row"><b>로컬 데이터</b><div class="tools">${action('백업','backup','button')}${action('복원','restore-confirm','button')}</div></div>
    <div id="updates-panel">${updatePanel()}</div>
    </div>${iconButton('back','설정에서 나가기','settings-back')}</section>`;
}

function completion(): string {
  const isCard = studyOptions.mode === 'flashcard';
  const score = questionStates.reduce((sum,s) => sum+(s.grade?.score ?? 0),0);
  const title = study?.mock?.title ?? (isCard ? '플래시카드' : '빠른 퀴즈');
  return `<section class="page"><div class="heading"><h1>${esc(title)}</h1><small class="muted">${esc(currentSubject()?.name)}</small></div>
    <div class="completion"><div class="completion-mark">${icon('complete')}</div><h1>학습 완료</h1>
    <div class="metric-count"><b>${finished} / ${study?.questions.length ?? finished}</b></div>
    ${isCard || study?.mock?.reveal === 'never' ? '' : `<p class="muted">획득 점수 ${score}점</p>`}
    <div class="completion-actions">${iconButton('repeat','다시 풀기','again')}${iconButton('house','홈으로','home','primary')}</div>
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
  if (focus && !drawer) view.focus({ preventScroll: true });
  if (page === 'quiz') void populateImage().catch(notify);
  tick();
}

function showPage(next: Page): void {
  page = next;
  if (drawer) setDrawer(null);
  view.scrollIntoView({ block: 'start' });
  render(true);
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
    if (currentState()?.grade && (!currentState().hiddenResult || mockSolution)) return;
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#081229';
    context.fillRect(Number(mask.x)*canvas.width,Number(mask.y)*canvas.height,Number(mask.w)*canvas.width,Number(mask.h)*canvas.height);
  };
  image.src = imageUrl;
}

function dialog(title: string, content: string): void {
  modal.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${esc(title)}</h2>${iconButton('close','닫기','close-modal')}</div><div class="dialog-content">${content}</div>`;
  if (!modal.open) modal.showModal();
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
    `<div class="drop-zone" id="drop-zone"><p>과목 ZIP을 여기에 놓으세요.</p>${action('파일 선택','choose-zip','button primary')}</div>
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
  let preview: ImportPreview;
  try { preview = await api.subjects.previewZip(path); }
  catch (error) {
    dialog('파일 검사 실패', `<p class="accent preserve">${esc(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /,'') : error)}</p>
      <div class="dialog-actions">${action('다른 파일 선택','choose-zip','button primary')}</div>`);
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
  if (study && page !== 'complete' && !mockSolution) await api.study.finish(study.sessionId);
  study = null;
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
  if (study && page === 'flashcard' && options.mode === 'flashcard' && studyOptions.datasetId === selectedDatasetId) { if (drawer) setDrawer(null); return; }
  const scoped = { ...options, ...(options.review ? {} : { datasetId: selectedDatasetId }), ...(options.mode === 'flashcard' ? { limit: options.limit ?? 3 } : {}) };
  const next = await api.study.start(selectedExamId,scoped);
  const previous = study;
  try { await leaveStudy(); } catch (error) {
    await api.study.finish(next.sessionId);
    study = previous;
    throw error;
  }
  study = next;
  studyOptions = scoped;
  cardBack = false;
  finished = 0;
  questionIndex = 0;
  questionStates = study.questions.map(initialQuestionState);
  if (modal.open) modal.close();
  showPage(options.mode === 'flashcard' ? 'flashcard' : 'quiz');
}
function preferredMode(): StudyOptions {
  if (details?.modes.flashcard) return { mode: 'flashcard' };
  if (details && modeNames.some(mode=>mode !== 'mock' && mode !== 'summary' && details?.modes[mode])) return {};
  if (details?.modes.summary) return { mode:'summary' };
  if (details?.modes.mock) return { mode:'mock' };
  return {};
}
async function submitAnswer(answer: unknown, score?: number): Promise<void> {
  const q = currentQuestion(), state = currentState();
  if (!study || !q || !state || (state.grade && score === undefined)) return;
  const reveal = study.mock?.reveal;
  const result = await api.study.answer(study.sessionId,q.id,score === undefined ? answer : { text: answer,score });
  state.grade = result;
  state.choice = answer;
  state.formAnswer = answer;
  state.hiddenResult = !!reveal && reveal !== 'after_question' && !mockSolution;
  if (study.mock && result.needsSelfGrading && score === undefined && state.hiddenResult) state.locked = true;
  render();
}
async function finishSession(): Promise<void> {
  if (!study || page === 'complete') return;
  await api.study.finish(study.sessionId);
  pausedPage = null;
  finished = questionStates.filter(state=>state.grade).length;
  await refresh();
  showPage('complete');
}
function flipCard(): void {
  cardBack = !cardBack;
  cardMotion = 'flip';
  render();
  view.querySelector<HTMLElement>('.card-foot button')?.focus({preventScroll:true});
}
async function advanceCard(): Promise<void> {
  const q = currentQuestion();
  if (!study || !q || !cardBack) return;
  if (!currentState().grade) currentState().grade = await api.study.answer(study.sessionId,q.id,{ reviewed:true });
  if (questionIndex+1 === study.questions.length) { await finishSession(); return; }
  questionIndex++;
  cardBack = false;
  cardMotion = 'next';
  render();
}
function tick(): void {
  const hours = view.querySelector<HTMLElement>('[data-hours]');
  const left = remaining(currentExam()?.startsAt);
  if (hours && left !== null) hours.textContent = String(left);
  const timer = document.querySelector<HTMLElement>('#stopwatch-time');
  if (timer) timer.textContent = clock(Math.floor((timerElapsed + (timerStarted === null ? 0 : Date.now()-timerStarted))/1000));
  const count = document.querySelector<HTMLElement>('#mock-countdown');
  if (study?.deadline && (count || pausedPage === 'quiz')) {
    const rest = Math.max(0,Math.ceil((study.deadline-Date.now())/1000));
    if (count) count.textContent = clock(rest).replace(/^00:/,'');
    if (rest === 0) void run(finishSession);
  }
}
function timerDialog(): void {
  dialog('실시간 스톱워치',`<div class="timer-number" id="stopwatch-time" aria-label="경과 시간">00:00:00</div>
    <div class="dialog-actions">${action('초기화','timer-reset')}${action(timerStarted === null ? '시작' : '일시 정지','timer-toggle','button primary')}</div>`);
  tick();
}

function confirm(title: string, content: string, button: string, handler: string, attributes = ''): void {
  dialog(title,`<p>${esc(content)}</p><div class="dialog-actions">${action('취소','close-modal')}${action(button,handler,'button primary',attributes)}</div>`);
}
function dataAttributes(id: string,dataset: string): string { return `data-id="${esc(id)}" data-dataset="${esc(dataset)}"`; }

async function handleAction(element: HTMLElement): Promise<void> {
  const { action: name,id='',dataset='',exam='',value='',mode='',index='0' } = element.dataset;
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
    case 'pick-exam': await chooseExam(id); showPage('home'); break;
    case 'pick-subject': await chooseExam(exam,id); if (details?.modes.flashcard) await startStudy({mode:'flashcard'}); else { showPage('home'); setDrawer('right'); } break;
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
      preferences=await api.system.setPreferences({...preferences,theme:name==='theme-dark'?'dark':'light'}); render(); break;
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
    case 'continue-study': if (study && pausedPage) {const resume=pausedPage;pausedPage=null;showPage(resume);} else await startStudy(preferredMode()); break;
    case 'quick-study': await startStudy({quick:true}); break;
    case 'due-study': await startStudy({review:true}); break;
    case 'recent-study':
      if (overview?.recent) { selectedDatasetId=overview.recent.datasetId; await refresh(); await startStudy({mode:overview.recent.mode}); } break;
    case 'mock-start': await startStudy({mode:'mock',mockId:id}); break;
    case 'flip': flipCard(); break;
    case 'next-card': await advanceCard(); break;
    case 'previous-card': if (questionIndex>0) { questionIndex--; cardBack=false; cardMotion='prev'; render(); } break;
    case 'choose-answer': await submitAnswer(currentQuestion()?.data.mode==='ox' ? value==='true' : {choiceId:value}); break;
    case 'next-question':
      if (study && questionIndex+1<study.questions.length) { questionIndex++; render(); } else await finishSession(); break;
    case 'mock-prev': if (questionIndex>0) { questionIndex--; render(); } break;
    case 'mock-next': if (study && questionIndex+1<study.questions.length) { questionIndex++; render(); } break;
    case 'finish-mock': await finishSession(); break;
    case 'mock-solutions': mockSolution=true; questionIndex=0; showPage('quiz'); break;
    case 'mock-result': showPage('complete'); break;
    case 'worked-step': currentState().steps++; render(); break;
    case 'order-up':
    case 'order-down': {
      const order=currentState().ordered, at=Number(index), to=at+(name==='order-up'?-1:1);
      if (to>=0 && to<order.length) [order[at],order[to]]=[order[to],order[at]];
      render(); break;
    }
    case 'summary-prev': summaryIndex--; render(); break;
    case 'summary-next': summaryIndex++; render(); break;
    case 'again': await startStudy(studyOptions); break;
    case 'close-modal': modal.close(); break;
    case 'stopwatch': timerDialog(); break;
    case 'timer-toggle':
      if (timerStarted===null) timerStarted=Date.now(); else {timerElapsed+=Date.now()-timerStarted; timerStarted=null;} timerDialog(); break;
    case 'timer-reset': timerElapsed=0; timerStarted=null; timerDialog(); break;
  }
}

leftButton.addEventListener('click',()=>setDrawer('left'));
rightButton.addEventListener('click',()=>setDrawer('right'));
async function openHome(): Promise<void> {
  if (study && ['quiz','flashcard'].includes(page) && !mockSolution) {
    pausedPage=page as 'quiz'|'flashcard';
  } else if (page==='complete' || mockSolution) {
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
  if (!(event.target instanceof HTMLInputElement) || event.target.id!=='exam-search') return;
  search=event.target.value;
  const rows=document.querySelector('#exam-rows');
  if (rows) rows.innerHTML=examRows();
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
        if (!id) setDrawer('left');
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
        const q=currentQuestion()?.data;
        if (!q) break;
        const answer=q.mode==='numeric' ? {value:Number(data.get('value'))}
          : q.mode==='matching' ? arr(q.pairs).map((pair,i)=>[pairValues(pair)[0],str(data.getAll('match')[i])])
          : q.mode==='ordering' ? currentState().ordered.map(i=>stepText(arr(q.correctSteps)[i]))
          : q.mode==='compare' && data.has('cell') ? data.getAll('cell').map(str)
          : str(data.get('value'));
        await submitAnswer(answer); break;
      }
      case 'score': await submitAnswer(currentState().formAnswer,Number(data.get('score'))); break;
    }
  });
});

document.addEventListener('keydown',event=>{
  if (modal.open) return;
  if (event.metaKey && event.code==='KeyB') {event.preventDefault();setDrawer(event.altKey?'right':'left');return;}
  if (event.key==='Escape' && drawer) {event.preventDefault();setDrawer(null);return;}
  if (drawer || page!=='flashcard' || (event.target instanceof Element && event.target.closest('input,textarea,select'))) return;
  if (event.code==='Space' && !event.repeat) {event.preventDefault();flipCard();}
  if (event.key==='ArrowDown' && cardBack) {event.preventDefault();void run(advanceCard);}
  if (event.key==='ArrowUp' && questionIndex>0 && !cardBack) {event.preventDefault();questionIndex--;cardMotion='prev';render();}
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
  } else if (start.target==='card' && y< -35 && cardBack && page==='flashcard') {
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
modal.addEventListener('close',()=>{pendingZip=undefined;importingFor='';replacing='';});
window.setInterval(tick,500);
const stopWatchingUpdates = api.system.onUpdateStatus(setUpdateStatus);
window.addEventListener('pagehide', stopWatchingUpdates, { once: true });
void api.system.updateStatus().then(setUpdateStatus, () => {});
void run(async()=>{preferences=await api.system.preferences();await refresh();render();});
