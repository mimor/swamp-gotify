/**
 * Test support: a Gotify server played by `Deno.serve` on a free local port.
 * No test of this extension talks to a real server.
 *
 * @module
 */

/** One request the fake server received. */
export interface SeenRequest {
  /** HTTP method, upper case. */
  method: string;
  /** Path and query string, as the server received them. */
  path: string;
  /** Value of the `X-Gotify-Key` header, `null` when absent. */
  key: string | null;
  /** The parsed JSON body, `null` when the request had none. */
  body: unknown;
}

/** A running fake server. Always `close()` it, in a `finally`. */
export interface FakeGotify {
  /** Base URL of the fake, without a trailing slash. */
  url: string;
  /** Every request received so far, oldest first. */
  seen: SeenRequest[];
  /** Stops the server and waits until it is gone. */
  close: () => Promise<void>;
}

/** Starts a fake Gotify; `answer` decides the response to each request. */
export function fakeGotify(
  answer: (request: SeenRequest) => Response,
): FakeGotify {
  const seen: SeenRequest[] = [];
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    async (request) => {
      const text = await request.text();
      const url = new URL(request.url);
      const one: SeenRequest = {
        method: request.method,
        path: url.pathname + url.search,
        key: request.headers.get("X-Gotify-Key"),
        body: text === "" ? null : JSON.parse(text),
      };
      seen.push(one);
      return answer(one);
    },
  );
  return {
    url: `http://127.0.0.1:${server.addr.port}`,
    seen,
    close: () => server.shutdown(),
  };
}

/** An error answer in the shape every Gotify error has. */
export function gotifyError(status: number, description: string): Response {
  const names: Record<number, string> = {
    400: "Bad Request",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
  };
  return Response.json({
    error: names[status] ?? "Error",
    errorCode: status,
    errorDescription: description,
  }, { status });
}

/** An application or client as the fake server holds it. */
export interface FakeObject {
  /** Identifier on the server. */
  id: number;
  /** Any other field of the object. */
  [field: string]: unknown;
}

/**
 * The answers Gotify 3.1.1 gives on `/application` or `/client`, over
 * `objects`, which it changes in place. As on the real server, the create and
 * update answers carry a token and a list does not, an update resets what is
 * left out of an application but not of a client, and a delete needs an
 * elevated client, which `elevated` plays.
 */
export function objectAnswers(
  path: string,
  objects: FakeObject[],
  elevated = true,
): (request: SeenRequest) => Response {
  const noun = path.slice(1);
  const defaults = noun === "client"
    ? { expiresAfterInactivitySeconds: 0 }
    : { description: "", defaultPriority: 0 };
  return ({ method, path: asked, body }) => {
    const fields = body as Record<string, unknown>;
    if (asked === path && method === "GET") return Response.json(objects);
    if (asked === path && method === "POST") {
      const id = Math.max(0, ...objects.map((one) => one.id)) + 1;
      objects.push({ id, ...defaults, ...fields });
      return Response.json({ ...objects.at(-1), token: `${noun}-${id}-token` });
    }
    const id = Number(asked.slice(path.length + 1));
    if (asked !== `${path}/${id}` || !["PUT", "DELETE"].includes(method)) {
      return gotifyError(404, "page not found");
    }
    if (method === "DELETE" && !elevated) {
      return gotifyError(
        403,
        "session not elevated, use basic auth or call /client:elevate",
      );
    }
    const index = objects.findIndex((one) => one.id === id);
    if (index < 0) {
      return gotifyError(404, `${noun} with id ${id} doesn't exists`);
    }
    if (method === "DELETE") {
      objects.splice(index, 1);
      return new Response(null);
    }
    const kept = noun === "client" ? objects[index] : { id, ...defaults };
    objects[index] = { ...kept, ...fields };
    return Response.json({ ...objects[index], token: `${noun}-${id}-public` });
  };
}

/** A message as the fake server holds it. */
export interface FakeMessage {
  /** Identifier on the server, rising over all applications. */
  id: number;
  /** Identifier of the application that sent it. */
  appid: number;
  /** Any other field of the message. */
  [field: string]: unknown;
}

/**
 * The answers Gotify 3.1.1 gives to the calls that read and delete messages,
 * over `messages`, which it changes in place. As on the real server, a list is
 * newest first and at most 200 long, and the delete of one message does not
 * look at its application. Every application in `applications` exists.
 */
export function messageAnswers(
  messages: FakeMessage[],
  applications: number[],
): (request: SeenRequest) => Response {
  const list = (found: FakeMessage[], query: URLSearchParams) => {
    const limit = Number(query.get("limit") ?? 100);
    const since = Number(query.get("since") ?? 0);
    if (limit < 1) {
      return gotifyError(400, "Field 'limit' must be more or equal to 1");
    }
    if (limit > 200) {
      return gotifyError(400, "Field 'limit' must be less or equal to 200");
    }
    const older = found
      .filter((one) => since === 0 || one.id < since)
      .sort((a, b) => b.id - a.id);
    const page = older.slice(0, limit);
    const more = older.length > page.length;
    return Response.json({
      paging: {
        ...(more ? { next: "/not/to/be/followed" } : {}),
        size: page.length,
        since: more ? page.at(-1)?.id : 0,
        limit,
      },
      messages: page,
    });
  };
  return ({ method, path }) => {
    const { pathname, searchParams } = new URL(path, "http://fake");
    if (method === "GET" && pathname === "/message") {
      return list(messages, searchParams);
    }
    const one = pathname.match(/^\/message\/(\d+)$/);
    if (method === "DELETE" && one) {
      const index = messages.findIndex(({ id }) => id === Number(one[1]));
      if (index < 0) return gotifyError(404, "message does not exist");
      messages.splice(index, 1);
      return new Response(null);
    }
    const all = pathname.match(/^\/application\/(\d+)\/message$/);
    if (!all || !["GET", "DELETE"].includes(method)) {
      return gotifyError(404, "page not found");
    }
    const appid = Number(all[1]);
    if (!applications.includes(appid)) {
      return gotifyError(404, "application does not exist");
    }
    if (method === "GET") {
      return list(messages.filter((m) => m.appid === appid), searchParams);
    }
    const kept = messages.filter((m) => m.appid !== appid);
    messages.splice(0, messages.length, ...kept);
    return new Response(null);
  };
}

/** The version the fake server reports, in the shape Gotify 3.1.1 has. */
export const FAKE_VERSION = {
  version: "3.1.1",
  commit: "0123456789abcdef",
  buildDate: "2026-11-30T12:00:00Z",
};

/**
 * The answers Gotify 3.1.1 gives to the calls about the server as a whole:
 * its version, its health, and deleting every message, over `messages`, which
 * it changes in place.
 */
export function serverAnswers(
  messages: FakeMessage[],
): (request: SeenRequest) => Response {
  return ({ method, path }) => {
    if (method === "GET" && path === "/version") {
      return Response.json(FAKE_VERSION);
    }
    if (method === "GET" && path === "/health") {
      return Response.json({ health: "green", database: "green" });
    }
    if (method === "DELETE" && path === "/message") {
      messages.splice(0, messages.length);
      return new Response(null);
    }
    return gotifyError(404, "page not found");
  };
}
