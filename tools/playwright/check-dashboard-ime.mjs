// Run with node after playwright-setup. Use a private registry, never the user's sessions.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { chromium } from "playwright";

const dir = mkdtempSync("/tmp/devvm-ime-");
process.env.PWTEST_SOCKETS_DIR = dir;
process.env.PWTEST_SERVER_REGISTRY = `${dir}/registry`;
process.env.PWTEST_DAEMON_SESSION_DIR = `${dir}/daemon`;
const options = process.platform === "darwin" ? { channel: "chrome" } : {};
const browser = await chromium.launch(options);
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
  await page.setContent(`<title>IME check</title>
    <input oninput="location.hash=this.value" style="position:fixed;inset:0;width:100%;height:100%">`);
  await browser.bind("ime-check", { workspaceDir: dir });
  const dashboard = await viewer.newPage();
  dashboard.setDefaultTimeout(5000);
  for await (const line of createInterface({ input: cli.stdout })) {
    if (!line.startsWith("Listening on ")) continue;
    await dashboard.goto(line.slice("Listening on ".length));
    break;
  }
  await dashboard.getByText("IME check", { exact: true }).click();
  await dashboard.getByTitle("Enable interactive mode", { exact: true }).click();
  const screen = dashboard.getByAltText("screencast");
  await screen.click();
  const cdp = await dashboard.context().newCDPSession(dashboard);
  const compose = (text) =>
    cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  const waitForValue = (value) =>
    page.waitForFunction((v) => document.querySelector("input").value === v, value, { timeout: 3000 });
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
  await screen.click();
  await cdp.send("Input.insertText", { text: "　" });
  await page.waitForFunction(() => document.querySelector("input").value.includes("　"), null, { timeout: 3000 });
  const spaced = await page.locator("input").inputValue();
  assert.equal(spaced.replace("　", ""), "a日本語");
  assert.equal(await dashboard.getByLabel("Remote keyboard input").inputValue(), "");
  await dashboard.getByTitle("Disable interactive mode", { exact: true }).click();
  await screen.click();
  await compose("無効");
  await cdp.send("Input.insertText", { text: "無効" });
  await dashboard.getByTitle("Enable interactive mode", { exact: true }).click();
  await screen.click();
  // Clicking the field again may move the caret. Use the next delivered key as a barrier.
  await dashboard.keyboard.press("x");
  await page.waitForFunction(() => document.querySelector("input").value.includes("x"), null, { timeout: 3000 });
  assert.equal((await page.locator("input").inputValue()).replace("x", ""), spaced);
  console.log(
    "Dashboard: composition, cancellation, Shift, Backspace, Actions source, full-width space and read-only OK",
  );
} finally {
  if (cli.exitCode === null) process.kill(-cli.pid, "SIGTERM");
  await Promise.all([viewer.close(), browser.close()]);
  rmSync(dir, { recursive: true, force: true });
}
