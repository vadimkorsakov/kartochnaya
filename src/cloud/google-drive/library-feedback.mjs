import { node, label as itemLabel } from './library-view.mjs';

export function advice(error) {
  if (error.userMessage) return error.message;
  if (['insufficient_permissions','service_disabled','forbidden','server_error'].includes(error.code)) return error.message;
  const text = error.message || String(error);
  if (error.name === 'QuotaExceededError' || /quota exceeded|exceeded the quota|storage quota/i.test(text))
    return 'Недостаточно места на устройстве. Освободи место через «Очистить кэш» в настройках и повтори.';
  if (/места в Google Drive/.test(text)) return 'Освободи место в Google Drive и повтори.';
  if (/истёк|подключи Google/i.test(text)) return 'Срок доступа истёк. Подключи Google Drive повторно.';
  if (/сети|интернет|время ожидания/i.test(text)) return 'Нет связи с Google Drive. Проверь интернет и повтори.';
  if (/неполный список|пагинация/i.test(text)) return 'Получена только часть списка. Обнови каталог ещё раз.';
  if (/повреждены записи/i.test(text)) return 'В проекте есть повреждённые записи. Проверь файлы в Drive и обнови каталог.';
  if (/сначала заверши создание/i.test(text)) return text;
  if (/папки проекта|папок одного проекта/i.test(text)) return 'Проверь папки проекта в Drive или выбери другой проект.';
  if (/не подтверждён|подтвердил папку/.test(text)) return 'Google Drive не подтвердил результат. Обнови список перед повтором.';
  if (/404|отсутствует|нет доступной копии/i.test(text)) return 'Файл не найден в облаке. Обнови список и выбери доступную версию.';
  if (/403/.test(text)) return 'Google Drive ограничил доступ. Проверь аккаунт и попробуй позже.';
  if (/лимит|бюджет памяти|недостаточно памяти/i.test(text)) return 'Файл слишком большой для этого устройства. Попробуй на компьютере.';
  if (/SHA|поврежд|подмена|не совпадает|ревизи/i.test(text)) return 'Файл не прошёл проверку. Обнови каталог и попробуй другую версию.';
  if (/правка не завершена/.test(text)) return 'Заверши редактирование документа и повтори.';
  if (/шрифт/i.test(text)) return 'Проверь доступ к шрифтам документа и повтори.';
  return 'Проверь подключение и доступ к проекту, затем повтори.';
}

// C3 may report both a successful write and a receipt failure for one item.
// Count documents once and retain every diagnostic line in the export.
export function copyReport(heading,items) {
  const results = new Map(), lines = [heading];
  const report = {
    results, text:() => lines.join('\n'),
    record(item,result) {
      lines.push(itemLabel(item)+' ['+item.id+'] · '+result);
      const saved = result.startsWith('Загружен');
      const skipped = result.startsWith('Пропущен');
      const uncertain = result.startsWith('Не подтверждён');
      const receipt = result.startsWith('Не сохранена квитанция');
      const warning = saved && result.replace(/^Загружен · \S+\s*(· исходный снимок повторной отправки)?/,'').trim();
      const label = saved ? (result.includes('исходный снимок') ? 'Скопирована первоначальная версия' : 'Скопировано') +
          (warning ? '. Есть предупреждения в отчёте.' : '') :
        skipped ? 'Пропущен. Уже отправлялся в этот проект.' :
        receipt ? 'Файл отправлен, но результат не записан на устройстве. Обнови каталог.' :
        uncertain ? 'Отправка не подтверждена. Обнови каталог перед повтором.'+
          (result.includes('Результат операции') ? '' : ' '+advice(result.slice(result.indexOf('·')+1))) : advice(result);
      results.set(item.id,{item,label,saved:saved || receipt,skipped,attention:!!warning || !(saved || skipped)});
    },
    finish(reason,error) {
      report.reason = reason;
      if (error) lines.push(error.name+' · '+error.message);
      if (reason) lines.push(reason);
      for (const item of items) if (!results.has(item.id)) {
        lines.push(itemLabel(item)+' ['+item.id+'] · Не обработан');
        results.set(item.id,{item,label:'Не обработано. Повтори отправку.',attention:true});
      }
    },
  };
  return report;
}

export function showReport(ui,report) {
  const summary = ui('Summary'), details = summary.querySelector('details');
  summary.hidden = !report;
  details.open = false;
  details.ontoggle = null;
  const list = ui('Report');
  list.replaceChildren();
  if (!report) return;
  const items = [...report.results.values()];
  const count = key => items.filter(r => r[key]).length;
  const skipped = count('skipped'), attention = count('attention');
  summary.querySelector('strong').textContent = (report.reason ? 'Копирование остановлено' : 'Копирование завершено')+
    ' · Скопировано '+count('saved')+(skipped ? ' · Пропущено '+skipped : '')+(attention ? ' · Требуют внимания '+attention : '');
  summary.querySelector('p').textContent = [report.reason,attention ?
    'Проверь подробности. При повторе незавершённой отправки используется первоначальная версия.' : '',
    skipped ? 'Пропущенные документы уже есть в облаке или отправлялись ранее.' : ''].filter(Boolean).join(' ');
  // Large reports are cheap until explicitly expanded.
  details.ontoggle = () => {
    if (!details.open || list.childElementCount) return;
    for (const {item,label} of items) list.append(node('li',itemLabel(item)+' — '+label));
  };
}
