import {
  assert,
  assertEquals,
  assertObjectMatch,
} from "jsr:@std/assert@1.0.19";
import { z } from "npm:zod@4.6.7";
import { createModelTestContext } from "jsr:@swamp-club/swamp-testing@0.20261211.92";
import { behavior } from "./client.ts";
import {
  fakeGotify,
  type FakeObject,
  gotifyError,
  objectAnswers,
  type SeenRequest,
} from "./_lib/fake_gotify.ts";
import { GotifyError } from "./_lib/http.ts";

type MethodName = keyof typeof behavior.methods & string;
type Stored = Record<string, Record<string, unknown>>;

const METHODS = Object.keys(behavior.methods) as MethodName[];

/** The record of client 7 as an earlier run stored it. */
const TRACKED = {
  id: 7,
  name: "phone",
  createdAt: "2026-12-14T21:43:52.673056748Z",
  lastUsed: null,
  expiresAfterInactivitySeconds: 3600,
  expiresAt: "2026-12-14T22:43:52.673056748Z",
};

/** Two clients on the server, neither made by the instance under test. */
const others = (): FakeObject[] => [
  { ...TRACKED },
  {
    id: 9,
    name: "phone",
    createdAt: "2026-12-14T21:50:00Z",
    lastUsed: "2026-12-14T21:55:00Z",
    elevatedUntil: "2026-12-14T22:05:00Z",
    expiresAfterInactivitySeconds: 0,
  },
];

/** What a scenario gives to the method it runs. */
interface Scenario {
  /** Clients on the server; changed in place. */
  objects?: FakeObject[];
  /** Whether the client behind the token is elevated. */
  elevated?: boolean;
  /** Replaces the server's answers. */
  answer?: (request: SeenRequest) => Response;
  /** What the instance has stored before the run. */
  stored?: Stored;
  /** Arguments of the method. */
  args?: Record<string, unknown>;
  /** Global arguments besides `url`, `clientToken` and `name`. */
  globals?: Record<string, unknown>;
  /** Name of a resource spec whose writes fail. */
  failWrites?: string;
}

/** Runs one method against a fake server and reports everything it did. */
async function run(method: MethodName, scenario: Scenario = {}) {
  const objects = scenario.objects ?? others();
  const gotify = fakeGotify(
    scenario.answer ??
      objectAnswers("/client", objects, scenario.elevated),
  );
  try {
    const test = createModelTestContext({
      globalArgs: behavior.globalArguments.parse({
        url: gotify.url,
        clientToken: "client-token",
        name: "phone",
        ...scenario.globals,
      }),
      methodName: method,
      storedResources: scenario.stored,
    });
    const context = {
      ...test.context,
      writeResource: (
        spec: string,
        name: string,
        data: Record<string, unknown>,
      ) =>
        spec === scenario.failWrites
          ? Promise.reject(new Error("the vault is sealed"))
          : test.context.writeResource(spec, name, data),
    };
    const { arguments: schema, execute } = behavior.methods[method];
    let error: Error | undefined;
    let handles = 0;
    try {
      const result = await execute(
        // Each schema yields what its own method takes.
        schema.parse(scenario.args ?? {}) as never,
        context,
      );
      handles = result.dataHandles.length;
    } catch (caught) {
      error = caught as Error;
    }
    const written = test.getWrittenResources().map((
      { specName, name, data },
    ) => ({ specName, name, data }));
    return {
      error,
      handles,
      written,
      objects,
      seen: gotify.seen,
      warnings: test.getLogsByLevel("warning"),
    };
  } finally {
    await gotify.close();
  }
}

/** Method and path of each request, for tests that only care about those. */
const calls = (seen: SeenRequest[]) =>
  seen.map((one) => `${one.method} ${one.path}`);

Deno.test("create makes the client, also when the name is taken, and keeps the token out of its state", async () => {
  const { error, handles, seen, written } = await run("create");

  assertEquals(error, undefined);
  assertEquals(seen, [{
    method: "POST",
    path: "/client",
    key: "client-token",
    body: { name: "phone" },
  }]);
  assertEquals(written, [
    {
      specName: "state",
      name: "phone",
      data: { id: 10, name: "phone", expiresAfterInactivitySeconds: 0 },
    },
    {
      specName: "secret",
      name: "secret-phone",
      data: { token: "client-10-token" },
    },
  ]);
  assertEquals(handles, 2);
});

Deno.test("create refuses, before any request, when the instance tracks a live client", async () => {
  const { error, seen, written } = await run("create", {
    stored: { phone: TRACKED },
  });

  assertEquals(
    error?.message,
    "phone already tracks client 7: delete it first, or use another name",
  );
  assertEquals(seen, []);
  assertEquals(written, []);
});

for (const status of ["deleted", "not_found"]) {
  Deno.test(`create goes ahead when the tracked client is ${status}`, async () => {
    const { error, written } = await run("create", {
      stored: { phone: { id: 7, status } },
    });

    assertEquals(error, undefined);
    assertObjectMatch(written[0], { name: "phone", data: { id: 10 } });
  });
}

Deno.test("create that cannot store the token leaves the client tracked and says the token is lost", async () => {
  const { error, written } = await run("create", { failWrites: "secret" });

  assertEquals(
    error?.message,
    "client 10 was created and is tracked as phone, but its token " +
      "could not be stored and the server never shows it again: the vault is " +
      "sealed. Delete the client and create it again",
  );
  assertEquals(written.map((one) => one.name), ["phone"]);
});

Deno.test("create that cannot store the state names the client it made", async () => {
  const { error, written } = await run("create", { failWrites: "state" });

  assertEquals(
    error?.message,
    "client 10 was created but could not be recorded: the vault is " +
      "sealed. Adopt it by its id, or delete it on the server",
  );
  assertEquals(written, []);
});

Deno.test("a name that is not safe as a data name is sent as it is and stored under a safe one", async () => {
  const { seen, written } = await run("create", {
    globals: { name: "phone/tablet" },
  });

  assertEquals(seen[0].body, { name: "phone/tablet" });
  assertEquals(written.map((one) => one.name), [
    "phone-tablet",
    "secret-phone-tablet",
  ]);
});

for (const method of METHODS) {
  Deno.test(`${method} refuses, before any request, a name that list uses for its records`, async () => {
    const { error, seen, written } = await run(method, {
      globals: { name: "item-7" },
      stored: { "item-7": TRACKED },
      args: method === "adopt" ? { id: 7 } : {},
    });

    assertEquals(
      error?.message,
      "name must not be item-7: list stores client 7 under that name. " +
        "Give another name",
    );
    assertEquals(seen, []);
    assertEquals(written, []);
  });
}

Deno.test("a name that only resembles those of list is fine", async () => {
  for (const name of ["item-", "item-7b", "my-item-7"]) {
    const { error } = await run("create", { globals: { name } });

    assertEquals(error, undefined, name);
  }
});

Deno.test("adopt tracks an existing client without changing it, and has no secret", async () => {
  const { error, seen, written } = await run("adopt", { args: { id: 7 } });

  assertEquals(error, undefined);
  assertEquals(calls(seen), ["GET /client"]);
  assertEquals(written, [{ specName: "state", name: "phone", data: TRACKED }]);
});

Deno.test("adopt of an id the server does not have fails and writes nothing", async () => {
  const { error, written } = await run("adopt", { args: { id: 8 } });

  assertEquals(error?.message, "client 8 is not on the server");
  assertEquals(written, []);
});

Deno.test("adopt of another client than the tracked one warns that the secret is not of it", async () => {
  const other = await run("adopt", {
    args: { id: 9 },
    stored: { phone: TRACKED },
  });
  assertObjectMatch(other.written[0], { name: "phone", data: { id: 9 } });
  assertEquals(other.warnings.length, 1);

  const same = await run("adopt", {
    args: { id: 7 },
    stored: { phone: TRACKED },
  });
  assertEquals(same.warnings, []);
});

for (const method of ["get", "sync"] as const) {
  Deno.test(`${method} refreshes the state from the server and leaves the secret alone`, async () => {
    const { error, seen, written } = await run(method, {
      stored: { phone: { ...TRACKED, lastUsed: "2026-12-01T00:00:00Z" } },
    });

    assertEquals(error, undefined);
    assertEquals(calls(seen), ["GET /client"]);
    assertEquals(written, [
      { specName: "state", name: "phone", data: TRACKED },
    ]);
  });
}

Deno.test("get of a client that is gone fails and keeps the state", async () => {
  const { error, written } = await run("get", {
    stored: { phone: { ...TRACKED, id: 8 } },
  });

  assertEquals(error?.message, "client 8 is not on the server");
  assertEquals(written, []);
});

Deno.test("sync of a client that is gone records that it is", async () => {
  const { error, written } = await run("sync", {
    stored: { phone: { ...TRACKED, id: 8 } },
  });

  assertEquals(error, undefined);
  assertEquals(written, [{
    specName: "state",
    name: "phone",
    data: { id: 8, status: "not_found" },
  }]);
});

Deno.test("sync after a delete keeps the record of the delete", async () => {
  const tombstone = {
    id: 8,
    status: "deleted",
    deletedAt: "2026-12-14T21:43:52.000Z",
  };
  const { written } = await run("sync", { stored: { phone: tombstone } });

  assertEquals(written[0].data, tombstone);
});

Deno.test("update sends the name only, which keeps expiry and elevation, and strips the token of the answer", async () => {
  const { error, seen, written } = await run("update", {
    stored: { phone: { ...TRACKED, id: 9 } },
    objects: others().map((one) => ({ ...one, name: "old name" })),
  });

  assertEquals(error, undefined);
  assertEquals(seen.at(-1), {
    method: "PUT",
    path: "/client/9",
    key: "client-token",
    body: { name: "phone" },
  });
  assertEquals(written, [
    { specName: "state", name: "phone", data: others()[1] },
  ]);
});

Deno.test("update of a client that is gone fails and writes nothing", async () => {
  const { error, seen, written } = await run("update", {
    stored: { phone: { ...TRACKED, id: 8 } },
  });

  assertEquals(error?.message, "client 8 is not on the server");
  assertEquals(calls(seen), ["GET /client"]);
  assertEquals(written, []);
});

for (const method of ["get", "sync", "update", "delete"] as const) {
  Deno.test(`${method} on an instance that tracks nothing is refused before any request`, async () => {
    const { error, seen } = await run(method);

    assertEquals(
      error?.message,
      "phone tracks no client. If name was changed in the definition, " +
        "run adopt with the id of the client and then update: create would " +
        "make a second one. If not, run create, or adopt for one that " +
        "exists",
    );
    assertEquals(seen, []);
  });
}

Deno.test("delete removes the tracked client and writes a tombstone", async () => {
  const { error, objects, seen, written } = await run("delete", {
    stored: { phone: TRACKED },
  });

  assertEquals(error, undefined);
  assertEquals(calls(seen), ["DELETE /client/7"]);
  assertEquals(objects.map((one) => one.id), [9]);
  assertEquals(written.length, 1);
  const { deletedAt, ...rest } = written[0].data;
  assertEquals({ ...written[0], data: rest }, {
    specName: "state",
    name: "phone",
    data: { id: 7, status: "deleted" },
  });
  assert(!Number.isNaN(Date.parse(String(deletedAt))));
});

Deno.test("delete of another id leaves the tracked state alone", async () => {
  const { objects, written } = await run("delete", {
    stored: { phone: TRACKED },
    args: { id: 9 },
  });

  assertEquals(objects.map((one) => one.id), [7]);
  assertEquals(written.length, 1);
  assertObjectMatch(written[0], {
    specName: "state",
    name: "item-9",
    data: { id: 9, status: "deleted" },
  });
});

Deno.test("delete of a client that is already gone succeeds", async () => {
  const { error, written } = await run("delete", {
    stored: { phone: { ...TRACKED, id: 8 } },
  });

  assertEquals(error, undefined);
  assertObjectMatch(written[0], {
    name: "phone",
    data: { id: 8, status: "not_found" },
  });
});

Deno.test("delete of a client that is already gone succeeds without an elevated client", async () => {
  // The server looks at the elevation before it looks for the client.
  const { error, written } = await run("delete", {
    stored: { phone: { ...TRACKED, id: 8 } },
    elevated: false,
  });

  assertEquals(error, undefined);
  assertObjectMatch(written[0], {
    name: "phone",
    data: { id: 8, status: "not_found" },
  });
});

Deno.test("delete does not take a 404 of something else than Gotify for already gone", async () => {
  const { error, written } = await run("delete", {
    stored: { phone: TRACKED },
    answer: () => gotifyError(404, "page not found"),
  });

  assert(error instanceof GotifyError);
  assertEquals(error.status, 404);
  assertEquals(written, []);
});

Deno.test("delete with a client that is not elevated fails, names elevation and writes nothing", async () => {
  const { error, objects, written } = await run("delete", {
    stored: { phone: TRACKED },
    elevated: false,
  });

  assert(error instanceof GotifyError);
  assertEquals(error.status, 403);
  assertEquals(
    error.message,
    "Gotify answered HTTP 403: session not elevated, use basic auth or call " +
      "/client:elevate. A delete needs an elevated client: elevate the client " +
      "behind clientToken by hand, then run delete again",
  );
  assertEquals(objects.length, 2);
  assertEquals(written, []);
});

Deno.test("delete is not of kind delete, which would mark all data of the instance as deleted", () => {
  assertEquals(behavior.methods.delete.kind, "action");
});

Deno.test("list writes one item per client and leaves the tracked state alone", async () => {
  const { error, handles, seen, written } = await run("list", {
    stored: { phone: TRACKED },
  });

  assertEquals(error, undefined);
  assertEquals(calls(seen), ["GET /client"]);
  assertEquals(handles, 2);
  assertEquals(
    written,
    others().map((one) => ({
      specName: "state",
      name: `item-${one.id}`,
      data: one,
    })),
  );
});

Deno.test("no state or item holds a token, also when the server lists tokens", async () => {
  // Gotify 2.x shows tokens in its lists; 3.1.1 does so in an update answer.
  for (const method of METHODS) {
    const { error, written } = await run(method, {
      objects: others().map((one) => ({ ...one, token: "leaked" })),
      stored: method === "create" ? {} : { phone: TRACKED },
      args: method === "adopt" ? { id: 7 } : {},
    });

    assertEquals(error, undefined, method);
    const plain = written.filter((one) => one.specName !== "secret");
    assert(plain.length > 0, method);
    for (const { data } of plain) assert(!("token" in data), method);
  }
});

for (const method of METHODS) {
  const scenario: Scenario = {
    stored: method === "create" ? {} : { phone: TRACKED },
    args: method === "adopt" ? { id: 7 } : {},
  };

  for (const status of [400, 401, 403, 404]) {
    Deno.test(`${method} refused with ${status} fails with the status and writes nothing`, async () => {
      const { error, written } = await run(method, {
        ...scenario,
        answer: () => gotifyError(status, "because"),
      });

      assert(error instanceof GotifyError);
      assertEquals(error.status, status);
      assert(
        error.message.startsWith(`Gotify answered HTTP ${status}: because`),
      );
      assertEquals(written, []);
    });
  }

  Deno.test(`${method} without a client token is refused before any request`, async () => {
    const before = Deno.env.get("GOTIFY_CLIENT_TOKEN");
    Deno.env.delete("GOTIFY_CLIENT_TOKEN");
    try {
      const { error, seen } = await run(method, {
        ...scenario,
        globals: { clientToken: undefined },
      });

      assertEquals(
        error?.message,
        "clientToken is not set: give the clientToken global argument or " +
          "set the GOTIFY_CLIENT_TOKEN environment variable",
      );
      assertEquals(seen, []);
    } finally {
      if (before !== undefined) Deno.env.set("GOTIFY_CLIENT_TOKEN", before);
    }
  });
}

Deno.test("clientToken and the token in secret are marked sensitive", () => {
  for (
    const [schema, field] of [
      [behavior.globalArguments, "clientToken"],
      [behavior.resources.secret.schema, "token"],
    ] as const
  ) {
    const { properties } = z.toJSONSchema(schema);
    assertObjectMatch(properties?.[field] as Record<string, unknown>, {
      sensitive: true,
    });
  }
});
