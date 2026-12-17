import { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, session } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import { autoUpdater } from 'electron-updater';
import { openDatabase } from '../services/database';
import { AppService } from '../services/app-service';
import { restoreBackup, saveBackup } from '../services/backup';
import { AppUpdates } from './updates';

let service: AppService;
let database: ReturnType<typeof openDatabase>;
let dbPath: string;
let reminderTimer: NodeJS.Timeout | undefined;
let updateStartup: NodeJS.Timeout | undefined;
let updateTimer: NodeJS.Timeout | undefined;
let updates: AppUpdates;
const rendererPath=path.join(__dirname,'../renderer/index.html');
const rendererUrl=pathToFileURL(rendererPath).href;
const courseKitPath = path.join(__dirname, '../course-kit');
const requestFilename = '과목_제작_요청문.md';
const courseKitFiles = [requestFilename, 'schemas/manifest.schema.json', 'schemas/unit.schema.json'];

function owner(event: IpcMainInvokeEvent): BrowserWindow | null { return BrowserWindow.fromWebContents(event.sender); }
function registerHandlers(): void {
  function handle(channel: string, fn: (event: IpcMainInvokeEvent, ...args: any[])=>unknown): void {
    ipcMain.handle(channel,(event,...args)=>{
      if (!event.senderFrame || event.senderFrame.parent || event.senderFrame.url!==rendererUrl) throw new Error('허용되지 않은 앱 화면입니다.');
      return fn(event,...args);
    });
  }
  handle('exams:list',()=>service.listExams());
  handle('exams:create',(_e,input)=>service.createExam(input));
  handle('exams:duplicate',(_e,id,input)=>service.duplicateExam(id,input));
  handle('exams:update',(_e,id,input)=>service.updateExam(id,input));
  handle('exams:remove',(_e,id)=>service.removeExam(id));
  handle('exams:attach-subject',(_e,id,dataset)=>service.attachSubject(id,dataset));
  handle('exams:detach-subject',(_e,id,dataset)=>service.detachSubject(id,dataset));
  handle('exams:subjects',(_e,id)=>service.subjectsForExam(id));
  handle('subjects:list',()=>service.listSubjects());
  handle('subjects:preview-zip',(_e,file)=>service.previewZip(file));
  handle('subjects:import-zip',(_e,file)=>service.importZip(file));
  handle('subjects:add-zip',(_e,id,file,replacement)=>service.addZip(id,file,replacement));
  handle('subjects:get-manifest',(_e,id)=>service.getManifest(id));
  handle('subjects:details',(_e,id,examId)=>service.details(id,examId));
  handle('subjects:set-options',(_e,examId,id,options)=>service.setSubjectOptions(examId,id,options));
  handle('subjects:image',(_e,id,file)=>service.image(id,file));
  handle('subjects:course-request', () => readFile(path.join(courseKitPath, requestFilename), 'utf8'));
  handle('subjects:copy-course-request', async () => {
    const request = await readFile(path.join(courseKitPath, requestFilename), 'utf8');
    clipboard.writeText(request);
  });
  handle('subjects:save-course-kit', async event => {
    const window = owner(event);
    const options: Electron.SaveDialogOptions = {
      title: '과목 제작 요청문과 스키마 저장',
      defaultPath: '기억폭탄-과목-제작-요청문.zip',
      filters: [{ name: '요청문과 스키마', extensions: ['zip'] }]
    };
    const result = await (window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options));
    if (result.canceled || !result.filePath) return false;
    if (path.resolve(result.filePath) === dbPath) throw new Error('다른 저장 위치를 선택해 주세요.');
    const contents = await Promise.all(courseKitFiles.map(file => readFile(path.join(courseKitPath, file))));
    const zip = new AdmZip();
    courseKitFiles.forEach((file, index) => zip.addFile(file, contents[index]));
    await writeFile(result.filePath, zip.toBuffer());
    return true;
  });
  handle('study:start',(_e,id,options)=>service.startStudy(id,options));
  handle('study:answer',(_e,id,question,answer)=>service.answer(id,question,answer));
  handle('study:save-mock-draft',(_e,id,question,answer,check)=>service.saveMockDraft(id,question,answer,check));
  handle('study:submit-mock',(_e,id)=>service.submitMock(id));
  handle('study:finish',(_e,id)=>service.finishStudy(id));
  handle('study:overview',(_e,id)=>service.overview(id));
  handle('system:preferences',()=>service.preferences());
  handle('system:set-preferences',(_e,p)=>{
    const autoCheckWasOff = service.preferences().autoCheckUpdates === false;
    const result = service.setPreferences(p);
    if (autoCheckWasOff && result.autoCheckUpdates) void updates.check();
    sendReminders();
    return result;
  });
  handle('system:sample',()=>service.addSample());
  handle('system:update-status', () => updates.status);
  handle('system:check-for-updates', () => { void updates.check(); });
  handle('system:install-update', () => updates.install());
  handle('system:choose-course-zip',async event=>{
    const win=owner(event);
    const opts: Electron.OpenDialogOptions={title:'과목 파일 선택',properties:['openFile'],filters:[{name:'기억폭탄 과목 자료',extensions:['zip','json']}]};
    const result=await (win ? dialog.showOpenDialog(win,opts) : dialog.showOpenDialog(opts));
    return result.canceled ? null : result.filePaths[0];
  });
  handle('subjects:export-zip',async (event,id)=>{
    const win=owner(event);
    const filename=service.getManifest(id).subject.name.replace(/[/\\:\x00-\x1f]/g,'_');
    const opts: Electron.SaveDialogOptions={title:'과목 ZIP 내보내기',defaultPath:`${filename}.zip`,filters:[{name:'과목 ZIP',extensions:['zip']}]};
    const result=await (win ? dialog.showSaveDialog(win,opts) : dialog.showSaveDialog(opts));
    if (!result.filePath || result.canceled) return false;
    if (path.resolve(result.filePath)===dbPath) throw new Error('학습 DB를 내보내기 대상으로 선택할 수 없습니다.');
    service.exportZip(id,result.filePath);
    return true;
  });
  handle('system:backup',async event=>{
    const win=owner(event);
    const opts: Electron.SaveDialogOptions={title:'학습 데이터 백업',defaultPath:'기억폭탄-백업.sqlite3',filters:[{name:'기억폭탄 백업',extensions:['sqlite3']}]};
    const result=await (win ? dialog.showSaveDialog(win,opts) : dialog.showSaveDialog(opts));
    if (!result.filePath || result.canceled) return false;
    if (path.resolve(result.filePath)===dbPath) throw new Error('사용 중인 학습 DB를 백업 대상으로 선택할 수 없습니다.');
    await saveBackup(database,result.filePath);
    return true;
  });
  handle('system:restore',async event=>{
    const win=owner(event);
    const opts: Electron.OpenDialogOptions={title:'백업 파일 선택',properties:['openFile'],filters:[{name:'기억폭탄 백업',extensions:['sqlite3']}]};
    const result=await (win ? dialog.showOpenDialog(win,opts) : dialog.showOpenDialog(opts));
    if (result.canceled || !result.filePaths[0]) return false;
    if (path.resolve(result.filePaths[0])===dbPath) throw new Error('사용 중인 학습 DB는 복원 대상에서 제외됩니다.');
    restoreBackup(database,result.filePaths[0]);
    return true;
  });
}

function sendReminders(): void {
  if (!Notification.isSupported()) return;
  for (const exam of service.dueNotifications(new Date())) {
    const time=new Intl.DateTimeFormat('ko-KR',{hour:'numeric',minute:'2-digit'}).format(new Date(exam.startsAt!));
    new Notification({title:exam.name,body:`시험 시작 · ${time}`}).show();
  }
}

function createWindow(): BrowserWindow {
  const window=new BrowserWindow({
    width:1280,height:900,minWidth:620,minHeight:560,title:'기억폭탄',
    backgroundColor:service.preferences().theme==='dark'?'#111525':'#fdfcf8',
    webPreferences:{
      preload:path.join(__dirname,'../preload/preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true
    }
  });
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',(event)=>event.preventDefault());
  void window.loadFile(rendererPath);
  return window;
}

app.setName('기억폭탄');
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData',path.join(app.getPath('appData'),'brain-blast'));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',()=>{
    const window=BrowserWindow.getAllWindows()[0];
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  void app.whenReady().then(()=>{
    session.defaultSession.setPermissionRequestHandler((_web,_name,respond)=>respond(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    dbPath=path.join(app.getPath('userData'),'brain-blast.sqlite3');
    database=openDatabase(dbPath);
    service=new AppService(database);
    const hasUpdateFeed = process.platform === 'darwin' && app.isPackaged &&
      existsSync(path.join(process.resourcesPath, 'app-update.yml'));
    updates = new AppUpdates(hasUpdateFeed ? autoUpdater : null, app.getVersion(), status => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.webContents.getURL() === rendererUrl) window.webContents.send('system:update-status-changed', status);
      }
    });
    if (hasUpdateFeed) {
      const checkAutomatically = () => {
        if (service.preferences().autoCheckUpdates !== false) void updates.check();
      };
      updateStartup = setTimeout(checkAutomatically, 10_000);
      updateTimer = setInterval(checkAutomatically, 6 * 60 * 60 * 1000);
    }
    registerHandlers();
    createWindow();
    sendReminders();
    reminderTimer=setInterval(sendReminders,30000);
    app.on('activate',()=>{if (!BrowserWindow.getAllWindows().length) createWindow();});
  }).catch(error=>{dialog.showErrorBox('기억폭탄을 시작할 수 없습니다',String(error));app.quit();});
}
app.on('window-all-closed',()=>{if (process.platform!=='darwin') app.quit();});
app.on('will-quit',()=>{
  clearInterval(reminderTimer);
  clearTimeout(updateStartup);
  clearInterval(updateTimer);
  database?.close();
});
