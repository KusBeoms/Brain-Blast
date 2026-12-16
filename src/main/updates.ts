import type { AppUpdater } from 'electron-updater';
import type { UpdateState, UpdateStatus } from '../shared/contracts';

export class AppUpdates {
  status: UpdateStatus;

  constructor(
    private readonly updater: AppUpdater | null,
    private readonly currentVersion: string,
    private readonly publish: (status: UpdateStatus) => void
  ) {
    this.status = { currentVersion, phase: updater ? 'idle' : 'unavailable' };
    if (!updater) return;

    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = false;
    updater.autoRunAppAfterInstall = true;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.on('update-not-available', () => this.set({ phase: 'up-to-date' }));
    updater.on('update-available', ({ version }) => this.set({ phase: 'downloading', version }));
    updater.on('download-progress', ({ percent }) => {
      if (this.status.phase === 'downloading' && Number.isFinite(percent)) {
        this.set({
          phase: 'downloading',
          version: this.status.version,
          percent: Math.max(0, Math.min(100, Math.round(percent)))
        });
      }
    });
    updater.on('update-downloaded', ({ version }) => this.set({ phase: 'ready', version }));
    updater.on('update-cancelled', () => this.set({ phase: 'idle' }));
    updater.on('error', () => this.set({ phase: 'error' }));
  }

  async check(): Promise<void> {
    const updater = this.updater;
    if (!updater || ['checking', 'downloading', 'ready', 'installing'].includes(this.status.phase)) return;
    this.set({ phase: 'checking' });
    try {
      const result = await updater.checkForUpdates();
      if (!result) {
        this.set({ phase: 'unavailable' });
      } else if (result.downloadPromise) {
        await result.downloadPromise;
      }
    } catch {
      this.set({ phase: 'error' });
    }
  }

  install(): void {
    if (!this.updater || this.status.phase !== 'ready') throw new Error('설치할 업데이트가 준비되지 않았어요.');
    this.set({ phase: 'installing', version: this.status.version });
    try {
      this.updater.quitAndInstall();
    } catch {
      this.set({ phase: 'error' });
    }
  }

  private set(next: UpdateState): void {
    if (next.phase === 'error' && this.status.phase === 'error') return;
    this.status = { ...next, currentVersion: this.currentVersion };
    this.publish(this.status);
  }
}
