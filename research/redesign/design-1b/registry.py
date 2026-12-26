"""Сборка реестра и предметного указателя по исходникам базовой версии."""
from pathlib import Path
import re,json
R=Path(__file__).parent
D=R.parents[2]/'docs/redesign/design-1b'
def save(path,data):
    path.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
def md(path,lines):
    path.write_text('\n'.join(lines)+'\n')
effects={
 'view':('контекст интерфейса','обратное действие'),
 'edit':('содержимое документа','история редактора после фиксации'),
 'draft':('черновик или диапазон','локальная отмена до применения, история после'),
 'history':('снимок текущей сессии','обратный переход при наличии шага'),
 'store':('библиотека или настройки','вне Undo холста, проверить копию до замены'),
 'remote':('сессия, кэш или запись провайдера','нет общего Undo, сверить копии и версии'),
 'auto':('состояние записи на устройстве','нет Undo транзакции'),
 'file':('выходной файл или проверка','прерывание до выдачи, выданный файл остаётся'),
 'host':('операция плагина','отмена зависит от стадии и истории Figma')}
entries=[]
lines=R.joinpath('catalog.txt').read_text().splitlines()
overview=['# Функциональный реестр','','[Реестр с условиями и входами](command-registry.json) · [Миграция](feature-migration-map.md) · [Индекс интерфейсных связей](../../../research/redesign/design-1b/bindings.json)','',
'Единица учёта — операция в конкретном контексте. Включены переходы, параметры и автоматические реакции. Один смысл с несколькими входами объединён, одинаковая надпись у разных получателей разделена. Пресеты размеров, фигуры, шрифты и экземпляры элементов считаются значениями параметра. Число строк не измеряет размер продукта или востребованность.','',
'Desktop и mobile указывают семейство входов для поиска в исходниках. Указание панели не доказывает видимость каждой ветви. Доступность проверяют по типу объекта, правам, состоянию и конкретной сборке. Прочерк означает отсутствие установленного отдельного сочетания или жеста. Ссылки на тесты обозначают ближайшие контракты подсистемы, а не утверждение, что тест вызывает каждое действие. Строка исходника — опорная точка разбора семейства.','',
'|Раздел|Операций|ПК|Телефон|Исходник|Связанный тест|','|---|---:|---|---|---|---|']
migration=['# Перенос функций · вариант C','','Каждый раздел задаёт причину, риск и общую проверку. Последняя колонка уточняет наблюдаемый критерий строки. Название команды сохраняется как поисковый синоним. Скрытые или условные входы не удалять до отдельного решения.']
hooks={
 'project':[(5,6925),(13,5799)],'tabs':[(10,8115)],'object':[(1,4878),(3,7105),(5,1313),(12,7030),(15,1166),(18,7017)],
 'layers':[(1,1352),(2,841),(6,1401),(8,737),(10,874),(11,893),(13,1130)],
 'history':[(4,1002),(5,10683)],'viewport':[(6,7080),(9,1806)],'paint':[(8,7364),(11,9002),(12,1453),(17,4908),(22,1313)],
 'series':[(1,7660),(3,7815),(7,7884)],'image':[(1,4968),(3,7017),(4,1221),(6,4522)],
 'text':[(1,7086),(2,2896),(13,4908),(14,1601)],'select':[(1,7082),(2,908),(7,7104),(8,809),(9,863),(12,7017),(13,762)],
 'fonts':[(1,6889),(4,608),(5,353)],'shapes':[(1,7126),(5,1313),(6,197),(7,7126)],
 'brush':[(1,4625),(3,7075),(4,4854),(5,4625)],'pixel':[(3,2604),(10,2590)],'mask':[(8,1395)]}
for group,commands in zip(lines[::2],lines[1::2]):
    key,title,desktop,mobile,obj,condition,src,test,domain,target,reason,risk,accept=group.split('|')
    base=Path('integrations/figma/src/'+src[6:]+'.ts' if src.startswith('figma/') else 'src/editor.js' if src.isdigit() else 'src/'+src+'.mjs')
    tests=list(Path('tests').glob(test+'.*js'))+list(Path('integrations/figma/test').glob(test+'.test.ts'))
    assert base.is_file() and tests,(src,test)
    overview.append(f'|{title}|{len(commands.split(";"))}|{desktop}|{mobile}|[{base.name}](../../../{base})|[{tests[0].name}](../../../{tests[0]})|')
    migration+=['','## '+title,'',f'{reason}. Риск — {risk}. Приёмка — {accept}.','', '|ID|Действие|Сейчас, ПК · телефон|Предложение|Вызов|Проверка результата|','|---|---|---|---|---|---|']
    for i,raw in enumerate(commands.split(';'),1):
        name,shortcut,gesture=(raw+'~~').split('~')[:3]
        identifier=f'{key}.{i:02}'
        start=int(src) if src.isdigit() else 1
        for n,v in hooks.get(key,[]):
            if i>=n:start=v
        desk=desktop
        mob=mobile
        if key=='home' and i in (11,12):condition='вкладка карточек в автономной сборке'
        elif key=='home':condition='без входа'
        if key=='text' and i==11:start=2772
        if key=='object' and i==16:start=763
        if key=='object' and i==17:start=1167
        if key=='boundary' and i>=9:start=1276
        if key=='series' and i==10:start=7835
        if key=='tools':desk='Инструменты / диагностика'
        if key=='mask' and i==8:mob='в меню слоя нет, ПКМ подавлено'
        if key=='android':desk='настройка или эмуляция'
        if key=='object' and i in (15,17):mob='быстрые действия / Ещё'
        if key=='tabs' and i==10:mob='список вкладок / закрыть'
        if key=='brush' and i==4:desk='Alt + правая кнопка по холсту'
        if key=='export' and i==12:desk='аварийный экспорт при сбое'
        if key=='fonts' and i==2:desk='Shift + зона добавления'
        what=domain
        if (key=='home' or key=='fonts' and i in [5,6,7] or key=='resources' and i<3 or key=='project' and i in range(7,13) or key=='shapes' and i in (1,3,7) or key=='series' and i in (1,2,10) or key=='revision' and i<5 or key=='history' and i>=4 or key=='text' and i in [2,3,4,5,6] or key=='drive' and i==8):what='view'
        if key=='shapes' and i in [4,6,8,9,10,11,12] or key=='lists' and i in (8,9) or key=='android' and i==1 or key=='tabs' and i in (8,11,12) or key=='exchange' and i==1:what='store'
        if key=='resources' and i==10 or key=='pixel' and i>=15:what='edit'
        if key=='project' and i in (5,6,13):what='store'
        if key=='document' and i==6:what='store'
        if key=='layers' and i==13:start=1130
        if key=='paint' and i in (8,9,10):what='edit'
        if key=='object' and i==12:condition='числовое поле, Alt и движение по горизонтали'
        elif key=='object':condition='слой допускает правку или есть содержимое буфера при вставке'
        if key=='shapes' and i in (2,5):what='edit'
        if key=='backup' and i<=5:what='file'
        navigation={
            'export':(2,3,4,5,7),'import':(5,6),'backup':(6,9,11,12),
            'remoteBackup':(1,2,5,13),'cloud':(7,8,15),'offline':(3,6),
            'sync':(5,6,7,8),'revision':(9,10,13),'batch':(*range(1,4),*range(5,16),21,23),
            'exchange':(2,3,4,5,6,7,8),'mask':(2,5,7),'android':tuple(range(2,9)),
            'plugin':(18,19),'pwa':(5,),'object':(7,),'pen':(1,7),
            'brush':(1,3,4,5,6,7,8),'text':(11,),'style':(19,)}
        if i in navigation.get(key,()):what='view'
        if key=='save' and i==5 or key=='cloud' and i==9:what='file'
        if key=='pen' and i==9:what='store'
        if key=='pen' and i in (2,3,6) or key=='image' and 6<=i<=13 or key=='brush' and i==9:what='draft'
        if key=='text' and i>=13:what='edit'
        if key=='brush' and i==11:
            start=1152
            desk='Кисть / первый мазок на изображении'
        if key=='object' and 18<=i<=29:
            desk='ПКМ / '+('Выровнять' if 20<=i<=25 else 'Слой' if i>25 else 'Отражение')
        if key=='mask' and i==8:desk='ПКМ по миниатюре маски'
        if key=='home' and 1<=i<=5:desk='Главная / '+['Проекты','Мои шрифты','Экспорт','Резервные копии','Настройки'][i-1]
        effect,undo=effects[what]
        if key=='brush' and i==11:effect,undo='замена фото растром и сброс параметров рамки','проверить полный возврат параметров через историю'
        if key=='select' and i==13:effect,undo='внутренний буфер слоёв','перезаписать буфер'
        if key=='pwa' and i<5:effect,undo='готовность автономной оболочки или обновление','отложить до применения'
        if key=='backup' and i==10:effect,undo='замена рабочего пространства','вне Undo, нужна отдельная проверенная копия'
        if key=='tabs' and i==10:effect,undo='закрытие после записи или решения об ошибке','открыть снова из библиотеки'
        if key=='object' and i==17:effect='удаление из документа, зависит от force и контекста'
        if key=='image' and i==13:effect,undo='выход без применения текущего кадра','повторный вход'
        if key=='text' and i==11:effect,undo='завершение по контракту конкретного редактора','проверить активную сессию'
        if key=='brush' and i in (1,3,4,5,6,7,8):effect,undo='режим или настройки кисти','изменить настройку'
        if key=='viewport' and i>9 and i<14:effect,undo='направляющие документа','история редактора'
        if key=='tabs' and i==12:effect,undo='отбрасывает правки','необратимо'
        if key=='layers' and i==10:conditionRow='группа, подтверждение при наличии содержимого'
        elif key=='series' and i==9:conditionRow='не последний холст, подтверждение'
        elif key=='object' and i==15:conditionRow='без пиксельной области для Ctrl+D, доступный слой'
        elif key=='mask' and i==8:conditionRow='есть маска и доступ к меню миниатюры'
        else:conditionRow=condition
        conditions={
            'object.16':'буфер слоёв непуст, активен холст, нет текстового ввода',
            'object.17':'есть выбор, часть путей вызывает force даже для заблокированного слоя',
            'brush.11':'загруженное фото или заливка без замка, вне режима маски',
            'save.03':'ошибка записи','save.04':'после отказа сохранения','save.05':'сбой локальной записи',
            'project.13':'выбран доступный шаблон, есть проект назначения',
            'tabs.11':'ошибка при закрытии вкладки','tabs.12':'явное решение после ошибки записи',
            'tabs.13':'открыт диалог закрытия','export.12':'ошибка записи, есть документ',
            'revision.12':'выбрана версия, пройдены проверки актуальности и неподтверждённых изменений',
            'backup.10':'подтверждена проверенная копия, получена блокировка замены',
            'sync.10':'конфликт и обе версии доступны','sync.11':'проверены конфликт и актуальность версии',
            'sync.12':'удалённая версия доступна и актуальна'}
        conditionRow=conditions.get(identifier,conditionRow)
        invoke={'auto':'автоматически / статус','view':'переход или переключатель','edit':'объект / свойство','history':'кнопка истории','draft':'в режиме ввода','store':'меню и форма','remote':'статус или меню','host':'панель плагина','file':'мастер обмена'}[what]
        if shortcut:invoke+=' · '+shortcut
        if gesture:invoke+=' · '+gesture
        outcome={'auto':'сверить фактическое состояние','edit':'повторить и отменить','draft':'отменить до фиксации','store':'повторно открыть, сверить состав','view':'вернуться без правки','history':'сравнить снимок','remote':'сверить аккаунт и статус','host':'проверить на копии страницы','file':'проверить состав и отмену'}[what]
        entries.append(dict(id=identifier,area=title,action=name,purpose="Начать рисование с видимых пикселей фотографии" if identifier=="brush.11" else name+" · "+obj,migrationReason=reason,entry=desk,availableWhen=conditionRow,selection="изображение или заливка" if identifier=="brush.11" else obj,desktop=desk,mobile=mob,shortcut=shortcut or None,gesture=gesture or None,states='вне контекста → доступно → '+('предпросмотр → применено или отменено' if what in ('draft','edit') else 'ожидание → результат или ошибка' if what!='view' else 'активно'),undo=undo,dataImpact=effect,module=str(base),anchorLine=start,relatedTests=[str(t) for t in tests],proposed=target,invoke=invoke,risk=risk,acceptance=accept+', '+outcome))
        if identifier=='brush.11':
            entries[-1].update(proposed='Кисть / Первый мазок / На копии или свести',risk='утрата настроек фото',acceptance='вернуть кадрирование и рамку через Undo')
            outcome='явный выбор и возврат кадрирования через Undo'
        destination=entries[-1]['proposed']
        migration.append(f'|{identifier}|{name}|{desk} · {mob}|{destination}|{invoke}|{outcome}|')
save(D/'command-registry.json',entries)
md(D/'feature-migration-map.md',migration)
# Индекс сохраняет также идентификаторы динамических элементов и места делегирования.
index={}
for f in sorted([*Path('src').rglob('*'),*Path('integrations/figma/src').rglob('*')]):
    if f.suffix not in ['.html','.mjs','.js','.ts']:continue
    tokens={}
    for line,s in enumerate(f.read_text().splitlines(),1):
        for m in re.finditer(r'''(?:\bid=["']([a-zA-Z][\w-]+)|\b(data-[\w-]+)(?:=["']([\w.-]+)["'])?|\.dataset\.([a-zA-Z]\w+)|addEventListener\(['"](\w+)|\.(on(?:click|input|change|keydown|pointerdown))\s*=)''',s):
            a,b,c,d,e,g=m.groups()
            token='#'+a if a else b+('='+c if c else '') if b else 'dataset.'+d if d else '@'+(e or g)
            tokens.setdefault(token,set()).add(line)
    if tokens:index[str(f)]={k:sorted(v) for k,v in sorted(tokens.items())}
save(R/'bindings.json',index)
overview+=['',f'Всего {len(entries)} операций в {len(lines)//2} разделах. Индекс охватывает {len(index)} файла с совпадениями, включая служебные атрибуты. Это лексический поиск. Ссылки на dataset, маркеры событий @ и узлы с # могут относиться к одному действию. Генераторы с вычисляемыми именами требуют чтения вручную.','',
'## Дополнительные связи','',
'Состояния открытия и доступности подтверждать по исходникам и журналам из [покрытия](coverage.md). Модули без прямого DOM влияют на действия через ограничения модели. Ниже указаны места, в которых нельзя менять контракт при переносе.','',
'|Семейство|Контракт и зависимость|','|---|---|',
'|Слои, импорт, серия|src/model/canvas-graph.mjs и group-plan.mjs сохраняют связи и порядок. src/storage/indexeddb.mjs определяет границы транзакции.|',
'|Текст|model/rich-text.mjs, paragraph-style.mjs, render/rich-text-layout.mjs, editor/wysiwyg-session.mjs, editor/mobile-rich-text/session.mjs. Не хранить второй канонический текст.|',
'|Объекты|core/geometry.mjs, pen-path.mjs, gradient-model.mjs, shape-catalog.mjs, zoom.mjs. Ручки рисуются в экранных координатах.|',
'|Печать и эффекты|render/layer-masks.mjs, card-paint.mjs и export-resources.mjs. Проверять загрузку ресурсов перед PNG.|',
'|Восстановление|backup/archive.mjs, prepared.mjs, replace.mjs, selective-restore.mjs, instances.mjs. Не менять атомарность или блокировки вкладок.|',
'|Провайдеры|cloud/google-drive/gis.mjs, session.mjs, working-copy.mjs, revision-restore.mjs. Для Яндекса отдельны cloud/yandex-disk/oauth.mjs и oauth/yandex-callback.html.|',
'|Обмен|exchange/contract.mjs, zip.mjs, storage/exchange-import.mjs, editor/figma-batch-container.mjs. Плагин отдельно проверяет пакет в integrations/figma/src/preflight.ts.|',
'|Оболочка|pwa/editor-hook.js, sw.js и runtime.mjs. Различать автономный файл, ZIP PWA и Netlify.|']
md(D/'functional-inventory.md',overview)
print(len(entries),len(index))
