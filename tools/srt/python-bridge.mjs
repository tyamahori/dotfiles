import { join } from "node:path";

// OMP 19.8.14 hardcodes a random TCP port. Keep its request handler, auth and session checks intact.
export default function pythonBridge() {
  const serve = Bun.serve;
  Bun.serve = function (options) {
    if (options.hostname !== "127.0.0.1" || options.port !== 0 || !String(options.fetch).includes("/v1/tool")) {
      return serve(options);
    }
    const { fetch, error } = options;
    const server = serve({ unix: join(process.env.OMP_DAEMON_DIR, "python.sock"), fetch, error });
    Bun.serve = serve;
    // Port zero is a marker for the Python client, never a real TCP destination.
    return { hostname: "127.0.0.1", port: 0, stop: (force) => server.stop(force) };
  };
}
