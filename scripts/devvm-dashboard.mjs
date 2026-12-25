// Runs in the guest's devvm-dashboard.service. Other containers can
// reach Mac loopback via host.docker.internal, so SSH alone isn't sufficient.
import { spawn } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { createServer } from "node:tls";

const pem = readFileSync(new URL("identity.pem", import.meta.url));
unlinkSync(new URL("identity.pem", import.meta.url));
const dashboard = spawn("playwright-cli", ["show", "--host=127.0.0.1", "--port=0"], {
  stdio: ["ignore", "pipe", "inherit"],
  env: {
    ...process.env,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${new URL("ime.mjs", import.meta.url)}`,
  },
});
dashboard.on("exit", () => process.exit(1));

for await (const line of createInterface({ input: dashboard.stdout })) {
  const match = /^Listening on http:\/\/127\.0\.0\.1:(\d+)$/.exec(line);
  if (!match) continue;
  const port = Number(match[1]);
  createServer({ key: pem, cert: pem, ca: pem, requestCert: true, rejectUnauthorized: true }, (client) => {
    const target = connect(port, "127.0.0.1");
    client.on("error", () => client.destroy()).on("close", () => target.destroy());
    target.on("error", () => target.destroy()).on("close", () => client.destroy());
    client.pipe(target).pipe(client);
  }).listen(process.argv[2]);
  break;
}
