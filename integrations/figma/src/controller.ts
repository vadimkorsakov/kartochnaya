import { exchangeDiagnosticLevel } from '../../../src/exchange/adapters/kartochnaya-diagnostics.mjs';
import { DEFAULT_WINDOW, WINDOW_PRESETS, WINDOW_SETTING, windowSize } from './window-size.ts';
import { exchangeDownloadName } from '../../../src/core/download-name.mjs';
import { pluginBuildInfo, sameBuild } from './build-info.ts';
import { chooseFrames, previewFrames } from './frame-selection.ts';
import { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { asDiagnostic, checkpoint, fontKey, GateError, type Diagnostic } from './model.ts';
import { applyBatchDocument, createBatchSession, inspectBatchState, type BatchSession } from './batch-controller.ts';
import { applyImport } from './import.ts';
import { inspectText } from './qa-text.ts';
import { inspectSelectedLayer } from './qa-layer.ts';
import { runShaBenchmark } from './qa-sha.ts';
import { RasterTransfer } from './raster-transport.ts';
import { ExportBlocked, exportPackage, exportPng, type RasterFallbackCandidate } from './export.ts';
import { contextKey, planImport, type Plan } from './preflight.ts';
import {
  CHUNK, command, IDLE_MS, nextChunk, PREFLIGHT_MS, PROBE_SIZES, SHA_BENCHMARK_TIMEOUT_MS, sha256Hex, Transfer, VERSION,
  type ChunkSize, type Command, type EventBody, type Mapping, type Metric,
} from './protocol.ts';

declare const __F2_DEV__: boolean;

type Operation = {
  request: number; context: string; inputSeq: number; outputSeq: number; timer?: ReturnType<typeof setTimeout>;
  state: 'receiving' | 'preflight' | 'review' | 'applying' | 'exporting' | 'sending' | 'benchmarking' | 'batch-idle';
  signal: { aborted: boolean }; cancelReason?: string; running: boolean; action: 'import' | 'export' | 'probe' | 'benchmark' | 'batch';
  raster?: RasterTransfer; input?: Transfer; output?: { bytes: Uint8Array; sha: string; offset: number };
  probe?: { chunk: ChunkSize; appendMs: number; sliceMs: number; hashMs: number };
  hashStats?: Sha256Stats; started: number; waitingSince?: number; waitingMs: number;
  plan?: Plan; revision: number; ready: boolean; warnings: Diagnostic[]; metrics: Metric[]; count: number;
  batchSession?: BatchSession; batchDoc?: Extract<Command, { kind: 'batch-doc-start' }>;
};
const wireText = (value: string | undefined, limit: number) =>
  value?.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
const wire = (diagnostics: Diagnostic[]) => diagnostics.map(({ code, path, detail, layerName }) => ({
  code, path: wireText(path, 512) ?? '', detail: wireText(detail, 320), layerName: wireText(layerName, 320),
}));
const wireCandidates = (candidates: RasterFallbackCandidate[]) => candidates.map(c => ({
  nodeId: wireText(c.nodeId, 200) ?? '',
  path: wireText(c.path, 512) ?? '',
  layerName: wireText(c.layerName, 320) ?? '',
  layerType: wireText(c.layerType, 40) ?? 'LAYER',
  code: c.code,
  detail: wireText(c.detail, 320),
  losesTextEditability: c.losesTextEditability,
}));

export function controller(api: PluginAPI, dev: boolean) {
  const build = pluginBuildInfo(dev);
  let pickedSize = false, size = DEFAULT_WINDOW;
  let savingSize = Promise.resolve();
  let pendingSize: typeof DEFAULT_WINDOW | undefined, lastResize = 0;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const storeSize = () => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!pendingSize) return;
    savingSize = savingSize.then(async () => {
      if (!pendingSize) return;
      const next = pendingSize;
      pendingSize = undefined;
      await api.clientStorage.setAsync(WINDOW_SETTING, next);
    }).catch(() => {});
  };
  const resize = (next: typeof DEFAULT_WINDOW, seq = 0) => {
    if (size.width !== next.width || size.height !== next.height) {
      api.ui.resize(next.width, next.height);
      size = next;
    }
    post({ kind: 'window-size', ...size }, 0, seq);
  };
  let session = '', lastRequest = 0, active: Operation | undefined, closed = false;
  let docGeneration = 0;
  let pendingFallback: { context: string; frameIdsKey: string; series: boolean; name: string; consentToken: string; docGeneration: number } | undefined;
  let watchedPage: PageNode | undefined;
  const onDocMutate = () => {
    pendingFallback = undefined;
    if (!active || active.action === 'export') {
      docGeneration++;
    }
  };
  const detachPageWatcher = () => {
    const p = watchedPage as unknown as { off?: (type: string, cb: () => void) => void } | undefined;
    try { p?.off?.('nodechange', onDocMutate); } catch { /* ignore */ }
    watchedPage = undefined;
  };
  const attachPageWatcher = () => {
    detachPageWatcher();
    const page = api.currentPage;
    const p = page as unknown as { on?: (type: string, cb: () => void) => void } | undefined;
    if (typeof p?.on === 'function') {
      try {
        p.on('nodechange', onDocMutate);
        watchedPage = page;
      } catch { /* ignore */ }
    }
  };
  const attachStyleWatcher = () => {
    const a = api as unknown as { on?: (type: string, cb: () => void) => void };
    if (typeof a.on === 'function') {
      try { a.on('stylechange', onDocMutate); } catch { /* ignore */ }
    }
  };
  const detachStyleWatcher = () => {
    const a = api as unknown as { off?: (type: string, cb: () => void) => void };
    try { a.off?.('stylechange', onDocMutate); } catch { /* ignore */ }
  };
  attachPageWatcher();
  attachStyleWatcher();
  const post = (body: EventBody, request: number, seq: number) => {
    if (!closed) api.ui.postMessage({ ...body, v: VERSION, session, request, seq });
  };
  const emit = (op: Operation, body: EventBody) => post(body, op.request, op.outputSeq++);
  const current = (op: Operation) => !closed && active === op &&
    (op.action === 'probe' || op.action === 'benchmark' ||
      (op.action === 'batch' ? op.batchSession?.pageId === api.currentPage.id : op.context === contextKey(api)));
  const measurements = (op: Operation) => op.hashStats ? {
    hashes: op.hashStats.snapshot(),
    metrics: [...op.metrics, { name: 'host-active-ms' as const, value: Math.max(0, (op.waitingSince ?? Date.now()) - op.started - op.waitingMs) }],
  } : { metrics: op.metrics, hashes: undefined };
  const endReview = (op: Operation) => {
    if (op.waitingSince !== undefined) op.waitingMs += Date.now() - op.waitingSince;
    op.waitingSince = undefined;
  };
  const terminate = (op: Operation, body: EventBody) => {
    if (active !== op) return;
    clearTimeout(op.timer);
    op.signal.aborted = true;
    op.input = op.output = op.plan = op.batchSession = op.batchDoc = undefined;
    active = undefined;
    emit(op, body);
  };
  type Completion = Omit<Extract<EventBody, { kind: 'error' }>, 'metrics' | 'hashes'> |
    Omit<Extract<EventBody, { kind: 'export-fallback' }>, 'metrics' | 'hashes'> |
    Omit<Extract<EventBody, { kind: 'done' }>, 'metrics' | 'hashes'> |
    Omit<Extract<EventBody, { kind: 'batch-summary' }>, 'metrics' | 'hashes'>;
  const finish = (op: Operation, body: Completion) => terminate(op, { ...body, ...measurements(op) } as EventBody);
  const fail = (op: Operation, error: unknown, offerMeta?: { context: string; frameIdsKey: string; series: boolean; name: string }) => {
    if (!op.cancelReason && offerMeta && error instanceof ExportBlocked &&
        !error.hasHardBlockers && error.fallbackCandidates.length > 0 &&
        error.fallbackCandidates.length <= 128 && error.consentToken) {
      pendingFallback = { ...offerMeta, consentToken: error.consentToken, docGeneration };
      finish(op, {
        kind: 'export-fallback',
        consentToken: error.consentToken,
        candidates: wireCandidates(error.fallbackCandidates),
        diagnostics: wire(error.diagnostics),
      });
      return;
    }
    pendingFallback = undefined;
    finish(op, {
      kind: 'error', diagnostics: wire(op.cancelReason ? [asDiagnostic(new GateError(op.cancelReason))] :
        error instanceof ExportBlocked ? error.diagnostics : [asDiagnostic(error)]),
    });
  };
  const cancel = (op: Operation, reason: string) => {
    if (op.state === 'applying') return;
    op.cancelReason = reason;
    op.signal.aborted = true;
    op.raster?.abort(reason);
    if (!op.running) fail(op, new GateError(reason));
  };
  const timer = (op: Operation, ms = IDLE_MS) => {
    clearTimeout(op.timer);
    op.timer = setTimeout(() => cancel(op, 'operation.timeout'), ms);
  };
  const progress = (op: Operation, phase: 'preflight' | 'pixels' | 'images' | 'fonts' | 'applying' | 'exporting', done: number, total: number) =>
    emit(op, { kind: 'progress', phase, done, total });
  const demandContext = (op: Operation) => {
    checkpoint(op.signal);
    if (!current(op)) throw new GateError('operation.context');
  };
  const process = async (op: Operation, run: () => Promise<void>, timeout = PREFLIGHT_MS, offerMeta?: { context: string; frameIdsKey: string; series: boolean; name: string }) => {
    op.running = true;
    timer(op, timeout);
    try { await run(); }
    catch (error) { fail(op, error, offerMeta); }
    finally { op.running = false; }
  };
  const review = async (op: Operation, plan: Plan, mappings: Mapping[]) => {
    demandContext(op);
    const start = Date.now();
    progress(op, 'fonts', 0, 1);
    const { diagnostics, missing, substitutions } = await plan.fonts.check(mappings, op.signal);
    demandContext(op);
    op.warnings = [...plan.diagnostics, ...diagnostics];
    op.metrics = [...plan.metrics, { name: 'font-ms', value: Date.now() - start }, { name: 'font-loads', value: plan.fonts.loads }];
    op.state = 'review';
    op.ready = !missing.length;
    timer(op, 10 * 60_000);
    op.waitingSince = Date.now();
    emit(op, { kind: 'review', revision: ++op.revision, summary: plan.summary, diagnostics: wire(op.warnings),
      ...measurements(op), missing, substitutions });
  };
  const sending = (op: Operation, bytes: Uint8Array, format: 'png' | 'kartofx' | 'probe', verifiedSha?: string, fileName?: string) => {
    demandContext(op);
    const sha = verifiedSha ?? sha256Hex(bytes, op.hashStats, 'transport-send');
    op.output = { bytes, sha, offset: 0 };
    op.state = 'sending';
    timer(op);
    emit(op, { kind: 'download', format, size: bytes.length, sha, fileName });
  };

  function start(message: Extract<Command, { kind: 'start' | 'export' | 'inspect' | 'inspect-layer' | 'sha-benchmark' }>) {
    if (active || message.seq !== 0 || message.request <= lastRequest) return;
    lastRequest = message.request;
    const upload = message.kind === 'start';
    const benchmark = message.kind === 'sha-benchmark';
    const op: Operation = {
      request: message.request, inputSeq: 1, outputSeq: 0, action: upload ? message.action : benchmark ? 'benchmark' : 'export',
      context: benchmark ? '' : contextKey(api), state: upload ? 'receiving' : benchmark ? 'benchmarking' : 'exporting',
      signal: { aborted: false }, running: false, started: Date.now(), waitingMs: 0,
      hashStats: dev && !benchmark && message.kind !== 'inspect' && ((typeof __F2_DEV__ === 'undefined' || __F2_DEV__) ? message.kind !== 'inspect-layer' : true) && !(upload && message.action === 'probe') ? new Sha256Stats() : undefined,
      revision: 0, ready: false, warnings: [], metrics: [], count: 0,
    };
    active = op;
    if (upload) {
      if (message.action === 'probe' && (!dev || !PROBE_SIZES.includes(message.size))) throw new GateError('dev.probe');
      if (message.action !== 'probe' && message.probeChunk !== undefined) throw new GateError('transport.profile');
      if (message.action === 'probe') op.probe = { chunk: message.probeChunk ?? CHUNK, appendMs: 0, sliceMs: 0, hashMs: 0 };
      op.input = new Transfer(message.size, message.sha, op.probe?.chunk);
      timer(op);
      emit(op, { kind: 'ack', offset: 0 });
      return;
    }
    if (message.kind === 'sha-benchmark') {
      if (typeof __F2_DEV__ === 'undefined' || __F2_DEV__) {
        if (dev) {
          void process(op, async () => {
            const report = await runShaBenchmark(message.size, () => demandContext(op),
              (done, total) => emit(op, { kind: 'sha-benchmark-progress', done, total }));
            demandContext(op);
            terminate(op, { kind: 'sha-benchmark-result', report });
          }, SHA_BENCHMARK_TIMEOUT_MS);
          return;
        }
      }
      throw new GateError('dev.disabled');
    }
    const selection = [...api.currentPage.selection];
    let offerMeta: { context: string; frameIdsKey: string; series: boolean; name: string } | undefined;
    if (message.kind === 'export' && message.format === 'kartofx') {
      const frameIdsKey = JSON.stringify(message.frameIds ?? selection.map(f => f.id));
      offerMeta = { context: op.context, frameIdsKey, series: Boolean(message.series), name: message.name ?? '' };
    }
    const matchedConsent = (offerMeta && message.kind === 'export' && message.fallbackConsent && pendingFallback &&
      pendingFallback.docGeneration === docGeneration &&
      pendingFallback.context === offerMeta.context &&
      pendingFallback.frameIdsKey === offerMeta.frameIdsKey &&
      pendingFallback.series === offerMeta.series &&
      pendingFallback.name === offerMeta.name &&
      pendingFallback.consentToken === message.fallbackConsent)
      ? pendingFallback.consentToken : undefined;
    pendingFallback = undefined;
    void process(op, async () => {
      progress(op, 'exporting', 0, 1);
      if (message.kind === 'inspect') {
        if (typeof __F2_DEV__ === 'undefined' || __F2_DEV__) {
          if (dev) {
            const report = await inspectText(api);
            demandContext(op);
            if (report.length > 24_000) throw new GateError('dev.text-report-size');
            terminate(op, { kind: 'inspection', report });
            return;
          }
        }
        throw new GateError('dev.disabled');
      }
      if ((typeof __F2_DEV__ === 'undefined' || __F2_DEV__) && message.kind === 'inspect-layer') {
        if (dev && inspectSelectedLayer) {
          const report = await inspectSelectedLayer(api);
          demandContext(op);
          terminate(op, { kind: 'layer-inspection', report });
          return;
        }
        throw new GateError('dev.disabled');
      }
      if (message.kind !== 'export') throw new GateError('dev.disabled');
      if (message.format === 'png') {
        const png = await exportPng(selection, op.signal);
        op.count = 1;
        sending(op, png, 'png', undefined, exchangeDownloadName(selection[0].name, 'png'));
      } else {
        const frames = chooseFrames(api.currentPage, selection, message.frameIds);
        const result = await exportPackage(api, frames, op.signal, op.hashStats, {
          series: message.series, name: message.name,
          rasterFallback: matchedConsent ? { approvedFingerprint: matchedConsent } : 'off',
          onProgress: (done, total) => {
            if (active === op) {
              timer(op, PREFLIGHT_MS);
              progress(op, 'exporting', done, total);
            }
          },
          normalizeRaster: async (source, maximum) => {
            demandContext(op);
            const transfer = new RasterTransfer(source, maximum, body => emit(op, body));
            op.raster = transfer;
            try {
              transfer.offer();
              return await transfer.result;
            } finally { op.raster = undefined; }
          },
        });
        op.count = result.count;
        op.warnings = result.diagnostics;
        op.metrics = [
          { name: 'export-read-ms', value: result.readMs }, { name: 'export-raster-ms', value: result.rasterMs },
          { name: 'encode-ms', value: result.encodeMs }, { name: 'readback-ms', value: result.readbackMs },
        ];
        sending(op, result.bytes, 'kartofx', undefined, result.fileName);
      }
    }, PREFLIGHT_MS, offerMeta);
  }

  function handle(raw: unknown) {
    if (closed || !command(raw)) return;
    const message = raw;
    if (message.kind === 'hello') {
      if (!session && message.request === 0 && message.seq === 0) {
        session = message.session;
        if (sameBuild(build, message.build)) {
          post({ kind: 'welcome', build, dev, frames: previewFrames(api.currentPage) }, 0, 0);
          void Promise.resolve(api.clientStorage?.getAsync(WINDOW_SETTING)).catch(() => undefined).then(value => {
            if (!closed && !pickedSize) resize(windowSize(value));
          }).catch(() => resize(DEFAULT_WINDOW));
        }
        else {
          post({ kind: 'build-mismatch', build }, 0, 0);
          session = '';
        }
      }
      return;
    }
    if (!session || message.session !== session) return;
    if (message.kind === 'resize' || message.kind === 'resize-window') {
      const preset = message.kind === 'resize';
      if (message.request !== 0 || (preset ? message.seq !== 0 : message.seq <= lastResize)) return;
      if (!preset) lastResize = message.seq;
      pickedSize = true;
      const next = windowSize(preset ? WINDOW_PRESETS.find(p => p.id === message.preset) : message);
      try { resize(next, message.seq); }
      catch { post({ kind: 'window-size', ...size }, 0, message.seq); return; }
      pendingSize = size;
      clearTimeout(saveTimer);
      if (preset || message.done) storeSize();
      else saveTimer = setTimeout(storeSize, 250);
      return;
    }
    if (message.request === 0) return;
    try {
      if (message.kind === 'batch-inspect') {
        if (active || message.seq !== 0 || message.request <= lastRequest) return;
        lastRequest = message.request;
        void inspectBatchState(api, message).then(
          preview => {
            if (!closed) post(preview, message.request, 0);
          },
          error => {
            if (!closed) post({ kind: 'error', diagnostics: wire([asDiagnostic(error)]), metrics: [], hashes: undefined }, message.request, 0);
          },
        );
        return;
      }
      if (message.kind === 'batch-begin') {
        if (active || message.seq !== 0 || message.request <= lastRequest) return;
        pendingFallback = undefined;
        lastRequest = message.request;
        const op: Operation = {
          request: message.request, inputSeq: 1, outputSeq: 0, action: 'batch',
          context: api.currentPage.id, state: 'preflight', signal: { aborted: false },
          running: false, started: Date.now(), waitingMs: 0,
          hashStats: dev ? new Sha256Stats() : undefined,
          revision: 0, ready: false, warnings: [], metrics: [], count: 0,
        };
        active = op;
        void process(op, async () => {
          op.batchSession = await createBatchSession(api, message, op.signal);
          demandContext(op);
          op.state = 'batch-idle';
          timer(op, PREFLIGHT_MS);
          emit(op, { kind: 'batch-ready' });
        });
        return;
      }
      if (message.kind === 'start' || message.kind === 'export' || message.kind === 'inspect' ||
          ((typeof __F2_DEV__ === 'undefined' || __F2_DEV__) && message.kind === 'inspect-layer') ||
          message.kind === 'sha-benchmark') {
        start(message);
        return;
      }
      const op = active;
      if (!op || message.request !== op.request || message.seq < op.inputSeq) return;
      if (message.kind === 'cancel') {
        cancel(op, 'operation.cancelled');
        return;
      }
      if (message.seq !== op.inputSeq++) throw new GateError('transport.sequence');
      demandContext(op);
      if (op.action === 'batch' && op.batchSession) {
        if (message.kind === 'batch-doc-start' && op.state === 'batch-idle') {
          if (message.fault && !dev) throw new GateError('dev.disabled');
          op.batchDoc = message;
          op.input = new Transfer(message.size, message.sha);
          op.state = 'receiving';
          timer(op);
          emit(op, { kind: 'ack', offset: 0 });
        } else if (message.kind === 'chunk' && op.state === 'receiving' && op.input) {
          op.input.append(message.offset, message.bytes);
          timer(op);
          emit(op, { kind: 'ack', offset: op.input.offset });
        } else if (message.kind === 'batch-doc-finish' && op.state === 'receiving' && op.input && op.batchDoc) {
          const input = op.input;
          const docMeta = op.batchDoc;
          const batchSession = op.batchSession;
          const bytes = input.finish(op.hashStats);
          op.input = undefined;
          op.batchDoc = undefined;
          op.state = 'preflight';
          void process(op, async () => {
            const docResult = await applyBatchDocument(
              api, batchSession, docMeta, bytes, op.signal,
              (phase, done, total) => progress(op, phase, done, total),
              op.hashStats,
            );
            demandContext(op);
            if (docResult.status === 'imported') {
              batchSession.imported++;
              batchSession.framesCreated += docResult.frameCount;
            } else if (docResult.status === 'skipped') {
              batchSession.skipped++;
            } else {
              batchSession.failed++;
            }
            for (const d of docResult.diagnostics) {
              if (batchSession.diagnostics.length < 224) batchSession.diagnostics.push(d);
            }
            op.metrics = docResult.metrics;
            op.state = 'batch-idle';
            timer(op, PREFLIGHT_MS);
            emit(op, {
              kind: 'batch-doc-done',
              docIndex: docMeta.docIndex,
              status: docResult.status,
              reason: docResult.reason,
              frameCount: docResult.frameCount,
              bucketLabel: docMeta.bucketLabel,
              diagnostics: wire(docResult.diagnostics.slice(0, 224)),
              metrics: docResult.metrics.slice(0, 16),
            });
          }, PREFLIGHT_MS * 2);
        } else if (message.kind === 'batch-complete' && op.state === 'batch-idle') {
          const bs = op.batchSession;
          const status = message.cancelled
            ? 'cancelled'
            : bs.failed === 0
              ? 'completed'
              : bs.stopOnError && bs.imported > 0
                ? 'stopped-on-error'
                : bs.imported > 0
                  ? 'partial'
                  : 'failed';
          finish(op, {
            kind: 'batch-summary',
            status,
            jobId: bs.jobId,
            projectId: bs.project.id,
            imported: bs.imported,
            skipped: bs.skipped,
            failed: bs.failed,
            framesCreated: bs.framesCreated,
            diagnostics: wire(bs.diagnostics.slice(0, 224)),
          });
        } else {
          throw new GateError('operation.stage');
        }
        return;
      }
      if (message.kind === 'raster-pull' || message.kind === 'raster-result' ||
          message.kind === 'raster-chunk' || message.kind === 'raster-failed') {
        if (!op.raster || op.state !== 'exporting') throw new GateError('operation.stage');
        op.raster.accept(message);
      } else if ((message.kind === 'chunk' && (!op.probe || op.probe.chunk === CHUNK) ||
           message.kind === 'probe-chunk' && op.probe && op.probe.chunk !== CHUNK) && op.state === 'receiving' && op.input) {
        const start = op.probe ? Date.now() : 0;
        op.input.append(message.offset, message.bytes);
        if (op.probe) op.probe.appendMs += Date.now() - start;
        timer(op);
        emit(op, { kind: 'ack', offset: op.input.offset });
      } else if (message.kind === 'finish' && op.state === 'receiving' && op.input) {
        const start = op.probe ? Date.now() : 0;
        const input = op.input;
        const bytes = input.finish(op.hashStats);
        if (op.probe) op.probe.hashMs += Date.now() - start;
        op.input = undefined;
        if (op.action === 'probe') sending(op, bytes, 'probe', input.sha);
        else {
          op.state = 'preflight';
          void process(op, async () => {
            const plan = await planImport(api, bytes, op.signal, (phase, done, total) => progress(op, phase, done, total), op.hashStats);
            demandContext(op);
            op.plan = plan;
            await review(op, plan, []);
          });
        }
      } else if (message.kind === 'font-search' && op.state === 'review' && op.plan) {
        const { from, query } = message;
        if (!op.plan.fonts.missing.has(fontKey(from))) throw new GateError('font.mapping');
        emit(op, { kind: 'font-choices', from, query, choices: op.plan.fonts.search(query) });
      } else if (message.kind === 'map' && op.state === 'review' && op.plan) {
        const plan = op.plan;
        endReview(op);
        op.state = 'preflight';
        op.ready = false;
        void process(op, () => review(op, plan, message.mappings));
      } else if (message.kind === 'apply' && op.state === 'review' && op.ready && op.plan &&
          message.revision === op.revision && (!op.warnings.some(entry => exchangeDiagnosticLevel({...entry, severity:'warning'}) === 'warning') || message.acceptWarnings) && (!message.fault || dev)) {
        const plan = op.plan;
        endReview(op);
        op.state = 'applying';
        clearTimeout(op.timer);
        progress(op, 'applying', 0, plan.summary.nodes);
        const result = applyImport(api, plan, message.fault, () => current(op), op.metrics);
        if (result.failed) finish(op, { kind: 'error', diagnostics: wire(result.diagnostics) });
        else finish(op, { kind: 'done', count: result.count, diagnostics: wire(op.warnings) });
      } else if (message.kind === 'pull' && op.state === 'sending' && op.output) {
        const output = op.output;
        if (message.offset !== output.offset) throw new GateError('transport.sequence');
        const start = op.probe ? Date.now() : 0;
        const bytes = nextChunk(output.bytes, output.offset, op.probe?.chunk);
        if (op.probe) op.probe.sliceMs += Date.now() - start;
        output.offset += bytes.length;
        timer(op);
        emit(op, { kind: op.probe && op.probe.chunk !== CHUNK ? 'probe-data' : 'data', offset: message.offset, bytes });
      } else if (message.kind === 'received' && op.state === 'sending' && op.output &&
          op.output.offset === op.output.bytes.length && op.output.sha === message.sha) {
        if (op.probe) op.metrics.push(
          { name: 'probe-host-hash-ms', value: op.probe.hashMs },
          { name: 'probe-host-append-ms', value: op.probe.appendMs },
          { name: 'probe-host-slice-ms', value: op.probe.sliceMs },
        );
        finish(op, { kind: 'done', count: op.count, diagnostics: wire(op.warnings) });
      } else throw new GateError('operation.stage');
    } catch (error) {
      if (active?.request === message.request) {
        if (active.running) cancel(active, asDiagnostic(error).code);
        else fail(active, error);
      }
    }
  }

  function changed() {
    pendingFallback = undefined;
    if (watchedPage !== api.currentPage) attachPageWatcher();
    if (active && !current(active)) cancel(active, 'operation.context');
    if (session) post({ kind: 'context', frames: previewFrames(api.currentPage) }, 0, 0);
  }
  api.on('currentpagechange', changed);
  api.on('selectionchange', changed);
  api.on('close', () => {
    storeSize();
    closed = true;
    pendingFallback = undefined;
    detachPageWatcher();
    detachStyleWatcher();
    if (!active) return;
    active.signal.aborted = true;
    active.raster?.abort('operation.cancelled');
    clearTimeout(active.timer);
    active.input = active.output = active.plan = undefined;
    active = undefined;
  });
  return handle;
}
