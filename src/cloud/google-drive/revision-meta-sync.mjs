import {
  cachedRevisionMeta,
  listRevisionMeta,
  readRevisionMeta,
  reconcileRevisionMeta,
  sendRevisionMeta,
  storeRevisionMeta,
  validVersionLabel,
} from './revision-metadata.mjs';
import { keyFor } from './unified-model.mjs';
import { advice } from './library-feedback.mjs';

const problem = message => Object.assign(Error(message), { userMessage: true });
const metaKey = (projectId, docId, revisionId) => JSON.stringify([projectId, docId, revisionId]);

export function revisionMetaSync({ host, connected, lookup, update, current }) {
  const relevant = (ctx, projectId, docId, row) => ctx === current() && host.canWrite() &&
    !ctx.foreign.has(projectId) && !ctx.projects.get(projectId)?.ambiguous &&
    row && !row.deleted && !row.missingRemote && !row.duplicate &&
    !ctx.removals?.some(p => p.projectId === projectId && (p.mode === 'project' || p.ids.includes(docId)));

  function ensureMaps(ctx) {
    if (!ctx.revMeta) ctx.revMeta = new Map();
    if (!ctx.revMetaSending) ctx.revMetaSending = new Set();
    if (!ctx.revMetaFlight) ctx.revMetaFlight = new Map();
    if (!ctx.revMetaErrors) ctx.revMetaErrors = new Map();
    if (ctx.revMetaWrites == null) ctx.revMetaWrites = 0;
  }

  function metaFor(ctx, projectId, docId, revisionId, epoch) {
    const item = ctx?.revMeta?.get(metaKey(projectId, docId, revisionId));
    if (item && (epoch == null || (item.epoch || '') === (epoch || ''))) {
      return {
        label: item.label || '',
        protected: !!item.protected,
        pending: !!item.pending,
        conflict: !!item.conflict,
        error: ctx.revMetaErrors?.get(metaKey(projectId, docId, revisionId)) || '',
      };
    }
    return { label: '', protected: false, pending: false, conflict: false, error: '' };
  }

  function docMetaMap(ctx, projectId, docId, epoch) {
    const result = new Map();
    if (!ctx?.revMeta) return result;
    for (const [k, item] of ctx.revMeta) {
      const [pid, did, rid] = JSON.parse(k);
      if (pid === projectId && did === docId && (epoch == null || (item.epoch || '') === (epoch || ''))) {
        result.set(rid, {
          label: item.label || '',
          protected: !!item.protected,
          pending: !!item.pending,
          conflict: !!item.conflict,
          error: ctx.revMetaErrors?.get(k) || '',
        });
      }
    }
    return result;
  }

  async function load(ctx, projectId) {
    ensureMaps(ctx);
    const stamp = ctx.revMetaWrites;
    const records = await cachedRevisionMeta(host.db(), ctx, projectId);
    if (stamp !== ctx.revMetaWrites) return load(ctx, projectId);
    for (const record of records) {
      const docId = Array.isArray(record.docId) ? record.docId[1] : record.docId;
      if (docId && record.revisionId) {
        ctx.revMeta.set(metaKey(projectId, docId, record.revisionId), record.value);
      }
    }
  }

  async function commit(ctx, revRow, prior, next) {
    ensureMaps(ctx);
    const k = metaKey(revRow.projectId, revRow.docId, revRow.revisionId);
    const value = await storeRevisionMeta(host.db(), ctx, revRow, prior, next);
    ctx.revMetaWrites++;
    ctx.revMeta.set(k, value);
    ctx.revMetaErrors.delete(k);
    return value;
  }

  async function updateMeta(revRow, patch = {}) {
    const ctx = current();
    if (!ctx) throw problem('Выбери аккаунт Google Drive.');
    ensureMaps(ctx);
    const { projectId, docId, revisionId } = revRow;
    const docKey = keyFor(projectId, docId);
    if (!relevant(ctx, projectId, docId, revRow) || ctx.removingKeys?.has(docKey) ||
        !ctx.projects.get(projectId)?.folderId || revRow.clientId !== ctx.clientId || revRow.accountId !== ctx.accountId) {
      throw problem('Сначала проверь версии и аккаунт документа.');
    }
    const label = patch.label !== undefined ? String(patch.label).trim() : undefined;
    if (label !== undefined && !validVersionLabel(label)) {
      throw problem('Название версии не должно превышать 120 символов.');
    }
    const k = metaKey(projectId, docId, revisionId);
    const old = ctx.revMeta.get(k);
    const epoch = revRow.epoch || '';
    const prior = (old?.epoch || '') === epoch ? old : undefined;
    const nextLabel = label !== undefined ? label : (prior?.label || '');
    const nextProtected = patch.protected !== undefined ? !!patch.protected : !!prior?.protected;
    const base = prior?.conflict && prior.versions?.length
      ? prior.versions.map(v => v.id)
      : prior?.base || [];
    const saved = await commit(ctx, revRow, old, {
      ...prior,
      epoch,
      label: nextLabel,
      protected: nextProtected,
      base,
      pending: crypto.randomUUID(),
      conflict: false,
      flight: prior?.conflict ? undefined : prior?.flight,
    });
    update();
    schedule(ctx);
    return saved;
  }

  function schedule(ctx) {
    if (!connected(ctx) || ctx.removing || !host.canWrite()) return;
    if (ctx.revMetaTimer) return;
    ctx.revMetaTimer = setTimeout(() => drain(ctx), 120);
  }

  function findRevRow(ctx, projectId, docId, revisionId) {
    const rows = ctx.catalog.get(projectId);
    return rows?.find(r => r.docId === docId && r.revisionId === revisionId) || null;
  }

  function drain(ctx) {
    ensureMaps(ctx);
    ctx.revMetaTimer = null;
    if (!connected(ctx) || ctx.removing || !host.canWrite()) return;
    const epoch = ctx.connectionEpoch;
    let started = false;
    for (const [k, intent] of ctx.revMeta) {
      if (ctx.revMetaSending.size >= 2) break;
      if (!intent.pending || intent.conflict || ctx.revMetaSending.has(k) || ctx.revMetaErrors.has(k)) continue;
      const [projectId, docId, revisionId] = JSON.parse(k);
      const revRow = findRevRow(ctx, projectId, docId, revisionId);
      const docRow = lookup(projectId, docId);
      if (!revRow || !docRow || !relevant(ctx, projectId, docId, revRow)) continue;
      const project = ctx.projects.get(projectId);
      if (!project?.folderId) continue;
      started = true;
      ctx.revMetaSending.add(k);
      let prior = intent;
      const promise = ctx.library.titleOperation(op => sendRevisionMeta(op, project, revRow, prior, async next => {
        if (ctx.removingKeys?.has(docRow.key) || prior.version !== ctx.revMeta.get(k)?.version) {
          throw problem('Метаданные версии изменились во время отправки.');
        }
        prior = await commit(ctx, revRow, prior, next);
        return prior;
      })).catch(error => {
        if (epoch === ctx.connectionEpoch && ctx.revMeta.get(k)?.version === prior.version) {
          ctx.revMetaErrors.set(k, advice(error));
        }
      }).finally(() => {
        ctx.revMetaSending.delete(k);
        ctx.revMetaFlight?.delete(k);
        if (ctx === current()) { update(); schedule(ctx); }
      });
      ctx.revMetaFlight.set(k, promise);
    }
    if (started) update();
  }

  function hasSending(ctx, projectId, docIds = null) {
    if (!ctx?.revMetaSending?.size) return false;
    for (const k of ctx.revMetaSending) {
      const [pid, did] = JSON.parse(k);
      if (pid === projectId && (!docIds || docIds.has(did))) return true;
    }
    return false;
  }

  async function waitIdle(ctx, projectId, docIds = null) {
    if (!ctx) return;
    if (ctx.revMetaTimer) { clearTimeout(ctx.revMetaTimer); ctx.revMetaTimer = null; }
    if (!ctx.revMetaFlight?.size) return;
    const pending = [];
    for (const [k, promise] of ctx.revMetaFlight) {
      const [pid, did] = JSON.parse(k);
      if (pid === projectId && (!docIds || docIds.has(did))) pending.push(promise);
    }
    if (pending.length) await Promise.allSettled(pending);
  }

  async function pull(ctx, ids, onlyDocId = null) {
    ensureMaps(ctx);
    const connection = ctx.connectionEpoch;
    for (const id of ids) {
      if (connection !== ctx.connectionEpoch) return;
      const project = ctx.projects.get(id);
      if (!project || project.retired || project.missingRemote || ctx.foreign.has(id)) continue;
      let groups;
      try {
        groups = await ctx.library.titleOperation(op => listRevisionMeta(op, id, onlyDocId || undefined));
      } catch (error) {
        if (connection !== ctx.connectionEpoch || ctx.controller.signal.aborted ||
            ctx.account?.session?.view?.().status === 'expired' ||
            ['auth_expired', 'storage_quota', 'insufficient_permissions', 'service_disabled'].includes(error?.code))
          throw error;
        continue;
      }
      const catalogRows = ctx.catalog.get(id) || [];
      const rowMap = new Map(catalogRows.map(r => [JSON.stringify([r.docId, r.revisionId]), r]));
      for (const [k, value] of ctx.revMeta) {
        const [pid, docId, revId] = JSON.parse(k);
        if (pid !== id || (onlyDocId && docId !== onlyDocId)) continue;
        const pair = JSON.stringify([docId, revId]);
        if ((value.base?.length || value.pending) && !groups.has(pair)) groups.set(pair, new Map());
      }
      for (const [pair, files] of groups) {
        if (connection !== ctx.connectionEpoch) return;
        const [docId, revId] = JSON.parse(pair);
        const revRow = rowMap.get(pair);
        if (!revRow || !relevant(ctx, id, docId, revRow)) continue;
        const k = metaKey(id, docId, revId);
        if (ctx.revMetaSending.has(k) || ctx.removing) continue;
        const old = ctx.revMeta.get(k);
        const epoch = revRow.epoch || '';
        const prior = (old?.epoch || '') === epoch ? old : undefined;
        try {
          const versions = await ctx.library.titleOperation(op => readRevisionMeta(op, project, revRow, files, prior));
          if (connection !== ctx.connectionEpoch) return;
          const next = reconcileRevisionMeta(prior, versions, epoch);
          if (!versions.length && !prior) continue;
          if (JSON.stringify(next) !== JSON.stringify(old)) {
            await commit(ctx, revRow, old, next);
          }
          ctx.revMetaErrors.delete(k);
        } catch (error) {
          if (connection === ctx.connectionEpoch && ctx.revMeta.get(k)?.version === old?.version) {
            ctx.revMetaErrors.set(k, advice(error));
          }
        }
      }
    }
  }

  function retry(revRow) {
    const ctx = current();
    if (!ctx) return;
    ensureMaps(ctx);
    const k = metaKey(revRow.projectId, revRow.docId, revRow.revisionId);
    ctx.revMetaErrors.delete(k);
    schedule(ctx);
  }

  return { load, pull, updateMeta, schedule, drain, metaFor, docMetaMap, retry, hasSending, waitIdle };
}
