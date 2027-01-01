const $ = selector => document.querySelector(selector);
let hub, chooser, search, sort, main, menu, items;
export function homeIcon(code) {
  const icon = document.createElement('span');
  icon.className = 'ds-symbol';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = String.fromCodePoint(parseInt(code, 16));
  return icon;
}

export function homeActions(anchor, title, actions) {
  $('#homeActionsTitle').textContent = title;
  items.replaceChildren();
  for (const [icon, label, action, danger] of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.append(homeIcon(icon), label);
    button.classList.toggle('danger', !!danger);
    button.onclick = () => {
      menu.close();
      action();
    };
    items.append(button);
  }
  menu.showModal();
  const box = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, box.right - menu.offsetWidth)) + 'px';
  menu.style.top = Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, box.bottom + 5)) + 'px';
  items.firstChild.focus();
}
export function installHomeLibrary() {
  hub = $('#libraryDialog');
  chooser = $('#projectChooser');
  search = $('#projectSearch');
  sort = $('#projectSort');
  main = $('#homeMain');
  menu = $('#homeActions');
  items = $('#homeActionsList');
  installProjectControls();
  menu.addEventListener('click', event => {
      if (event.target === menu) menu.close();
    });
    menu.addEventListener('keydown', event => {
      const buttons = [...items.children];
      const index = buttons.indexOf(document.activeElement);
      const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      buttons[(next + buttons.length) % buttons.length].focus();
    });
}

export function libraryMenu(target, open) {
  target.addEventListener('contextmenu', event => {
    if (event.target.closest('input,textarea,select')) return;
    event.preventDefault();
    open({ x: event.clientX, y: event.clientY });
  });
  target.addEventListener('keydown', event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    open();
  });
}

let projectScroll = 0;
export function showProjectList() {
  hub.dataset.level = 'projects';
  main.scrollTop = 0;
}
export function enterProject() {
  if (hub.dataset.level === 'projects') projectScroll = main.scrollTop;
  hub.dataset.level = 'contents';
  main.scrollTop = 0;
}
export function projectListVisible() {
  return hub.dataset.level === 'projects';
}
export function initProjectList(count) {
  if (!hub.dataset.level) hub.dataset.level = count ? 'contents' : 'projects';
  if (!count && !projectListVisible()) showProjectList();
}

export function namedProjects(list) {
  const count = new Map(), seen = new Map();
  for (const project of list) count.set(project.name, (count.get(project.name) || 0) + 1);
  return list.map(project => {
    const total = count.get(project.name);
    if (total === 1) return project;
    const index = (seen.get(project.name) || 0) + 1;
    seen.set(project.name, index);
    return {...project, position:index+' из '+total};
  });
}

export function projectTile(project, active, select, options) {
  const tile = document.createElement('article');
  tile.className = 'project-tile';
  const choice = document.createElement('button');
  choice.type = 'button';
  choice.className = 'project-choice';
  choice.classList.toggle('active', active);
  choice.setAttribute('aria-current', String(active));
  choice.dataset.switchProject = project.id;
  choice.title = project.name;
  choice.onclick = select;
  const cover = document.createElement('span');
  cover.className = 'project-choice-cover';
  if (project.cover) {
    const image = new Image();
    image.loading = 'lazy';
    image.alt = '';
    image.src = project.cover;
    cover.append(image);
  } else {
    cover.append(homeIcon('e2c7'));
  }
  const caption = document.createElement('span');
  caption.className = 'project-choice-name';
  caption.textContent = project.name + (project.position ? ' · ' + project.position : '');
  choice.append(cover, caption);
  tile.append(choice);
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'home-more';
  more.setAttribute('aria-label', 'Действия · ' + caption.textContent);
  more.setAttribute('aria-haspopup', 'dialog');
  more.append(homeIcon('e5d3'));
  more.onclick = () => homeActions(more, caption.textContent, [
    ['e89e', 'Открыть проект', select],
    ...options,
  ]);
  libraryMenu(tile, more.onclick);
  tile.append(more);
  return tile;
}

let projects = [];
function filterProjects() {
  const term = search.value.trim().toLocaleLowerCase('ru');
  const order = sort.value;
  const filtered = projects.filter(({project}) => project.name.toLocaleLowerCase('ru').includes(term));
  if (order !== 'order') filtered.sort((a,b) => order === 'recent'
    ? b.updated - a.updated
    : a.project.name.localeCompare(b.project.name, 'ru', {numeric:true}) * (order === 'asc' ? 1 : -1));
  chooser.replaceChildren(...filtered.map(item => item.tile));
  const empty = $('#projectEmpty');
  empty.hidden = !!filtered.length;
  empty.textContent = projects.length ? 'Проекты не найдены' : 'Создай первый проект';
}

export function renderProjectList(entries) {
  projects = entries;
  filterProjects();
  if (projectScroll) {
    main.scrollTop = projectScroll;
    projectScroll = 0;
  }
}
function installProjectControls() {
  search.oninput = sort.onchange = () => { main.scrollTop = 0; filterProjects(); };
    for (const button of hub.querySelectorAll('[data-project-view]')) {
      button.onclick = () => {
        chooser.classList.toggle('list-view', button.dataset.projectView === 'list');
        for (const b of hub.querySelectorAll('[data-project-view]')) b.setAttribute('aria-pressed', String(b === button));
      };
    }
}

export function projectCommands(select, unavailable = false) {
  if (unavailable) return [];
  const command = id => () => {
    select();
    if (hub.dataset.level === 'contents') $('#' + id).click();
  };
  return [
    ['e3c9', 'Переименовать', command('projectRenameBtn')],
    ['e3f4', 'Сменить обложку', command('projectCoverBtn')],
    ['e92e', 'Удалить проект', command('projectDeleteBtn'), true],
  ];
}

export function libraryOrder(list, name) {
  const term = $('#cardSearch').value.trim().toLocaleLowerCase('ru');
  const [field, direction] = $('#cardSort').value.split('-');
  const key = field === 'created' ? 'createdAt' : 'updatedAt';
  return list.filter(item => item[name].toLocaleLowerCase('ru').includes(term)).sort((a,b) => {
    const comparison = field === 'title' ? a[name].localeCompare(b[name], 'ru', {numeric:true}) : (a[key] || 0) - (b[key] || 0);
    return direction === 'asc' ? comparison : -comparison;
  });
}

export function fontSamples(details, family, variants, available) {
  if (!available) return;
  const preview = document.createElement('span');
  preview.className = 'font-preview';
  preview.textContent = 'Аа Бб 123';
  const font = ['sans-serif','serif','monospace'].includes(family) ? family : JSON.stringify(family);
  preview.style.fontFamily = font;
  details.querySelector('summary').append(preview);
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    const samples = document.createElement('div');
    samples.className = 'font-samples';
    for (const [id,label] of variants) {
      const [weight,style] = id.split(':');
      const line = document.createElement('div');
      const sample = preview.cloneNode();
      sample.textContent = 'Съешь ещё этих мягких французских булок';
      sample.style.fontWeight = weight;
      sample.style.fontStyle = style;
      line.append(label,sample);
      samples.append(line);
    }
    details.querySelector('summary').after(samples);
  }, {once:true});
}
