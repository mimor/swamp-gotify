/**
 * `@mimor/gotify/server` reads and acts on a Gotify server as a whole. One
 * definition is one server.
 *
 * `status` reads the version and the health of the server and presents no
 * token. An unhealthy server is recorded too, with a warning. `deleteAllMessages` deletes every message on the server and presents
 * the client token. Keep that token in a vault and wire it with an expression;
 * it is never written to data.
 *
 * Methods: status, deleteAllMessages.
 *
 * @module
 */

import { z } from "npm:zod@4.6.7";
import {
  connection,
  GotifyError,
  request,
  server,
  type Target,
} from "./_lib/http.ts";

const GlobalArgsSchema = z.object({
  url: z.string().optional().describe(
    "Base URL of the Gotify server, for example https://gotify.example.net. " +
      "A trailing slash or a sub-path is fine. Overrides the GOTIFY_URL " +
      "environment variable.",
  ),
  clientToken: z.string().meta({ sensitive: true }).optional().describe(
    "Client token, used by deleteAllMessages; status needs none. Overrides " +
      "the GOTIFY_CLIENT_TOKEN environment variable. Wire it with a vault " +
      "expression.",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const VersionSchema = z.looseObject({
  version: z.string().describe("Version of the Gotify server."),
  commit: z.string().describe("Commit the server was built from."),
  buildDate: z.string().describe("When the server was built."),
});

const HealthSchema = z.looseObject({
  health: z.string().describe("Health of the server: green, orange or red."),
  database: z.string().describe(
    "Health of its database: green, orange or red.",
  ),
});

/**
 * The health the server reports. Gotify answers the check of an unhealthy
 * server with HTTP 500 and the health in the body, so that answer is a health
 * too. Any other failure is thrown.
 */
async function healthOf(
  target: Target,
  signal: AbortSignal,
): Promise<z.infer<typeof HealthSchema>> {
  try {
    return HealthSchema.parse(
      await request(target, "GET", "/health", { signal }),
    );
  } catch (error) {
    if (!(error instanceof GotifyError) || error.status !== 500) throw error;
    let body: unknown;
    try {
      body = JSON.parse(error.body);
    } catch {
      throw error;
    }
    const health = HealthSchema.safeParse(body);
    if (!health.success) throw error;
    return health.data;
  }
}

const StatusSchema = z.looseObject({
  ...VersionSchema.shape,
  ...HealthSchema.shape,
});

/** What the methods use of the context swamp gives them. */
interface Context {
  globalArgs: GlobalArgs;
  signal: AbortSignal;
  logger: {
    info(message: string, props?: Record<string, unknown>): void;
    warning(message: string, props?: Record<string, unknown>): void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** Behavior definition of `@mimor/gotify/server`. */
export const behavior = {
  type: "@mimor/gotify/server",
  version: "2026.12.15.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    status: {
      description: "The version and the health of the server.",
      schema: StatusSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    cleared: {
      description: "The record that deleteAllMessages emptied the server.",
      schema: z.object({
        deletedAt: z.string().describe("When deleteAllMessages ran."),
      }),
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    status: {
      description: "Store the version and the health of the server. Presents " +
        "no token.",
      arguments: z.object({}),
      execute: async (_args: unknown, context: Context) => {
        const target = server(context.globalArgs);
        const { signal } = context;
        const version = VersionSchema.parse(
          await request(target, "GET", "/version", { signal }),
        );
        const health = await healthOf(target, signal);
        const handle = await context.writeResource("status", "status", {
          ...version,
          ...health,
        });
        const said = { version: version.version, health: health.health };
        if (health.health === "green") {
          context.logger.info("Gotify {version} is {health}", said);
        } else {
          context.logger.warning("Gotify {version} is {health}", said);
        }
        return { dataHandles: [handle] };
      },
    },
    deleteAllMessages: {
      // Not of kind delete: after such a method swamp marks all data of the
      // instance as deleted, the status included.
      kind: "action" as const,
      description: "Delete every message on the server, of every " +
        "application. Uses the client token.",
      arguments: z.object({}),
      execute: async (_args: unknown, context: Context) => {
        const target = connection(context.globalArgs);
        await request(target, "DELETE", "/message", {
          signal: context.signal,
        });
        const handle = await context.writeResource("cleared", "cleared", {
          deletedAt: new Date().toISOString(),
        });
        context.logger.info("Deleted every message on the server");
        return { dataHandles: [handle] };
      },
    },
  },
};
