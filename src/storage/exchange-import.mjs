import { runStoreTransaction } from './indexeddb.mjs';
import { fail } from '../exchange/data.mjs';

export async function commitExchangeDocuments(db, target, documents, checkCurrent) {
  if (!documents.length || documents.some(doc => doc.projectId !== target.id)) fail('import.destination', '/project');
  checkCurrent();
  let refused;
  try {
    await runStoreTransaction(db, ['projects', 'docs'], 'readwrite', store => {
      const docs = store('docs');
      const project = store('projects').get(target.id);
      project.onsuccess = () => {
        try {
          checkCurrent();
          if (!project.result || project.result.createdAt !== target.createdAt) fail('import.destination', '/project');
          for (const doc of documents) docs.add(doc);
        } catch (error) {
          refused = error;
          try { docs.transaction.abort(); } catch { /* The browser may already be aborting. */ }
        }
      };
    });
  } catch (error) { throw refused ?? error; }
  if (refused) throw refused;
}
