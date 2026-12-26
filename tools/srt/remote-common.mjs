export class RemoteError extends Error {}

export function refuse(message) {
  throw new RemoteError(message);
}

// A narrow subset of check-ref-format; never accept revision syntax or options.
export function branch(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,199}$/.test(value)) refuse("invalid branch");
  const invalid = value
    .split("/")
    .some((part) => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock"));
  if (invalid || value.includes("..") || value.toUpperCase() === "HEAD") refuse("invalid branch");
  return value;
}
