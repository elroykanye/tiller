import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Asks Tiller for one decision per connector call. `revocable` names the servers that exist only while the project is
// trusted: revoking trust leaves a marker beside the session, which stops a waiting call and every later one.
export function approver(directory, revocable) {
  const request = join(directory, "request.json"), decision = join(directory, "decision.json");
  const stopped = {reason:"This project is no longer trusted, so its Pi connector is off."};
  return async function approve(tool, input, connector) {
    const nonce = randomUUID();
    const revoked = () => revocable.has(connector?.server) && existsSync(join(directory, "revoked"));
    try {
      if (revoked()) return stopped;
      const payload = JSON.stringify({ nonce, tool, input });
      if (Buffer.byteLength(payload) > 16384) return {reason:"Connector arguments exceed the 16 KiB approval limit."};
      await writeFile(request + ".tmp", connector ? JSON.stringify({ nonce, tool, input, connector }) : payload, { mode: 0o600 });
      await rename(request + ".tmp", request);
      const deadline = Date.now() + 600000;
      while (Date.now() < deadline) {
        if (revoked()) return stopped;
        try {
          const response = JSON.parse(await readFile(decision, "utf-8"));
          if (response.nonce !== nonce) return {reason:"Connector approval belongs to another request."};
          // Checked again right before the call. A call that already left cannot be taken back.
          if (response.allow === true) return revoked() ? stopped : {nonce};
          if (response.allow === false) return {reason:"The user denied this connector action.",denied:true};
          return {reason:"The connector decision was invalid."};
        } catch (error) {
          if (error.code !== "ENOENT") return {reason:"Tiller could not verify the connector decision."};
        }
        await delay(250);
      }
      return {reason:"Connector approval expired after 10 minutes. Ask to run it again to receive a new request."};
    } catch {
      return {reason:"Tiller could not create the connector approval request."};
    } finally {
      await rm(request, { force: true }).catch(() => {});
      await rm(decision, { force: true }).catch(() => {});
    }
  };
}
