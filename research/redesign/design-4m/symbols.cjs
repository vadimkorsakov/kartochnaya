// Unified Google Material Symbols Rounded glyph map for DESIGN-4M.
// Validates every glyph name against design-2/icons/symbols.codepoints at build time.
const fs = require('node:fs');
const path = require('node:path');

const codepointsPath = path.resolve(__dirname, '../design-2/icons/symbols.codepoints');
const available = new Set(
  fs.readFileSync(codepointsPath, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map(line => line.split(/\s+/)[0])
);

function assertGlyph(name) {
  if (!available.has(name)) {
    throw new Error(`Material Symbol glyph not found in local symbols.woff2: "${name}"`);
  }
  return name;
}

const toolGlyphs = {
  text: 'title',
  brush: 'brush',
  shapes: 'category',
  pen: 'gesture',
  marquee: 'select_all',
  layers: 'layers',
  assets: 'folder',
  settings: 'aspect_ratio',
  image: 'image',
  edit: 'edit',
  font: 'font_download',
  size: 'format_size',
  color: 'palette',
  format: 'format_bold',
  spacing: 'format_line_spacing',
  paint: 'format_color_fill',
  effects: 'auto_fix_high',
  position: 'open_with',
  more: 'more_horiz',
  fill: 'format_color_fill',
  stroke: 'border_color',
  crop: 'crop',
  replace: 'add_photo_alternate',
  opacity: 'opacity',
  align: 'format_align_left',
  round: 'aspect_ratio',
  group: 'group_work',
  ungroup: 'ungroup',
  fit: 'fit_screen',
  duplicate: 'content_copy',
  delete: 'delete',
  back: 'arrow_back',
};

const rules = [];

function map(selector, glyph, { size = 20, hideInner = true, clearText = false, extra = '' } = {}) {
  assertGlyph(glyph);
  const full = 'html body ' + selector;
  if (hideInner) {
    rules.push(`${full} > :is(img,svg,b,.mp-action-symbol,.layer-thumb-ico){display:none!important}`);
  }
  if (clearText) {
    rules.push(`${full}{font-size:0!important;line-height:0!important}`);
  }
  rules.push(
    `${full}::before{content:"${glyph}";font:400 ${size}px/1 Symbols!important;letter-spacing:normal!important;text-transform:none!important;font-style:normal!important;color:inherit!important;display:inline-flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;flex:0 0 ${size}px;pointer-events:none;${extra}}`
  );
}

// Primary & Context bottom toolbar buttons (uniform 20px icon, label kept!)
for (const [key, glyph] of Object.entries(toolGlyphs)) {
  map(`#mobileToolbars [data-mobile="${key}"]`, glyph, { size: 20, hideInner: true, clearText: false });
}
map('#mobileConfirm', 'check', { size: 22, hideInner: false, clearText: true });

// Top chrome icon buttons
map('#documentTabsHome', 'home', { size: 20, hideInner: true, clearText: true });
map('#documentTabsPlus', 'add', { size: 20, hideInner: false, clearText: true });
map('#undoBtn', 'undo', { size: 19, hideInner: true, clearText: true });
map('#redoBtn', 'redo', { size: 19, hideInner: true, clearText: true });
map('#historyToggle', 'history', { size: 19, hideInner: true, clearText: true });
map('#zoomInBtn', 'add', { size: 18, hideInner: false, clearText: true });
map('#zoomOutBtn', 'remove', { size: 18, hideInner: false, clearText: true });
map('#fitBtn', 'fit_screen', { size: 19, hideInner: true, clearText: true });
map('#toggleRulersBtn', 'square_foot', { size: 19, hideInner: false, clearText: true });
map('#mobileSeriesToggle', 'view_carousel', { size: 18, hideInner: false, clearText: false });

// Sheet close & action buttons
map('#mobileLayersClose', 'expand_more', { size: 22, hideInner: false, clearText: true });
map('#mobileSeriesClose', 'expand_more', { size: 22, hideInner: false, clearText: true });
map('#closePanelBtn', 'close', { size: 20, hideInner: false, clearText: true });
map('#assetsPopoverClose', 'close', { size: 20, hideInner: false, clearText: true });
map('#assetsPopoverAdd', 'add', { size: 20, hideInner: false, clearText: true });
map('#assetsFolderAdd', 'create_new_folder', { size: 19, hideInner: false, clearText: true });

// Layers row icons (fixed right action columns + drag handle + folder + text)
map('#mobileLayerList .mobile-drag-handle', 'drag_indicator', { size: 16, hideInner: false, clearText: true });
map('#mobileLayerList .text-layer-thumb', 'title', { size: 16, hideInner: true, clearText: true });
map('#mobileLayerList .layer-thumb.folder-icon', 'folder', { size: 17, hideInner: true, clearText: true });
map('#mobileLayerList .layer-actions button[data-layeract="visibility"][aria-pressed="true"]', 'visibility', { size: 18, hideInner: true, clearText: true });
map('#mobileLayerList .layer-actions button[data-layeract="visibility"][aria-pressed="false"]', 'visibility_off', { size: 18, hideInner: true, clearText: true });
map('#mobileLayerList .layer-actions button[data-layeract="lock"][aria-pressed="false"]', 'lock_open', { size: 17, hideInner: true, clearText: true });
map('#mobileLayerList .layer-actions button[data-layeract="lock"][aria-pressed="true"]', 'lock', { size: 17, hideInner: true, clearText: true });
map('#mobileLayerList .layer-actions button.mobile-layer-more', 'more_horiz', { size: 18, hideInner: true, clearText: true });
map('#mobileLayerList .folder-toggle[aria-expanded="true"]', 'keyboard_arrow_down', { size: 18, hideInner: true, clearText: true });
map('#mobileLayerList .folder-toggle[aria-expanded="false"]', 'keyboard_arrow_right', { size: 18, hideInner: true, clearText: true });

// Home bottom navigation bar (uniform 20px icons, 1-line labels kept)
const homeNav = {
  workspace: 'dashboard',
  fonts: 'title',
  export: 'ios_share',
  data: 'folder_zip',
  settings: 'settings',
};
for (const [k, glyph] of Object.entries(homeNav)) {
  map(`#homeScreen [data-home-nav="${k}"]`, glyph, { size: 20, hideInner: true, clearText: false });
}

// Home workspace controls
map('#projectRenameBtn', 'drive_file_rename_outline', { size: 18, hideInner: true, clearText: true });
map('#projectCoverBtn', 'image', { size: 18, hideInner: true, clearText: true });
map('#projectDeleteBtn', 'delete', { size: 18, hideInner: true, clearText: true });
map('#libraryViewControls [data-library-view="grid"]', 'grid_view', { size: 18, hideInner: true, clearText: true });
map('#libraryViewControls [data-library-view="list"]', 'view_list', { size: 18, hideInner: true, clearText: true });
map('#createTemplateBtn', 'add', { size: 24, hideInner: true, clearText: true });
map('#uploadResourcesBtn', 'add_photo_alternate', { size: 22, hideInner: true, clearText: true });
map('#resourceNewFolder', 'create_new_folder', { size: 21, hideInner: true, clearText: true });

// Quick bubble floating actions
map('#quickBubble[data-mobile-v36="true"] [data-quick="duplicate"]', 'content_copy', { size: 18, hideInner: true, clearText: true });
map('#quickBubble[data-mobile-v36="true"] [data-quick="lock"]', 'lock', { size: 18, hideInner: true, clearText: true });
map('#quickBubble[data-mobile-v36="true"] [data-quick="delete"]', 'delete', { size: 18, hideInner: true, clearText: true });
map('#quickBubble[data-mobile-v36="true"] [data-quick="more"]', 'more_horiz', { size: 18, hideInner: true, clearText: true });

// Export buttons inside inspector
map('#exportBtn', 'image', { size: 18, hideInner: true, clearText: false });
map('#figmaExportBtn', 'swap_horiz', { size: 18, hideInner: true, clearText: false });
map('#documentNativeExportBtn', 'description', { size: 18, hideInner: true, clearText: false });
map('#documentJsonExportBtn', 'code', { size: 18, hideInner: true, clearText: false });
map('#documentZipExportBtn', 'folder_zip', { size: 18, hideInner: true, clearText: false });

// Rich text modal toolbar
const richBtns = {
  undo: 'undo',
  redo: 'redo',
  done: 'check',
  'more-button': 'more_horiz',
  'clipboard-button': 'content_paste',
  'about-button': 'info',
  'restore-preview': 'expand_more',
  toggle: 'expand_less',
  'zoom-in': 'zoom_in',
  'zoom-out': 'zoom_out',
  full: 'fit_screen',
};
for (const [id, glyph] of Object.entries(richBtns)) {
  map(`#mobileRichText #${id}`, glyph, { size: 20, hideInner: true, clearText: true });
}

// Validate any extra glyphs used via JS UI helpers
for (const extra of [
  'arrow_back', 'arrow_forward', 'arrow_upward', 'arrow_downward',
  'dark_mode', 'light_mode', 'brightness_auto', 'science', 'tune',
  'search', 'restart_alt', 'vertical_align_top', 'vertical_align_center',
  'vertical_align_bottom', 'format_list_bulleted', 'format_list_numbered',
  'format_align_center', 'format_align_right', 'format_align_justify',
  'colorize', 'content_paste', 'style', 'text_fields', 'format_italic',
  'format_underlined', 'strikethrough_s', 'auto_awesome', 'download',
  'upload', 'info', 'warning', 'cloud_off', 'smartphone', 'arrow_drop_down',
]) {
  assertGlyph(extra);
}

for (const [key,glyph] of Object.entries(toolGlyphs)) {
  map(`#mobileRichText [data-rich-tool="${key}"]`,glyph,{clearText:true});
}
for(const [key,glyph] of Object.entries({cut:'content_cut',copy:'content_copy',paste:'content_paste','select-all':'select_all'})){
  map(`#mobileRichText [data-clipboard="${key}"]`,glyph,{clearText:true});
}
for(const [key,glyph] of Object.entries({left:'arrow_back',right:'arrow_forward',up:'arrow_upward',down:'arrow_downward'})){
  map(`#mobileNudge [data-mp-nudge="${key}"]`,glyph,{clearText:true});
}
map('#mobileContext [data-boundary-create]','polyline');
map('#mobileContext [data-mobile=boundary]','polyline');
map('#mobilePropertyUI [data-mp-action=done]','check',{clearText:true});
map('#mobilePropertyUI [data-mp-action=back]','arrow_back',{clearText:true});
map('#mobilePropertyUI [data-mp-action=aspect].active','lock',{clearText:true});
map('#mobilePropertyUI [data-mp-action=aspect]:not(.active)','lock_open',{clearText:true});
for (const glyph of ['crop_square','circle','polyline','unfold_less','unfold_more','description','content_copy','upload','group_work','lock','close','add','expand_more','folder','auto_fix_high','gesture','auto_awesome','layers','title','category','lock_open','check']) assertGlyph(glyph);
module.exports = rules.join('\n');
