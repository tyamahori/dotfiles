// Run with GJS so GSettings lists and per-key defaults survive a round trip.
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import System from "system";

const [mode, state, launcher, wallpaper, ime] = ARGV;
const matrix = "wsmatrix@martin.zurowietz.de";
const media = "settings-daemon.plugins.media-keys";
const binding = "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/ubuntu-mac/";
const changes = [];

function settings(id, values, path = null) {
  const target = new Gio.Settings({ schema_id: `org.gnome.${id}`, ...(path ? { path } : {}) });
  for (const [key, value] of Object.entries(values)) {
    const current = target.get_value(key);
    const wanted = new GLib.Variant(current.get_type_string(), value);
    if (!target.is_writable(key) || !target.settings_schema.get_key(key).range_check(wanted))
      throw new Error(`Unavailable setting: ${id} ${key}`);
    changes.push({ target, key, wanted, name: `${id}/${key}` });
  }
  return target;
}

settings("desktop.interface", {
  "color-scheme": "prefer-dark",
  "accent-color": "blue",
  "gtk-theme": "Yaru-blue-dark",
  "icon-theme": "WhiteSur-dark",
  "cursor-theme": "WhiteSur-cursors",
  "font-name": "Ubuntu Sans 11",
  "font-antialiasing": "grayscale",
  "font-hinting": "slight",
});
const uri = Gio.File.new_for_path(wallpaper).get_uri();
settings("desktop.background", { "picture-uri": uri, "picture-uri-dark": uri, "picture-options": "zoom" });
settings("shell.extensions.dash-to-dock", {
  "dock-position": "BOTTOM",
  "extend-height": false,
  "dash-max-icon-size": 48,
  "dock-fixed": false,
  autohide: true,
  intellihide: true,
  "show-mounts": false,
  "show-trash": true,
  "running-indicator-style": "DOTS",
});
settings("shell.extensions.ding", { "show-home": false, "show-trash": false });
settings("nautilus.preferences", { "open-folder-on-dnd-hover": true });
settings("desktop.peripherals.touchpad", {
  "natural-scroll": true,
  "tap-to-click": true,
  "click-method": "fingers",
  "two-finger-scrolling-enabled": true,
  "accel-profile": "adaptive",
  speed: 0.65,
});
settings("desktop.peripherals.mouse", { "natural-scroll": true });
settings("desktop.wm.preferences", {
  "button-layout": "close,minimize,maximize:",
  "action-double-click-titlebar": "toggle-maximize",
});
settings("mutter", { "dynamic-workspaces": false });
const shell = settings("shell", {});
settings("shell", { "enabled-extensions": shell.get_strv("enabled-extensions").filter((id) => id !== matrix) });
settings("shell.extensions.tiling-assistant", { "enable-tiling-popup": true, "tiling-popup-all-workspace": false });
const wm = "desktop.wm.keybindings";
settings(wm, {
  "switch-windows": ["<Super>Tab"],
  "switch-windows-backward": ["<Shift><Super>Tab"],
  "switch-applications": ["<Alt>Tab"],
  "switch-applications-backward": ["<Shift><Alt>Tab"],
  "activate-window-menu": ["<Alt>F3"],
});
// Let Fcitx receive Ctrl+Space directly. Never replace the user's input sources.
const fcitx = ime === "fcitx5";
settings(wm, {
  "switch-input-source": fcitx ? [] : ["<Control>space"],
  "switch-input-source-backward": fcitx ? [] : ["<Shift><Control>space"],
});
const shortcuts = settings(media, {}).get_strv("custom-keybindings");
const custom = `${media}.custom-keybinding`;
for (const path of shortcuts) {
  if (mode !== "restore" && path !== binding && /^<alt>space$/i.test(settings(custom, {}, path).get_string("binding")))
    throw new Error(`Alt+Space already bound: ${path}`);
}
settings(
  custom,
  {
    name: "Vicinae",
    command: `${GLib.shell_quote(launcher)} toggle`,
    binding: "<Alt>space",
    "enable-in-lockscreen": false,
  },
  binding,
);
settings(media, { "custom-keybindings": [...new Set([...shortcuts, binding])] });

const backup = Gio.File.new_for_path(`${state}/settings.json`);
const exists = backup.query_exists(null);
if (!exists && mode === "restore") throw new Error("No saved GNOME settings");
if (!exists && shortcuts.includes(binding)) throw new Error("The ubuntu-mac shortcut path is already in use");
if (!exists) {
  const saved = {};
  for (const { target, key, name } of changes) saved[name] = target.get_user_value(key)?.print(true) ?? null;
  backup.replace_contents(JSON.stringify(saved), null, false, Gio.FileCreateFlags.PRIVATE, null);
}
if (mode === "prepare") System.exit(0);
const saved = JSON.parse(new TextDecoder().decode(backup.load_contents(null)[1]));
function originalValue({ target, key, wanted, name }) {
  if (!(name in saved)) throw new Error(`Missing backup: ${name}`);
  const value = saved[name] === null ? null : GLib.Variant.parse(wanted.get_type(), saved[name], null, null);
  if (key !== "enabled-extensions" && key !== "custom-keybindings") return value;
  // Keep shortcuts and extensions added since installation.
  const original = (value ?? target.get_default_value(key)).deepUnpack();
  const list = target.get_strv(key).filter((item) => item !== binding);
  if (original.includes(matrix) && !list.includes(matrix)) list.splice(original.indexOf(matrix), 0, matrix);
  return JSON.stringify(list) === JSON.stringify(original) ? value : new GLib.Variant("as", list);
}

for (const change of changes) {
  const { target, key, wanted, name } = change;
  const value = mode === "restore" ? originalValue(change) : wanted;
  if (value === null) target.reset(key);
  else if (!target.get_value(key).equal(value) && !target.set_value(key, value))
    throw new Error(`Could not write ${name}`);
}
Gio.Settings.sync();
