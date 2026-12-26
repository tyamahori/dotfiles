import dns from "node:dns";
import https from "node:https";
import { BlockList, isIP, isIPv4 } from "node:net";
import { RemoteError, refuse } from "./remote-common.mjs";

// Use only public A records. Exclude special-purpose, multicast and reserved IPv4 space.
const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  blocked.addSubnet(network, prefix);
blocked.addAddress("168.63.129.16"); // Azure platform services

function publicLookup(host, _options, callback) {
  // Resolve an absolute name once and give the checked address directly to TLS.
  dns.resolve4(`${host}.`, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some((ip) => !isIPv4(ip) || blocked.check(ip))) {
      return callback(new RemoteError("public IPv4 addresses only"));
    }
    callback(null, addresses[0], 4);
  });
}

function publicName(host) {
  return (
    !isIP(host) && /^[a-z0-9.-]+\.[a-z]{2,63}$/.test(host) && !/\.(local|localhost|internal|arpa|onion)$/.test(host)
  );
}

function target(input) {
  if (typeof input !== "string" || input.length > 2048 || !URL.canParse(input)) refuse("expected one HTTPS URL");
  const url = new URL(input);
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    refuse("HTTPS only, no login or custom port");
  if (!publicName(url.hostname)) refuse("expected a public DNS name");
  url.hash = "";
  return url;
}

function prompt(url) {
  const decoded = decodeURIComponent(url.pathname + url.search);
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(decoded)) refuse("invalid URL characters");
  const detail = decoded === url.pathname + url.search ? "" : `\n\nDecoded path and query:\n${decoded}`;
  return `Send GET to ${url.hostname}? Check for private data in this URL:\n\n${url.href}${detail}`;
}

async function body(response) {
  const type = response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (response.statusCode !== 200) refuse(`HTTP ${response.statusCode}; redirects are not followed`);
  if (!type || !/^(?:text\/|application\/(?:json|xml|[\w.-]+\+(?:json|xml))$)/.test(type))
    refuse("text responses only");
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) refuse("page exceeds 2 MiB");
    chunks.push(chunk);
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
  return text.replace(/[^\P{Cc}\t\r\n]/gu, "");
}

function download(url, signal) {
  const options = {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    agent: false,
    family: 4,
    lookup: publicLookup,
    rejectUnauthorized: true,
    headers: { "user-agent": "srt-read", "accept-encoding": "identity" },
  };
  return new Promise((resolve, reject) => {
    https
      .get(url, options, (response) => {
        body(response)
          .then(resolve, reject)
          .finally(() => response.destroy());
      })
      .on("error", reject);
  });
}

export function webReader(approve) {
  const pages = new Map();
  return async (input, signal) => {
    try {
      const url = target(input);
      if (pages.has(url.href)) return { output: pages.get(url.href) };
      if (pages.size >= 16) refuse("16 cached pages; restart srt for more");
      signal.throwIfAborted();
      await approve(prompt(url), signal);
      signal.throwIfAborted();
      const output = await download(url, signal);
      pages.set(url.href, output);
      return { output };
    } catch (error) {
      if (error instanceof RemoteError) throw error;
      refuse("cannot read URL; expected public HTTPS and UTF-8 text");
    }
  };
}
