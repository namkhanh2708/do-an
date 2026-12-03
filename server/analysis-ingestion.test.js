import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalJson, payloadHash, validateAnalysisBatch } from './analysis-ingestion.js';

test('canonical payload hashes ignore object key ordering', () => {
  assert.equal(canonicalJson({ b: 2, a: { y: true, x: 1 } }), '{"a":{"x":1,"y":true},"b":2}');
  assert.equal(payloadHash({ b: 2, a: 1 }), payloadHash({ a: 1, b: 2 }));
});

test('analysis ingestion validates IDs, types, payload hashes, and duplicate entities', () => {
  const payload = { severity: 'ERROR', timestamp: '2026-01-01T00:00:00.000Z' };
  assert.equal(validateAnalysisBatch({
    messageId: 'message-1',
    entities: [{ type: 'log_analysis', entityId: 'event-1', payload, payloadHash: payloadHash(payload) }],
  })[0].payloadHash, payloadHash(payload));
  assert.throws(() => validateAnalysisBatch({
    messageId: 'message-1',
    entities: [{ type: 'raw_log', entityId: 'event-1', payload, payloadHash: 'invalid' }],
  }), /Payload hash không khớp/);
  assert.throws(() => validateAnalysisBatch({
    messageId: 'message-1',
    entities: [{ type: 'raw_log', entityId: 'event-2', payload }],
  }), /Payload hash không khớp/);
  assert.throws(() => validateAnalysisBatch({
    messageId: 'message-1',
    entities: [
      { type: 'raw_log', entityId: 'event-1', payload, payloadHash: payloadHash(payload) },
      { type: 'raw_log', entityId: 'event-1', payload, payloadHash: payloadHash(payload) },
    ],
  }), /Entity ID bị lặp/);
});
