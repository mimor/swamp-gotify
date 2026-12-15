/**
 * `@mimor/gotify/message` sends, lists and deletes the messages of one
 * application on a Gotify server. One definition is the messages of one
 * application.
 *
 * `send` presents the application token, which can send and nothing else. The
 * other methods present the client token and need `applicationId`. Keep both
 * tokens in a vault and wire them with an expression; neither is ever written
 * to data.
 *
 * Methods: send, list, delete, deleteAll.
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
  tokenSetting,
} from "./_lib/http.ts";

const GlobalArgsSchema = z.object({
  url: z.string().optional().describe(
    "Base URL of the Gotify server, for example https://gotify.example.net. " +
      "A trailing slash or a sub-path is fine. Overrides the GOTIFY_URL " +
      "environment variable.",
  ),
  appToken: z.string().meta({ sensitive: true }).optional().describe(
    "Application token, used by send. Overrides the GOTIFY_APP_TOKEN " +
      "environment variable. Wire it with a vault or data expression.",
  ),
  clientToken: z.string().meta({ sensitive: true }).optional().describe(
    "Client token, used by every method except send. Overrides the " +
      "GOTIFY_CLIENT_TOKEN environment variable. Wire it with a vault " +
      "expression.",
  ),
  applicationId: z.number().int().positive().optional().describe(
    "Identifier of the application whose messages these are. Needed by every " +
      "method except send.",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const SendArgsSchema = z.object({
  message: z.string().min(1, "message must not be empty").describe(
    "The text of the message. Must not be empty.",
  ),
  title: z.string().optional().describe(
    "Title of the message. Without one the server uses the application's name.",
  ),
  priority: z.number().int().min(0).max(10).optional().describe(
    "Priority from 0 to 10. Without one the server uses the application's " +
      "default priority.",
  ),
  markdown: z.boolean().default(false).describe(
    "Whether clients should render the message as markdown.",
  ),
});

type SendArgs = z.infer<typeof SendArgsSchema>;

const MessageSchema = z.looseObject({
  id: z.number().describe("Identifier the server gave the message."),
  appid: z.number().describe("Identifier of the application that sent it."),
  message: z.string().describe("The text of the message."),
  title: z.string().optional().describe("Title of the message."),
  priority: z.number().optional().describe("Priority of the message."),
  extras: z.record(z.string(), z.unknown()).optional().describe(
    "Extra data sent along; absent when the message has none.",
  ),
  date: z.string().describe("When the server stored the message."),
});

const RecordSchema = MessageSchema.partial().extend({
  id: z.number().describe("Identifier the server gave the message."),
  status: z.enum(["deleted", "not_found"]).optional().describe(
    "Only on a message that is no longer on the server: deleted by this run, " +
      "or not_found when it was already gone.",
  ),
  deletedAt: z.string().optional().describe("When delete ran."),
});

/** The most messages the server gives in one answer. */
const MAX_PAGE = 200;

const PageSchema = z.object({
  paging: z.object({
    since: z.number().describe("Where the next page starts, 0 on the last."),
  }),
  messages: z.array(MessageSchema),
});

/** What the methods use of the context swamp gives them. */
interface Context {
  globalArgs: GlobalArgs;
  signal: AbortSignal;
  logger: {
    info(message: string, props?: Record<string, unknown>): void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/**
 * The server with the client token, and the path of the messages of this
 * instance's application. Throws when a setting they need is missing.
 */
function messagesOf(
  globalArgs: GlobalArgs,
): { target: Target; path: string; applicationId: number } {
  const target = connection(globalArgs);
  const { applicationId } = globalArgs;
  if (applicationId === undefined) {
    throw new Error(
      "applicationId is not set: give the applicationId global argument",
    );
  }
  return {
    target,
    path: `/application/${applicationId}/message`,
    applicationId,
  };
}

/**
 * The newest messages under `path`, at most `limit`, which the server allows
 * up to {@link MAX_PAGE}. Only ones with an id below `since` when it is given.
 */
async function page(
  target: Target,
  path: string,
  limit: number,
  since: number,
  signal: AbortSignal,
): Promise<z.infer<typeof PageSchema>> {
  const query = `limit=${limit}` + (since === 0 ? "" : `&since=${since}`);
  return PageSchema.parse(
    await request(target, "GET", `${path}?${query}`, { signal }),
  );
}

/**
 * The message with this id among those under `path`, or `undefined` when it is
 * not there. Gotify has no call for one message, but the newest one with an id
 * below the next id is it, when it exists.
 */
async function find(
  target: Target,
  path: string,
  id: number,
  signal: AbortSignal,
): Promise<z.infer<typeof MessageSchema> | undefined> {
  const { messages } = await page(target, path, 1, id + 1, signal);
  return messages.find((one) => one.id === id);
}

/**
 * Deletes one message under `path`. Returns whether it was there. Throws when
 * it belongs to another application: the server would delete it all the same.
 */
async function deleteOne(
  target: Target,
  path: string,
  applicationId: number,
  id: number,
  signal: AbortSignal,
): Promise<boolean> {
  if (!await find(target, path, id, signal)) {
    const other = await find(target, "/message", id, signal);
    if (!other) return false;
    throw new Error(
      `message ${id} belongs to application ${other.appid}, not to ` +
        `application ${applicationId}: nothing was deleted`,
    );
  }
  try {
    await request(target, "DELETE", `/message/${id}`, { signal });
    return true;
  } catch (error) {
    // Gone since the look above, unless the 404 is not about the message.
    if (!(error instanceof GotifyError) || error.status !== 404) throw error;
    if (await find(target, path, id, signal)) throw error;
    return false;
  }
}

/** The extra that tells Gotify clients to render a message as markdown. */
const MARKDOWN_EXTRAS = {
  "client::display": { contentType: "text/markdown" },
};

/** Behavior definition of `@mimor/gotify/message`. */
export const behavior = {
  type: "@mimor/gotify/message",
  version: "2026.12.15.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    message: {
      description: "A message as the Gotify server returned it, or the " +
        "record that it is gone.",
      schema: RecordSchema,
      // The text of a message is plain data, so it is not kept for good. The
      // lifetime counts from the latest version only, so old versions need the
      // same limit: a number would keep them as long as new ones are written.
      lifetime: "7d",
      garbageCollection: "7d",
    },
    cleared: {
      description: "The record that deleteAll emptied the application.",
      schema: z.object({
        applicationId: z.number().describe("Identifier of the application."),
        deletedAt: z.string().describe("When deleteAll ran."),
      }),
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    send: {
      description:
        "Send one message as the application. Uses the application token.",
      arguments: SendArgsSchema,
      execute: async (
        args: SendArgs,
        context: Context,
      ) => {
        const body: Record<string, unknown> = { message: args.message };
        if (args.title !== undefined) body.title = args.title;
        if (args.priority !== undefined) body.priority = args.priority;
        if (args.markdown) body.extras = MARKDOWN_EXTRAS;

        const { url, appToken } = context.globalArgs;
        const target = {
          ...server({ url }),
          token: tokenSetting("appToken", appToken, "GOTIFY_APP_TOKEN"),
        };
        const sent = MessageSchema.parse(
          await request(target, "POST", "/message", {
            body,
            signal: context.signal,
          }),
        );

        const handle = await context.writeResource("message", "sent", sent);
        context.logger.info("Sent message {id}", { id: sent.id });
        return { dataHandles: [handle] };
      },
    },
    list: {
      description: "Store the newest messages of the application, one record " +
        "each, named item-<id>. Uses the client token.",
      arguments: z.object({
        limit: z.number().int().positive().default(100).describe(
          "The most messages to store. Over 200 takes several requests.",
        ),
      }),
      execute: async (args: { limit: number }, context: Context) => {
        const { target, path } = messagesOf(context.globalArgs);
        const messages: z.infer<typeof MessageSchema>[] = [];
        let since = 0;
        do {
          const limit = Math.min(args.limit - messages.length, MAX_PAGE);
          const got = await page(target, path, limit, since, context.signal);
          messages.push(...got.messages);
          // Not paging.next, which leaves out a sub-path of the url.
          since = got.messages.length === 0 ? 0 : got.paging.since;
        } while (since !== 0 && messages.length < args.limit);

        const dataHandles = [];
        for (const one of messages) {
          dataHandles.push(
            await context.writeResource("message", `item-${one.id}`, one),
          );
        }
        context.logger.info("Listed {count} messages", {
          count: messages.length,
        });
        if (since !== 0) {
          context.logger.info(
            "Stopped at the limit of {limit}: there are older messages",
            { limit: args.limit },
          );
        }
        return { dataHandles };
      },
    },
    delete: {
      // Not of kind delete, which the name implies: after such a method swamp
      // marks all data of the instance as deleted, also the other messages.
      kind: "action" as const,
      description: "Delete one message of the application and record that. " +
        "One that is already gone is a success, one of another application " +
        "is refused. Uses the client token.",
      arguments: z.object({
        id: z.number().int().positive().describe("Identifier of the message."),
      }),
      execute: async (args: { id: number }, context: Context) => {
        const { target, path, applicationId } = messagesOf(context.globalArgs);
        const { id } = args;
        const existed = await deleteOne(
          target,
          path,
          applicationId,
          id,
          context.signal,
        );
        const handle = await context.writeResource("message", `item-${id}`, {
          id,
          status: existed ? "deleted" : "not_found",
          deletedAt: new Date().toISOString(),
        });
        context.logger.info(
          existed ? "Deleted message {id}" : "Message {id} was already gone",
          { id },
        );
        return { dataHandles: [handle] };
      },
    },
    deleteAll: {
      // Not of kind delete, for the same reason as delete.
      kind: "action" as const,
      description: "Delete every message of the application, and none of " +
        "another. Uses the client token.",
      arguments: z.object({}),
      execute: async (_args: unknown, context: Context) => {
        const { target, path, applicationId } = messagesOf(context.globalArgs);
        await request(target, "DELETE", path, { signal: context.signal });
        const handle = await context.writeResource("cleared", "cleared", {
          applicationId,
          deletedAt: new Date().toISOString(),
        });
        context.logger.info("Deleted every message of application {id}", {
          id: applicationId,
        });
        return { dataHandles: [handle] };
      },
    },
  },
};
