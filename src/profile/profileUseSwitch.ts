/**
 * Shot counts and last-brewed in the profile picker: OFF for now.
 *
 * Decaid keeps no per-profile usage, so `profileUse.ts` works it out from the
 * whole shot history: on a busy machine (~1,200 shots) the first read on a
 * device is 13 pages, several MB and about 14 s, and each picker open still
 * asks the gateway whether anything changed. Too heavy for what it shows.
 *
 * TODO: add a usage endpoint to Decaid, e.g. `GET /api/v1/profiles/usage`
 * returning `{ profileId, title, count, lastUsedAt }` per profile straight from
 * the shots table (ideally following an edited profile's history). Point
 * `loadProfileUse` in `profileUse.ts` at it (dropping the device cache and the
 * history read), then set this to true.
 *
 * Off, the picker makes no shot-history requests and hides everything built
 * on the counts:
 *  - the "684 shots · yesterday" on each row and the line in the profile pane;
 *  - the Brewed filter (also in Settings → Display);
 *  - the Last brewed and Most brewed sorts (the default sort is A–Z instead).
 */
export const PROFILE_USE_ENABLED = false;
