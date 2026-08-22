#!/usr/bin/env node
/**
 * Generates the Kotlin event vocabularies from the C headers.
 *
 * Sources of truth:
 * - packages/core/cpp/core/aviation_types.h            → DomainEvents.kt
 *   (AVIATION_EVT_*; AVIATION_EVT_EXTENSION has no JS name of its own —
 *   it is decoded per AviationExtensionCode by the bridges)
 * - packages/core/cpp/core/aviation_extension_events.h → ExtCodes.kt
 *   (adapter-layer feature telemetry contract)
 *
 * Outputs are checked in. The hand-copied ordinals this replaces failed
 * silently when an event was added to a header without a coordinated edit
 * (F5). Regenerate after any taxonomy change:
 *
 *   node scripts/generate-domain-events.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const typesHeader = readFileSync(
  join(root, 'packages/core/cpp/core/aviation_types.h'),
  'utf8'
);
const extHeader = readFileSync(
  join(root, 'packages/core/cpp/core/aviation_extension_events.h'),
  'utf8'
);

// JS-facing camelCase names for the core domain events, keyed by C
// identifier suffix. Kept explicit — not derived from C identifiers —
// because the names are public API on the JS side.
const CORE_JS_NAMES = {
  STATE_CHANGED: 'stateChanged',
  POSITION_UPDATED: 'positionUpdated',
  BUFFERING_STARTED: 'bufferingStarted',
  BUFFERING_ENDED: 'bufferingEnded',
  CURRENT_ITEM_CHANGED: 'currentItemChanged',
  PLAYBACK_ENDED: 'playbackEnded',
  QUEUE_END: 'queueEnd',
  QUEUE_ITEM_CHANGED: 'queueItemChanged',
  ERROR_OCCURRED: 'errorOccurred',
  RATE_CHANGED: 'rateChanged',
  VOLUME_CHANGED: 'volumeChanged',
  MUTED_CHANGED: 'mutedChanged',
  BITRATE_CHANGED: 'bitrateChanged',
  INTERRUPTION: 'interruption',
  // Decoded per extension code; no direct JS name.
  EXTENSION: null,
};

function parseEnum(header, enumName) {
  // Anchor on the LAST `typedef enum {` before the enum's closing tag so
  // earlier enums in the same header are not swept in.
  const end = header.indexOf(`} ${enumName};`);
  if (end < 0) throw new Error(`${enumName} not found`);
  const start = header.lastIndexOf('typedef enum {', end);
  if (start < 0) throw new Error(`${enumName} body not found`);
  const body = header.slice(start + 'typedef enum {'.length, end);
  return [...body.matchAll(/([A-Z0-9_]+)\s*=\s*(\d+)/g)].map(
    ([, name, value]) => ({ name, value: Number(value) })
  );
}

// ── DomainEvents.kt ──────────────────────────────────────────────────

const ordinals = parseEnum(typesHeader, 'AviationDomainEventType').map(
  ({ name, value }) => ({ name: name.replace(/^AVIATION_EVT_/, ''), value })
);

for (const { name } of ordinals) {
  if (!(name in CORE_JS_NAMES)) {
    throw new Error(
      `Header event AVIATION_EVT_${name} has no JS name mapping — update CORE_JS_NAMES in scripts/generate-domain-events.mjs`
    );
  }
}

const named = ordinals.map(({ name, value }, i) => {
  if (value !== i) throw new Error(`Non-contiguous ordinal ${value} for ${name}`);
  const js = CORE_JS_NAMES[name];
  if (!js && name !== 'EXTENSION') {
    throw new Error(`Event ${name} must have a JS name`);
  }
  return { name, value, js };
});

const constants = named
  .map(({ name, value }) => `    const val ${name} = ${value}`)
  .join('\n');

const nameCases = named
  .map(({ value, js }) =>
    js ? `            ${value} -> "${js}"` : `            ${value} -> null // EXTENSION — decoded per ExtCodes`
  )
  .join('\n');

const domainKotlin = `package com.margelo.nitro.aviation.bridge

// Generated from cpp/core/aviation_types.h by scripts/generate-domain-events.mjs.
// Do not edit by hand; add the event to the header and regenerate.

/**
 * Core domain-event vocabulary shared by the engine's fan-out switch, the
 * generic JS forwarder, and native sidecars. The JS-side union lives in
 * packages/core/src/specs/types.nitro.ts and must stay name-compatible;
 * a bun test asserts the two agree by re-parsing the header.
 *
 * Adapter-layer feature telemetry rides under [EXTENSION] and is decoded
 * per [ExtCodes]; it intentionally has no direct JS type name.
 */
object DomainEvents {
${constants}

    /** camelCase name used on the JS surface, or null for unknown types. */
    fun jsName(type: Int): String? = when (type) {
${nameCases}
        else -> null
    }
}
`;

writeFileSync(
  join(root, 'packages/core/android/src/main/java/com/margelo/nitro/aviation/bridge/DomainEvents.kt'),
  domainKotlin
);
console.log(`Wrote DomainEvents.kt (${named.length} events)`);

// ── ExtCodes.kt ──────────────────────────────────────────────────────

const extOrdinals = parseEnum(extHeader, 'AviationExtensionCode')
  .filter(({ name }) => !name.includes('FLAG_'))
  .map(({ name, value }) => ({ name: name.replace(/^AVIATION_EXT_/, ''), value }));

extOrdinals.forEach(({ name, value }, i) => {
  if (value !== i) throw new Error(`Non-contiguous extension ordinal ${value} for ${name}`);
});

const extConstants = extOrdinals
  .map(({ name, value }) => `    const val ${name} = ${value}`)
  .join('\n');

const extOut = `package com.margelo.nitro.aviation.bridge

// Generated from cpp/core/aviation_extension_events.h by scripts/generate-domain-events.mjs.
// Do not edit by hand; add the code to the header and regenerate.

/**
 * Adapter-layer feature telemetry codes — the Kotlin mirror of
 * AviationExtensionCode in aviation_extension_events.h. The engine bridge
 * decodes these into the JS ad/cache/preload/ttff payload shapes.
 */
object ExtCodes {
${extConstants}
}
`;

writeFileSync(
  join(root, 'packages/core/android/src/main/java/com/margelo/nitro/aviation/bridge/ExtCodes.kt'),
  extOut
);
console.log(`Wrote ExtCodes.kt (${extOrdinals.length} codes)`);
