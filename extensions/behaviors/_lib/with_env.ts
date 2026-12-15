/**
 * Test support: runs a test body with exactly the given GOTIFY_* variables.
 *
 * @module
 */

/** Runs `body` with exactly these GOTIFY_* variables set, then restores them. */
export async function withEnv(
  variables: Record<string, string>,
  body: () => Promise<void>,
) {
  const names = ["GOTIFY_URL", "GOTIFY_APP_TOKEN", "GOTIFY_CLIENT_TOKEN"];
  const before = names.map((name) => [name, Deno.env.get(name)] as const);
  const set = (name: string, value: string | undefined) =>
    value === undefined ? Deno.env.delete(name) : Deno.env.set(name, value);
  try {
    for (const name of names) set(name, variables[name]);
    await body();
  } finally {
    for (const [name, value] of before) set(name, value);
  }
}
