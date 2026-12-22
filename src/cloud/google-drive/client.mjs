import { prepareWorkspaceBackup, preparedDigest } from '../../backup/prepared.mjs';
import { readBackup, inspectContainer, sha256, FORMAT } from '../../backup/archive.mjs';
import { pages, metadata, createFile, resumableUpload, downloadMedia, FOLDER_MIME, validId } from './transport.mjs';
export { CHUNK_BYTES } from './transport.mjs';

export const FOLDER_NAME = 'КАРТОЧНАЯ — резервные копии';
export const APP = 'kartochnaya-v045';
export const MAX_CLOUD_BYTES = 256 * 1024 * 1024;
const marked = (file, kind) => file?.appProperties?.application === APP && file.appProperties.kind === kind && !file.trashed;
const folderError = () => Object.assign(Error('Папка копий удалена или недоступна. Можно явно создать новую папку; старые файлы переноситься не будут.'), { code: 'folder_unavailable' });
const uncertain = () => Error('Результат загрузки не подтверждён. Архив мог сохраниться. Обнови список копий перед новой загрузкой; автоматического повтора всего ZIP нет.');
function validFolder(f) { return validId(f?.id) && marked(f, 'backup-folder') && f.name === FOLDER_NAME && f.mimeType === FOLDER_MIME; }
function validBackup(f, folder) {
  return validId(f?.id) && marked(f, 'backup') && f.mimeType === 'application/zip' && Array.isArray(f.parents) && f.parents.includes(folder) && f.appProperties.scope === 'workspace' && f.appProperties.format === FORMAT && typeof f.name === 'string' && /^\d+$/.test(String(f.size)) && Number.isSafeInteger(Number(f.size)) && Number(f.size) > 0;
}
export function safeFilename(name) {
  const stem = String(name).normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 180).replace(/\.zip$/i, '');
  return 'kartochnaya-' + (stem || 'backup') + '.zip';
}
export const prepareDriveBackup = prepareWorkspaceBackup;
export function createDriveClient() {
  let folderId = null;
  async function folder(op, create = false) {
    if (folderId) {
      let file;
      try { file = await metadata(op, folderId); }
      catch (error) {
        if (error.status === 404 || error.code === 'forbidden') throw folderError();
        throw error;
      }
      if (!validFolder(file)) throw folderError();
      return folderId;
    }
    let found = null;
    await pages(op, { q: `trashed = false and mimeType = '${FOLDER_MIME}' and name = '${FOLDER_NAME}' and appProperties has { key='application' and value='${APP}' } and appProperties has { key='kind' and value='backup-folder' }`, orderBy: 'createdTime' }, files => { found ||= files.find(validFolder); });
    if (found) { folderId = found.id; return folderId; }
    if (!create) return null;
    const made = await createFile(op, { name: FOLDER_NAME, mimeType: FOLDER_MIME, appProperties: { application: APP, kind: 'backup-folder' } });
    op.check();
    if (!validFolder(made)) throw Error('Создание папки не подтверждено Drive API.');
    folderId = made.id; return folderId;
  }
  async function list(op) {
    const id = await folder(op); if (!id) return [];
    const files = [];
    await pages(op, { q: `'${id}' in parents and trashed = false and mimeType = 'application/zip' and appProperties has { key='application' and value='${APP}' } and appProperties has { key='kind' and value='backup' }`, orderBy: 'createdTime desc' }, rows => {
      for (const f of rows) if (validBackup(f, id) && !files.some(x => x.id === f.id)) files.push(f);
    });
    return files.sort((a, b) => String(b.createdTime || '').localeCompare(String(a.createdTime || '')));
  }
  async function upload(op, backup, progress = () => {}) {
    op.check();
    if (!preparedDigest(backup)) inspectContainer(backup.bytes);
    if (backup.manifest.scope !== 'workspace' || backup.manifest.format !== FORMAT) throw Error('Разрешены только полные ZIP рабочего пространства.');
    if (backup.bytes.byteLength > MAX_CLOUD_BYTES) throw Error('Архив превышает бюджет памяти устройства');
    const digest = preparedDigest(backup) || await sha256(backup.bytes); op.check();
    const parent = await folder(op, true), size = backup.bytes.byteLength;
    const properties = { application: APP, kind: 'backup', backupId: backup.manifest.backupId, format: FORMAT, scope: 'workspace', sha256: digest };
    const file = await resumableUpload(op, backup.bytes, {
      name: backup.filename, mimeType: 'application/zip', parents: [parent], appProperties: properties,
    }, { progress, maxBytes: MAX_CLOUD_BYTES });
    if (!validBackup(file, parent) || Number(file.size) !== size || file.name !== backup.filename ||
        Object.entries(properties).some(([k, v]) => file.appProperties[k] !== v)) throw uncertain();
    return file;
  }
  async function create(op, { snapshot, preferences, extensions, progress, preparing = () => {} }) {
    const backup = await prepareDriveBackup({ snapshot, preferences, ...(extensions !== undefined ? { extensions } : {}), preparing }); op.check();
    return upload(op, backup, progress);
  }
  async function download(op, id, maxBytes = MAX_CLOUD_BYTES) {
    const parent = await folder(op); if (!parent) throw folderError();
    const file = await metadata(op, id);
    if (file.id !== id || !validBackup(file, parent)) throw Error('Файл не является допустимой копией КАРТОЧНОЙ в папке приложения.');
    const size = Number(file.size);
    if (size > maxBytes) throw Error('Архив превышает бюджет памяти этого устройства. Скачай и проверь его на компьютере с большим объёмом памяти.');
    const bytes = await downloadMedia(op, id, size, maxBytes);
    if (file.appProperties.sha256 && await sha256(bytes) !== file.appProperties.sha256) throw Error('SHA-256 облачного ZIP не совпадает.');
    const verified = await readBackup(bytes); op.check();
    if (verified.manifest.scope !== 'workspace' || (file.appProperties.backupId && verified.manifest.backupId !== file.appProperties.backupId)) throw Error('Манифест ZIP не совпадает с metadata.');
    return { bytes, filename: safeFilename(file.name), createdAt: verified.manifest.createdAt, projects: verified.data.projects.length, warnings: verified.warnings };
  }
  return { create, upload, list, download, reset() { folderId = null; }, newFolder() { folderId = null; } };
}
