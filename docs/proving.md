# Proving

What was run before `@mimor/gotify` was first published. Every run below was
made by `swamp` 20261213.225510.0 running the extension from the private
repository it was developed in, before this public one was made from it, against
the maintainer's own Gotify server, version 3.1.1. The server type was added
later and ran from a later checkout of that repository. The tokens came from a
swamp vault; none was typed or printed. The records themselves stay out of the
repo; this page holds what was read from them.

## Verdict

**To be judged by the maintainer.**

Every method of every type, except `deleteAllMessages` of the server type, ran
against the live server and did what the README says. Nothing that existed
before the runs was changed, and no throwaway object was left behind.

## The bar

- Every method of every type runs against the live server, except
  `deleteAllMessages` of the server type.
- Only throwaway applications and clients are created, updated and deleted.
  Adopting is allowed, but only throwaway objects were adopted.
- Messages are sent, listed and deleted inside throwaway applications only.
- Nothing that existed before the runs is updated or deleted.
- After the runs, no throwaway object is left on the server.
- Deleting every message on the server is not run.
- The extension's first use, the pacman notification, runs for real.

## Before and after

The server was listed with `list` on both types before the first run and after
the last one.

| When                | Applications | Clients |
| ------------------- | ------------ | ------- |
| Before, 01:37 UTC   | 6            | 8       |
| During, at the most | 8            | 9       |
| After, 01:43 UTC    | 6            | 8       |

The ids and names after the runs were those of before.

## Runs

All on 2026-12-15, in UTC. Throwaway objects were named `proving-*`.

### Applications and clients

| Step                                                            | Result                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------- |
| `create` two applications and one client                        | created; each token stored in the vault, plain data holds none |
| `create` again on a definition that tracks an application       | refused, naming the tracked id; nothing created                |
| `get`, `sync` on an application and on the client               | stored the object as the server had it                         |
| `adopt` the application and the client into a second definition | tracked them; nothing changed on the server                    |
| `update` from that definition, with a new name and priority     | renamed both; the description not given was kept               |
| `list` on both types                                            | one record per object, none holding a token                    |
| `delete` without an elevated client                             | refused with 403, naming elevation; nothing deleted            |
| `delete`, with the client elevated by hand                      | deleted, recorded with `deletedAt`                             |
| `delete` again, same object                                     | success, recorded as `not_found`                               |
| `sync` on a definition whose object was deleted elsewhere       | recorded `not_found`                                           |
| `create` after the delete                                       | created a new application; deleted again right after           |

### Messages

| Step                                                                      | Result                                                        |
| ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `send` with the token taken from the application's `secret` by expression | four messages sent, one of them as markdown                   |
| `send` without a priority                                                 | took the application's default priority                       |
| `list`                                                                    | one record per message                                        |
| `list` with `limit` 2 on three messages                                   | stored two, and logged that it stopped at the limit           |
| `delete` of a message of another application                              | refused, naming both applications; nothing deleted            |
| `delete` of a message, then again                                         | deleted, then success recorded as `not_found`                 |
| `deleteAll` on one application                                            | that application had 0 messages after; the other kept its one |

### The pacman notification

On 2026-12-15 the unit that runs the unattended pacman upgrade sent a message
through the `message` type, with the application token taken from the vault by
expression. It listed every package the upgrade changed, as pacman's own log had
them, and arrived on the maintainer's phone. The maintainer waived waiting for
more timer runs.

### The server

| Step                    | Result                                                                                          |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| `status`, with no token | stored version 3.1.1 with its commit and build date, health and database `green`; no token sent |

Run on 2026-12-15 from a swamp repository that held no token and no vault.

## Not run

- Deleting every message on the server. The server type's `deleteAllMessages`
  does it, and is deliberately never run against the live server.
- A token that is refused (401). It is covered by the tests only.
