// The comparison control lives outside editor controls. Keep the active editing host.
;(()=>{
 const root=document.documentElement
 const skin=document.querySelector('#skin')
 const toggle=document.createElement('button')
 toggle.id='compareSkin'
 toggle.type='button'
 toggle.textContent='D3'
 toggle.title='Сменить оформление без перезапуска'
 toggle.setAttribute('aria-label',toggle.title)
 toggle.setAttribute('aria-pressed','true')
 toggle.addEventListener('pointerdown',e=>e.preventDefault())
 toggle.onclick=()=>{
   skin.disabled=!skin.disabled
   toggle.textContent=skin.disabled?'База':'D3'
   toggle.setAttribute('aria-pressed',String(!skin.disabled))
 }
 document.querySelector('#documentTabs').append(toggle)
 const box=document.createElement('div')
 box.id='labOptions'
 box.innerHTML='<b>DESIGN 3 · Песочница</b><select aria-label="Тема"><option value="auto">Система</option><option value="dark">Тёмная</option><option value="light">Светлая</option></select><select aria-label="Акцент"><option value="#7457ed">Ирис</option><option value="#006d65">Хвоя</option><option value="#b73559">Рубин</option><option value="#2759c6">Синий</option></select>'
 document.querySelector('.home-pane-heading').before(box)
 box.querySelector('select').onchange=e=>root.dataset.lab=e.target.value
 box.lastElementChild.oninput=e=>root.style.setProperty('--tone',e.target.value)
})()
