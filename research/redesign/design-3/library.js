const projects=['Летняя серия','Фестиваль света','Сцена на набережной','Ночная программа','Архив гастролей · Москва и Санкт-Петербург','Новый сезон']
const syncPaused=new Set()
let folder=false,section='Проекты',filter='',account=0,checked=[],limit=30,contextId=1
const sections=['Шаблоны','Карточки','Ресурсы','Версии','Параметры']
list(limit,get)
function resetLibrary(){
 folder=false;section='Проекты';filter='';checked=[]
}
function projectAction(a,b,i){
 if(a==='pauseSync'){
   if(syncPaused.has(folder))syncPaused.delete(folder)
   else syncPaused.add(folder)
 }else if(a==='mode')popup=b==='popup'
 else if(a==='treeMode')iconsOnly=!iconsOnly
 else if(a==='projectMenu'){contextId=i;open('projectOptions');return true}
 else if(a==='project'||a==='options'||a==='section'){
   finish()
   home=true
   if(a!=='section')folder=i
   section=a==='section'?b:a==='options'?'Параметры':'Шаблоны'
   filter='';checked=[]
 }else return false
 render()
 return true
}
const members=id=>docs.filter(x=>x.project===id)
const projectState=id=>syncPaused.has(id)?'На паузе':members(id).some(x=>x.cloud)?'Есть копии в Drive':'На устройстве'
function cover(id){
 const doc=members(id)[0]
 return doc&&id!==5?`<div class="cover">${preview(doc)}</div>`:`<div class="cover blank">${esc(projects[id-1][0].toUpperCase())}</div>`
}
function collection(){
 const match=t=>t.toLowerCase().includes(filter.toLowerCase())
 if(!folder)return projects.map((t,n)=>{
   const id=n+1
   return !match(t)?'':`<article><button class="cardBody" title="${esc(t)}" data-a="project:${id}">${cover(id)}<strong>${esc(t)}</strong><small>${projectState(id)} · ${members(id).length} док.</small></button>${btn('projectMenu:'+id,'more_horiz','Действия · '+t,'dots')}</article>`
 }).join('')||note('Проекты не найдены')
 const own=members(folder)
 if(section==='Параметры')return group('Синхронизация',note(projectState(folder)+' · Демо')+action('pauseSync','sync',syncPaused.has(folder)?'Возобновить':'Приостановить')+action('account','cloud','Подключение Google Drive')+action('backup','backup','Архив проекта'))
 if(section==='Ресурсы')return own.length&&match('Скульптура')?`<article><div class="cover"><div class="art" style="filter:${artFilter(own[0].pages[0].ls.find(l=>l.type==='image')||{})}"></div></div><h3>Скульптура</h3><small>${esc(projects[folder-1])} · JPG</small></article>`:note('Нет ресурсов')
 return own.filter(doc=>match(doc.name)&&(section==='Версии'||doc.kind===(section==='Карточки'?'Карточка':'Шаблон'))).map(doc=>
 `<article data-doc="${doc.n}"><button class="cardBody" title="${esc(doc.name)}" data-a="doc:${doc.n}">${preview(doc)}<strong>${esc(doc.name)}</strong><small>${section==='Версии'?'Версия 1 · 24 августа':doc.kind+' · '+doc.count+' холст.'}</small></button>${btn('context:'+doc.n,'more_horiz','Действия · '+doc.name,'dots')}</article>`
 ).join('')||note('Ничего не найдено')
}
function library(){
 return `<header>${logo()}${action('home','grid_view','Проекты','hub')}${folder?icon('chevron_right')+'<strong class="grow">'+esc(projects[folder-1])+'</strong>':flex}${btn('settings','settings','Оформление')}${btn('return','arrow_forward','Вернуться · '+projects[d.project-1],'fieldBtn','В редактор')}</header>
 <div class="scroll hubPage" data-place="library-${folder}-${section}"><div class="shelf">
 <div class="row"><h1 class="grow">${esc(folder?projects[folder-1]:section)}</h1>${search('search','Поиск',filter)}${btn('new','add','Создать','primary',folder?'Создать':'Проект')}</div>
 ${folder?'<div class="row tabs">'+sections.map(t=>btn('section:'+t,'',t,t===section?'on':'',t)).join('')+'</div>':''}
 <div id="collection">${collection()}</div></div></div>`
}
panels.projectOptions=['Проект',()=>note(esc(projects[contextId-1]))+action('project:'+contextId,'folder_open','Открыть')+action('options:'+contextId,'settings','Параметры проекта')]

const commands = [
  'new',
  'document',
  'pages',
  'layers',
  'shapes',
  'history',
  'export',
  'import',
  'settings',
  'sync',
  'assets',
  'pen',
  'brush',
  'tabs',
]
let format = 'PNG',
  series = false
Object.assign(panels, {
  new: [
    'Создать',
    () =>
      `<label class="field"><input id="name" aria-label="Название" placeholder="Название"></label>` +
      menu(
        ...(home&&!folder?[]:[['create:Карточка', 'style', 'Карточка'],
        ['create:Шаблон', 'dashboard', 'Шаблон']]),
        ['create:Проект', 'folder', 'Проект'],
        ['import', 'upload', 'Импорт'],
      ),
  ],
  batch: [
    'Выбрано',
    () =>
      note(checked.length + ' документов · только в памяти') +
      menu(
        ['copies', 'content_copy', 'Сделать копии'],
        ['export', 'ios_share', 'Пакетный экспорт'],
        ['uncheck', 'close', 'Снять выбор'],
      ),
  ],
  account: [
    'Аккаунты',
    () =>
      note('Синтетические аккаунты · файлы Drive не загружаются') +
      row(
        ...['А', 'Б'].map((t, i) => action('account:' + i, 'account_circle', t, i === account ? 'on' : '')),
      ) +
      action('backup', 'backup', 'Резервные копии'),
  ],
  backup: [
    'Резервные копии',
    () =>
      note(
        'Демо · отдельный ZIP проекта, 24 августа · синтетические данные. Перед заменой нужны проверка манифеста и копия текущего состояния.',
      ) + action('restore', 'restore', 'Восстановление'),
  ],
  restore: [
    'Восстановление',
    () =>
      note(
        'Демо остановлено до записи. Проверьте проект, состав файлов и дату. В рабочем приложении замена должна быть атомарной.',
      ),
  ],
  versions: [
    'Версии',
    () =>
      note(esc(projects[d.project-1])+' · '+esc(d.name)) + note('Демо · локальная правка в 18:20 и версия Drive в 18:24. История обеих ветвей сохраняется.') +
      menu(['both', 'file_copy', 'Сохранить обе в демо'], ['restore', 'restore', 'Проверить восстановление']),
  ],
  sync: [
    'Сохранение',
    () =>
      note('Демо · ' + status[d.status][1] + '. После перезагрузки изменения исчезнут.') +
      menu(
        ['account', 'cloud', 'Google Drive'],
        ['versions', 'history', 'Версии'],
        ['backup', 'backup', 'Архив ZIP'],
        ['export', 'download', 'Выгрузить копию'],
        ['lab', 'science', 'Состояния демо'],
      ) +
      (d.status !== 'ok' ? action('status:ok', 'refresh', 'Повторить в демо') : ''),
  ],
  export: [
    'Экспорт',
    () =>
      note(home ? `Выбрано документов · ${checked.length}` : `${esc(d.name)} · ${d.w} × ${d.h} px`) +
      row(
        ...['PNG', 'JSON', 'ZIP', 'Figma'].map((k) => action('format:' + k, '', k, k === format ? 'on' : '')),
      ) +
      (home
        ? ''
        : action(
            'series',
            'view_carousel',
            series ? 'Вся серия · ' + d.count : 'Текущий холст',
            series ? 'on' : '',
          )) +
      note(
        {
          PNG: 'Растровое изображение',
          JSON: 'Документ с параметрами слоёв',
          ZIP: 'Обменный архив с ресурсами',
          Figma: 'Обмен .kartofx для импорта плагином',
        }[format] + '. Демо без создания файла.',
      ) +
      action('demo', 'download', 'Проверить в демо', 'primary'),
  ],
  import: [
    'Импорт',
    () =>
      note('Демо без чтения файлов. В продукте проверьте ресурсы, контрольные суммы и состав до открытия.') +
      menu(
        ['demo', 'description', 'Документ JSON'],
        ['demo', 'folder_zip', 'Архив ZIP'],
        ['demo', 'design_services', 'Из Figma · .kartofx'],
      ),
  ],
  assets: [
    'Ресурсы',
    () =>
      `<div class="art sample"></div>` +
      note(esc(projects[d.project-1])+' · Скульптура · авторская графика 2000 × 2000') +
      action('image', 'add', 'Вставить в редактор'),
  ],
  commands: [
    'Команды',
    () =>
      search('command', 'Найти команду') +
      commands.map((k) => action(k, 'arrow_forward', panels[k][0])).join('') +
      action('focus', 'fullscreen', 'Свободный холст'),
  ],
  lab: [
    'DESIGN-3',
    () =>
      note(
        'Исследование · только синтетические данные. Ctrl + K — команды. F2 — открыть или скрыть этот экран.',
      ) +
      group(
        'Запись',
        Object.entries(status)
          .map(([k, [i, t]]) => action('status:' + k, i, t))
          .join(''),
      ) +
      action('catalog', 'widgets', 'Каталог компонентов'),
  ],
  catalog: [
    'Компоненты',
    () =>
      row(
        btn('settings', 'settings', 'Настройки'),
        btn('lab', 'science', 'Демо', 'on'),
        btn('lab', 'lock', 'Недоступно', '', '', true),
        btn('settings', 'palette', 'Акцент', 'primary', 'Акцент'),
      ) +
      group('Поля', search('example', 'Пример поиска') + palette('accent', accent, hues)) +
      group(
        'Состояния',
        Object.entries(status)
          .map(([k, [i, t]]) => action('status:' + k, i, t))
          .join(''),
      ) +
      action('lab', 'arrow_back', 'Все сценарии'),
  ],
})
