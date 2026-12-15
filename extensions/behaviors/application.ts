/**
 * `@mimor/gotify/application` tracks one application on a Gotify server: a
 * sender that messages are sent as. One definition is one application.
 *
 * Every method presents the client token. The token of the application itself
 * is shown by the server once, when `create` makes it. It goes to the separate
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
    "Client token, used by every method. Overrides the GOTIFY_CLIENT_TOKEN " +
      "environment variable. Wire it with a vault expression.",
  ),
  name: z.string().min(1, "name must not be empty").describe(
    "Name of the application on the server, and of its record in swamp.",
  ),
  description: z.string().optional().describe(
    "Description of the application. Without one, create leaves it empty and " +
      "update leaves it as it is on the server.",
  ),
  defaultPriority: z.number().int().min(0).max(10).optional().describe(
    "Priority from 0 to 10 for messages sent without one. When not given, " +
      "create leaves it at 0 and update leaves it as it is on the server.",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const ApplicationSchema = z.looseObject({
  id: z.number().describe("Identifier the server gave the application."),
  name: z.string().describe("Name of the application."),
  description: z.string().describe("Description, empty when it has none."),
  defaultPriority: z.number().describe(
    "Priority of messages sent without one.",
  ),
});

const StateSchema = ApplicationSchema.partial().extend({
  id: z.number().describe("Identifier the server gave the application."),
  status: z.enum(["deleted", "not_found"]).optional().describe(
    "Only on an application that is no longer on the server: deleted by this " +
      "run, or not_found when it was already gone.",
  ),
  deletedAt: z.string().optional().describe("When delete ran."),
});

const SecretSchema = z.object({
  token: z.string().meta({ sensitive: true }).describe(
    "The application token. Swamp keeps it in a vault.",
  ),
});

const IdSchema = z.number().int().positive();

/** Applications on the server, for the methods shared with other types. */
const APPLICATION: Kind<z.infer<typeof ApplicationSchema>> = {
  noun: "application",
  path: "/application",
  object: ApplicationSchema,
  state: StateSchema,
};

/** Behavior definition of `@mimor/gotify/application`. */
export const behavior = {
  type: "@mimor/gotify/application",
  version: "2026.12.15.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    state: {
      description: "An application as the Gotify server returned it, without " +
        "its token, or the record that it is gone.",
      schema: StateSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    secret: {
      description: "The token of the application, written by create only.",
      schema: SecretSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    create: {
      description:
        "Create the application and keep its token in a vault. Refuses when " +
        "this instance already tracks an application.",
      arguments: z.object({}),
      execute: (_args: unknown, context: Context<GlobalArgs>) => {
        const { name, description, defaultPriority } = context.globalArgs;
        return create(APPLICATION, context, {
          name,
          description,
          defaultPriority,
        });
      },
    },
    adopt: {
      description:
        "Track an application that already exists on the server, in place of " +
        "whatever this instance tracked. Changes nothing on the server. The " +
        "server never shows a token again, so adopt cannot obtain it and " +
        "writes no secret.",
      arguments: z.object({
        id: IdSchema.describe("Identifier of the application to adopt."),
      }),
      execute: (args: { id: number }, context: Context) =>
        adopt(APPLICATION, context, args.id),
    },
    get: {
      description: "Read the tracked application from the server and store " +
        "it. Fails when it is no longer there.",
      arguments: z.object({}),
      execute: (_args: unknown, context: Context) => get(APPLICATION, context),
    },
    sync: {
      description: "Refresh the stored state from the server. Records " +
        "status not_found when the application is no longer there.",
      arguments: z.object({}),
      execute: (_args: unknown, context: Context) => sync(APPLICATION, context),
    },
    update: {
      description: "Push name, description and defaultPriority to the " +
        "tracked application. One that is not given stays as it is on the " +
        "server.",
      arguments: z.object({}),
      execute: (_args: unknown, context: Context<GlobalArgs>) => {
        const { name, description, defaultPriority } = context.globalArgs;
        // The server resets a field that is left out, so all three are sent.
        return update(APPLICATION, context, (current) => ({
          name,
          description: description ?? current.description,
          defaultPriority: defaultPriority ?? current.defaultPriority,
        }));
      },
    },
    delete: {
      // Not of kind delete, which the name implies: after such a method swamp
      // marks all data of the instance as deleted, also the records of other
      // applications, and the tracked one when `id` names another.
      kind: "action" as const,
      description: "Delete the application, or the one with the given id, " +
        "and record that. One that is already gone is a success. The client " +
        "behind clientToken must be elevated, by hand, beforehand.",
      arguments: z.object({
        id: IdSchema.optional().describe(
          "Identifier of the application. Defaults to the tracked one.",
        ),
      }),
      execute: (args: { id?: number }, context: Context) =>
        remove(APPLICATION, context, args.id),
    },
    list: {
      description: "Store every application on the server, one record each, " +
        "named item-<id>.",
      arguments: z.object({}),
      execute: (_args: unknown, context: Context) => list(APPLICATION, context),
    },
  },
};
