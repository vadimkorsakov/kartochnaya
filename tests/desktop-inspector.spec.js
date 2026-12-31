const {test,expect,openHome,createDocument,addShape,createText,exportedDocument}=require('./helpers');
test.use({viewport:{width:1280,height:720}});
test('UI-2.1 canvas keeps document, background, release and view actions',async({page})=>{
 await openHome(page);await createDocument(page,'Инспектор документа');
 await expect(page.locator('#inspectorContent')).toHaveAttribute('data-inspector-kind','document');
 await expect(page.locator('#inspector [data-doc=title]')).toHaveValue('Инспектор документа');
 await expect(page.locator('#inspector [data-key=_docWidth]')).toHaveValue('320');
 await expect(page.locator('#inspector [data-fill-open=_docBackground]')).toBeVisible();
 await expect(page.locator('#inspector [data-action=makeCard]')).toBeVisible();
 await expect(page.locator('#inspector [data-ins-section="Вид"],#inspector [data-ins-command=rulers],#inspector [data-ins-command=fit]')).toHaveCount(0);
 const rulers=page.locator('#toggleRulersBtn');await rulers.click();await expect(rulers).toHaveAttribute('aria-pressed','false');
 await page.locator('#fitBtn').click();await expect(page.locator('#canvas')).toBeVisible();
});
test('UI-2.1 object header renames, opens existing menu and unlocks',async({page})=>{
 await openHome(page);await createDocument(page);await addShape(page);
 const name=page.getByRole('textbox',{name:'Имя слоя',exact:true});await name.fill('Очень длинное русское имя выбранной фигуры');await name.press('Tab');
 expect((await exportedDocument(page)).elements[0].name).toBe('Очень длинное русское имя выбранной фигуры');
 await page.locator('[data-ins-command=actions]').click();await expect(page.locator('#contextMenu')).toBeVisible();await page.keyboard.press('Escape');
 await page.locator('#layers .layer-sort.selected [data-layeract=lock]').click();await expect(page.locator('#inspector [data-key=x]')).toBeDisabled();
 await expect(page.locator('[data-ins-command=actions]')).toBeEnabled();await page.locator('[data-ins-command=unlock]').click();
 await expect(page.locator('#inspector [data-key=x]')).toBeEnabled();
});
test('UI-2.1 text quick edit uses the real WYSIWYG',async({page})=>{
 await openHome(page);await createDocument(page);await createText(page,'Текст инспектора');
 await page.locator('[data-ins-command=edit]').click();await expect(page.locator('#inlineWysiwyg')).toBeVisible();
 await page.keyboard.press('ControlOrMeta+Enter');await expect(page.locator('#inlineWysiwyg')).toBeHidden();
});
