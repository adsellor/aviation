// ─── Main API ───────────────────────────────────────────────────────

export { enableCast, disableCast, getCastController } from './Cast';

// ─── Components ─────────────────────────────────────────────────────

export { CastButton } from './components/CastButton';
export type { CastButtonProps } from './components/CastButton';

// ─── Re-export types for convenience ────────────────────────────────

export type {
  CastConfig,
  CastController,
} from './specs/CastControllerFactory.nitro';
