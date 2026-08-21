#!/usr/bin/env node
/**
 * Generates the Kotlin domain-event vocabulary from the C header.
 *
 * Source of truth: packages/core/cpp/core/aviation_types.h (AVIATION_EVT_*).
 * Output: packages/core/android/.../bridge/DomainEvents.kt (checked in).
 *
 * The hand-copied ordinals this replaces failed silently when an event was
 * added to the header without a coordinated edit (F5). Regenerate after any
 * taxonomy change:
 *
 *   node scripts/generate-domain-events.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const header = readFileSync(
  join(root, 'packages/core/cpp/core/aviation_types.h'),
  'utf8'
);

// JS-facing camelCase names, in enum order. Kept here — not derived from the
// C identifiers — because the names are public API on the JS side.
const JS_NAMES = [
  'stateChanged', 'positionUpdated', 'bufferingStarted', 'bufferingEnded',
  'currentItemChanged', 'playbackEnded',
  'queueEnd', 'queueItemChanged',
  'errorOccurred',
  'rateChanged', 'volumeChanged', 'mutedChanged',
  'adBreakStarted', 'adBreakEnded', 'adStarted', 'adCompleted', 'adProgress',
  'adSkipped', 'adTapped', 'adError', 'adBuffering', 'allAdsCompleted',
  'cacheHit', 'cacheMiss',
  'preloadStarted', 'preloadCompleted',
  'ttff', 'bitrateChanged',
  'interruption',
];

const eventBlock = header.match(
  /typedef enum \{([^]*?)\} AviationDomainEventType;/
);
if (!eventBlock) throw new Error('AviationDomainEventType not found in header');

const ordinals = [...eventBlock[1].matchAll(/AVIATION_EVT_([A-Z_]+)\s*=\s*(\d+)/g)].map(
  ([, name, value]) => ({ name, value: Number(value) })
);

if (ordinals.length !== JS_NAMES.length) {
  throw new Error(
    `Header has ${ordinals.length} events but ${JS_NAMES.length} JS names are listed — update JS_NAMES in scripts/generate-domain-events.mjs`
  );
}
ordinals.forEach(({ value }, i) => {
  if (value !== i) throw new Error(`Non-contiguous ordinal ${value} at index ${i}`);
});

const constants = ordinals
  .map(({ name, value }) => `    const val ${name} = ${value}`)
  .join('\n');

const nameCases = ordinals
  .map((_, i) => `            ${i} -> "${JS_NAMES[i]}"`)
  .join('\n');

const kotlin = `package com.margelo.nitro.aviation.bridge

// Generated from cpp/core/aviation_types.h by scripts/generate-domain-events.mjs.
// Do not edit by hand; add the event to the header and regenerate.

/**
 * Domain-event vocabulary shared by the engine's fan-out switch, the generic
 * JS forwarder, and native sidecars. The JS-side union lives in
 * packages/core/src/specs/types.nitro.ts and must stay name-compatible;
 * a bun test asserts the two agree by re-parsing the header.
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

const outPath = join(
  root,
  'packages/core/android/src/main/java/com/margelo/nitro/aviation/bridge/DomainEvents.kt'
);
writeFileSync(outPath, kotlin);
console.log(`Wrote ${outPath} (${ordinals.length} events)`);
