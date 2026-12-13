import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const output = process.env.MOCK_IMPORT_PROOF_DIR;
const values = new Map();
let failStorage = false;
globalThis.window = { location: { search: '' } };
globalThis.document = { documentElement: { dataset: {} }, getElementById() { return null; } };
globalThis.sessionStorage = {
  getItem: key => values.get(key) ?? null,
  setItem(key, value) { if (failStorage) throw new Error('synthetic storage refused'); values.set(key, value); },
  removeItem: key => values.delete(key),
};
// Freeze time only for reproducible invented facts and the bridge's own dates.
const Instant = Date;
const NOW = Date.parse('2026-12-06T12:00:00Z');
globalThis.Date = class extends Instant {
  constructor(...args) { super(...(args.length ? args : [NOW])); }
  static now() { return NOW; }
};
await import('../mock-bridge.ts');
const { api } = await import('./api.ts');
const { installMockRuntime } = await import('../mock-runtime.ts');
const { createUsageImportHandlers } = await import('../mock/handlers/usage-imports.ts');
const trace = [];
function traceRuntime() {
  const raw = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  try {
    const result = await raw(command, args);
    trace.push({ command, args: structuredClone(args ?? {}), outcome: 'resolved', value: structuredClone(result) });
    return result;
  } catch (error) {
    trace.push({ command, args: structuredClone(args ?? {}), outcome: 'rejected', error: error.message });
    throw error;
  }
  };
}
traceRuntime();
const clone = value => structuredClone(value);
const archive = async query => JSON.parse(await api.exportImportedHistory(query));
const all = async query => api.queryImportedHistory({ page_size: 200, ...query });
const unchanged = () => JSON.stringify([...values]);
const receipts = {};
const fullRecord = fact => {
  assert.ok(fact.source.trim() && fact.instance.trim() && fact.entity_id.trim());
  assert.ok(fact.requests > 0 && fact.failures <= fact.requests);
  assert.equal(fact.priced, fact.cost !== null);
  assert.ok(fact.tokens.cache_read_tokens + fact.tokens.cache_write_tokens <= fact.tokens.input_tokens);
  assert.ok(fact.tokens.reasoning_tokens <= fact.tokens.output_tokens);
  assert.ok(Number.isFinite(Date.parse(fact.at)));
  assert.equal(new Date(fact.day + 'T00:00:00Z').toISOString().slice(0, 10), fact.day);
  if (fact.duplicate === 'suspected') assert.ok(fact.duplicate_of);
  for (const amount of [fact.cost, fact.reported_cost].filter(Boolean)) {
    assert.ok(amount.currency.trim() && Number.isFinite(amount.amount) && amount.amount >= 0);
  }
};
async function preview(instance, id, folder = false, range = {}) {
  return api.previewUsageHistoryImport(folder ? 'synthetic/projects' : 'synthetic/history.db', id, instance, range);
}
async function commit(instance, id, folder = false, range = {}) {
  const p = await preview(instance, id, folder, range);
  return { preview: p, outcome: await api.commitUsageHistoryImport(id, p.fingerprint) };
}

test('four imported history commands through actual runtime, bridge and public wrappers', async () => {
  const installed = Object.keys(createUsageImportHandlers()).sort();
  const expectedKeys = ['discover_usage_history_sources', 'pick_usage_history_source', 'preview_usage_history_import',
    'commit_usage_history_import', 'pending_usage_history_imports', 'cancel_usage_history_import', 'get_imported_usage',
    'clear_imported_usage', 'clear_imported_usage_scoped', 'query_imported_history', 'export_imported_history', 'export_imported_history_file'].sort();
  assert.deepEqual(installed, expectedKeys);
  assert.deepEqual(await api.queryImportedHistory(), { records: [], page: 1, page_size: 1, total: 0, revision: 0 });
  assert.deepEqual(await archive(), { schema_version: 1, revision: 0, records: [] });
  assert.equal(await api.clearImportedUsageScoped({ source: 'missing' }), 0);
  assert.equal(await api.clearImportedUsageScoped({}), 0);
  const emptyView = await api.importedUsage(7);
  assert.equal(emptyView.first_day, null);
  assert.deepEqual(emptyView.days, []);

  // Preview alone stays unpublished; bad fingerprint and cancellation change no facts.
  const p = await preview('laptop', 'proof-1');
  assert.deepEqual(p, { source: 'ccswitch', instance: 'laptop', source_version: 21, requests: 4,
    aggregates: 1, suspected: 1, covered_totals: 0, priced: 4, unpriced: 1, failures: 3,
    days: ['2026-11-30', '2026-12-02', '2026-12-04'], warnings: [], run_id: 'proof-1',
    fingerprint: 'mock-proof-1', range: {}, cancelled: false });
  const pendingBeforeMutation = await api.pendingUsageHistoryImports();
  p.instance = 'caller mutation'; p.days.push('wrong');
  assert.deepEqual(await api.pendingUsageHistoryImports(), pendingBeforeMutation);
  assert.equal((await all()).total, 0);
  const beforeStale = unchanged();
  await assert.rejects(api.commitUsageHistoryImport('proof-1', 'wrong'), /Import preview is stale/);
  assert.equal(unchanged(), beforeStale);
  const outcome = await api.commitUsageHistoryImport('proof-1', 'mock-proof-1');
  assert.deepEqual(outcome, { inserted: 5, updated: 0, unchanged: 0, revision: 5, cancelled: false });
  outcome.revision = -1;
  assert.deepEqual(await api.commitUsageHistoryImport('proof-1', 'mock-proof-1'), { inserted: 5, updated: 0, unchanged: 0, revision: 5, cancelled: false });
  const beforePublished = unchanged();
  assert.equal(await api.cancelUsageHistoryImport('proof-1'), false);
  await assert.rejects(api.commitUsageHistoryImport('proof-1', 'wrong'), /Import preview is stale/);
  assert.equal(unchanged(), beforePublished);
  const laptop = await all();
  assert.equal(laptop.total, 5);
  assert.deepEqual(laptop.records.map(f => f.entity_id), ['request-c', 'suspected-a', 'request-b', 'request-a', 'day-total']);
  laptop.records.forEach(fullRecord);
  const safeLaptop = clone(laptop);
  laptop.records[0].tokens.input_tokens = 99999;
  assert.deepEqual(await all(), safeLaptop);

  // Multi-currency totals, unpriced facts and suspected duplicates are distinct.
  const usage = await api.importedUsage(7);
  assert.deepEqual(usage.totals, { requests: 10, failures: 3, input_tokens: 1000, output_tokens: 200,
    cache_read_tokens: 300, cache_write_tokens: 100, unpriced_requests: 1,
    suspected_requests: 1, aggregate_requests: 7, cost: { USD: 2, CNY: 1.25 } });
  assert.deepEqual(usage.days.map(d => [d.day, d.requests, d.cost]), [
    ['2026-11-30', 7, { USD: 1.75 }], ['2026-12-02', 2, { USD: 0.25, CNY: 1.25 }], ['2026-12-04', 1, {}],
  ]);
  assert.equal(usage.first_day, '2026-11-30');
  assert.ok(!usage.days.some(d => d.day === '2026-12-01'), 'unknown quiet day must be absent');
  const recent = await api.importedUsage(2);
  assert.equal(recent.first_day, '2026-11-30');
  assert.equal(recent.totals.requests, 0);
  assert.deepEqual(recent.days, []);

  const page1 = await api.queryImportedHistory({ page: 1, page_size: 2 });
  const page2 = await api.queryImportedHistory({ page: 2, page_size: 2, expected_revision: page1.revision });
  const last = await api.queryImportedHistory({ page: 99, page_size: 2, expected_revision: page1.revision });
  assert.deepEqual([page1.page, page2.page, last.page, last.records.length], [1, 2, 3, 1]);
  assert.deepEqual([...page1.records, ...page2.records, ...last.records], safeLaptop.records);
  assert.equal((await api.queryImportedHistory({ page_size: 999 })).page_size, 200);
  assert.equal((await api.queryImportedHistory({ page_size: 0 })).page_size, 1);
  for (const [filter, ids] of [
    [{ source: 'ccswitch', instance: 'laptop', client: 'codex', provider_id: 'synthetic-provider', model: 'synthetic-model', currency: 'CNY', priced: true, granularity: 'request', duplicate: 'none', data_source: 'proxy' }, ['request-b']],
    [{ priced: false }, ['request-c']], [{ duplicate: 'suspected' }, ['suspected-a']],
    [{ granularity: 'day' }, ['day-total']], [{ data_source: 'session_log' }, ['request-c', 'suspected-a']],
    [{ source: '' }, []], [{ source: 'missing' }, []], [{ currency: '' }, safeLaptop.records.map(f => f.entity_id)],
    [{ from: '2026-12-02T12:00:00Z', until: '2026-12-04T12:00:00Z' }, ['suspected-a', 'request-b', 'request-a']],
    [{ from: '2026-12-02T20:00:00+08:00', until: '2026-12-04T20:00:00+08:00' }, ['suspected-a', 'request-b', 'request-a']],
  ]) {
    assert.deepEqual((await all(filter)).records.map(f => f.entity_id), ids);
  }

  // Sub-millisecond bounds stay distinct and half-open, and hour 24 is refused.
  const fractional = { instance: 'laptop', from: '2026-12-02T12:00:00.000Z', until: '2026-12-02T12:00:00.0001Z' };
  assert.deepEqual((await all(fractional)).records.map(f => f.entity_id).sort(), ['request-a', 'request-b', 'suspected-a']);
  assert.equal((await archive(fractional)).records.length, 3);
  await assert.rejects(api.queryImportedHistory({ from: '2026-12-01T24:00:00Z' }), /invalid imported history timestamp/);
  await assert.rejects(api.exportImportedHistory({ from: '2026-12-01T24:00:00Z' }), /invalid imported history timestamp/);

  // A scoped clear uses intersection, preserves the other instance and source.
  await commit('desktop', 'proof-2');
  await commit('transcripts', 'proof-3', true);
  assert.equal((await all()).total, 12);
  const multiInstance = await all();
  const equalTime = multiInstance.records.filter(f => f.at === '2026-12-02T12:00:00.000Z');
  assert.deepEqual(equalTime.map(f => [f.instance, f.entity_id]), [
    ['desktop', 'suspected-a'], ['desktop', 'request-b'], ['desktop', 'request-a'],
    ['laptop', 'suspected-a'], ['laptop', 'request-b'], ['laptop', 'request-a'], ['transcripts', 'request-a'],
  ]);
  const protectedConfig = (await api.snapshot()).config;
  const unknown = unchanged();
  assert.equal(await api.clearImportedUsageScoped({ source: 'unknown', instance: 'laptop' }), 0);
  assert.equal(unchanged(), unknown);
  for (const scope of [{ source: 12 }, { instance: false }, { client: [] }, [], null]) {
    const before = unchanged();
    await assert.rejects(Promise.resolve().then(() => api.clearImportedUsageScoped(scope)), /invalid imported history/);
    assert.equal(unchanged(), before);
  }
  const beforeClear = await all();
  assert.equal(await api.clearImportedUsageScoped({ source: 'ccswitch', instance: 'laptop', client: 'codex' }), 1);
  assert.equal((await all()).revision, beforeClear.revision + 1);
  assert.deepEqual((await all({ instance: 'desktop' })).records, beforeClear.records.filter(f => f.instance === 'desktop'));
  assert.equal((await all({ instance: 'laptop' })).total, 4);
  assert.equal((await all({ source: 'claudecode' })).total, 2);
  assert.deepEqual((await api.snapshot()).config, protectedConfig);
  receipts.clear_imported_usage_scoped = { removed: 1, before: beforeClear, after: await all(), other_instance_preserved: true, config_preserved: true };
  await assert.rejects(api.queryImportedHistory({ expected_revision: beforeClear.revision }), /imported history changed/);

  // Client-only clears preserve pending metadata but stale publication is refused.
  const clientPending = await preview('future-client', 'proof-client-pending');
  assert.equal(await api.clearImportedUsageScoped({ client: 'codex' }), 1);
  assert.ok((await api.pendingUsageHistoryImports()).some(p => p.run_id === 'proof-client-pending'));
  const failedPublish = unchanged();
  await assert.rejects(api.commitUsageHistoryImport('proof-client-pending', clientPending.fingerprint), /changed since preview/);
  assert.equal(unchanged(), failedPublish);
  assert.equal(await api.cancelUsageHistoryImport('proof-client-pending'), true);
  const cancelled = await api.commitUsageHistoryImport('proof-client-pending', clientPending.fingerprint);
  assert.deepEqual(cancelled, { inserted: 0, updated: 0, unchanged: 0, revision: (await all()).revision, cancelled: true });

  const scoped = await preview('future', 'proof-scoped-pending');
  const kept = await preview('other-future', 'proof-other-pending');
  assert.equal(await api.clearImportedUsageScoped({ source: 'ccswitch', instance: 'future' }), 0);
  assert.deepEqual((await api.pendingUsageHistoryImports()).map(p => p.run_id), ['proof-other-pending']);
  assert.equal((await api.commitUsageHistoryImport('proof-scoped-pending', scoped.fingerprint)).cancelled, true);
  assert.equal(await api.cancelUsageHistoryImport('proof-other-pending'), true);
  assert.equal((await api.commitUsageHistoryImport('proof-other-pending', kept.fingerprint)).cancelled, true);

  // Atomic storage failures never mutate published facts, revision, pending or reports.
  const storagePending = await preview('storage', 'proof-storage');
  const stable = await all();
  const stableStorage = unchanged();
  failStorage = true;
  await assert.rejects(api.commitUsageHistoryImport('proof-storage', storagePending.fingerprint), /synthetic storage refused/);
  await assert.rejects(Promise.resolve().then(() => api.clearImportedUsageScoped({})), /synthetic storage refused/);
  failStorage = false;
  assert.equal(unchanged(), stableStorage);
  assert.deepEqual(await all(), stable);
  assert.equal(await api.cancelUsageHistoryImport('proof-storage'), true);

  // Validation refuses malformed wire values before any state is touched.
  for (const query of [{ expected_revision: -1 }, { page: -1 }, { page_size: 1.5 }, { page_size: null },
    { granularity: 'hour' }, { duplicate: 'confirmed' }, { priced: 1 }, { currency: 1 },
    { from: '2026-02-30T00:00:00Z' }, { until: 'not-a-date' },
    { from: '2026-12-04T12:00:00Z', until: '2026-12-04T12:00:00Z' }, [], null]) {
    const before = unchanged();
    await assert.rejects(api.queryImportedHistory(query), /invalid|negative|end after/);
    assert.equal(unchanged(), before);
  }
  receipts.query_imported_history = { initial_nonempty: safeLaptop, page1, page2, last, after_clear: await all(), invalid_refusals_unchanged: true };

  // Export uses stable ascending order, every matching fact, and diagnostic redaction.
  const beforeExport = unchanged();
  const exported = await archive({ instance: 'laptop', page: 99, page_size: 1, expected_revision: -1 });
  const current = await all({ instance: 'laptop' });
  assert.equal(exported.schema_version, 1);
  assert.equal(exported.revision, current.revision);
  assert.equal(exported.records.length, current.total);
  assert.deepEqual(exported.records.map(f => f.entity_id), ['day-total', 'request-a', 'suspected-a', 'request-c']);
  assert.deepEqual(exported.records, current.records.toReversed().map(f => ({ ...f, error: null })));
  assert.equal(unchanged(), beforeExport);
  assert.deepEqual((await archive({ source: 'does-not-exist' })).records, []);
  const failedExport = unchanged();
  await assert.rejects(api.exportImportedHistory({ from: 'bad' }), /invalid imported history timestamp/);
  assert.equal(unchanged(), failedExport);
  receipts.export_imported_history = { archive: exported, matches_store: true, pagination_ignored: true, expected_revision_ignored: true };

  // Error redaction on a real synthetic failure fact before its scoped removal.
  await commit('redact', 'proof-redact');
  assert.equal((await all({ instance: 'redact', client: 'codex' })).records[0].error, 'synthetic source failure');
  assert.equal((await archive({ instance: 'redact', client: 'codex' })).records[0].error, null);
  const text = await api.exportImportedHistory({ instance: 'redact' });
  const beforeFile = unchanged();
  await assert.rejects(api.exportImportedHistoryFile({ instance: 'redact' }), /imported history file saving is not modeled/);
  assert.equal(JSON.parse(text).records.length, 5);
  assert.equal(unchanged(), beforeFile);
  receipts.export_imported_history_file = { archive: JSON.parse(text), default_refuses_without_saver: true,
    native_file_creation: 'UNRUN', browser_download_gesture: 'UNRUN' };

  // Reload reconstructs exact published facts and completed outcomes from mock storage.
  const reloadPending = await preview('reload-pending', 'proof-reload-pending');
  const persisted = await all();
  const { createUsageImportHandlers: reloaded } = await import('../mock/handlers/usage-imports.ts?reload-proof');
  installMockRuntime(reloaded({ now: () => NOW }), () => 100);
  traceRuntime();
  assert.deepEqual(await all(), persisted);
  assert.deepEqual(await api.pendingUsageHistoryImports(), [reloadPending]);
  assert.equal(await api.cancelUsageHistoryImport('proof-reload-pending'), true);
  assert.equal(await api.cancelUsageHistoryImport('proof-redact'), false);
  assert.equal((await api.commitUsageHistoryImport('proof-redact', 'mock-proof-redact')).inserted, 5);

  // The private save adapter models native cancel/failure without adding an IPC API.
  const files = new Map();
  let saveMode = 'cancel';
  installMockRuntime(reloaded({ now: () => NOW, saveArchive: archiveText => {
    if (saveMode === 'cancel') return null;
    if (saveMode === 'fail') throw new Error('synthetic save refused');
    const payload = archiveText();
    const uri = 'mock-memory://imported/' + crypto.createHash('sha256').update(payload).digest('hex');
    files.set(uri, payload);
    return uri;
  } }), () => 101);
  traceRuntime();
  const saveBefore = unchanged();
  assert.equal(await api.exportImportedHistoryFile(), null);
  assert.equal(files.size, 0);
  assert.equal(unchanged(), saveBefore);
  await assert.rejects(api.exportImportedHistoryFile({ from: '2026-12-01T24:00:00Z' }), /invalid imported history timestamp/);
  assert.equal(await api.exportImportedHistoryFile({ from: '2026-12-05T00:00:00Z', until: '2026-12-04T00:00:00Z' }), null);
  assert.equal(files.size, 0);
  assert.equal(unchanged(), saveBefore);
  saveMode = 'fail';
  await assert.rejects(api.exportImportedHistoryFile(), /synthetic save refused/);
  assert.equal(files.size, 0);
  assert.equal(unchanged(), saveBefore);
  saveMode = 'save';
  await assert.rejects(api.exportImportedHistoryFile({ from: '2026-12-05T00:00:00Z', until: '2026-12-04T00:00:00Z' }), /an import window must end after it starts/);
  assert.equal(files.size, 0);
  const fractionalQuery = { instance: 'redact', from: '2026-12-02T12:00:00.000Z', until: '2026-12-02T12:00:00.0001Z' };
  const fractionalText = await api.exportImportedHistory(fractionalQuery);
  assert.equal(JSON.parse(fractionalText).records.length, 3);
  const fractionalUri = await api.exportImportedHistoryFile(fractionalQuery);
  assert.equal(files.get(fractionalUri), fractionalText);
  const memoryUri = await api.exportImportedHistoryFile({ instance: 'redact' });
  assert.equal(files.get(memoryUri), await api.exportImportedHistory({ instance: 'redact' }));
  const memoryPayload = files.get(memoryUri);
  const dataUri = `data:application/json;charset=utf-8,${encodeURIComponent(memoryPayload)}`;
  assert.ok(dataUri.startsWith('data:application/json;charset=utf-8,'));
  assert.equal(decodeURIComponent(dataUri.slice(dataUri.indexOf(',') + 1)), text);
  assert.equal(JSON.parse(decodeURIComponent(dataUri.split(',').slice(1).join(','))).records.length, 5);
  receipts.export_imported_history_file.memory_adapter = { virtual_uri_sha256: crypto.createHash('sha256').update(dataUri).digest('hex'),
    payload_matches_text_export: true, isolated_test_adapter_only: true };
  assert.equal(unchanged(), saveBefore);

  // Same source identity is unchanged on reimport; a different instance coexists.
  const unchangedImport = await commit('redact', 'proof-reimport');
  assert.deepEqual(unchangedImport.outcome, { inserted: 0, updated: 0, unchanged: 5, revision: persisted.revision, cancelled: false });
  const updateBefore = await all({ instance: 'redact' });
  installMockRuntime(reloaded({ now: () => NOW + 86400000 }), () => 102);
  traceRuntime();
  const changed = await commit('redact', 'proof-update');
  assert.deepEqual(changed.outcome, { inserted: 0, updated: 5, unchanged: 0, revision: persisted.revision + 5, cancelled: false });
  assert.equal((await all({ instance: 'redact' })).total, updateBefore.total);
  installMockRuntime(reloaded({ now: () => NOW }), () => 103);
  traceRuntime();
  const bounded = await commit('bounded', 'proof-bounded', false, { from: '2026-12-02T12:00:00Z', until: '2026-12-04T12:00:00Z' });
  assert.equal(bounded.outcome.inserted, 3);
  assert.deepEqual((await all({ instance: 'bounded' })).records.map(f => f.entity_id), ['suspected-a', 'request-b', 'request-a']);
  const partialDay = await commit('partial-day', 'proof-partial-day', false, { from: '2026-11-30T00:00:00Z', until: '2026-11-30T12:00:00Z' });
  assert.equal(partialDay.preview.aggregates, 0);
  assert.equal(partialDay.outcome.inserted, 0);

  const expectedExport = (await all()).records.toSorted((a, b) => {
    const cmp = (x, y) => x < y ? -1 : x > y ? 1 : 0;
    return Date.parse(a.at) - Date.parse(b.at) || cmp(a.source, b.source) || cmp(a.instance, b.instance) || cmp(a.entity_id, b.entity_id);
  }).map(f => ({ ...f, error: null }));
  assert.deepEqual((await archive()).records, expectedExport);
  const beforeNonemptyDefaultClear = await all();
  assert.equal(await api.clearImportedUsageScoped({ source: '', instance: '', client: '' }), beforeNonemptyDefaultClear.total);
  assert.equal((await all()).revision, beforeNonemptyDefaultClear.revision + beforeNonemptyDefaultClear.total);
  await commit('last-instance', 'proof-last-instance');

  const remaining = (await all()).total;
  const pendingClear = await preview('pending-at-clear', 'proof-final-pending');
  const finalRevision = (await all()).revision;
  assert.equal(await api.clearImportedUsage(), remaining);
  assert.equal((await all()).revision, finalRevision + remaining);
  assert.equal((await all()).total, 0);
  assert.equal((await api.commitUsageHistoryImport('proof-final-pending', pendingClear.fingerprint)).cancelled, true);
  assert.deepEqual(await api.pendingUsageHistoryImports(), []);
  assert.deepEqual(await api.importedUsage(7), emptyView);
  assert.equal(await api.clearImportedUsageScoped(), 0);
  assert.deepEqual((await archive()).records, []);
  if (output) {
    fs.writeFileSync(path.join(output, 'four-fixture-proof.json'), JSON.stringify(receipts, null, 2));
    fs.writeFileSync(path.join(output, 'semantic-trace.json'), JSON.stringify(trace, null, 2));
  }
  console.log('FOUR_IMPORT_FIXTURE_PROOF=' + JSON.stringify({ commands: Object.keys(receipts), trace_calls: trace.length,
    native_file_creation: 'UNRUN', browser_or_manage_interaction: 'UNRUN', shared_repository_written: false }));
});
