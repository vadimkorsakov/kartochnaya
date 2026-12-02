export const mobileRichTextPreference = 'kartochnaya-mobile-text-editor';
export const mobileTextEditorDefault = 'classic';

export function resolveMobileTextEditorMode(stored, defaultMode = mobileTextEditorDefault) {
 if (stored === 'rich' || stored === 'classic') return stored;
 return stored === null ? defaultMode : 'classic';
}
