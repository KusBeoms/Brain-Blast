export type ModeName =
  | 'summary' | 'flashcard' | 'cloze' | 'mcq' | 'ox' | 'matching'
  | 'ordering' | 'recall' | 'compare' | 'worked' | 'numeric' | 'image' | 'mock';

export type ModePlan = Partial<Record<ModeName, {
  status: 'primary' | 'optional' | 'off';
  reason?: string;
}>>;

export interface CourseManifest {
  datasetId: string;
  revision: number;
  subject: { name: string; field?: string; level?: string; language?: string };
  unitFiles: Array<{ id: string; path: string }>;
  modePlan?: ModePlan;
  knownGaps?: string[];
  mocks?: MockExam[];
  [key: string]: unknown;
}

export interface MockExam {
  id: string;
  title: string;
  questionIds: string[];
  durationSeconds: number;
  reveal: 'after_submit' | 'after_question' | 'never';
}

export interface UnitDocument {
  id: string;
  title: string;
  concepts?: Array<Record<string, unknown>>;
  questions?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export interface ExamRecord {
  id: string;
  name: string;
  startsAt: string | null;
  archived: boolean;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SubjectRecord {
  datasetId: string;
  name: string;
  revision: number;
  unitCount: number;
  questionCount: number;
  createdAt: string;
}

export interface ExamSubjectSummary extends SubjectRecord {
  correctAnswers: number;
  gradedQuestions: number;
  answeredQuestions: number;
  incorrectQuestions: number;
  examNotes: string;
}

export interface ImportPreview {
  manifest: CourseManifest;
  units: Array<{ id: string; title: string; conceptCount: number; questionCount: number }>;
  assetCount: number;
  warnings: string[];
  replacement?: { revision: number; exams: number };
}

export interface ImportResult extends ImportPreview {
  imported: true;
}

export interface StudyQuestion {
  id: string;
  datasetId: string;
  unitId: string;
  unitTitle: string;
  data: Record<string, unknown>;
}

export interface StudyOptions {
  limit?: number;
  mode?: ModeName;
  datasetId?: string;
  mockId?: string;
  review?: boolean | 'questions';
  quick?: boolean;
}

export interface StudySession {
  sessionId: string;
  questions: StudyQuestion[];
  mock?: MockExam;
  deadline?: number;
}

export interface Preferences {
  theme: 'light' | 'dark';
  reminderMinutes: number | null;
  sleepStart: string | null;
  sleepEnd: string | null;
  autoCheckUpdates?: boolean;
}

export type UpdateState =
  | { phase: 'unavailable' | 'idle' | 'checking' | 'up-to-date' | 'error' }
  | { phase: 'downloading'; version: string; percent?: number }
  | { phase: 'ready' | 'installing'; version: string };

export type UpdateStatus = UpdateState & { currentVersion: string };

export interface SubjectOptions {
  name: string;
  examNotes: string;
  disabledModes: ModeName[];
}

export interface CourseDetails {
  manifest: CourseManifest;
  units: UnitDocument[];
  modes: Partial<Record<ModeName, number>>;
  availableModes: Partial<Record<ModeName, number>>;
  options?: SubjectOptions;
}

export interface StudyOverview {
  recent: { datasetId: string; subject: string; unit: string; mode: ModeName } | null;
  due: number;
  dueCards: number;
  nextDue: string | null;
  nextUpcomingDue: string | null;
}

export interface GradeResult {
  correct: boolean | null;
  score: number | null;
  maxScore: number;
  feedback: string;
  needsSelfGrading: boolean;
}

export interface MockAnswerResult {
  questionId: string;
  answer: unknown;
  grade: GradeResult;
}

export interface BrainBlastAPI {
  exams: {
    list(): Promise<ExamRecord[]>;
    create(input: { name: string; startsAt?: string | null }): Promise<ExamRecord>;
    duplicate(id: string, input: { name: string; startsAt?: string | null }): Promise<ExamRecord>;
    update(id: string, input: Partial<Pick<ExamRecord, 'name' | 'startsAt' | 'pinned' | 'archived'>>): Promise<ExamRecord>;
    remove(id: string): Promise<void>;
    attachSubject(examId: string, datasetId: string): Promise<void>;
    detachSubject(examId: string, datasetId: string): Promise<void>;
    subjects(examId: string): Promise<ExamSubjectSummary[]>;
  };
  subjects: {
    list(): Promise<SubjectRecord[]>;
    chooseZip(): Promise<string | null>;
    previewZip(path: string): Promise<ImportPreview>;
    importZip(path: string): Promise<ImportResult>;
    getManifest(datasetId: string): Promise<CourseManifest>;
    details(datasetId: string, examId?: string): Promise<CourseDetails>;
    setOptions(examId: string, datasetId: string, input: SubjectOptions): Promise<void>;
    addZip(examId: string, path: string, replaceDatasetId?: string): Promise<ImportResult>;
    exportZip(datasetId: string): Promise<boolean>;
    courseRequest(): Promise<string>;
    copyCourseRequest(): Promise<void>;
    saveCourseKit(): Promise<boolean>;
    pathForFile(file: File): string;
    image(datasetId: string, path: string): Promise<{ mime: string; bytes: Uint8Array }>;
  };
  study: {
    start(examId: string, options?: StudyOptions): Promise<StudySession>;
    answer(sessionId: string, questionId: string, answer: unknown): Promise<GradeResult>;
    saveMockDraft(sessionId: string, questionId: string, answer: unknown, check?: boolean): Promise<GradeResult | null>;
    submitMock(sessionId: string): Promise<MockAnswerResult[]>;
    finish(sessionId: string): Promise<void>;
    overview(examId: string): Promise<StudyOverview>;
  };
  system: {
    preferences(): Promise<Preferences>;
    setPreferences(prefs: Preferences): Promise<Preferences>;
    backup(): Promise<boolean>;
    restore(): Promise<boolean>;
    sample(): Promise<ExamRecord>;
    updateStatus(): Promise<UpdateStatus>;
    checkForUpdates(): Promise<void>;
    installUpdate(): Promise<void>;
    onUpdateStatus(listener: (status: UpdateStatus) => void): () => void;
  };
}

export const MODE_NAMES: ModeName[] = [
  'summary', 'flashcard', 'cloze', 'mcq', 'ox', 'matching', 'ordering',
  'recall', 'compare', 'worked', 'numeric', 'image', 'mock'
];
