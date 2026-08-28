'use strict';

/**
 * Default provider configuration.
 *
 * Every AI kind points at the `mock` adapter, so a fresh clone runs the whole
 * application with no AWS account, no API key and no spend. Real adapters are
 * enabled by changing a row — which is the "switch providers by config only"
 * requirement, demonstrated rather than asserted.
 *
 * `priority` is the fallback chain: 0 is primary, higher values are tried in
 * order when the one above fails.
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';

const CONFIGS = [
  { kind: 'STT', adapterKey: 'mock', priority: 0, config: {} },
  { kind: 'TTS', adapterKey: 'mock', priority: 0, config: {} },
  { kind: 'LLM', adapterKey: 'mock', priority: 0, config: {} },
  { kind: 'VOICE_AGENT', adapterKey: 'mock', priority: 0, config: {} },
  { kind: 'VISION_PROCTOR', adapterKey: 'mock', priority: 0, config: {} },
  {
    // Storage is real even in development: MinIO stands in for S3, so the
    // multipart recording upload path is exercised from day one rather than
    // mocked and discovered broken in Phase 2.
    kind: 'STORAGE',
    adapterKey: 's3',
    priority: 0,
    config: {
      endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
      region: process.env.S3_REGION || 'ap-south-1',
      bucket: process.env.S3_BUCKET || 'assessment-recordings',
      forcePathStyle: true,
      sse: 'none',
    },
  },
];

module.exports = {
  async up(queryInterface) {
    for (const c of CONFIGS) {
      await queryInterface.sequelize.query(
        `INSERT INTO ${SCHEMA}.provider_configs (kind, adapter_key, priority, is_enabled, config)
         VALUES (CAST(:kind AS ${SCHEMA}.provider_configs_kind_enum), :adapterKey, :priority, true, CAST(:config AS jsonb))
         ON CONFLICT (kind, adapter_key) DO NOTHING`,
        {
          replacements: {
            kind: c.kind,
            adapterKey: c.adapterKey,
            priority: c.priority,
            config: JSON.stringify(c.config),
          },
        },
      );
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      `DELETE FROM ${SCHEMA}.provider_configs WHERE adapter_key IN ('mock', 's3')`,
    );
  },
};
