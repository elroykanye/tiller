'use client';
// Gaming mode and Updates (TILLER-SPEC-0.1.0 section 8, row 8), in Settings (Workspace, and Diagnostics).
// - Gaming mode throttles heavy local work (builds and tests) so the PC stays smooth. The engine has no throttle yet, so
//   the switch is shown off and disabled with that reason; it never claims a setting it could not apply.
// - Updates sits under Diagnostics (which names the running versions) and shows the check disabled until the engine can
//   check for and install a new version.
import { Button } from '@mantine/core';

export function GamingMode() {
  return (
    <div className="c-connectors">
      <section aria-labelledby="c-gaming-h">
        <h3 id="c-gaming-h" className="c-home-h">Gaming mode</h3>
        <label className="c-check">
          <input type="checkbox" role="switch" aria-label="Gaming mode" checked={false} disabled aria-describedby="c-gaming-why" readOnly />
          Gaming mode
        </label>
        <p id="c-gaming-why" className="c-meta">Gaming mode slows heavy local work, such as builds and tests, so your PC stays smooth. The engine cannot throttle builds and tests yet, so it cannot be switched on.</p>
      </section>
    </div>
  );
}

export function Updates() {
  // Shown under Diagnostics, which already names the running Tiller and Pi versions the engine reports.
  return (
    <section aria-labelledby="c-updates-h" className="c-connectors">
      <h3 id="c-updates-h" className="c-home-h">Updates</h3>
      <p id="c-updates-why" className="c-meta">Tiller will tell you when a new version exists, and you click to install it. The engine has no update check yet.</p>
      <Button variant="default" type="button" disabled aria-describedby="c-updates-why">Check for updates</Button>
    </section>
  );
}
