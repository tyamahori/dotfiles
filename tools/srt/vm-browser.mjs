import http from "node:http";
import readline from "node:readline";
import { chromium } from "playwright-core";

const portText = process.argv[2];
if (!/^\d{1,5}$/.test(portText ?? "") || Number(portText) < 1 || Number(portText) > 65535) {
  console.error("Invalid port");
  process.exit(1);
}
const port = Number(portText);
const timeout = 10_000;

function allowedUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      Number(url.port || 80) === port &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function proxyRequest(request, response) {
  if (!allowedUrl(request.url)) {
    response.writeHead(403).end();
    return;
  }
  const url = new URL(request.url);
  const headers = { ...request.headers, host: url.host };
  delete headers["proxy-connection"];
  delete headers["proxy-authorization"];
  const upstream = http.request(
    {
      hostname: "127.0.0.1",
      port,
      method: request.method,
      path: url.pathname + url.search,
      headers,
      timeout,
    },
    (result) => {
      response.writeHead(result.statusCode, result.headers);
      result.pipe(response);
    },
  );
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.on("aborted", () => upstream.destroy());
  response.on("close", () => upstream.destroy());
  request.pipe(upstream);
}

function validateCommand(command) {
  if (!Array.isArray(command) || !command.every((item) => typeof item === "string")) return false;
  const [action, argument] = command;
  if (action === "open") return command.length === 2 && allowedUrl(argument);
  if (action === "click" || action === "fill") {
    return command.length === (action === "click" ? 2 : 3) && /^(?:f\d+)?e[1-9]\d*$/.test(argument);
  }
  return command.length === 1 && ["snapshot", "screenshot"].includes(action);
}

async function execute(page, command) {
  const [action, argument, text] = command;
  if (action === "open") await page.goto(argument, { waitUntil: "domcontentloaded", timeout });
  if (action === "click") await page.locator(`aria-ref=${argument}`).click({ timeout });
  if (action === "fill") await page.locator(`aria-ref=${argument}`).fill(text, { timeout });
  if (action === "screenshot") return { png: (await page.screenshot({ timeout })).toString("base64") };
  return { output: await page.ariaSnapshot({ mode: "ai", timeout }) };
}

async function handleLine(page, line) {
  try {
    const command = JSON.parse(line);
    if (!validateCommand(command)) return { error: "Invalid command" };
    return await execute(page, command);
  } catch {
    return { error: "Browser operation failed" };
  }
}

async function main() {
  const proxy = http.createServer(proxyRequest);
  proxy.on("connect", (_request, socket) => socket.destroy());
  proxy.on("upgrade", (_request, socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      chromiumSandbox: true,
      headless: true,
      proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: "<-loopback>" },
      args: [
        "--disable-background-networking",
        "--disable-quic",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      ],
      timeout,
    });
    const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
    await context.routeWebSocket("**/*", (socket) => socket.close());
    let page;
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (!allowedUrl(request.url()) || request.frame().page() !== page) await route.abort();
      else await route.continue();
    });
    page = await context.newPage();
    context.on("page", (popup) => {
      if (popup !== page) void popup.close().catch(() => {});
    });
    page.on("download", (download) => {
      void download.cancel().catch(() => {});
    });
    const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of lines) {
      const result = await handleLine(page, line);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  } finally {
    if (browser) await browser.close();
    proxy.closeAllConnections();
    await new Promise((resolve) => proxy.close(resolve));
  }
}

main().catch(() => {
  console.error("Browser startup or shutdown failed");
  process.exitCode = 1;
});
