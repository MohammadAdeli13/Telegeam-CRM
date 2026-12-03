/**
 * DESIGN_SPEC v1 primitive barrel (`frontend/src/components/ui`).
 *
 * D-C5-5 — `button`, `input`, `label` and `badge` are re-export shims onto their
 * single implementation in `@/shared/ui/*`; `card` stays here because it is a
 * flush surface (no padding on `Card`, `p-4` on `CardHeader`) that the shared
 * card cannot reproduce without moving the `/auth`, `/onboarding` and
 * `/open-in-telegram` layout. Only the auth/entry routes import this layer.
 */
export * from './accordion';
export * from './badge';
export * from './button';
export * from './card';
export * from './input';
export * from './label';
export * from './sheet';
export * from './tabs';
