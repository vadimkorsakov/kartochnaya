const {test,expect,openHome,records}=require('./helpers');

test.use({viewport:{width:1360,height:900}});

test('project cards use edge-to-edge covers, their title sits below, and removal is only in the active header',async({page})=>{
 await openHome(page);
 await page.locator('#homeProjectsBack').click();
 const chooser=page.locator('#projectChooser');
 const tile=chooser.locator('.project-choice').first();
 await expect(tile).toBeVisible();
 await expect(tile.locator('.project-choice-delete,[data-delete-project]')).toHaveCount(0);
 await expect(page.locator('#newProjectName')).toHaveCount(0);
 await expect(tile.locator('canvas')).toBeVisible();
 const dimensions=await tile.evaluate(button=>{
  const cover=button.querySelector('.project-choice-cover').getBoundingClientRect();
  const label=button.querySelector('.project-choice-name').getBoundingClientRect();
  const bounds=button.getBoundingClientRect();
  const art=button.querySelector('canvas,img').getBoundingClientRect();
  return {button:bounds.width,cover:cover.width,artWidth:art.width,artHeight:art.height,coverHeight:cover.height,labelTop:label.top,coverBottom:cover.bottom};
 });
 expect(Math.abs(dimensions.button-dimensions.cover)).toBeLessThan(2.1);
 expect(Math.abs(dimensions.artWidth-dimensions.cover)).toBeLessThan(2.1);
 expect(Math.abs(dimensions.artHeight-dimensions.coverHeight)).toBeLessThan(2.1);
 expect(dimensions.labelTop).toBeGreaterThanOrEqual(dimensions.coverBottom+4);
 await expect(page.locator('#activeProjectName')).toBeHidden();
 await tile.click();
 await expect(chooser).toBeHidden();
 for(const name of ['projectRenameBtn','projectCoverBtn','projectDeleteBtn']){
  const button=page.locator('#'+name);
  await expect(button).toBeVisible();
  await expect(button.locator('.ds-symbol')).toHaveCount(1);
  await expect(button).toHaveAttribute('aria-label',/проект/);
 }
 const layout=await page.evaluate(()=>{
  const h=document.querySelector('#activeProjectName').getBoundingClientRect();
  const buttons=document.querySelector('.project-hub-cover-actions').getBoundingClientRect();
  const header=document.querySelector('.home-topbar').getBoundingClientRect();
  const brand=document.querySelector('#homeBrandBtn').getBoundingClientRect();
  const pane=document.querySelector('#libraryDialog').getBoundingClientRect();
  const projectStrip=document.querySelector('.project-hub-top').getBoundingClientRect();
  const fab=document.querySelector('#createTemplateBtn').getBoundingClientRect();
  const editor=document.querySelector('#homeEditorBtn').getBoundingClientRect();
  return {nameMiddle:h.top+h.height/2,buttonsMiddle:buttons.top+buttons.height/2,
   headerRight:header.right,editorRight:editor.right,headerLeft:header.left,brandLeft:brand.left,
   stripLeft:projectStrip.left,paneLeft:pane.left,stripWidth:projectStrip.width,paneWidth:pane.width,
   fabRight:fab.right,fabBottom:fab.bottom,viewportWidth:innerWidth,viewportHeight:innerHeight};
 });
 expect(Math.abs(layout.nameMiddle-layout.buttonsMiddle)).toBeLessThan(5);
 // The header now has deliberate, small insets on BOTH sides.
 expect(layout.headerRight-layout.editorRight).toBeGreaterThanOrEqual(10);
 expect(layout.headerRight-layout.editorRight).toBeLessThanOrEqual(16);
 expect(layout.brandLeft-layout.headerLeft).toBeGreaterThanOrEqual(10);
 expect(layout.brandLeft-layout.headerLeft).toBeLessThanOrEqual(16);
 expect(layout.stripWidth).toBe(0);
 expect(layout.paneWidth).toBeGreaterThan(layout.viewportWidth/2);
 expect(layout.viewportWidth-layout.fabRight).toBeGreaterThan(15);
 expect(layout.viewportHeight-layout.fabBottom).toBeGreaterThan(15);
 await expect(page.locator('#homeBrandBtn .home-version')).toHaveCount(0);
 await expect(page.locator('#homeWorkspacePane .home-pane-heading .home-shortcuts button')).toHaveCount(1);
});

test('creating projects with suggested names assigns unique defaults, and rename still works',async({page})=>{
 await openHome(page);
 const create=page.locator('#createProjectBtn');
 await page.locator('#homeProjectsBack').click();
 await create.click();
 await page.locator('#newProjectForm [type=submit]').click();
 await expect(page.locator('#activeProjectName')).toHaveText('Проект 1');
 await page.locator('#homeProjectsBack').click();
 await expect(create).toBeEnabled();
 await create.click();
 await page.locator('#newProjectForm [type=submit]').click();
 await expect(page.locator('#activeProjectName')).toHaveText('Проект 2');
 const names=(await records(page,'projects')).map(x=>x.name);
 expect(names).toContain('Проект 1');
 expect(names).toContain('Проект 2');
 const rename=page.locator('#projectRenameBtn');
 await rename.click();
 const editor=page.locator('.project-hub-title-row .rename-project');
 await expect(editor).toBeVisible();
 await editor.fill('Отредактированный проект');
 await editor.press('Enter');
 await expect(page.locator('#activeProjectName')).toHaveText('Отредактированный проект');
 await page.locator('#homeProjectsBack').click();
 await expect(page.locator('#projectChooser .project-choice.active .project-choice-name')).toHaveText('Отредактированный проект');
 await page.reload();
 await expect(page.locator('#activeProjectName')).toHaveText('Отредактированный проект');
});

test('floating + creates a blank card in Cards, and stays hidden in Resources',async({page})=>{
 await openHome(page);
 const plus=page.locator('#createTemplateBtn');
 await expect(plus).toBeVisible();
 await expect(plus).toHaveAttribute('aria-label','Создать пустой шаблон');
 await page.locator('[data-filter="resource"]').click();
 await expect(plus).toBeHidden();
 await page.locator('[data-filter="card"]').click();
 await expect(plus).toBeVisible();
 await expect(plus).toHaveAttribute('aria-label','Создать пустую карточку');
 await plus.click();
 await expect(page.locator('#sizeDialog')).toBeVisible();
 await expect(page.locator('#sizeDialog .dialog-header h2')).toHaveText('Новая карточка');
 await expect(page.locator('#confirmNewDoc')).toHaveText('Создать карточку');
 await page.locator('#newDocTitle').fill('Проверочная карточка');
 await page.locator('#confirmNewDoc').click();
 await expect(page.locator('#documentTabsScroll .document-tab.active')).toHaveAttribute('data-doc-type','card');
 await expect.poll(async()=>{
  return (await records(page,'docs')).find(d=>d.title==='Проверочная карточка')?.type;
 }).toBe('card');
});

test('project search, view, keyboard menu and return preserve project identity and section', async ({page}) => {
 await page.setViewportSize({width:320,height:640});
 await openHome(page);
 const first = (await records(page,'projects'))[0];
 await page.locator('#homeProjectsBack').click();
 await page.locator('#createProjectBtn').click();
 await page.locator('#newProjectTitleInput').fill(first.name);
 await page.locator('#newProjectForm button[type=submit]').click();
 await expect.poll(async()=> (await records(page,'projects')).length).toBe(2);
 const second = (await records(page,'projects')).find(project=>project.id!==first.id);
 await page.locator('[data-filter=card]').click();
 await page.locator('#homeProjectsBack').click();
 await page.locator('#projectSearch').fill('нет совпадений');
 await expect(page.locator('#projectEmpty')).toBeVisible();
 await page.locator('#projectSearch').fill(first.name);
 await page.locator('[data-project-view=list]').click();
 await expect(page.locator('#projectChooser')).toHaveClass(/list-view/);
 await expect(page.locator('.project-choice-name')).toHaveText([first.name+' · 1 из 2',first.name+' · 2 из 2']);
 await page.locator('[data-switch-project="'+first.id+'"]').press('Shift+F10');
 await expect(page.locator('#homeActions')).toBeVisible();
 await page.keyboard.press('Escape');
 await page.locator('[data-switch-project="'+first.id+'"]').click();
 await page.locator('#cardSearch').fill('Афиша');
 await expect(page.locator('#projectGrid [data-docid]')).toHaveCount(1);
 await page.locator('#homeProjectsBack').click();
 await page.locator('[data-switch-project="'+second.id+'"]').click();
 await expect(page.locator('[data-filter=card]')).toHaveClass(/active/);
 await expect(page.locator('#cardSearch')).toHaveValue('');
 await expect(page.locator('#projectGrid [data-docid]')).toHaveCount(0);
 await expect(page.locator('#projectChooser')).toBeHidden();
 expect(await page.locator('#homeMain').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
});
