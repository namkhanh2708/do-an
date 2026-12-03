import { createHash } from 'node:crypto';

export const analysisEntityTypes = new Set([
  'raw_log',
  'log_analysis',
  'log_correlation',
  'log_anomaly',
  'root_cause',
  'system_incident',
]);

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, stableValue(value[key])]),
  );
}

export function canonicalJson(value) {
  return JSON.stringify(stableValue(value));
}

export function payloadHash(value) {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

export function validateAnalysisBatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
    typeof body.messageId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(body.messageId) ||
    !Array.isArray(body.entities) || body.entities.length < 1 || body.entities.length > 100) {
    throw new Error('Analysis ingestion phải có messageId và từ 1 đến 100 entities.');
  }

  const seenEntityIds = new Set();
  return body.entities.map((entity) => {
    if (!entity || typeof entity !== 'object' || Array.isArray(entity) ||
      !analysisEntityTypes.has(entity.type) ||
      typeof entity.entityId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(entity.entityId) ||
      !entity.payload || typeof entity.payload !== 'object' || Array.isArray(entity.payload)) {
      throw new Error('Entity trong Analysis ingestion không hợp lệ.');
    }
    if (seenEntityIds.has(entity.entityId)) {
      throw new Error(`Entity ID bị lặp trong cùng batch: ${entity.entityId}`);
    }
    seenEntityIds.add(entity.entityId);

    const serializedPayload = canonicalJson(entity.payload);
    if (Buffer.byteLength(serializedPayload, 'utf8') > 256 * 1024) {
      throw new Error(`Payload của entity ${entity.entityId} vượt quá giới hạn 256 KB.`);
    }
    const hash = payloadHash(entity.payload);
    if (typeof entity.payloadHash !== 'string' || entity.payloadHash !== hash) {
      throw new Error(`Payload hash không khớp với entity ${entity.entityId}.`);
    }
    const rawTimestamp = entity.timestamp ??
      entity.payload.lastSeenAt ?? entity.payload.last_seen_at ??
      entity.payload.occurredAt ?? entity.payload.occurred_at ??
      entity.payload.timestamp ?? entity.payload.updatedAt ?? entity.payload.updated_at;
    const occurredAt = new Date(rawTimestamp);
    if (typeof rawTimestamp !== 'string' || !Number.isFinite(occurredAt.getTime())) {
      throw new Error(`Entity ${entity.entityId} cần timestamp hợp lệ để đồng bộ đúng thứ tự.`);
    }
    return {
      type: entity.type,
      entityId: entity.entityId,
      payload: entity.payload,
      payloadHash: hash,
      occurredAt,
    };
  });
}
