// The one error type of the brain store, and its five codes:
//
//   disabled     Brain is not enabled for this checkout.
//   denied       A trusted setting forbids the operation, or the scope cannot be verified.
//   unavailable  A prerequisite is missing or unreachable.
//   invalid      The caller's input is malformed, or names no record of this project.
//   conflict     The state of the store forbids the write, or a stored document fails verification.
//
// A front end prints `message` as it is, so a message never holds a token, a header value, URL
// userinfo, an origin URL, or a response body.
export class BrainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BrainError";
    this.code = code;
  }
}

export const disabled = (message) => new BrainError("disabled", message);
export const denied = (message) => new BrainError("denied", message);
export const unavailable = (message) => new BrainError("unavailable", message);
export const invalid = (message) => new BrainError("invalid", message);
export const conflict = (message) => new BrainError("conflict", message);

// What a front end reports for any error. An unexpected error may quote the data it was
// handling, so only its class is kept.
export const contain = (error) =>
  error instanceof BrainError ? error : unavailable(`Unexpected failure (${error?.name ?? "unknown"}).`);
