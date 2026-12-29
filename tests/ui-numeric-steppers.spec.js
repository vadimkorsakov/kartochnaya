const {test,expect,openHome,createDocument,createText}=require('./helpers');

test.use({viewport:{width:1280,height:850}});

const stepButton=(input,direction)=>input.locator('xpath=..').locator('.k-num-step[data-num-direction="'+direction+'"]');

async function addShapeFromVisibleDock(page){
 await page.locator('#dockShapes').click();
 const shape=page.locator('#shapeTray [data-tray-shape="basic0"]'); // Filled square; first catalog entry is an unfilled line.
 await expect(shape).toBeVisible();
 await shape.click();
 await expect(page.locator('#inspector input[data-key="x"]')).toBeVisible();
}

test('all desktop number inputs get one custom control; existing keyboard and limits remain native',async({page})=>{
 await openHome(page);
 await expect.poll(()=>page.evaluate(()=>{
  const fields=[...document.querySelectorAll('input[type="number"]')].filter(el=>!el.closest('#mobilePropertyUI'));
  return fields.length>5&&fields.every(el=>el.parentElement.classList.contains('k-num-wrap')
   &&el.parentElement.querySelectorAll('.k-num-step').length===2);
 })).toBe(true);
 await page.locator('#createTemplateBtn').click();
 const width=page.locator('#newDocW');
 await expect(width).toBeVisible();
 const before=Number(await width.inputValue());
 await stepButton(width,'up').click();
 await expect(width).toHaveValue(String(before+1));
 await width.focus();
 await page.keyboard.press('ArrowUp');
 await expect(width).toHaveValue(String(before+2));
 await width.fill('5000');
 await stepButton(width,'up').click();
 await expect(width).toHaveValue('5000');
 await width.fill('100');
 await stepButton(width,'down').click();
 await expect(width).toHaveValue('100');
 // Manual edit still works; valid document sizes are honored.
 await width.fill('320');
 await page.locator('#newDocH').fill('240');
 await page.locator('#confirmNewDoc').click();
 await expect(page.locator('#sizeLabel')).toHaveText('320 × 240 px');
});

test('compact inspector number keeps its spacing and commits exactly as an ordinary value change',async({page})=>{
 await openHome(page);
 await createDocument(page,'Numeric inspector',500,400);
 await addShapeFromVisibleDock(page);
 const position=page.locator('#inspector input[data-key="x"]');
 await expect(position).toBeVisible();
 const before=Number(await position.inputValue());
 // Tight SVG bounds may give a fractional X. Native stepUp() aligns to the
 // input's min/step grid rather than always adding 1 to that fraction.
 const expected=await position.evaluate(field=>{
  const native=document.createElement('input');
  native.type='number';native.min=field.min;native.max=field.max;native.step=field.step;
  native.value=field.value;native.stepUp();
  return native.value;
 });
 expect(Number(expected)).toBeGreaterThan(before);
 await stepButton(position,'up').click();
 await expect(position).toHaveValue(expected);
 const metrics=await position.evaluate(el=>{
  const field=el.getBoundingClientRect(),buttons=el.parentElement.querySelector('.k-num-steps').getBoundingClientRect();
  return {inputRight:field.right,controlsRight:buttons.right,paddingRight:parseFloat(getComputedStyle(el).paddingRight)};
 });
 expect(metrics.inputRight-metrics.controlsRight).toBeGreaterThanOrEqual(2);
 expect(metrics.paddingRight).toBeGreaterThanOrEqual(30);
 await position.fill('65');
 await position.press('Enter');
 await expect(position).toHaveValue('65');
});

test('popover alpha number has the same chevrons and updates linked slider',async({page})=>{
 await openHome(page);
 await createDocument(page,'Numeric popover',500,400);
 await addShapeFromVisibleDock(page);
 await page.locator('#inspector [data-fill-open="fill"]').click();
 const alpha=page.locator('#cpAlphaInput');
 await expect(alpha).toBeVisible();
 const before=Number(await alpha.inputValue());
 expect(before).toBeGreaterThan(0);
 await stepButton(alpha,'down').click();
 await expect(alpha).toHaveValue(String(before-1));
 await expect(page.locator('#cpAlpha')).toHaveValue(String(before-1));
});

test('shared slider-number control keeps proportional fill across negative and fractional values with single Undo',async({page})=>{
 await openHome(page);
 await createDocument(page,'Slider sync',500,400);
 await createText(page,'Слайдер');
 await page.locator('#inspector [data-fx-show]').click();
 await page.locator('#fxChooser [data-fx-add="textEcho"]').click();
 const dirRange=page.locator('#fxPopover input[type="range"][data-fx-key="direction"]');
 const dirNum=page.locator('#fxPopover input[type="number"][data-fx-key="direction"]');
 await expect(dirRange).toHaveClass(/ds-slider/);
 await dirNum.fill('-65');await dirNum.press('Tab');
 await expect(dirNum).toHaveValue('-65');
 const pct=await dirRange.evaluate(el=>parseFloat(el.style.getPropertyValue('--slider-fill')));
 expect(pct).toBeCloseTo((-65+180)/360*100,1);
 await dirNum.fill('0');await dirNum.press('Tab');
 expect(await dirRange.evaluate(el=>parseFloat(el.style.getPropertyValue('--slider-fill')))).toBeCloseTo(50,1);
 await expect(dirRange).toHaveValue('0');
 await dirRange.focus();await page.keyboard.press('ArrowRight');
 await expect(dirNum).toHaveValue('1');
 await dirNum.press('ControlOrMeta+z');
 await expect(dirNum).toHaveValue('0');
 expect(await dirRange.evaluate(el=>parseFloat(el.style.getPropertyValue('--slider-fill')))).toBeCloseTo(50,1);
});
