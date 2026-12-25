import type { Component } from 'solid-js';
import { ProfilePicker } from './ProfilePicker';

/**
 * Profiles library — every profile on the gateway (`/api/v1/profiles`,
 * visible ones), browse-only. Profiles are gateway-owned
 * (decaid/doc/Profiles.md), unlike Recipes and Routines.
 *
 * No heading: "Profiles" is already lit in the Library section list, and the
 * picker's search / filter bar starts at the top of the card.
 *
 * The `--fill` modifiers make the section claim the content area's height so
 * the picker's list and detail columns each scroll on their own instead of
 * scrolling the whole page.
 */
export const ProfilesSection: Component = () => (
  <div class="settings-section-stack settings-section-stack--fill">
    <section class="settings-section settings-section--fill" aria-label="Profiles">
      <ProfilePicker purpose="browse" />
    </section>
  </div>
);
