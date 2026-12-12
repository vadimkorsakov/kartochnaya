export function createHarnessController({ onStateChange = () => {} } = {}) {
  let busy = false;
  let activeOperation = null;

  const view = () => ({ busy, activeOperation });

  async function runExclusive(label, action) {
    if (busy) {
      throw Object.assign(
        Error(`Операция уже выполняется: ${activeOperation}. Дождись завершения перед повторным запуском.`),
        { code: 'harness_busy', activeOperation }
      );
    }
    busy = true;
    activeOperation = String(label || 'Операция');
    onStateChange(view());
    try {
      return await action();
    } finally {
      busy = false;
      activeOperation = null;
      onStateChange(view());
    }
  }

  return { view, runExclusive };
}

export function assertProjectEmptyForFullScenario(catalog, projectId) {
  const existingCount = Array.isArray(catalog?.entries) ? catalog.entries.length : 0;
  const revisionCount = Number(catalog?.revisionCount || 0);
  if (existingCount > 0 || revisionCount > 0) {
    throw Object.assign(
      Error(
        `Экспериментальный проект «${projectId}» уже содержит данные (документов: ${existingCount}, ревизий: ${revisionCount}). ` +
        'Повторная инициализация заблокирована, чтобы не создавать независимые начальные ветки. ' +
        'Прочитай существующий каталог или укажи новый ID экспериментального проекта.'
      ),
      { code: 'project_not_empty', projectId, existingCount, revisionCount }
    );
  }
}
