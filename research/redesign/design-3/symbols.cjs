const tools={
 text:'title',shapes:'category',marquee:'select_all',layers:'layers',assets:'folder',settings:'settings',image:'image',edit:'edit',font:'font_download',size:'format_size',color:'palette',format:'format_bold',spacing:'format_line_spacing',paint:'format_color_fill',effects:'auto_fix_high',position:'open_with',more:'more_horiz',fill:'format_color_fill',stroke:'border_color',crop:'crop',replace:'image',opacity:'opacity',align:'format_align_left',group:'group_work',ungroup:'ungroup'
}
const buttons={'#undoBtn':'undo','#redoBtn':'redo','#historyToggle':'history','#fitBtn':'fit_screen','#toggleRulersBtn':'square_foot','#zoomInBtn':'add','#zoomOutBtn':'remove','#documentTabsHome':'home','#documentTabsPlus':'add','#mobileSeriesToggle':'view_carousel','#mobileLayersClose':'expand_more','#mobileSeriesClose':'expand_more'}
for(const [k,v] of Object.entries(tools))buttons['#mobileToolbars [data-mobile="'+k+'"]']=v
for(const [k,v] of Object.entries({workspace:'grid_view',fonts:'title',export:'ios_share',data:'backup',settings:'settings'}))buttons['#homeScreen [data-home-nav="'+k+'"]']=v
for(const [id,v] of Object.entries({undo:'undo',redo:'redo',done:'check','more-button':'more_horiz','zoom-in':'zoom_in','zoom-out':'zoom_out',full:'fit_screen'}))buttons['#mobileRichText #'+id]=v
for(const [k,v] of Object.entries({duplicate:'content_copy',delete:'delete',more:'more_horiz',edit:'edit'}))buttons['#quickBubble[data-mobile-v36=true] [data-quick="'+k+'"]']=v
module.exports=Object.entries(buttons).map(([key,v])=>{
 const s='html body '+key
 const labelled=key.includes('data-home')||key.includes('[data-mobile=')
 return s+' > :is(img,svg,b,span:first-child:not(:only-child)){display:none!important}'+
 (labelled?'':s+'{font-size:0!important}')+
 s+'::before{content:"'+v+'";font:400 21px/1 Symbols!important;letter-spacing:normal!important;text-transform:none!important;color:inherit!important;display:block;pointer-events:none}'
}).join('\n')
