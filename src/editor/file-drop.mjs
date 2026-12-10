const fontExtension = /\.(ttf|otf|woff2?)$/i;
const imageExtension = /\.(avif|bmp|gif|ico|jpe?g|jfif|png|svg|webp)$/i;
export const isFontFile = file => fontExtension.test(file.name);
export const isImageFile = file => file.type.startsWith('image/') || (!file.type && imageExtension.test(file.name));

export function fileDropPlan(files, zone) {
  const plan = { fonts: [], images: [], projects: [], rejected: [] };
  for (const file of files) {
    if (isFontFile(file)) plan.fonts.push(file);
    else if (/\.(json|kartofx)$/i.test(file.name)) plan.projects.push(file);
    else if (zone === 'shape' ? /\.svg$/i.test(file.name) : zone && isImageFile(file)) plan.images.push(file);
    else plan.rejected.push(file);
  }
  return plan;
}
