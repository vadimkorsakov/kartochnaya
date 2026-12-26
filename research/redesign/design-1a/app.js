const $=s=>document.querySelector(s)
const views={editor:'Редактор',library:'Проекты',compare:'До и после',type:'Типографика',settings:'Оформление',icons:'Пиктограммы',catalog:'Компоненты',dialogs:'Диалоги'}
let concept='C',view='editor',mobile=false,layer=0,tool='move',card=0,pane='properties',zoom=1
const labels={A:'Точность',B:'Воздух',C:'Фокус'}
const btn=(id,act=id,label='',active=false,extra='')=>'<button type="button" data-do="'+act+'" title="'+paths[id][0]+'" '+(label&&!label.includes('<span>')?'':'aria-label="'+(act==='properties'?'Свойства':paths[id][0])+'"')+(active?' aria-pressed="true"':'')+' '+extra+'>'+icon(id)+label+'</button>'
const button=(text,action,cls='')=>'<button class="'+cls+'" data-do="'+action+'">'+text+'</button>'
const select=(label,id,obj,v)=>'<select aria-label="'+label+'" id="'+id+'">'+Object.entries(obj).map(([k,t])=>'<option value="'+k+'" '+(v===k?'selected':'')+'>'+t+'</option>').join('')+'</select>'
const themes=()=>select('Тема','theme',{system:'Системная',light:'Светлая',dark:'Тёмная'},prefs.theme)
const color=()=>'<input type="color" aria-label="Акцент" value="'+prefs.color+'">'
const swatches=()=>'<div class="swatches">'+palette.map(c=>'<button style="--sw:'+c+'" aria-label="Акцент '+c+'" data-do="'+c+'"></button>').join('')+color()+'</div>'
const head=(name,action='editor')=>'<header>'+btn('back',action)+'<h2>'+name+'</h2></header>'
const logo=()=>'<button class="logo" data-do="library" title="Открыть проекты">'+icon('mark',26)+'<b>Карточная</b></button>'
function lab(){
 $('#lab').innerHTML='<strong>DESIGN · 1A</strong>'+select('Раздел','view',views,view)+
 '<div class="concepts">'+Object.entries(labels).map(([k,n])=>button(k+'<span> '+n+'</span>',k,k===concept?'chosen':'')).join('')+'</div><div class="space"></div>'+
 btn(mobile?'device':'phone','mobile')+themes()+color()+btn('settings','settings')
}
function bar(){
 return '<header class="bar">'+logo()+'<i></i><button class="doc" title="Камчатка · Атлас путешествий по Дальнему Востоку" data-do="library"><span>Камчатка · Атлас путешествий по Дальнему Востоку</span>'+icon('down',16)+'</button><small class="saved">'+icon('check',16)+' На устройстве</small><div class="space"></div>'+btn('undo')+btn('redo')+'<i></i>'+btn('history')+btn('settings')+btn('export','export','<span>Экспорт</span>',false,'class="primary"')+'</header>'
}
const tools=()=>'<div class="tools" role="group" aria-label="Инструменты">'+['move','hand','select','text','shapes','pen','brush','photo','assets'].map(k=>btn(k,'tool-'+k,'',k===tool)).join('')+btn('more','toolbox')+'</div>'
const names=()=>[prints[card][0],'Атлас / Россия','Солнце','Вулкан','Волны','Бумага']
const layerRow=i=>'<button class="layer" data-do="layer-'+i+'" aria-pressed="'+(layer===i)+'">'+(i<2?icon('text'):i===2||i===5?'<b style="background:'+prints[card][i===2?2:1]+'"></b>':icon(i===3?'photo':'pen'))+'<span>'+names()[i]+'</span>'+icon(i===5?'lock':'eye',16)+'</button>'
function layers(){
 return '<aside class="layers"><section><div class="row"><b>Холсты</b><div class="space"></div>'+btn('plus','series')+'</div><div class="pages">'+prints.map(([name],i)=>'<button data-do="card-'+i+'" aria-label="'+name+'" aria-pressed="'+(i===card)+'">'+poster(i)+'</button>').join('')+'</div></section><section><div class="row"><b>Слои</b><small>6</small><div class="space"></div>'+btn('plus','add')+'</div>'+names().map((_,i)=>layerRow(i)).join('')+'</section></aside>'
}
const field=(label,value,type='number')=>'<label class="field">'+label+'<input type="'+type+'" value="'+value+'"></label>'
const family=()=>'<select aria-label="Шрифт"><option>Georgia</option><option>Arial</option><option>Segoe UI</option><option>Roboto</option></select>'
const align=()=>'<div class="segment">'+['left','center','right','justify'].map(k=>btn(k,'align-'+k,'',k==='left')).join('')+'</div>'
function typography(){
 return '<section><div class="row typeTitle"><b>Типографика</b><div class="space"></div>'+btn('settings','type')+'</div>'+family()+'<div class="pair"><select aria-label="Начертание"><option>Жирный</option><option>Обычный</option><option>Курсив</option></select>'+field('Кегль',134)+'</div><div class="pair leading">'+field('Строка',148)+field('Трекинг',-6)+'</div>'+align()+'</section>'
}
function properties(){
 const [x,y,w,h]=bounds[layer]
 return '<aside class="inspector"><section><div class="row"><b>'+names()[layer]+'</b><div class="space"></div>'+btn('copy')+btn('more')+'</div><div class="pair">'+field('X',x)+field('Y',y)+field('Ш',w)+field('В',h)+'</div></section>'+
 (layer<2?typography():'')+'<section><div class="row"><b>Заливка</b><div class="space"></div>'+btn('plus','fill')+'</div><div class="row paint"><input type="color" aria-label="Цвет слоя" value="'+prints[card][layer===2?2:layer===5?1:3]+'"><code>'+prints[card][layer===2?2:layer===5?1:3].toUpperCase()+'</code><div class="space"></div>100 %</div></section>'+
 ['Обводка','Эффекты','Маска'].map((s,i)=>'<details><summary>'+s+'</summary>'+field(['Толщина','Радиус','Плотность'][i],i+1)+'</details>').join('')+'</aside>'
}
function editor(){
 return bar()+'<div class="work '+pane+'">'+layers()+'<div class="desk"><div class="meta"><span>0'+(card+1)+' &nbsp; / &nbsp; '+prints[card][0]+'</span><div class="space"></div>'+btn('minus','smaller')+'<small id="zoom">100 %</small>'+btn('plus','larger')+btn('fit')+'</div><div class="art"><div class="sheet">'+poster(card,layer)+'</div></div>'+tools()+'<div class="dimensions">640 × 800 px</div></div>'+properties()+
 '<footer>'+btn('layers','layers','<span>Слои</span>',pane==='layers')+btn('settings','properties','<span>Свойства</span>',pane==='properties')+btn('text','type')+btn('more')+'</footer></div>'
}
function library(){
 return '<header>'+logo()+'<div class="space"></div>'+btn('settings')+btn('plus','add','Создать',false,'class="primary"')+'</header><article><h1>Мои проекты</h1><div class="row"><input type="search" placeholder="Поиск по названию" aria-label="Поиск по названию">'+select('Хранилище','storage',{all:'Все',local:'На устройстве',cloud:'Google Drive'},'all')+'</div><h3>Недавние</h3><div class="cards">'+prints.map(([name],i)=>'<button data-do="card-'+i+'" data-storage="'+(i%2?'cloud':'local')+'">'+poster(i)+'<b>'+name+' · Атлас</b><small>'+icon(i%2?'cloud':'device',16)+(i%2?'Google Drive':'На устройстве')+'</small></button>').join('')+'</div><p id="empty" hidden>Ничего не найдено. Измените запрос или фильтр.</p></article>'
}
function catalog(){
 const examples={
 'Кнопки':button('Сохранить','save','primary')+btn('copy')+btn('pen','tool-pen','',true)+'<button disabled>Недоступно</button><button disabled aria-busy="true">Загрузка…</button>',
 'Сегменты и вкладки':align()+'<div class="tabs">'+button('Холсты','tab-series','chosen')+button('Слои','tab-layers')+'</div><small id="tabText">4 холста</small>',
 'Переключатели':'<label><input class="switch" type="checkbox" role="switch" checked> Сетка</label><label><input type="checkbox"> Линейки</label><label><input type="radio" name="size" checked> 1×</label><label><input type="radio" name="size"> 2×</label>',
 'Поля':field('Имя','Камчатка','text')+field('Угол',0)+'<input type="range" aria-label="Прозрачность"><label>Ширина<input aria-invalid="true" value="-10"></label><strong class="bad">Укажите положительную ширину</strong>',
 'Цвет и шрифт':swatches()+family(),
 'Слои и инструменты':layerRow(0)+layerRow(3)+tools(),
 'Подсказка, меню и окна':'<span role="tooltip">Перо · P</span><button popovertarget="colorPopup">Палитра</button><div id="colorPopup" popover>'+swatches()+'</div>'+btn('more')+button('Свойства','sheet')+button('Экспорт','export')+button('Удалить','delete','bad'),
 'Поиск и фильтры':'<input type="search" aria-label="Поиск" placeholder="Поиск">'+select('Фильтр','filter',{all:'Все',fav:'Избранное'},'all')+button('Карточки проектов','library'),
 'Выполнение и сообщения':'<progress value="60" max="100" aria-label="Загрузка"></progress><span class="good">✓ На устройстве</span><strong class="warn">Нет сети</strong>'+button('Уведомление','save')+button('Конфликт','conflict'),
 'Пустой список':'В проекте пока нет холстов.'+button('Создать холст','add','primary')
 }
 return Object.entries(examples).map(([k,v])=>'<section><h3>'+k+'</h3><div class="examples">'+v+'</div></section>').join('')+
 '<h3>Состояния</h3>'+['Обычно','Наведение','Нажатие','Выбор','Фокус','Отключено','Загрузка','Ошибка'].map((l,i)=>{
 const attr=i===5?'disabled':i===6?'disabled aria-busy="true"':i===7?'aria-invalid="true"':''
 return '<section class="examples state s'+i+'"><b>'+l+'</b><button '+attr+'>'+(i===6?'Подождите…':'Применить')+'</button>'+btn('pen','tool-pen','',i===3,attr)+'<label class="field">X<input type="number" '+attr+' value="12"></label><select aria-label="Гарнитура" '+attr+'><option>Georgia</option></select><label><input type="checkbox" '+attr+(i===3?' checked':'')+'> Сетка</label><label><input type="radio" '+attr+(i===3?' checked':'')+'> PNG</label><input aria-label="Уровень" type="range" '+attr+'>'+layerRow(0)+'</section>'
 }).join('')+'<h3>Граница холста</h3><div class="edges"><div></div><div></div></div>'
}
function content(){
 if(view==='editor')return editor()
 if(view==='library')return library()
 if(view==='compare')return '<div class="compare">'+['old','new'].map((s,i)=>'<figure><figcaption>'+(i?labels[concept]:'Текущий редактор')+'</figcaption><img alt="Оформление редактора" src="shots/'+(i?concept+root.dataset.theme:s)+(mobile||innerWidth<=820?390:1440)+'.jpg"></figure>').join('')+'</div>'
 const body={
 icons:'<p>Размер иконки</p>'+select('Размер','scale',Object.fromEntries([16,20,24,28,32].map(n=>[n,n+' px'])),'20')+'<div class="glyphGrid">'+Object.entries(paths).map(([k,[name]])=>'<div>'+icon(k)+name+'</div>').join('')+'</div>',
 settings:'<h3>Цвет интерфейса</h3><p>Тема и акцент сохраняются в этом браузере. Цвета плаката останутся прежними.</p>'+swatches()+'<div class="examples"><output id="preview"></output>'+button('Применить','save','primary')+button('Сбросить','reset')+'</div><h3>Тема</h3><div class="examples">'+['Системная','Светлая','Тёмная'].map((n,i)=>button(n,'theme-'+['system','light','dark'][i],prefs.theme===['system','light','dark'][i]?'chosen':'')).join('')+'</div>',
 dialogs:'<div class="examples">'+['Экспорт','Конфликт версий','Удаление','Сохранение','История версий','Нижняя панель','Меню слоя'].map((n,i)=>button(n,['export','conflict','delete','save','history','sheet','more'][i])).join('')+'</div>',
 type:'<div class="sample">Камчатка</div>'+typography()+'<details open><summary>Абзац</summary>'+field('Отступ',12)+'<label><input type="checkbox"> Маркированный список</label></details>'
 }
 return head(views[view])+'<article class="'+view+'">'+(view==='catalog'?catalog():body[view])+'</article>'
}
function preview(){
 const out=$('#preview')
 if(out)out.textContent=prefs.color.toUpperCase()+' → '+root.style.getPropertyValue('--action').toUpperCase()
}
function draw(){
 const focused=document.activeElement
 const ref=focused.id?'#'+focused.id:focused.dataset.do?'[data-do="'+focused.dataset.do+'"]':null
 lab()
 $('#frame').className=mobile?'mobile':''
 $('#app').className=concept+' '+view
 $('#app').innerHTML=content()
 preview()
 updateZoom()
 if(ref)($(ref)||$('#view')).focus({preventScroll:true})
}
function updateZoom(){
 const sheet=$('.sheet')
 if(sheet){sheet.style.transform='scale('+zoom+')';$('#zoom').textContent=Math.round(sheet.clientWidth*zoom/640*100)+' %'}
}
let timer
function notice(s){
 $('#status').textContent=s
 clearTimeout(timer)
 timer=setTimeout(()=>$('#status').textContent='',2400)
}
function popup(action){
 const data={
 toolbox:['Инструменты',['move','hand','select','text','shapes','pen','brush','photo','assets'].map(k=>btn(k,'tool-'+k,paths[k][0],k===tool)).join('')],
 export:['Экспорт PNG','<div class="row">'+poster(card)+'<div>640 × 800 px<p>Один холст</p></div></div>','Подготовить PNG'],
 history:['История версий','Сегодня, 14:32 · Это устройство<hr>Вчера, 18:20 · Google Drive','К версиям'],
 conflict:['Две версии документа','Изменения есть на устройстве и в Google Drive. Сохраните локальную версию отдельной копией.','Создать копию'],
 delete:['Удалить слой «'+names()[layer]+'»?','Операцию можно отменить в редакторе.','Удалить'],
 more:['Действия слоя',btn('copy','copy','Дублировать')+btn('lock','lock','Заблокировать')+btn('trash','delete','Удалить')],
 sheet:['Свойства текста',typography()],
 series:['Холсты серии',layers()],
 add:['Создать',btn('text','tool-text','Текст')+btn('photo','tool-photo','Изображение')+btn('shapes','tool-shapes','Фигуру')]
 }[action]
 if(!data)return notice(action==='save'?'Пример · Сохранено на устройстве':'Демонстрация · '+(paths[action]?.[0]||'Действие'))
 const [name,body,ok]=data
 const modal=$('#modal')
 modal.className=action
 modal.innerHTML='<header><h2 id="dialogTitle">'+name+'</h2>'+btn('close')+'</header><section>'+body+'</section>'+(ok?'<footer>'+button('Отмена','close')+button(ok,'demo',action==='delete'?'bad':'primary')+'</footer>':'')
 modal.setAttribute('aria-labelledby','dialogTitle')
 modal.showModal()
}
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-do]')
 if(!b)return
 const a=b.dataset.do
 if($('#modal').open)$('#modal').close()
 if(a==='close')return
 if(a==='demo')return notice('Пример · Данные не изменены')
 if(a in labels){concept=a;if(view!=='compare')view='editor'}
 else if(a in views)view=a
 else if(a==='mobile')mobile=!mobile
 else if(a==='layers'||a==='properties')pane=pane===a?'none':a
 else if(a.startsWith('tab-')){
 b.parentElement.querySelectorAll('button').forEach(el=>el.classList.toggle('chosen',el===b))
 $('#tabText').textContent=a==='tab-series'?'4 холста':'6 слоёв'
 return
 }
 else if(a==='toolbox')return popup(a)
 else if(a.startsWith('layer-')){layer=+a.slice(6);pane='properties';view='editor'}
 else if(a.startsWith('card-')){card=+a.slice(5);view='editor'}
 else if(a.startsWith('tool-')){tool=a.slice(5);view='editor'}
 else if(a.startsWith('align-')){b.parentElement.querySelectorAll('button').forEach(el=>el.setAttribute('aria-pressed',el===b));return}
 else if(a.startsWith('theme-'))theme({theme:a.slice(6)})
 else if(a.startsWith('#')){theme({color:a});preview();document.querySelectorAll('input[aria-label="Акцент"]').forEach(el=>el.value=a);return}
 else if(a==='reset')theme({theme:'system',color:palette[0]})
 else if(['fit','larger','smaller'].includes(a)){zoom=a==='fit'?1:Math.max(.5,Math.min(2,zoom+(a==='larger'?.1:-.1)));return updateZoom()}
 else return popup(a)
 zoom=1
 draw()
})
document.addEventListener('input',e=>{
 const t=e.target
 if(t.matches('input[aria-label="Акцент"]')){
 theme({color:t.value});preview()
 document.querySelectorAll('input[aria-label="Акцент"]').forEach(el=>el.value=t.value)
 }
 if(t.id==='view'){view=t.value;draw()}
 if(t.id==='theme'){theme({theme:t.value});draw()}
 if(t.id==='scale')document.querySelectorAll('.glyphGrid svg').forEach(el=>{el.setAttribute('width',t.value);el.setAttribute('height',t.value)})
 if(view==='library'&&(t.id==='storage'||t.type==='search')){
 const filter=$('#storage').value
 document.querySelectorAll('[data-storage]').forEach(el=>el.hidden=!(filter==='all'||filter===el.dataset.storage)||!el.textContent.toLowerCase().includes($('[type=search]').value.toLowerCase()))
 $('#empty').hidden=!!$('[data-storage]:not([hidden])')
 }
})
system.addEventListener('change',()=>view==='compare'?draw():preview())
window.addEventListener('resize',()=>view==='compare'?draw():updateZoom())
draw()
