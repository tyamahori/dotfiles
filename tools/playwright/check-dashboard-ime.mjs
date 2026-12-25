// Run with node after playwright-setup. Use a private registry, never the user's sessions.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { chromium } from "playwright";
import config from "./devvm-cli.json" with { type: "json" };

const dir = mkdtempSync("/tmp/devvm-ime-");
process.env.PWTEST_SOCKETS_DIR = dir;
process.env.PWTEST_SERVER_REGISTRY = `${dir}/registry`;
process.env.PWTEST_DAEMON_SESSION_DIR = `${dir}/daemon`;
const options = process.platform === "darwin" ? { channel: "chrome" } : {};
const browser = await chromium.launch({ ...options, ...config.browser.launchOptions });
const viewer = await chromium.launch(options);
const ime = `${dir}/ime.mjs`;
copyFileSync(new URL("../../scripts/devvm-dashboard-ime.mjs", import.meta.url), ime);
const cli = spawn("playwright-cli", ["show", "--host=127.0.0.1", "--port=0"], {
  cwd: dir,
  env: { ...process.env, NODE_OPTIONS: `--import=${ime}` },
  stdio: ["ignore", "pipe", "inherit"],
  detached: true,
});
try {
  const page = await browser.newPage();
  if (process.platform === "darwin") {
    // Size the content, not the outer window: macOS Chrome can crop the screencast below the CSS viewport.
    const session = await page.context().newCDPSession(page);
    const { windowId } = await session.send("Browser.getWindowForTarget");
    await session.send("Browser.setContentsSize", { windowId, ...page.viewportSize() });
    await session.detach();
  }
  await page.setContent(`<title>IME check</title>
    <input oninput="location.hash=this.value" style="position:fixed;inset:0;margin:auto;width:40%;height:60px">`);
  await browser.bind("ime-check", { workspaceDir: dir });
  const dashboard = await viewer.newPage();
  dashboard.setDefaultTimeout(5000);
  let frameSize;
  dashboard.once("websocket", (socket) => {
    const readFrame = ({ payload }) => {
      const { method, params } = JSON.parse(payload);
      if (method !== "frame") return;
      socket.off("framereceived", readFrame);
      frameSize = [params.viewportWidth, params.viewportHeight];
    };
    socket.on("framereceived", readFrame);
  });
  for await (const line of createInterface({ input: cli.stdout })) {
    if (!line.startsWith("Listening on ")) continue;
    await dashboard.goto(line.slice("Listening on ".length));
    break;
  }
  await dashboard.getByText("IME check", { exact: true }).click();
  await dashboard.getByTitle("Enable interactive mode", { exact: true }).click();
  const screen = dashboard.getByAltText("screencast");
  await dashboard.waitForFunction(() => document.getElementById("display")?.naturalWidth > 0);
  const [width, height] = frameSize;
  const [pixelsWide, pixelsHigh] = await screen.evaluate((img) => [img.naturalWidth, img.naturalHeight]);
  assert.deepEqual([pixelsWide, pixelsHigh], [3840, 2160]);
  assert.deepEqual([width, height], [1280, 720]);
  assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [1280, 720]);
  console.log(`Dashboard: ${width}x${height} logical, ${pixelsWide}x${pixelsHigh} pixels`);
  async function clickField() {
    const box = await screen.boundingBox();
    await screen.click({ position: { x: (box.width * 540) / width, y: (box.height * 360) / height } });
  }
  await clickField();
  const cdp = await dashboard.context().newCDPSession(dashboard);
  const compose = (text) =>
    cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  const waitForValue = (value) =>
    page.waitForFunction((v) => document.querySelector("input").value === v, value, { timeout: 3000 });
  if (process.platform === "darwin") {
    // Ctrl+V still belongs to the VM; only Command+V pastes from the Mac.
    await page.evaluate(() => {
      document.querySelector("input").onkeydown = (event) => {
        if (event.ctrlKey && event.key === "v") {
          event.preventDefault();
          event.target.dataset.paste = "remote";
        }
      };
    });
    await dashboard.keyboard.press("Control+v");
    await page.locator('input[data-paste="remote"]').waitFor({ timeout: 3000 });
  }
  await dashboard.keyboard.press("a");
  await waitForValue("a");
  await dashboard
    .getByRole("textbox", { name: "Search or enter URL" })
    .and(dashboard.locator('[value$="#a"]'))
    .waitFor();
  await dashboard.keyboard.down("Shift");
  await compose("にほんご");
  await dashboard.keyboard.up("Shift");
  await compose("日本語");
  assert.equal(await page.locator("input").inputValue(), "a");
  await cdp.send("Input.insertText", { text: "日本語" });
  await waitForValue("a日本語");
  await compose("仮");
  await compose("");
  await dashboard.keyboard.press("b");
  await waitForValue("a日本語b");
  await dashboard.keyboard.press("Backspace");
  await waitForValue("a日本語");
  await dashboard.getByTitle("Show actions panel", { exact: true }).click();
  await page.locator("input").click();
  await dashboard.locator(".debugger-source .CodeMirror").waitFor();
  await clickField();
  await cdp.send("Input.insertText", { text: "　" });
  await page.waitForFunction(() => document.querySelector("input").value.includes("　"), null, { timeout: 3000 });
  const spaced = await page.locator("input").inputValue();
  assert.equal(spaced.replace("　", ""), "a日本語");
  assert.equal(await dashboard.getByLabel("Remote keyboard input").inputValue(), "");
  // Exercise the host shortcut without reading or replacing the user's clipboard.
  const paste = (text) =>
    dashboard.evaluate((value) => {
      const target = document.activeElement;
      const mac = navigator.platform.startsWith("Mac");
      const key = new KeyboardEvent("keydown", {
        key: "v",
        metaKey: mac,
        ctrlKey: !mac,
        bubbles: true,
        cancelable: true,
      });
      if (!target.dispatchEvent(key)) return false;
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", value);
      clipboardData.setData("text/html", "<b>not the plain text</b>");
      return !target.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, text);
  await dashboard.getByTitle("Disable interactive mode", { exact: true }).click();
  await clickField();
  await compose("無効");
  await cdp.send("Input.insertText", { text: "無効" });
  assert.equal(await paste("閲覧中"), false);
  await dashboard.getByTitle("Enable interactive mode", { exact: true }).click();
  await clickField();
  // Clicking the field again may move the caret. Use the next delivered key as a barrier.
  await dashboard.keyboard.press("x");
  await page.waitForFunction(() => document.querySelector("input").value.includes("x"), null, { timeout: 3000 });
  assert.equal((await page.locator("input").inputValue()).replace("x", ""), spaced);
  await page.setContent('<textarea style="position:fixed;inset:0;width:100%;height:100%"></textarea>');
  await clickField();
  const text = "Mac から貼り付け\n2行目 <plain>";
  await dashboard.keyboard.down("ControlOrMeta");
  assert.equal(await paste(text), true);
  assert.equal(await paste("x".repeat(65537)), true);
  await dashboard.keyboard.up("ControlOrMeta");
  await dashboard.keyboard.press("z");
  await page.waitForFunction((v) => document.querySelector("textarea").value.endsWith(v), "z", { timeout: 3000 });
  assert.equal(await page.locator("textarea").inputValue(), `${text}z`);
  assert.equal(await dashboard.getByLabel("Remote keyboard input").inputValue(), "");
  console.log("Dashboard: IME, cancellation, Shift, Backspace, Actions, full-width space, read-only and paste OK");
} finally {
  if (cli.exitCode === null) process.kill(-cli.pid, "SIGTERM");
  await Promise.all([viewer.close(), browser.close()]);
  rmSync(dir, { recursive: true, force: true });
}
