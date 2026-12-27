// Injected inside the existing editor closure for the Netlify distribution only.
let pwaUpdateOwnsFreeze=false;
const pwaWorkspaceKey='kartochnaya-update-workspace';
document.addEventListener('karto-workspace-ready',()=>{
 try{
  const saved=sessionStorage.getItem(pwaWorkspaceKey);
  if(!saved)return;
  sessionStorage.removeItem(pwaWorkspaceKey);
  const {tabs,active,project}=JSON.parse(saved);
  if(app.projects.some(item=>item.id===project))useProjectId(project);
  const docs=tabs.map(id=>app.docs.find(doc=>doc.id===id)).filter(Boolean);
  for(const doc of docs)openDocumentTab(doc);
  if(active==='home'||!documentTabSession.tabs.some(tab=>tab.id===active))showHome('workspace');
  else activateDocumentTab(active);
 }catch(error){console.warn('Не удалось восстановить вкладки после обновления',error)}
});
installNetlifyPWA({
 async prepare() {
  if(replacementFrozen||projectOperation||zipWorkspaceBusy)throw Error('Дождись завершения текущей операции');
  replacementFrozen=true;pwaUpdateOwnsFreeze=true;
  try {
   const cropTab=findUnfinishedCropTab();
   if(cropTab)throw Error(unfinishedCropMessage(cropTab,'обновить приложение'));
   if(app.drag||app.maskDraft||app.penDraft)throw Error('Завершите редактирование на холсте и повторите обновление.');
   mobileV36EndNudge();
   if(v39Pending){clearTimeout(v39Pending.timer);v39Pending=null}
   await zipSavedSnapshot();
   replacementSealed=true;
   clearTimeout(app.saveTimer);app.saveTimer=null;
  } catch(error) {replacementFrozen=false;pwaUpdateOwnsFreeze=false;throw error}
 },
 rememberWorkspace() {
  try{sessionStorage.setItem(pwaWorkspaceKey,JSON.stringify({tabs:documentTabSession.tabs.map(tab=>tab.id),
   active:documentTabSession.activeId,project:app.currentProjectId}))}catch{}
 },
 resume() {if(pwaUpdateOwnsFreeze){replacementSealed=false;replacementFrozen=false;pwaUpdateOwnsFreeze=false}}
});
