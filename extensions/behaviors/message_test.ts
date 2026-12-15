import {
  assert,
  assertEquals,
  assertObjectMatch,
  assertRejects,
} from "jsr:@std/assert@1.0.19";
import { z } from "npm:zod@4.6.7";
import { createModelTestContext } from "jsr:@swamp-club/swamp-testing@0.20261211.92";
import {
  type FakeGotify,
  fakeGotify,
  type FakeMessage,
  gotifyError,
  messageAnswers,
  type SeenRequest,
} from "./_lib/fake_gotify.ts";
import { GotifyError } from "./_lib/http.ts";
import { behavior } from "./message.ts";
import { withEnv } from "./_lib/with_env.ts";

/** The message the fake server answers a send with, as Gotify 3.1.1 does. */
const STORED = {
  id: 2,
  appid: 1,
  message: "**hi**",
  title: "T",
  priority: 8,
  extras: { "client::display": { contentType: "text/markdown" } },
  date: "2026-12-14T21:43:52.75000252Z",
};

/** Runs `send` against a fake server with the given arguments. */
function send(
  gotify: FakeGotify,
  args: Record<string, unknown>,
  globalArguments: Record<string, unknown> = {
    url: gotify.url,
    appToken: "app-token",
  },
) {
  const test = createModelTestContext({
    globalArgs: behavior.globalArguments.parse(globalArguments),
    methodName: "send",
  });
  const run = () =>
    behavior.methods.send.execute(
      behavior.methods.send.arguments.parse(args),
      test.context,
    );
  return { test, run };
}

Deno.test("send posts the message with the application token and writes what the server returned", async () => {
  const gotify = fakeGotify(() => Response.json(STORED));
  try {
    const { test, run } = send(gotify, {
      message: "**hi**",
      title: "T",
      priority: 8,
      markdown: true,
    });

    const result = await run();

    assertEquals(gotify.seen, [{
      method: "POST",
      path: "/message",
      key: "app-token",
      body: {
        message: "**hi**",
        title: "T",
        priority: 8,
        extras: { "client::display": { contentType: "text/markdown" } },
      },
    }]);
    const written = test.getWrittenResources();
    assertEquals(written.length, 1);
    assertEquals(written[0].specName, "message");
    assertEquals(written[0].name, "sent");
    assertEquals(written[0].data, STORED);
    assertEquals(result.dataHandles.length, 1);
  } finally {
    await gotify.close();
  }
});

Deno.test("send with only a message leaves title, priority and extras to the server", async () => {
  const gotify = fakeGotify(() =>
    Response.json({
      id: 1,
      appid: 1,
      message: "hi",
      title: "app",
      priority: 0,
      date: "2026-12-14T21:43:52.75000252Z",
    })
  );
  try {
    const { run } = send(gotify, { message: "hi" });

    await run();

    assertEquals(gotify.seen[0].body, { message: "hi" });
  } finally {
    await gotify.close();
  }
});

Deno.test("send keeps a priority of 0 instead of leaving it out", async () => {
  const gotify = fakeGotify(() => Response.json(STORED));
  try {
    const { run } = send(gotify, { message: "hi", priority: 0 });

    await run();

    assertEquals(gotify.seen[0].body, { message: "hi", priority: 0 });
  } finally {
    await gotify.close();
  }
});

Deno.test("a trailing slash or a sub-path in the url is tolerated", async () => {
  const gotify = fakeGotify(() => Response.json(STORED));
  try {
    for (const suffix of ["/", "//", "/gotify", "/gotify/"]) {
      const { run } = send(gotify, { message: "hi" }, {
        url: gotify.url + suffix,
        appToken: "app-token",
      });
      await run();
    }

    assertEquals(gotify.seen.map((one) => one.path), [
      "/message",
      "/message",
      "/gotify/message",
      "/gotify/message",
    ]);
  } finally {
    await gotify.close();
  }
});

for (
  const [status, description] of [
    [400, "Field 'message' is required"],
    [401, "you need to provide a valid access token"],
    [403, "you are not allowed to access this api"],
    [404, "page not found"],
  ] as const
) {
  Deno.test(`a request the server refuses with ${status} fails with the status and the server's reason, and writes nothing`, async () => {
    const gotify = fakeGotify(() => gotifyError(status, description));
    try {
      const { test, run } = send(gotify, { message: "hi" });

      const error = await assertRejects(run, GotifyError);

      assertEquals(error.status, status);
      assertEquals(
        error.message,
        `Gotify answered HTTP ${status}: ${description}`,
      );
      assertEquals(test.getWrittenResources(), []);
    } finally {
      await gotify.close();
    }
  });
}

Deno.test("a refusal that is not Gotify's JSON still carries the status", async () => {
  const gotify = fakeGotify(() =>
    new Response("<html>Bad Gateway</html>", { status: 502 })
  );
  try {
    const { run } = send(gotify, { message: "hi" });

    const error = await assertRejects(run, GotifyError);

    assertEquals(error.status, 502);
    assertEquals(
      error.message,
      "Gotify answered HTTP 502: <html>Bad Gateway</html>",
    );
  } finally {
    await gotify.close();
  }
});

Deno.test("url and appToken fall back to GOTIFY_URL and GOTIFY_APP_TOKEN", async () => {
  const gotify = fakeGotify(() => Response.json(STORED));
  try {
    await withEnv(
      { GOTIFY_URL: `${gotify.url}/gotify/`, GOTIFY_APP_TOKEN: "env-token" },
      async () => {
        await send(gotify, { message: "hi" }, {}).run();
      },
    );

    assertEquals(gotify.seen.map((one) => [one.path, one.key]), [
      ["/gotify/message", "env-token"],
    ]);
  } finally {
    await gotify.close();
  }
});

Deno.test("url and appToken given as arguments override the environment", async () => {
  const gotify = fakeGotify(() => Response.json(STORED));
  try {
    await withEnv(
      { GOTIFY_URL: `${gotify.url}/wrong`, GOTIFY_APP_TOKEN: "env-token" },
      async () => {
        await send(gotify, { message: "hi" }).run();
      },
    );

    assertEquals(gotify.seen.map((one) => [one.path, one.key]), [
      ["/message", "app-token"],
    ]);
  } finally {
    await gotify.close();
  }
});

const WITHOUT_TOKEN: Record<string, string>[] = [{}, { GOTIFY_APP_TOKEN: "" }];
for (const variables of WITHOUT_TOKEN) {
  Deno.test(`send without an application token is refused before any request, with ${JSON.stringify(variables)} in the environment`, async () => {
    const gotify = fakeGotify(() => Response.json(STORED));
    try {
      await withEnv(variables, async () => {
        const { test, run } = send(gotify, { message: "hi" }, {
          url: gotify.url,
        });

        await assertRejects(
          run,
          Error,
          "appToken is not set: give the appToken global argument or set the GOTIFY_APP_TOKEN environment variable",
        );

        assertEquals(test.getWrittenResources(), []);
      });
      assertEquals(gotify.seen, []);
    } finally {
      await gotify.close();
    }
  });
}

Deno.test("send without a url is refused with the argument and the variable named", async () => {
  const gotify = fakeGotify(() => Response.json(STORED));
  try {
    await withEnv({}, async () => {
      await assertRejects(
        send(gotify, { message: "hi" }, { appToken: "app-token" }).run,
        Error,
        "url is not set: give the url global argument or set the GOTIFY_URL environment variable",
      );
    });
    assertEquals(gotify.seen, []);
  } finally {
    await gotify.close();
  }
});

Deno.test("a redirect is refused, so the token never travels to another server", async () => {
  const other = fakeGotify(() => Response.json(STORED));
  const gotify = fakeGotify(() =>
    new Response(null, {
      status: 307,
      headers: { Location: `${other.url}/message` },
    })
  );
  try {
    const { run } = send(gotify, { message: "hi" });

    const error = await assertRejects(run, GotifyError);

    assertEquals(error.status, 307);
    assertEquals(other.seen, []);
  } finally {
    await gotify.close();
    await other.close();
  }
});

Deno.test("a success answer that is not JSON fails with the status and what was answered", async () => {
  const gotify = fakeGotify(() => new Response("<html>Welcome</html>"));
  try {
    const { test, run } = send(gotify, { message: "hi" });

    await assertRejects(
      run,
      GotifyError,
      "Gotify answered HTTP 200: not JSON, is the url right? <html>Welcome</html>",
    );

    assertEquals(test.getWrittenResources(), []);
  } finally {
    await gotify.close();
  }
});

for (const bad of ["\n", "\r\n", "\0", " ", "\u20ac", "\x7f"]) {
  Deno.test(`a token with ${JSON.stringify(bad)} inside is refused before any request, and the error does not show it`, async () => {
    for (
      const [method, setting, variable] of [
        ["send", "appToken", "GOTIFY_APP_TOKEN"],
        ["list", "clientToken", "GOTIFY_CLIENT_TOKEN"],
      ] as const
    ) {
      const { error, seen } = await manage(method, {
        args: method === "send" ? { message: "hi" } : {},
        globals: { [setting]: `first${bad}second` },
      });

      assertEquals(
        error?.message,
        `${setting} holds a character that no token has, such as a space or ` +
          `a line break: check the ${setting} global argument or the ` +
          `${variable} environment variable`,
      );
      assertEquals(seen, []);
    }
  });
}

Deno.test("whitespace around a token and the url is dropped", async () => {
  const gotify = fakeGotify(() => Response.json(STORED));
  try {
    const { run } = send(gotify, { message: "hi" }, {
      url: ` ${gotify.url}/\n`,
      appToken: " app-token\r\n",
    });

    await run();

    assertEquals(gotify.seen[0].key, "app-token");
    assertEquals(gotify.seen[0].path, "/message");
  } finally {
    await gotify.close();
  }
});

Deno.test("a token of only whitespace counts as not set", async () => {
  await withEnv({}, async () => {
    const { error, seen } = await manage("list", {
      globals: { clientToken: " \n" },
    });

    assert(error?.message.startsWith("clientToken is not set"));
    assertEquals(seen, []);
  });
});

Deno.test("an answer that repeats the token does not bring it into the error", async () => {
  // Such as a debugging proxy that shows the headers it was sent.
  const echo = "X-Gotify-Key: client-token. ".repeat(20);
  for (
    const answer of [
      () => new Response(echo, { status: 502 }),
      () => new Response(echo),
      () => gotifyError(400, echo),
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://gotify.example.net/?t=client-token" },
        }),
    ]
  ) {
    const { error } = await manage("list", { answer });

    assert(error instanceof GotifyError);
    assert(!error.message.includes("client-tok"), error.message);
  }
});

Deno.test("both tokens are marked sensitive", () => {
  const { properties } = z.toJSONSchema(behavior.globalArguments);
  for (const token of ["appToken", "clientToken"]) {
    assertObjectMatch(properties?.[token] as Record<string, unknown>, {
      sensitive: true,
    });
  }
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

/** Messages of application 1, which the instance under test is for, and 2. */
const mixed = (): FakeMessage[] => [
  message(1, 1),
  message(2, 2),
  message(3, 1),
  message(4, 2),
  message(5, 1),
];

/** What a scenario gives to the method it runs. */
interface Scenario {
  /** Messages on the server; changed in place. */
  messages?: FakeMessage[];
  /** Replaces the server's answers. */
  answer?: (request: SeenRequest) => Response;
  /** Arguments of the method. */
  args?: Record<string, unknown>;
  /** Global arguments, over a url, both tokens and application 1. */
  globals?: Record<string, unknown>;
}

/** Runs one method against a fake server and reports all it did. */
async function manage(
  method: "send" | "list" | "delete" | "deleteAll",
  scenario: Scenario = {},
) {
  const messages = scenario.messages ?? mixed();
  const gotify = fakeGotify(
    scenario.answer ?? messageAnswers(messages, [1, 2]),
  );
  try {
    const test = createModelTestContext({
      globalArgs: behavior.globalArguments.parse({
        url: gotify.url,
        appToken: "app-token",
        clientToken: "client-token",
        applicationId: 1,
        ...scenario.globals,
      }),
      methodName: method,
    });
    const { arguments: schema, execute } = behavior.methods[method];
    let error: Error | undefined;
    let handles = 0;
    try {
      const result = await execute(
        // Each schema yields what its own method takes.
        schema.parse(scenario.args ?? {}) as never,
        test.context,
      );
      handles = result.dataHandles.length;
    } catch (caught) {
      error = caught as Error;
    }
    return {
      error,
      handles,
      messages,
      seen: gotify.seen,
      infos: test.getLogsByLevel("info"),
      calls: gotify.seen.map((one) => `${one.method} ${one.path}`),
      written: test.getWrittenResources().map((
        { specName, name, data },
      ) => ({ specName, name, data })),
    };
  } finally {
    await gotify.close();
  }
}

Deno.test("list writes one item per message of the application, newest first, with the client token", async () => {
  const { error, handles, seen, written } = await manage("list");

  assertEquals(error, undefined);
  assertEquals(seen, [{
    method: "GET",
    path: "/application/1/message?limit=100",
    key: "client-token",
    body: null,
  }]);
  assertEquals(written, [
    { specName: "message", name: "item-5", data: message(5, 1) },
    { specName: "message", name: "item-3", data: message(3, 1) },
    { specName: "message", name: "item-1", data: message(1, 1) },
  ]);
  assertEquals(handles, 3);
});

/** `count` messages of application 1. */
const many = (count: number) =>
  Array.from({ length: count }, (_, index) => message(index + 1, 1));

Deno.test("list takes the newest 100 messages when no limit is given", async () => {
  const { written } = await manage("list", { messages: many(150) });

  assertEquals(written.length, 100);
  assertEquals(written[0].name, "item-150");
  assertEquals(written[99].name, "item-51");
});

Deno.test("list with a limit over 200 asks for more pages until it has enough", async () => {
  const { calls, written } = await manage("list", {
    messages: many(600),
    args: { limit: 450 },
  });

  assertEquals(calls, [
    "GET /application/1/message?limit=200",
    "GET /application/1/message?limit=200&since=401",
    "GET /application/1/message?limit=50&since=201",
  ]);
  assertEquals(new Set(written.map((one) => one.name)).size, 450);
  assertEquals(written[449].name, "item-151");
});

Deno.test("list stops when the server has no more messages", async () => {
  const { calls, written } = await manage("list", {
    messages: many(200),
    args: { limit: 1000 },
  });

  assertEquals(calls, ["GET /application/1/message?limit=200"]);
  assertEquals(written.length, 200);
});

Deno.test("list says when it stopped at the limit while the server had more", async () => {
  const stopped = "Stopped at the limit of {limit}: there are older messages";
  for (
    const [count, limit, expected] of [
      [150, 100, true],
      [450, 400, true],
      [100, 100, false],
      [400, 400, false],
      [3, 100, false],
    ] as const
  ) {
    const { infos } = await manage("list", {
      messages: many(count),
      args: { limit },
    });

    const said = infos.filter((one) => one.message === stopped);
    assertEquals(said.length, expected ? 1 : 0, `${count} over ${limit}`);
    if (expected) assertEquals(said[0].args, [{ limit }]);
  }
});

Deno.test("list that fails on a later page writes nothing", async () => {
  const messages = many(300);
  const answers = messageAnswers(messages, [1]);
  const { error, written } = await manage("list", {
    args: { limit: 300 },
    answer: (request) =>
      request.path.includes("since")
        ? gotifyError(401, "because")
        : answers(request),
  });

  assert(error instanceof GotifyError);
  assertEquals(written, []);
});

Deno.test("list of an application without messages writes nothing and succeeds", async () => {
  const { error, written } = await manage("list", { messages: [] });

  assertEquals(error, undefined);
  assertEquals(written, []);
});

for (const limit of [0, -1, 1.5]) {
  Deno.test(`list refuses a limit of ${limit} before any request`, async () => {
    const { error, seen } = await manage("list", { args: { limit } });

    assert(error instanceof z.ZodError);
    assertEquals(seen, []);
  });
}

/** Ids of the messages left on the server. */
const ids = (messages: FakeMessage[]) => messages.map((one) => one.id);

Deno.test("delete removes one message with the client token and replaces its text by a tombstone", async () => {
  const { error, calls, handles, messages, seen, written } = await manage(
    "delete",
    { args: { id: 3 } },
  );

  assertEquals(error, undefined);
  assertEquals(ids(messages), [1, 2, 4, 5]);
  assertEquals(calls, [
    "GET /application/1/message?limit=1&since=4",
    "DELETE /message/3",
  ]);
  assertEquals(new Set(seen.map((one) => one.key)), new Set(["client-token"]));
  assertEquals(written.length, 1);
  const { specName, name, data } = written[0];
  assertEquals([specName, name], ["message", "item-3"]);
  assertEquals(Object.keys(data).sort(), ["deletedAt", "id", "status"]);
  assertEquals([data.id, data.status], [3, "deleted"]);
  assert(!Number.isNaN(Date.parse(data.deletedAt as string)));
  assertEquals(handles, 1);
});

Deno.test("delete refuses a message of another application and leaves it on the server", async () => {
  const { error, calls, messages, written } = await manage("delete", {
    args: { id: 4 },
  });

  assertEquals(
    error?.message,
    "message 4 belongs to application 2, not to application 1: nothing was " +
      "deleted",
  );
  assertEquals(ids(messages), [1, 2, 3, 4, 5]);
  assertEquals(calls.filter((one) => one.startsWith("DELETE")), []);
  assertEquals(written, []);
});

Deno.test("delete of a message that is already gone succeeds without deleting anything", async () => {
  const { error, calls, messages, written } = await manage("delete", {
    args: { id: 99 },
  });

  assertEquals(error, undefined);
  assertEquals(ids(messages), [1, 2, 3, 4, 5]);
  assertEquals(calls.filter((one) => one.startsWith("DELETE")), []);
  assertEquals(written.length, 1);
  assertEquals(written[0].name, "item-99");
  assertEquals(written[0].data.status, "not_found");
});

Deno.test("delete of a message that goes just before the request succeeds", async () => {
  const messages = mixed();
  const answers = messageAnswers(messages, [1, 2]);
  const { error, written } = await manage("delete", {
    args: { id: 5 },
    answer: (request) => {
      if (request.method === "DELETE") messages.pop();
      return answers(request);
    },
  });

  assertEquals(error, undefined);
  assertEquals(written[0].data.status, "not_found");
});

Deno.test("delete does not take a 404 for already gone when the message is still there", async () => {
  const answers = messageAnswers(mixed(), [1, 2]);
  const { error, written } = await manage("delete", {
    args: { id: 5 },
    answer: (request) =>
      request.method === "DELETE"
        ? gotifyError(404, "because")
        : answers(request),
  });

  assert(error instanceof GotifyError);
  assertEquals(error.status, 404);
  assertEquals(written, []);
});

Deno.test("deleteAll removes the messages of its application and of no other, and records that", async () => {
  const { error, handles, messages, seen, written } = await manage("deleteAll");

  assertEquals(error, undefined);
  assertEquals(ids(messages), [2, 4]);
  assertEquals(seen, [{
    method: "DELETE",
    path: "/application/1/message",
    key: "client-token",
    body: null,
  }]);
  assertEquals(written.length, 1);
  const { specName, name, data } = written[0];
  assertEquals([specName, name], ["cleared", "cleared"]);
  assertEquals(Object.keys(data).sort(), ["applicationId", "deletedAt"]);
  assertEquals(data.applicationId, 1);
  assertEquals(handles, 1);
});

for (const method of ["delete", "deleteAll"] as const) {
  Deno.test(`${method} is not of kind delete, which would mark all data of the instance as deleted`, () => {
    assertEquals(behavior.methods[method].kind, "action");
  });
}

for (const method of ["list", "delete", "deleteAll"] as const) {
  const args = method === "delete" ? { id: 5 } : {};

  for (const status of [400, 401, 403, 404]) {
    Deno.test(`${method} refused with ${status} fails with the status and writes nothing`, async () => {
      const { error, written } = await manage(method, {
        args,
        answer: () => gotifyError(status, "because"),
      });

      assert(error instanceof GotifyError);
      assertEquals(error.message, `Gotify answered HTTP ${status}: because`);
      assertEquals(written, []);
    });
  }

  Deno.test(`${method} without a client token is refused before any request, also with an application token`, async () => {
    await withEnv({ GOTIFY_APP_TOKEN: "env-app-token" }, async () => {
      const { error, seen } = await manage(method, {
        args,
        globals: { clientToken: undefined },
      });

      assertEquals(
        error?.message,
        "clientToken is not set: give the clientToken global argument or " +
          "set the GOTIFY_CLIENT_TOKEN environment variable",
      );
      assertEquals(seen, []);
    });
  });

  Deno.test(`${method} without an applicationId is refused before any request`, async () => {
    const { error, seen } = await manage(method, {
      args,
      globals: { applicationId: undefined },
    });

    assertEquals(
      error?.message,
      "applicationId is not set: give the applicationId global argument",
    );
    assertEquals(seen, []);
  });

  Deno.test(`${method} takes the client token from GOTIFY_CLIENT_TOKEN and needs no application token`, async () => {
    await withEnv({ GOTIFY_CLIENT_TOKEN: "env-client-token" }, async () => {
      const { error, seen } = await manage(method, {
        args,
        globals: { appToken: undefined, clientToken: undefined },
      });

      assertEquals(error, undefined);
      assertEquals(
        new Set(seen.map((one) => one.key)),
        new Set(["env-client-token"]),
      );
    });
  });
}

Deno.test("send does not take the client token in place of the application token", async () => {
  await withEnv({ GOTIFY_CLIENT_TOKEN: "env-client-token" }, async () => {
    const gotify = fakeGotify(() => Response.json(STORED));
    try {
      await assertRejects(
        send(gotify, { message: "hi" }, {
          url: gotify.url,
          clientToken: "client-token",
          applicationId: 1,
        }).run,
        Error,
        "appToken is not set",
      );
      assertEquals(gotify.seen, []);
    } finally {
      await gotify.close();
    }
  });
});

Deno.test("the text of a message is kept for 7 days, also in old versions", () => {
  const { lifetime, garbageCollection } = behavior.resources.message;
  assertEquals([lifetime, garbageCollection], ["7d", "7d"]);
});
