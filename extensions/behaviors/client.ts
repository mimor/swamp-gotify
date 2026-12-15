/**
 * `@mimor/gotify/client` tracks one client on a Gotify server: a reader or an
 * administrator. One definition is one client.
 *
 * Every method presents the client token in `clientToken`, which is that of
 * another client than the one tracked here. The token of the tracked client is
 * shown by the server once, when `create` makes it. It goes to the separate
 * resource `secret`, whose field is sensitive, so swamp keeps it in a vault and
 * stores a reference. No other data holds a token.
 *
 * Methods: create, adopt, get, sync, update, delete, list.
 *
 * @module
 */

import { z } from "npm:zod@4.6.7";
import {
  adopt,
  type Context,
  create,
  get,
  type Kind,
  list,
  remove,
  sync,
  update,
} from "./_lib/methods.ts";

const GlobalArgsSchema = z.object({
  url: z.string().optional().describe(
    "Base URL of the Gotify server, for example https://gotify.example.net. " +
      "A trailing slash or a sub-path is fine. Overrides the GOTIFY_URL " +
      "environment variable.",
  ),
  clientToken: z.string().meta({ sensitive: true }).optional().describe(
    "Client token to present, used by every method; not the token of the " +
      "client this definition tracks. Overrides the GOTIFY_CLIENT_TOKEN " +
      "environment variable. Wire it with a vault expression.",
  ),
  name: z.string().min(1, "name must not be empty").describe(
    "Name of the client on the server, and of its record in swamp.",
  ),
});

const ClientSchema = z.looseObject({
  id: z.number().describe("Identifier the server gave the client."),
  name: z.string().describe("Name of the client."),
});

const StateSchema = ClientSchema.partial().extend({
  id: z.number().describe("Identifier the server gave the client."),
  status: z.enum(["deleted", "not_found"]).optional().describe(
    "Only on a client that is no longer on the server: deleted by this run, " +
      "or not_found when it was already gone.",
  ),
  deletedAt: z.string().optional().describe("When delete ran."),
});

const SecretSchema = z.object({
  token: z.string().meta({ sensitive: true }).describe(
    "The client token. Swamp keeps it in a vault.",
  ),
});

const IdSchema = z.number().int().positive();

/** Clients on the server, for the methods shared with other types. */
const CLIENT: Kind<z.infer<typeof ClientSchema>> = {
  noun: "client",
  path: "/client",
  object: ClientSchema,
  state: StateSchema,
};

/** Behavior definition of `@mimor/gotify/client`. */
export const behavior = {
  type: "@mimor/gotify/client",
  version: "2026.12.15.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    state: {
      description: "A client as the Gotify server returned it, without its " +
        "token, or the record that it is gone.",
      schema: StateSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    secret: {
      description: "The token of the client, written by create only.",
      schema: SecretSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    create: {
      description: "Create the client and keep its token in a vault. Refuses " +
        "when this instance already tracks a client.",
      arguments: z.object({}),
      execute: (_args: unknown, context: Context) =>
        create(CLIENT, context, { name: context.globalArgs.name }),
    },
    adopt: {
      description:
        "Track a client that already exists on the server, in place of " +
        "whatever this instance tracked. Changes nothing on the server. The " +
        "server never shows a token again, so adopt cannot obtain it and " +
        "writes no secret.",
      arguments: z.object({
        id: IdSchema.describe("Identifier of the client to adopt."),
      }),
      execute: (args: { id: number }, context: Context) =>
        adopt(CLIENT, context, args.id),
    },
    get: {
      description: "Read the tracked client from the server and store it. " +
        "Fails when it is no longer there.",
      arguments: z.object({}),
      execute: (_args: unknown, context: Context) => get(CLIENT, context),
    },
    sync: {
      description: "Refresh the stored state from the server. Records " +
        "status not_found when the client is no longer there.",
      arguments: z.object({}),
      execute: (_args: unknown, context: Context) => sync(CLIENT, context),
    },
    update: {
      description: "Push name to the tracked client. Its token, expiry and " +
        "elevation stay as they are.",
      arguments: z.object({}),
      // Of a client the server keeps what is left out, so the name will do.
      execute: (_args: unknown, context: Context) =>
        update(CLIENT, context, () => ({ name: context.globalArgs.name })),
    },
    delete: {
      // Not of kind delete, which the name implies: after such a method swamp
      // marks all data of the instance as deleted, also the records of other
      // clients, and the tracked one when `id` names another.
      kind: "action" as const,
      description: "Delete the client, or the one with the given id, and " +
        "record that. Its token stops working at once, also when it is the " +
        "one in clientToken. One that is already gone is a success. The " +
        "client behind clientToken must be elevated, by hand, beforehand.",
      arguments: z.object({
        id: IdSchema.optional().describe(
          "Identifier of the client. Defaults to the tracked one.",
        ),
      }),
      execute: (args: { id?: number }, context: Context) =>
        remove(CLIENT, context, args.id),
    },
    list: {
      description: "Store every client on the server, one record each, " +
        "named item-<id>.",
      arguments: z.object({}),
      execute: (_args: unknown, context: Context) => list(CLIENT, context),
    },
  },
};
