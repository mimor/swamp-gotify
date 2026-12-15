/**
 * The HTTP client every `@mimor/gotify` type shares. This is the only file
 * that calls `fetch`.
 *
 * @module
 */

/** A server and the token to present to it, if any. */
export interface Target {
  /** Base URL of the Gotify server. */
  url: string;
  /** The token, sent in the `X-Gotify-Key` header. None is sent without it. */
  token?: string;
}

/** What a request may carry besides its method and path. */
export interface RequestOptions {
  /** Sent as the JSON body when given. */
  body?: unknown;
  /** Aborts the request when it fires. */
  signal?: AbortSignal;
}

/**
 * The value of a connection setting: the global argument when given, else the
 * environment variable, without surrounding whitespace. An empty one counts as
 * not given. Throws when neither is there, naming both, so a method fails
 * before any request.
 */
export function setting(
  argument: string,
  value: string | undefined,
  variable: string,
): string {
  const found = value?.trim() || Deno.env.get(variable)?.trim();
  if (!found) {
    throw new Error(
      `${argument} is not set: give the ${argument} global argument or set ` +
        `the ${variable} environment variable`,
    );
  }
  return found;
}

/**
 * The value of a {@link setting} that holds a token. Throws when it cannot be
 * one. `fetch` refuses most of those too, but quotes the value in its error.
 */
export function tokenSetting(
  argument: string,
  value: string | undefined,
  variable: string,
): string {
  const found = setting(argument, value, variable);
  if (!/^[\x21-\x7e]+$/.test(found)) {
    throw new Error(
      `${argument} holds a character that no token has, such as a space or ` +
        `a line break: check the ${argument} global argument or the ` +
        `${variable} environment variable`,
    );
  }
  return found;
}

/** The server without a token. Throws when the url is not set. */
export function server({ url }: { url?: string }): Target {
  return { url: setting("url", url, "GOTIFY_URL") };
}

/** The server and the client token. Throws when either is not usable. */
export function connection(
  { url, clientToken }: { url?: string; clientToken?: string },
): Target {
  return {
    ...server({ url }),
    token: tokenSetting("clientToken", clientToken, "GOTIFY_CLIENT_TOKEN"),
  };
}

/** An answer of the Gotify server that is not a usable success. */
export class GotifyError extends Error {
  /** The HTTP status the server answered with. */
  readonly status: number;
  /** Why, in the server's own words where it gave any. */
  readonly reason: string;
  /** The whole body of the answer, the token left out; empty when none. */
  readonly body: string;

  /** Builds the error from the status, the server's reason and the body. */
  constructor(status: number, reason: string, body = "") {
    super(`Gotify answered HTTP ${status}: ${reason}`);
    this.name = "GotifyError";
    this.status = status;
    this.reason = reason;
    this.body = body;
  }
}

/** Longest part of a non-JSON body that is quoted in an error. */
const MAX_REASON_LENGTH = 300;

/** The reason in an error answer: `errorDescription`, else the raw body. */
function reasonOf(text: string): string {
  try {
    const description = JSON.parse(text)?.errorDescription;
    if (typeof description === "string" && description !== "") {
      return description;
    }
  } catch {
    // Not JSON: a proxy or a wrong server answered. Quote what it said.
  }
  return quote(text) || "no reason given";
}

/** The start of a body that is not Gotify's JSON, short enough to quote. */
function quote(text: string): string {
  return text.trim().slice(0, MAX_REASON_LENGTH);
}

/**
 * Sends one request to the Gotify server and returns the parsed JSON answer,
 * or `null` when the answer has no body. `path` starts with a slash and is
 * appended to the base URL, of which trailing slashes are dropped. Throws a
 * {@link GotifyError} for any answer outside the 2xx range, redirects included,
 * and for a success that is not JSON. The token is left out of what it quotes.
 */
export async function request(
  target: Target,
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<unknown> {
  const { body, signal } = options;
  const { token } = target;
  const response = await fetch(target.url.replace(/\/+$/, "") + path, {
    method,
    headers: {
      ...(token === undefined ? {} : { "X-Gotify-Key": token }),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    // `fetch` would carry X-Gotify-Key along to whatever host a redirect names.
    redirect: "manual",
  });
  // Always read the body, also of an error, so the connection is released.
  const text = await response.text();
  const { ok, status, headers } = response;
  const hide = (answer: string) =>
    token === undefined ? answer : answer.replaceAll(token, "[token]");
  const location = headers.get("Location");
  if (status >= 300 && status < 400 && location !== null) {
    throw new GotifyError(
      status,
      `redirects are not followed, set url to the final address (${
        hide(location)
      })`,
    );
  }
  if (!ok) throw new GotifyError(status, reasonOf(hide(text)), hide(text));
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new GotifyError(
      status,
      `not JSON, is the url right? ${quote(hide(text))}`,
    );
  }
}
