import {
  assert,
  assertEquals,
  assertObjectMatch,
} from "jsr:@std/assert@1.0.19";
import { z } from "npm:zod@4.6.7";
import { createModelTestContext } from "jsr:@swamp-club/swamp-testing@0.20261211.92";
import { behavior } from "./application.ts";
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

/** Two applications on the server, neither made by the instance under test. */
const others = (): FakeObject[] => [
  { id: 7, name: "backup", description: "Nightly", defaultPriority: 4 },
  { id: 9, name: "backup", description: "", defaultPriority: 0 },
];

/** What a scenario gives to the method it runs. */
interface Scenario {
  /** Applications on the server; changed in place. */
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
      objectAnswers("/application", objects, scenario.elevated),
  );
  try {
    const test = createModelTestContext({
      globalArgs: behavior.globalArguments.parse({
        url: gotify.url,
        clientToken: "client-token",
        name: "backup",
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

Deno.test("create makes the application, also when the name is taken, and keeps the token out of its state", async () => {
  const { error, handles, seen, written } = await run("create", {
    globals: { description: "Nightly", defaultPriority: 4 },
  });

  assertEquals(error, undefined);
  assertEquals(seen, [{
    method: "POST",
    path: "/application",
    key: "client-token",
    body: { name: "backup", description: "Nightly", defaultPriority: 4 },
  }]);
  assertEquals(written, [
    {
      specName: "state",
      name: "backup",
      data: {
        id: 10,
        name: "backup",
        description: "Nightly",
        defaultPriority: 4,
      },
    },
    {
      specName: "secret",
      name: "secret-backup",
      data: { token: "application-10-token" },
    },
  ]);
  assertEquals(handles, 2);
});

/** The record of application 7 as an earlier run stored it. */
const TRACKED = {
  id: 7,
  name: "backup",
  description: "Nightly",
  defaultPriority: 4,
};

Deno.test("create refuses, before any request, when the instance tracks a live application", async () => {
  const { error, seen, written } = await run("create", {
    stored: { backup: TRACKED },
  });

  assertEquals(
    error?.message,
    "backup already tracks application 7: delete it first, or use another name",
  );
  assertEquals(seen, []);
  assertEquals(written, []);
});

for (const status of ["deleted", "not_found"]) {
  Deno.test(`create goes ahead when the tracked application is ${status}`, async () => {
    const { error, written } = await run("create", {
      stored: { backup: { id: 7, status } },
    });

    assertEquals(error, undefined);
    assertObjectMatch(written[0], { name: "backup", data: { id: 10 } });
  });
}

Deno.test("create that cannot store the token leaves the application tracked and says the token is lost", async () => {
  const { error, written } = await run("create", { failWrites: "secret" });

  assertEquals(
    error?.message,
    "application 10 was created and is tracked as backup, but its token " +
      "could not be stored and the server never shows it again: the vault is " +
      "sealed. Delete the application and create it again",
  );
  assertEquals(written.map((one) => one.name), ["backup"]);
});

Deno.test("create that cannot store the state names the application it made", async () => {
  const { error, written } = await run("create", { failWrites: "state" });

  assertEquals(
    error?.message,
    "application 10 was created but could not be recorded: the vault is " +
      "sealed. Adopt it by its id, or delete it on the server",
  );
  assertEquals(written, []);
});

Deno.test("a name that is not safe as a data name is sent as it is and stored under a safe one", async () => {
  for (
    const [name, record] of [
      ["nas/backup: daily", "nas-backup- daily"],
      ["../etc", "--etc"],
      ["Backups.", "Backups-"],
      ["Sauvegarde été", "Sauvegarde été"],
    ]
  ) {
    const { seen, written } = await run("create", { globals: { name } });

    assertEquals(seen[0].body, { name });
    assertEquals(written.map((one) => one.name), [record, `secret-${record}`]);
  }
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
      "name must not be item-7: list stores application 7 under that name. " +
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

Deno.test("adopt tracks an existing application without changing it, and has no secret", async () => {
  const { error, seen, written } = await run("adopt", { args: { id: 7 } });

  assertEquals(error, undefined);
  assertEquals(calls(seen), ["GET /application"]);
  assertEquals(written, [{ specName: "state", name: "backup", data: TRACKED }]);
});

Deno.test("adopt of an id the server does not have fails and writes nothing", async () => {
  const { error, written } = await run("adopt", { args: { id: 8 } });

  assertEquals(error?.message, "application 8 is not on the server");
  assertEquals(written, []);
});

Deno.test("adopt of another application than the tracked one warns that the secret is not of it", async () => {
  const other = await run("adopt", {
    args: { id: 9 },
    stored: { backup: TRACKED },
  });
  assertObjectMatch(other.written[0], { name: "backup", data: { id: 9 } });
  assertEquals(other.warnings.length, 1);

  const same = await run("adopt", {
    args: { id: 7 },
    stored: { backup: TRACKED },
  });
  assertEquals(same.warnings, []);
});

for (const method of ["get", "sync"] as const) {
  Deno.test(`${method} refreshes the state from the server and leaves the secret alone`, async () => {
    const { error, seen, written } = await run(method, {
      stored: { backup: { ...TRACKED, description: "Old" } },
    });

    assertEquals(error, undefined);
    assertEquals(calls(seen), ["GET /application"]);
    assertEquals(written, [
      { specName: "state", name: "backup", data: TRACKED },
    ]);
  });
}

Deno.test("get of an application that is gone fails and keeps the state", async () => {
  const { error, written } = await run("get", {
    stored: { backup: { ...TRACKED, id: 8 } },
  });

  assertEquals(error?.message, "application 8 is not on the server");
  assertEquals(written, []);
});

Deno.test("sync of an application that is gone records that it is", async () => {
  const { error, written } = await run("sync", {
    stored: { backup: { ...TRACKED, id: 8 } },
  });

  assertEquals(error, undefined);
  assertEquals(written, [{
    specName: "state",
    name: "backup",
    data: { id: 8, status: "not_found" },
  }]);
});

Deno.test("sync after a delete keeps the record of the delete", async () => {
  const tombstone = {
    id: 8,
    status: "deleted",
    deletedAt: "2026-12-14T21:43:52.000Z",
  };
  const { written } = await run("sync", { stored: { backup: tombstone } });

  assertEquals(written[0].data, tombstone);
});

Deno.test("update sends all three fields and strips the token of the answer", async () => {
  const { error, seen, written } = await run("update", {
    stored: { backup: TRACKED },
    globals: { description: "Weekly", defaultPriority: 0 },
  });

  assertEquals(error, undefined);
  assertEquals(seen.at(-1), {
    method: "PUT",
    path: "/application/7",
    key: "client-token",
    body: { name: "backup", description: "Weekly", defaultPriority: 0 },
  });
  assertEquals(written, [{
    specName: "state",
    name: "backup",
    data: {
      id: 7,
      name: "backup",
      description: "Weekly",
      defaultPriority: 0,
    },
  }]);
});

Deno.test("update keeps what the server has for an argument that is not given", async () => {
  const { seen } = await run("update", {
    stored: { backup: { ...TRACKED, description: "Stale" } },
  });

  assertEquals(seen.at(-1)?.body, {
    name: "backup",
    description: "Nightly",
    defaultPriority: 4,
  });
});

Deno.test("update can empty the description", async () => {
  const { seen } = await run("update", {
    stored: { backup: TRACKED },
    globals: { description: "" },
  });

  assertObjectMatch(seen.at(-1)?.body as Record<string, unknown>, {
    description: "",
  });
});

Deno.test("update of an application that is gone fails and writes nothing", async () => {
  const { error, seen, written } = await run("update", {
    stored: { backup: { ...TRACKED, id: 8 } },
  });

  assertEquals(error?.message, "application 8 is not on the server");
  assertEquals(calls(seen), ["GET /application"]);
  assertEquals(written, []);
});

for (const method of ["get", "sync", "update", "delete"] as const) {
  Deno.test(`${method} on an instance that tracks nothing is refused before any request`, async () => {
    const { error, seen } = await run(method);

    assertEquals(
      error?.message,
      "backup tracks no application. If name was changed in the definition, " +
        "run adopt with the id of the application and then update: create would " +
        "make a second one. If not, run create, or adopt for one that " +
        "exists",
    );
    assertEquals(seen, []);
  });
}

Deno.test("delete removes the tracked application and writes a tombstone", async () => {
  const { error, objects, seen, written } = await run("delete", {
    stored: { backup: TRACKED },
  });

  assertEquals(error, undefined);
  assertEquals(calls(seen), ["DELETE /application/7"]);
  assertEquals(objects.map((one) => one.id), [9]);
  assertEquals(written.length, 1);
  const { deletedAt, ...rest } = written[0].data;
  assertEquals({ ...written[0], data: rest }, {
    specName: "state",
    name: "backup",
    data: { id: 7, status: "deleted" },
  });
  assert(!Number.isNaN(Date.parse(String(deletedAt))));
});

Deno.test("delete of another id leaves the tracked state alone", async () => {
  const { objects, written } = await run("delete", {
    stored: { backup: TRACKED },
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

Deno.test("delete of an application that is already gone succeeds", async () => {
  const { error, written } = await run("delete", {
    stored: { backup: { ...TRACKED, id: 8 } },
  });

  assertEquals(error, undefined);
  assertObjectMatch(written[0], {
    name: "backup",
    data: { id: 8, status: "not_found" },
  });
});

Deno.test("delete of an application that is already gone succeeds without an elevated client", async () => {
  // The server looks at the elevation before it looks for the application.
  const { error, written } = await run("delete", {
    stored: { backup: { ...TRACKED, id: 8 } },
    elevated: false,
  });

  assertEquals(error, undefined);
  assertObjectMatch(written[0], {
    name: "backup",
    data: { id: 8, status: "not_found" },
  });
});

Deno.test("delete does not take a 404 of something else than Gotify for already gone", async () => {
  const { error, written } = await run("delete", {
    stored: { backup: TRACKED },
    answer: () => gotifyError(404, "page not found"),
  });

  assert(error instanceof GotifyError);
  assertEquals(error.status, 404);
  assertEquals(written, []);
});

Deno.test("delete with a client that is not elevated fails, names elevation and writes nothing", async () => {
  const { error, objects, written } = await run("delete", {
    stored: { backup: TRACKED },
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

Deno.test("list writes one item per application and leaves the tracked state alone", async () => {
  const { error, handles, seen, written } = await run("list", {
    stored: { backup: TRACKED },
  });

  assertEquals(error, undefined);
  assertEquals(calls(seen), ["GET /application"]);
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
      stored: method === "create" ? {} : { backup: TRACKED },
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
    stored: method === "create" ? {} : { backup: TRACKED },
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
