/// <reference types="bun-types" />
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Ordinals cross the C boundary as raw ints, so every language that
 * switches on them must agree with the header — silently forever if they
 * do. The domain-event vocabulary is generated (scripts/
 * generate-domain-events.mjs) but its output is checked in; a hand edit to
 * the generated file would drift without this test noticing. The decoder
 * command vocabulary is mirrored by hand in DecoderCommandRouting.kt, so
 * here the test is the only guard.
 *
 * Both checks parse source files the same way the existing domain-vocabulary
 * test does — no build step required, runs on bun test alone.
 */

const coreRoot = join(import.meta.dir, '..', '..');
const header = readFileSync(
  join(coreRoot, 'cpp', 'core', 'aviation_types.h'),
  'utf8'
);

function enumBlock(headerText: string, typeName: string): string {
  const match = headerText.match(
    new RegExp(`typedef enum \\{([^]*?)\\} ${typeName};`)
  );
  if (!match) throw new Error(`${typeName} missing from aviation_types.h`);
  return match[1] as string;
}

function parseOrdinals(block: string, prefix: string): Array<{ name: string; value: number }> {
  // The prefix is load-bearing: enum blocks carry doc comments that mention
  // other identifiers, so an unprefixed match would count noise.
  return [...block.matchAll(new RegExp(`${prefix}([A-Z_]+)\\s*=\\s*(\\d+)`, 'g'))].map(
    (m) => ({ name: m[1] as string, value: Number(m[2]) })
  );
}

function kotlinObjectConstants(path: string, objectName: string): Map<string, number> {
  const source = readFileSync(
    join(
      coreRoot,
      'android',
      'src',
      'main',
      'java',
      'com',
      'margelo',
      'nitro',
      'aviation',
      path
    ),
    'utf8'
  );
  const objectMatch = source.match(
    new RegExp(`object ${objectName} \\{([^]*?)\\n\\}`)
  );
  if (!objectMatch) throw new Error(`object ${objectName} not found in ${path}`);
  const body = objectMatch[1] as string;
  const constants = new Map<string, number>();
  for (const m of body.matchAll(/const val (\w+) = (\d+)/g)) {
    constants.set(m[1] as string, Number(m[2]));
  }
  return constants;
}

describe('cross-language ordinal parity', () => {
  it('mirrors AviationCommandType decoder commands in DecoderCommandRouting.kt', () => {
    // Swift reads these enums straight from the header via the umbrella;
    // only Kotlin mirrors them by hand, so only Kotlin is pinned here.
    const cCommands = parseOrdinals(
      enumBlock(header, 'AviationCommandType'),
      'AVIATION_CMD_DECODER_'
    );
    expect(cCommands.length).toBeGreaterThan(0);

    const kotlinCommands = kotlinObjectConstants(
      join('bridge', 'DecoderCommandRouting.kt'),
      'DecoderCommand'
    );

    for (const { name, value } of cCommands) {
      expect(kotlinCommands.get(name)).toBe(value);
    }
    // Nothing extra on the Kotlin side either — an added command must go
    // through the header first.
    expect(kotlinCommands.size).toBe(cCommands.length);
  });

  it('keeps the checked-in DomainEvents.kt identical to generator output', () => {
    const ordinals = parseOrdinals(
      enumBlock(header, 'AviationDomainEventType'),
      'AVIATION_EVT_'
    );
    expect(ordinals.map((_, i) => i)).toEqual(ordinals.map(({ value }) => value));

    const generated = kotlinObjectConstants(
      join('bridge', 'DomainEvents.kt'),
      'DomainEvents'
    );

    // Every AVIATION_EVT_X must appear with its exact ordinal…
    for (const { name, value } of ordinals) {
      expect(generated.get(name)).toBe(value);
    }
    // …and the file must contain nothing beyond the header's vocabulary.
    expect(generated.size).toBe(ordinals.length);

    // jsName() coverage: every ordinal maps to a non-null camelCase name
    // EXCEPT EXTENSION, which is decoded per ExtCodes and intentionally
    // has no direct JS type name.
    const extensionOrdinal = ordinals.find((o) => o.name === 'EXTENSION')!.value;


    const jsNamesBlock = readFileSync(
      join(
        coreRoot,
        'android',
        'src',
        'main',
        'java',
        'com',
        'margelo',
        'nitro',
        'aviation',
        'bridge',
        'DomainEvents.kt'
      ),
      'utf8'
    ).match(/fun jsName\(type: Int\): String\? = when \(type\) \{([^]*?)else -> null/);
    expect(jsNamesBlock).not.toBeNull();
    const jsBody = jsNamesBlock![1] as string;
    const mappedOrdinals = [...jsBody.matchAll(/(\d+) -> "/g)].map((m) =>
      Number(m[1] as string)
    );
    const coreOrdinals = ordinals
      .filter((o) => o.value !== extensionOrdinal)
      .map((_, i) => i)
      .filter((i) => i !== extensionOrdinal);
    expect(mappedOrdinals.sort((a, b) => a - b)).toEqual(coreOrdinals);

    // The EXTENSION ordinal itself must be commented out in the mapping,
    // never silently named.
    expect(jsBody).toContain(`${extensionOrdinal} -> null // EXTENSION`);
  });

  it('keeps the checked-in ExtCodes.kt identical to aviation_extension_events.h', () => {
    const extHeader = readFileSync(
      join(coreRoot, 'cpp', 'core', 'aviation_extension_events.h'),
      'utf8'
    );
    const cCodes = parseOrdinals(extHeader, 'AVIATION_EXT_').filter(
      ({ name }) => !name.startsWith('FLAG_')
    );
    expect(cCodes.length).toBeGreaterThan(0);
    expect(cCodes.map((_, i) => i)).toEqual(cCodes.map(({ value }) => value));

    const kotlin = kotlinObjectConstants(join('bridge', 'ExtCodes.kt'), 'ExtCodes');
    for (const { name, value } of cCodes) {
      expect(kotlin.get(name)).toBe(value);
    }
    expect(kotlin.size).toBe(cCodes.length);
  });

  it('keeps AviationPlaybackState order identical to the JS PlaybackState union', () => {
    // Kotlin decodes via PlaybackState.entries[value], so the Kotlin enum
    // order IS the C ordinal order; the JS union mirrors it positionally.
    // iOS switches on the header directly. Pinning the union against the
    // header here covers all three.
    const expectedStates = [
      'idle',
      'loading',
      'ready',
      'playing',
      'paused',
      'buffering',
      'stopped',
      'error',
    ];

    const cStates = parseOrdinals(enumBlock(header, 'AviationPlaybackState'), 'AVIATION_STATE_');
    expect(cStates.length).toBe(expectedStates.length);
    for (const [i, { name }] of cStates.entries()) {
      expect(name.toLowerCase()).toBe(expectedStates[i]!);
    }

    const nitroTypes = readFileSync(
      join(coreRoot, 'src', 'specs', 'types.nitro.ts'),
      'utf8'
    ).match(/export type PlaybackState =([^]*?);/)?.[1];
    expect(nitroTypes).toBeDefined();
    const jsUnion = [...nitroTypes!.matchAll(/'(\w+)'/g)].map((m) => m[1]);
    expect(jsUnion).toEqual(expectedStates);
  });

  it('handles every error code the C state machine emits in mapNativeErrorCode', () => {
    // The state machine hardcodes error-code strings; errors.ts maps them
    // to typed JS codes. A new literal without a mapping lands as UNKNOWN.
    const smSource = readFileSync(
      join(coreRoot, 'cpp', 'core', 'aviation_state_machine.c'),
      'utf8'
    );
    // Second argument of every evt_error("message", "CODE") call.
    const emitted = [...smSource.matchAll(/evt_error\([^,]+,\s*"([A-Z_]+)"\s*\)/g)].map(
      (m) => m[1] as string
    );
    expect(emitted.length).toBeGreaterThan(0);

    const errorsTs = readFileSync(join(coreRoot, 'src', 'errors.ts'), 'utf8');
    const mappedCases = new Set(
      [...errorsTs.matchAll(/case '([A-Z_]+)':/g)].map((m) => m[1] as string)
    );
    for (const code of emitted) {
      expect(mappedCases.has(code)).toBe(true);
    }
  });
});
