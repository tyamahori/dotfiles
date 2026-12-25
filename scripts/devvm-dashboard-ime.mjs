// Loaded only by devvm's `playwright-cli show`. Keep the pinned installation
// untouched: adapt the Dashboard process and its private copy of the UI.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

// These functions run in the Dashboard tab, alongside its existing key handlers.
function focusIME(screen, event) {
  const input = screen.querySelector("input");
  if (!input) return screen.focus();
  const rect = screen.getBoundingClientRect();
  input.style.left = `${Math.max(0, Math.min(event.clientX - rect.left, rect.width - input.offsetWidth))}px`;
  input.style.top = `${Math.max(0, Math.min(event.clientY - rect.top + 16, rect.height - input.offsetHeight))}px`;
  input.focus({ preventScroll: true });
}

function imeInput(jsx, client, tab) {
  // Search fields can update the URL on each input without changing documents.
  const origin = new URL(tab.url).origin;
  function keepCompositionLocal(event) {
    // Release modifiers that were pressed before conversion started.
    if (event.type === "keyup" && ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    // The enclosing screencast cancels keydown, which would suppress the host paste event.
    const hostModifier = navigator.platform.startsWith("Mac") ? event.metaKey : event.ctrlKey;
    const paste = hostModifier && event.key.toLowerCase() === "v";
    // The first keydown precedes compositionstart; let the OS handle it too.
    if (paste || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.key === "Process") {
      event.stopPropagation();
    }
  }
  function commit(input, text) {
    input.value = "";
    if (text && input === document.activeElement) {
      client.insertText({ page: tab.page, origin, text });
    }
  }
  return jsx(
    "input",
    {
      "aria-label": "Remote keyboard input",
      tabIndex: -1,
      autoComplete: "off",
      spellCheck: false,
      style: {
        position: "absolute",
        zIndex: 1,
        pointerEvents: "none",
        opacity: 0,
        width: "min(20em, 100%)",
        fontSize: 16,
      },
      onKeyDown: keepCompositionLocal,
      onKeyUp: keepCompositionLocal,
      onPaste(event) {
        event.preventDefault();
        const text = event.clipboardData.getData("text/plain");
        const input = event.currentTarget;
        if (text.length <= 65536) return commit(input, text);
        input.setCustomValidity("Text too long to paste. Split it into smaller parts.");
        input.reportValidity();
        input.setCustomValidity("");
      },
      onCompositionStart(event) {
        event.currentTarget.style.opacity = "1";
      },
      onCompositionEnd(event) {
        event.currentTarget.style.opacity = "0";
        commit(event.currentTarget, event.data);
      },
      onInput(event) {
        // A full-width space can arrive without compositionstart or keydown.
        const { isComposing, inputType } = event.nativeEvent;
        if (isComposing || inputType === "insertCompositionText") return;
        const direct = inputType === "insertText" || inputType === "insertReplacementText";
        commit(event.currentTarget, direct ? event.currentTarget.value : "");
      },
    },
    `${tab.page}:${origin}`,
  );
}

function replaceOnce(source, anchor, replacement) {
  if (!source.includes(anchor) || source.indexOf(anchor) !== source.lastIndexOf(anchor)) {
    throw new Error(`Unsupported Playwright Dashboard bundle: expected one ${anchor}`);
  }
  return source.replace(anchor, () => replacement);
}

function prepareDashboard(bundle) {
  const dir = new URL("./dashboard/", import.meta.url);
  cpSync(new URL("./vite/dashboard/", bundle), dir, { recursive: true });
  const index = new URL("index.html", dir);
  const html = readFileSync(index, "utf8");
  // Keep the original module URL: the lazy CodeMirror chunk imports it too.
  const asset = new URL("assets/index-hRvO4yU2.js", dir);
  const js = readFileSync(asset, "utf8");
  const focused = replaceOnce(js, "_.current?.focus(),j", "focusIME(_.current,e),j");
  const image = "(0,V.jsx)(`img`,{ref:g,id:`display`";
  const patched = replaceOnce(focused, image, `d&&A&&imeInput(V.jsx,e._client,A),${image}`);
  writeFileSync(asset, `${focusIME}\n${imeInput}\n${patched}`);
  writeFileSync(index, replaceOnce(html, "<script type=", '<script data-devvm-dashboard="6" type='));
  return fileURLToPath(dir);
}

if (process.argv[1]?.endsWith("/entry/dashboardApp.js")) {
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (!url.endsWith("/playwright-core/lib/coreBundle.js")) return loaded;
      const source = replaceOnce(
        loaded.source.toString(),
        'const dashboardDir = libPath("vite", "dashboard");',
        `const dashboardDir = ${JSON.stringify(prepareDashboard(url))};`,
      );
      // Keep recording dimensions and CSS click coordinates independent of the live raster.
      const stream = replaceOnce(
        source,
        "size: { width: 1280, height: 800 },\n          ...this._recordingPath",
        "size: this._recordingPath ? { width: 1280, height: 800 } : { width: 3840, height: 2400 },\n          ...this._recordingPath",
      );
      const keydown = "async keydown(params2) {";
      loaded.source = replaceOnce(
        stream,
        keydown,
        `async insertText({ page, origin, text }) {
        if (page !== pageId(this._page) || origin !== new URL(this._page.url()).origin) return;
        if (typeof text !== "string" || !text || text.length > 65536) return;
        await wrapInternal(this._page, () => this._page.keyboard.insertText(text));
      }
      ${keydown}`,
      );
      return loaded;
    },
  });
}
