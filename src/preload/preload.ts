import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { BrainBlastAPI, UpdateStatus } from '../shared/contracts';

const api: BrainBlastAPI = {
  exams:{
    list:()=>ipcRenderer.invoke('exams:list'),
    create:input=>ipcRenderer.invoke('exams:create',input),
    duplicate:(id,input)=>ipcRenderer.invoke('exams:duplicate',id,input),
    update:(id,input)=>ipcRenderer.invoke('exams:update',id,input),
    remove:id=>ipcRenderer.invoke('exams:remove',id),
    attachSubject:(id,dataset)=>ipcRenderer.invoke('exams:attach-subject',id,dataset),
    detachSubject:(id,dataset)=>ipcRenderer.invoke('exams:detach-subject',id,dataset),
    subjects:id=>ipcRenderer.invoke('exams:subjects',id)
  },
  subjects:{
    list:()=>ipcRenderer.invoke('subjects:list'),
    chooseZip:()=>ipcRenderer.invoke('system:choose-course-zip'),
    previewZip:path=>ipcRenderer.invoke('subjects:preview-zip',path),
    importZip:path=>ipcRenderer.invoke('subjects:import-zip',path),
    addZip:(id,path,replacement)=>ipcRenderer.invoke('subjects:add-zip',id,path,replacement),
    getManifest:id=>ipcRenderer.invoke('subjects:get-manifest',id),
    details:(id,examId)=>ipcRenderer.invoke('subjects:details',id,examId),
    setOptions:(examId,id,options)=>ipcRenderer.invoke('subjects:set-options',examId,id,options),
    exportZip:id=>ipcRenderer.invoke('subjects:export-zip',id),
    courseRequest:()=>ipcRenderer.invoke('subjects:course-request'),
    copyCourseRequest:()=>ipcRenderer.invoke('subjects:copy-course-request'),
    saveCourseKit:()=>ipcRenderer.invoke('subjects:save-course-kit'),
    pathForFile:file=>webUtils.getPathForFile(file),
    image:(id,path)=>ipcRenderer.invoke('subjects:image',id,path)
  },
  study:{
    start:(id,options)=>ipcRenderer.invoke('study:start',id,options),
    answer:(id,question,answer)=>ipcRenderer.invoke('study:answer',id,question,answer),
    saveMockDraft:(id,question,answer,check)=>ipcRenderer.invoke('study:save-mock-draft',id,question,answer,check),
    submitMock:id=>ipcRenderer.invoke('study:submit-mock',id),
    finish:id=>ipcRenderer.invoke('study:finish',id),
    overview:id=>ipcRenderer.invoke('study:overview',id)
  },
  system:{
    preferences:()=>ipcRenderer.invoke('system:preferences'),
    setPreferences:p=>ipcRenderer.invoke('system:set-preferences',p),
    backup:()=>ipcRenderer.invoke('system:backup'),
    restore:()=>ipcRenderer.invoke('system:restore'),
    sample:()=>ipcRenderer.invoke('system:sample'),
    updateStatus:()=>ipcRenderer.invoke('system:update-status'),
    checkForUpdates:()=>ipcRenderer.invoke('system:check-for-updates'),
    installUpdate:()=>ipcRenderer.invoke('system:install-update'),
    onUpdateStatus:listener=>{
      const receive = (_event: Electron.IpcRendererEvent, status: UpdateStatus) => listener(status);
      ipcRenderer.on('system:update-status-changed', receive);
      return () => { ipcRenderer.removeListener('system:update-status-changed', receive); };
    }
  }
};
contextBridge.exposeInMainWorld('brainBlast',api);
