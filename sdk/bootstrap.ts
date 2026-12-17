import { createSDK } from './create';
// IIFE builds inject __DG_FEATURE_* via cli/build.mjs; createSDK tree-shakes from those.
if (window.DG_CONFIG) {
  // Only the HTML arcade bootloader delegates to its immediate Player.
  // The Player itself may also run inside a club iframe.
  const child = window.DG_CONFIG.target === 'portal' && parent !== window &&
    new URLSearchParams(location.search).has('portal');
  window.MauriGames = createSDK(window.DG_CONFIG, child);
  window.dispatchEvent(new Event('dg:sdk'));
}
