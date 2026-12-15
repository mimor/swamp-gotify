/**
 * What the types that track one object on the server share: the stored record
 * of the object, its data name, and the calls that need more than one request.
 *
 * @module
 */

import { GotifyError, request, type Target } from "./http.ts";

/** What an instance stored about its object, as `readResource` returns it. */
export type Stored = Record<string, unknown>;

/**
 * The data name for an object called `name`: the name itself, with everything
 * that is not safe in a file name on every system replaced by a dash.
 */
export function instanceName(name: string): string {
  return name
    .replace(/[<>:"|?*/\\\p{Cc}]/gu, "-")
    .replace(/\.{2,}|[. ]+$/g, "-");
}

/** Whether a stored record is of an object that is still on the server. */
export function isLive(stored: Stored | null): stored is Stored {
  return stored !== null && stored.status === undefined;
}

/** A copy of an answer of the server without the token some answers carry. */
export function withoutToken(answer: Record<string, unknown>): Stored {
  const { token: _token, ...rest } = answer;
  return rest;
}

/**
 * The object with this id, or `undefined` when the server does not have it.
 * `path` is where the objects are, `/application` or `/client`. Gotify has no
 * call for one object, so this lists and filters.
 */
export async function findObject(
  target: Target,
  path: string,
  id: number,
  signal?: AbortSignal,
): Promise<Stored | undefined> {
  const objects = await request(target, "GET", path, { signal }) as Stored[];
  return objects.find((one) => one.id === id);
}

/**
 * Deletes the object with this id. Returns whether it was there: an object that
 * is already gone is not an error. Only the list can tell that it is. A wrong
 * `url` gives a 404 too, and a client that is not elevated gets a 403 whether
 * or not the object is there.
 */
export async function deleteObject(
  target: Target,
  path: string,
  id: number,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    await request(target, "DELETE", `${path}/${id}`, { signal });
    return true;
  } catch (error) {
    if (!(error instanceof GotifyError)) throw error;
    if (error.status !== 403 && error.status !== 404) throw error;
    if (!await findObject(target, path, id, signal)) return false;
    if (error.status === 404) throw error;
    throw new GotifyError(
      403,
      `${error.reason}. A delete needs an elevated client: elevate the ` +
        "client behind clientToken by hand, then run delete again",
    );
  }
}
