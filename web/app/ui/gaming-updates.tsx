'use client';
// Gaming mode and Updates (TILLER-SPEC-0.1.0 section 8, row 8), in Settings (Workspace, and Diagnostics).
// - Gaming mode throttles heavy local work (builds and tests) so the PC stays smooth. The throttle comes after 0.1.0, so
//   the page says so in a row, with no switch: a switch that can never switch read as broken (sweep c5363ff S8).
// - Updates sits under Diagnostics (which names the running versions) and shows the check disabled: the update check comes after 0.1.0.
import { Button } from '@mantine/core';
import { Actions, Field, Sub } from './settings-parts';

export function GamingMode() {
  return (
    <section aria-label="Gaming mode settings">
      <Field label="Gaming mode" hint="Throttling builds and tests comes in a later version.">
        <span className="c-sstatus" id="c-gaming-why">Not in this version</span>
      </Field>
    </section>
  );
}

export function Updates() {
  // Shown under Diagnostics, which already names the running Tiller and Pi versions the engine reports.
  return (
    <section aria-labelledby="c-updates-h">
      <Sub id="c-updates-h">Updates</Sub>
      <p id="c-updates-why" className="c-meta">Tiller will tell you when a new version exists, and you click to install it. The update check comes in a later version.</p>
      <Actions><Button variant="default" type="button" disabled aria-describedby="c-updates-why">Check for updates</Button></Actions>
    </section>
  );
}
