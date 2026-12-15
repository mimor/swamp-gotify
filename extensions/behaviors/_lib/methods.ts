/**
 * What the methods do of the types that track one object on the server, one
 * definition per object: the application and the client type. Each type keeps
 * its own schemas and descriptions, and says in a {@link Kind} how it differs.
 *
 * @module
 */

import { z } from "npm:zod@4.6.7";
import { connection, request, type Target } from "./http.ts";
import {
  deleteObject,
  findObject,
  instanceName,
  isLive,
  type Stored,
  withoutToken,
} from "./objects.ts";

/** An object as the server returns it. */
export type ServerObject = Stored & { id: number };

/** What only the answer to a create holds: the usable token. */
const CreatedSchema = z.object({
  token: z.string().min(1).meta({ sensitive: true }),
});

/** A kind of object on the server, and how to read it. */
export interface Kind<T extends ServerObject = ServerObject> {
  /** What one object is called in messages. */
  noun: string;
  /** Where the objects are on the server. */
  path: string;
  /** Reads an object in any answer. */
  object: z.ZodType<T>;
  /** Reads the stored record, also of an object that is gone. */
  state: z.ZodType<{ id: number }>;
}

/** The global arguments that every kind has. */
export interface CommonArgs {
  /** Base URL of the server. */
  url?: string;
  /** The client token to present. */
  clientToken?: string;
  /** Name of the object on the server, and of its record in swamp. */
  name: string;
}

/** What the methods use of the context swamp gives them. */
export interface Context<Args extends CommonArgs = CommonArgs> {
  /** The global arguments of the definition. */
  globalArgs: Args;
  /** Fires when the run is cancelled. */
  signal: AbortSignal;
  /** The log of the run. */
  logger: {
    info(message: string, props?: Record<string, unknown>): void;
    warning(message: string, props?: Record<string, unknown>): void;
  };
  /** Reads the latest version of a record, `null` when there is none. */
  readResource: (name: string) => Promise<Stored | null>;
  /** Writes a new version of a record. */
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** What every method returns: the records it wrote. */
export interface Result {
  /** One handle per record. */
  dataHandles: { name: string }[];
}

/**
 * The data name of the tracked object. Throws when `list` would write another
 * object to it.
 */
function recordName({ noun }: Kind, context: Context): string {
  const record = instanceName(context.globalArgs.name);
  const id = record.match(/^item-(\d+)$/)?.[1];
  if (id !== undefined) {
    throw new Error(
      `name must not be ${record}: list stores ${noun} ${id} under that ` +
        "name. Give another name",
    );
  }
  return record;
}

/** The stored record of this instance. Throws when it has none. */
async function tracked(
  kind: Kind,
  context: Context,
): Promise<{ record: string; stored: Stored; id: number }> {
  const { noun } = kind;
  const record = recordName(kind, context);
  const stored = await context.readResource(record);
  if (stored === null) {
    throw new Error(
      `${record} tracks no ${noun}. If name was changed in the definition, ` +
        `run adopt with the id of the ${noun} and then update: create would ` +
        "make a second one. If not, run create, or adopt for one that exists",
    );
  }
  return { record, stored, id: kind.state.parse(stored).id };
}

/** The object with this id on the server. Throws when it is not there. */
async function existing<T extends ServerObject>(
  kind: Kind<T>,
  context: Context,
  target: Target,
  id: number,
): Promise<T> {
  const found = await findObject(target, kind.path, id, context.signal);
  if (!found) throw new Error(`${kind.noun} ${id} is not on the server`);
  return kind.object.parse(found);
}

/** The text of a caught error. */
function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Creates the object from `body` and stores its state and its token. Refuses
 * when this instance already tracks a live object.
 */
export async function create(
  kind: Kind,
  context: Context,
  body: Record<string, unknown>,
): Promise<Result> {
  const { noun, path } = kind;
  const record = recordName(kind, context);
  const stored = await context.readResource(record);
  if (isLive(stored)) {
    throw new Error(
      `${record} already tracks ${noun} ${stored.id}: delete it first, or ` +
        "use another name",
    );
  }
  const target = connection(context.globalArgs);

  const answer = await request(target, "POST", path, {
    body,
    signal: context.signal,
  });
  const created = kind.object.parse(answer);
  const { token } = CreatedSchema.parse(answer);

  // The state goes first: if a write fails, better an object whose token is
  // lost than one that swamp does not know of.
  const { id } = created;
  const state = await context.writeResource(
    "state",
    record,
    withoutToken(created),
  ).catch((error) => {
    throw new Error(
      `${noun} ${id} was created but could not be recorded: ` +
        `${reason(error)}. Adopt it by its id, or delete it on the server`,
    );
  });
  const secret = await context.writeResource(
    "secret",
    `secret-${record}`,
    { token },
  ).catch((error) => {
    throw new Error(
      `${noun} ${id} was created and is tracked as ${record}, but its token ` +
        "could not be stored and the server never shows it again: " +
        `${reason(error)}. Delete the ${noun} and create it again`,
    );
  });
  context.logger.info("Created {noun} {id}", { noun, id });
  return { dataHandles: [state, secret] };
}

/** Tracks the existing object with this id, in place of any other. */
export async function adopt(
  kind: Kind,
  context: Context,
  id: number,
): Promise<Result> {
  const { noun } = kind;
  const target = connection(context.globalArgs);
  const record = recordName(kind, context);
  const found = await existing(kind, context, target, id);

  const stored = await context.readResource(record);
  if (stored !== null && stored.id !== id) {
    context.logger.warning(
      "{record} tracked {noun} {old} before: a token in {secret} is of " +
        "that one, not of {noun} {id}",
      { noun, record, secret: `secret-${record}`, old: stored.id, id },
    );
  }
  const handle = await context.writeResource(
    "state",
    record,
    withoutToken(found),
  );
  context.logger.info("Adopted {noun} {id}", { noun, id });
  return { dataHandles: [handle] };
}

/** Stores the tracked object as it is now. Throws when it is gone. */
export async function get(kind: Kind, context: Context): Promise<Result> {
  const { record, id } = await tracked(kind, context);
  const target = connection(context.globalArgs);
  const found = await existing(kind, context, target, id);
  const handle = await context.writeResource(
    "state",
    record,
    withoutToken(found),
  );
  return { dataHandles: [handle] };
}

/** Stores the tracked object as it is now, or that it is gone. */
export async function sync(kind: Kind, context: Context): Promise<Result> {
  const { record, stored, id } = await tracked(kind, context);
  const target = connection(context.globalArgs);
  const found = await findObject(target, kind.path, id, context.signal);

  let state: Stored;
  if (found) state = withoutToken(kind.object.parse(found));
  else if (isLive(stored)) state = { id, status: "not_found" };
  else state = stored;

  const handle = await context.writeResource("state", record, state);
  return { dataHandles: [handle] };
}

/**
 * Sends the tracked object what `body` makes of its current state. Gotify may
 * reset a field that is left out, so `body` has to fill those in.
 */
export async function update<T extends ServerObject>(
  kind: Kind<T>,
  context: Context,
  body: (current: T) => Record<string, unknown>,
): Promise<Result> {
  const { record, id } = await tracked(kind, context);
  const target = connection(context.globalArgs);
  const current = await existing(kind, context, target, id);
  const updated = kind.object.parse(
    await request(target, "PUT", `${kind.path}/${id}`, {
      body: body(current),
      signal: context.signal,
    }),
  );

  // Gotify 3.1.1 answers with a token here, though not a usable one.
  const handle = await context.writeResource(
    "state",
    record,
    withoutToken(updated),
  );
  context.logger.info("Updated {noun} {id}", { noun: kind.noun, id });
  return { dataHandles: [handle] };
}

/**
 * Deletes the object with the id `given`, by default the tracked one, and
 * stores that it is gone. One that was already gone is a success.
 */
export async function remove(
  kind: Kind,
  context: Context,
  given: number | undefined,
): Promise<Result> {
  const { noun, path } = kind;
  const record = recordName(kind, context);
  const stored = await context.readResource(record);
  const id = given ?? (await tracked(kind, context)).id;
  const target = connection(context.globalArgs);
  const existed = await deleteObject(target, path, id, context.signal);

  const handle = await context.writeResource(
    "state",
    stored?.id === id ? record : `item-${id}`,
    {
      id,
      status: existed ? "deleted" : "not_found",
      deletedAt: new Date().toISOString(),
    },
  );
  context.logger.info(
    existed ? "Deleted {noun} {id}" : "The {noun} {id} was already gone",
    { noun, id },
  );
  return { dataHandles: [handle] };
}

/** Stores every object of this kind on the server, one record each. */
export async function list(kind: Kind, context: Context): Promise<Result> {
  recordName(kind, context); // Refuses a name that clashes with the items.
  const target = connection(context.globalArgs);
  const objects = z.array(kind.object).parse(
    await request(target, "GET", kind.path, { signal: context.signal }),
  );
  const dataHandles = [];
  for (const one of objects) {
    dataHandles.push(
      await context.writeResource("state", `item-${one.id}`, withoutToken(one)),
    );
  }
  context.logger.info("Listed {count} {noun}s", {
    noun: kind.noun,
    count: objects.length,
  });
  return { dataHandles };
}
