import { EventEmitter } from 'node:events';
import type { AppUpdater } from 'electron-updater';
import { describe, expect, it, vi } from 'vitest';
import { AppUpdates } from '../src/main/updates';

function testUpdater() {
  const driver = Object.assign(new EventEmitter(), {
    checkForUpdates: vi.fn<() => Promise<unknown>>(),
    quitAndInstall: vi.fn()
  });
  const publish = vi.fn();
  const updates = new AppUpdates(driver as unknown as AppUpdater, '0.1.2', publish);
  return { driver, publish, updates };
}

describe('GitHub update status', () => {
  it('keeps updater-free builds offline', async () => {
    const publish = vi.fn();
    const updates = new AppUpdates(null, '0.1.2', publish);
    await updates.check();
    expect(updates.status).toEqual({ currentVersion:'0.1.2', phase:'unavailable' });
    expect(publish).not.toHaveBeenCalled();
    expect(() => updates.install()).toThrow();
  });

  it('checks once, downloads, and lets the user choose when to restart', async () => {
    const { updates, driver, publish } = testUpdater();
    let finishDownload!: () => void;
    const downloadPromise = new Promise<void>(resolve => { finishDownload = resolve; });
    driver.checkForUpdates.mockImplementation(async () => {
      driver.emit('update-available', { version:'0.1.3' });
      return { downloadPromise };
    });

    const check = updates.check();
    await updates.check();
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(driver).toMatchObject({ autoDownload:true, autoInstallOnAppQuit:false, allowDowngrade:false });
    expect(updates.status.phase).toBe('downloading');
    expect(() => updates.install()).toThrow();

    driver.emit('download-progress', { percent:51.25 });
    expect(publish).toHaveBeenLastCalledWith({
      currentVersion:'0.1.2', phase:'downloading', version:'0.1.3', percent:51
    });
    driver.emit('update-downloaded', { version:'0.1.3' });
    finishDownload();
    await check;
    expect(updates.status).toMatchObject({ phase:'ready', version:'0.1.3' });
    expect(driver.quitAndInstall).not.toHaveBeenCalled();
    updates.install();
    expect(driver.quitAndInstall).toHaveBeenCalledOnce();
    expect(updates.status.phase).toBe('installing');
  });

  it('recovers from a network error and reports when the app is current', async () => {
    const { updates, driver, publish } = testUpdater();
    driver.checkForUpdates.mockRejectedValueOnce(new Error('offline'));
    await updates.check();
    expect(updates.status.phase).toBe('error');
    driver.checkForUpdates.mockImplementationOnce(async () => {
      driver.emit('update-not-available');
      return { isUpdateAvailable:false };
    });
    await updates.check();
    expect(updates.status.phase).toBe('up-to-date');
    expect(publish).toHaveBeenCalledTimes(4);
  });
});
