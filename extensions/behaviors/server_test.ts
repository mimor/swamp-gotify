import {
  assert,
  assertEquals,
  assertObjectMatch,
} from "jsr:@std/assert@1.0.19";
import { z } from "npm:zod@4.6.7";
import { createModelTestContext } from "jsr:@swamp-club/swamp-testing@0.20261211.92";
import {
  FAKE_VERSION,
  fakeGotify,
  type FakeMessage,
  gotifyError,
  type SeenRequest,
  serverAnswers,
} from "./_lib/fake_gotify.ts";
import { GotifyError } from "./_lib/http.ts";
import { behavior } from "./server.ts";
import { withEnv } from "./_lib/with_env.ts";

/** What a scenario gives to the method it runs. */
interface Scenario {
  /** Messages on the server; changed in place. */
  messages?: FakeMessage[];
  /** Replaces the server's answers. */
  answer?: (request: SeenRequest) => Response;
  /** Global arguments, over a url and a client token. */
  globals?: Record<string, unknown>;
}

/** Runs one method against a fake server and reports all it did. */
async function run(
  method: "status" | "deleteAllMessages",
  scenario: Scenario = {},
) {
  const messages = scenario.messages ?? [];
  const gotify = fakeGotify(scenario.answer ?? serverAnswers(messages));
  try {
    const test = createModelTestContext({
      globalArgs: behavior.globalArguments.parse({
        url: gotify.url,
        clientToken: "client-token",
        ...scenario.globals,
      }),
      methodName: method,
    });
    const { arguments: schema, execute } = behavior.methods[method];
    let error: Error | undefined;
    let handles = 0;
    try {
      const result = await execute(schema.parse({}), test.context);
      handles = result.dataHandles.length;
    } catch (caught) {
      error = caught as Error;
    }
    return {
      error,
      handles,
      messages,
      seen: gotify.seen,
      warnings: test.getLogsByLevel("warning"),
      written: test.getWrittenResources().map((
        { specName, name, data },
      ) => ({ specName, name, data })),
    };
  } finally {
    await gotify.close();
  }
}

/** The fake server's answers, but `health` to the health check. */
const healthAnswer = (health: Response) => (request: SeenRequest) =>
  request.path === "/health" ? health : serverAnswers([])(request);

Deno.test("status reads the version and the health without a token and writes them in one record", async () => {
  const { error, handles, seen, written } = await run("status");

  assertEquals(error, undefined);
  assertEquals(seen, [
    { method: "GET", path: "/version", key: null, body: null },
    { method: "GET", path: "/health", key: null, body: null },
  ]);
  assertEquals(written, [{
    specName: "status",
    name: "status",
    data: { ...FAKE_VERSION, health: "green", database: "green" },
  }]);
  assertEquals(handles, 1);
});

Deno.test("status needs no token at all", async () => {
  await withEnv({}, async () => {
    const { error, seen } = await run("status", {
      globals: { clientToken: undefined },
    });

    assertEquals(error, undefined);
    assertEquals(seen.map(({ key }) => key), [null, null]);
  });
});

/** A message on the server, as Gotify 3.1.1 returns it. */
const message = (id: number, appid: number): FakeMessage => ({
  id,
  appid,
  message: `text ${id}`,
  title: `application ${appid}`,
  priority: 0,
  date: "2026-12-14T21:43:52.75000252Z",
});

Deno.test("deleteAllMessages deletes the messages of every application with the client token, and records that", async () => {
  const { error, handles, messages, seen, written } = await run(
    "deleteAllMessages",
    { messages: [message(1, 1), message(2, 2), message(3, 3)] },
  );

  assertEquals(error, undefined);
  assertEquals(messages, []);
  assertEquals(seen, [{
    method: "DELETE",
    path: "/message",
    key: "client-token",
    body: null,
  }]);
  assertEquals(written.length, 1);
  const { specName, name, data } = written[0];
  assertEquals([specName, name], ["cleared", "cleared"]);
  assertEquals(Object.keys(data), ["deletedAt"]);
  assert(!Number.isNaN(Date.parse(data.deletedAt as string)));
  assertEquals(handles, 1);
});

Deno.test("deleteAllMessages is not of kind delete, which would mark all data of the instance as deleted", () => {
  assertEquals(behavior.methods.deleteAllMessages.kind, "action");
});

for (const method of ["status", "deleteAllMessages"] as const) {
  for (const status of [400, 401, 403, 404]) {
    Deno.test(`${method} refused with ${status} fails with the status and writes nothing`, async () => {
      const { error, written } = await run(method, {
        answer: () => gotifyError(status, "because"),
      });

      assert(error instanceof GotifyError);
      assertEquals(error.message, `Gotify answered HTTP ${status}: because`);
      assertEquals(written, []);
    });
  }

  Deno.test(`${method} without a url is refused before any request`, async () => {
    await withEnv({}, async () => {
      const { error, seen } = await run(method, {
        globals: { url: undefined },
      });

      assertEquals(
        error?.message,
        "url is not set: give the url global argument or set the GOTIFY_URL " +
          "environment variable",
      );
      assertEquals(seen, []);
    });
  });
}

Deno.test("status writes nothing when the health fails after the version was read", async () => {
  const { error, written } = await run("status", {
    answer: healthAnswer(gotifyError(401, "because")),
  });

  assert(error instanceof GotifyError);
  assertEquals(written, []);
});

Deno.test("deleteAllMessages without a client token is refused before any request", async () => {
  await withEnv({}, async () => {
    const { error, seen } = await run("deleteAllMessages", {
      globals: { clientToken: undefined },
    });

    assertEquals(
      error?.message,
      "clientToken is not set: give the clientToken global argument or set " +
        "the GOTIFY_CLIENT_TOKEN environment variable",
    );
    assertEquals(seen, []);
  });
});

Deno.test("deleteAllMessages takes the client token from GOTIFY_CLIENT_TOKEN", async () => {
  await withEnv({ GOTIFY_CLIENT_TOKEN: "env-client-token" }, async () => {
    const { error, seen } = await run("deleteAllMessages", {
      globals: { clientToken: undefined },
    });

    assertEquals(error, undefined);
    assertEquals(seen.map(({ key }) => key), ["env-client-token"]);
  });
});

Deno.test("status sends no token, also when GOTIFY_CLIENT_TOKEN is set", async () => {
  await withEnv({ GOTIFY_CLIENT_TOKEN: "env-client-token" }, async () => {
    const { error, seen } = await run("status", {
      globals: { clientToken: undefined },
    });

    assertEquals(error, undefined);
    assertEquals(seen.map(({ key }) => key), [null, null]);
  });
});

Deno.test("the client token is marked sensitive", () => {
  const { properties } = z.toJSONSchema(behavior.globalArguments);
  assertObjectMatch(properties?.clientToken as Record<string, unknown>, {
    sensitive: true,
  });
});

Deno.test("status of an unhealthy server records the health it reported over HTTP 500 and warns of it", async () => {
  const { error, handles, written, warnings } = await run("status", {
    answer: healthAnswer(
      Response.json({ health: "orange", database: "red" }, { status: 500 }),
    ),
  });

  assertEquals(error, undefined);
  assertEquals(written, [{
    specName: "status",
    name: "status",
    data: { ...FAKE_VERSION, health: "orange", database: "red" },
  }]);
  assertEquals(handles, 1);
  assertEquals(warnings.length, 1);
  assertEquals(warnings[0].args, [{
    version: FAKE_VERSION.version,
    health: "orange",
  }]);
});

Deno.test("status of a healthy server warns of nothing", async () => {
  const { warnings } = await run("status");

  assertEquals(warnings, []);
});

for (
  const [what, answer] of [
    [
      "HTTP 500 without a health",
      new Response("Internal Server Error", { status: 500 }),
    ],
    [
      "HTTP 500 with another JSON body",
      Response.json({ error: "boom" }, { status: 500 }),
    ],
    [
      "HTTP 503 with a health",
      Response.json({ health: "red", database: "red" }, { status: 503 }),
    ],
  ] as const
) {
  Deno.test(`status of a health check answered with ${what} fails and writes nothing`, async () => {
    const { error, written } = await run("status", {
      answer: healthAnswer(answer),
    });

    assert(error instanceof GotifyError);
    assertEquals(written, []);
  });
}
