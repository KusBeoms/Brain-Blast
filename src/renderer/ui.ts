import type { ModeName } from '../shared/contracts';

const icons = {
  left: '927d8792485d4d30', leftDark: 'a5bc9af37f2cd080', right: 'f4af33f80dc00278', rightDark: '5afde411dd030ff1',
  play: '20caf61af1753d8c', repeat: 'b1457ec3968e0614', repeatDark: '6a0ca751a5cb25ea',
  calendar: '930eedea2aa50231', calendarDark: '135b5a1a81ae0a4b', exam: '46aace4375416b3d',
  target: '9f49dfaf2525230e', targetDark: 'c0d120a7a7f23120',
  progress: 'a4306dcc4ecb4e15', progressDark: 'db2d2f054d030bf3',
  cards: '19b62615ea6c7faa', cardsDark: 'c7c06522702fee37', cardMode: 'a90febadb3c7884b',
  orbit: 'ce9f18df0f9c1f56', clock: '8631a95ad0254162', clockDark: '587d51629fdecf15',
  bolt: '6242359ed3350ab1', flip: 'cbd6e23b7e6f48c5', flipBack: '41fe83a4d4fded53',
  chevron: '9c751875c0b67f41', drawerChevron: 'd1c2dd45b0918c30', subjectArrow: 'ee490b1cbfd7b02a',
  quiz: 'b1db0b0b39104ccf', quizMode: '09e9d441fabaa816', quizStart: 'f65331bf586d54e2',
  note: 'c186bbfe990f783d', noteSmall: '660a75ffc420711a', noteMode: 'a509663a8cd44848',
  sun: '21e8770f1721780e', moon: 'b2e539ed4d6f6acd', back: '31b259c7b6002d7b',
  check: 'ad1082ba64a13327', last: 'ab032f7d5fcf8bb4', checkQuiz: '13dc66b591a806bd',
  down: '232726d1607a7858', up: '4311ce2f7d149ec3', complete: 'fcd40826732040ec', house: '16d471e1232ca1bd',
  close: '1cbf901434f1bc8a', keyboard: 'bfaa6c0ae6eb898b', settings: '503e33243e935933'
} as const;
export type Icon = keyof typeof icons;
export const modes: Record<ModeName, string> = {
  flashcard: '플래시카드', mcq: '객관식', summary: '핵심 요약', cloze: '빈칸', ox: 'OX',
  matching: '매칭', ordering: '순서 배열', recall: '백지 복습', compare: '비교 학습',
  worked: '단계별 풀이', numeric: '수치형 풀이', image: '이미지 가리기', mock: '모의고사'
};
export const modeNames = Object.keys(modes) as ModeName[];

export function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch] ?? ch));
}
export function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function arr(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
export function str(value: unknown): string { return typeof value === 'string' || typeof value === 'number' ? String(value) : ''; }
export function icon(name: Icon, classes = ''): string {
  return `<img alt="" draggable="false" class="icon ${classes}" src="assets/${icons[name]}.svg">`;
}
export function iconButton(name: Icon, label: string, action: string, classes = '', attributes = ''): string {
  return `<button type="button" class="icon-button ${classes}" data-action="${action}" aria-label="${esc(label)}" title="${esc(label)}" ${attributes}>${icon(name)}</button>`;
}
export function action(label: string, handler: string, classes = 'button', attributes = ''): string {
  return `<button type="button" class="${classes}" data-action="${handler}" ${attributes}>${esc(label)}</button>`;
}
export function remaining(start: string | null | undefined): number | null {
  return start ? Math.max(0, Math.ceil((Date.parse(start) - Date.now()) / 3600000)) : null;
}
export function examDate(date: string | null, full = false): string {
  if (!date) return '시험 일시 미정';
  return new Intl.DateTimeFormat('ko-KR', {
    month: 'long', day: 'numeric', weekday: 'long', ...(full ? { hour: 'numeric', minute: '2-digit' } as const : {})
  }).format(new Date(date));
}
export function clock(seconds: number): string {
  return [Math.floor(seconds / 3600), Math.floor(seconds % 3600 / 60), seconds % 60]
    .map(x => String(x).padStart(2, '0')).join(':');
}
export function shuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
