# @mimor/gotify

A [swamp](https://swamp-club.com) extension that drives a
[Gotify](https://gotify.net) server. It has four types:

- `@mimor/gotify/application` creates, adopts, updates, lists and deletes
  **applications**, the senders on the server, and keeps the token of an
  application it creates in a swamp vault.
- `@mimor/gotify/client` does the same for **clients**, the readers and
  administrators on the server.
- `@mimor/gotify/message` sends, lists and deletes the **messages** of one
  application.
- `@mimor/gotify/server` reads the version and the health of the server, and
  deletes every message on it.

## Installation

```sh
swamp extension pull @mimor/gotify
```

## Requirements

- swamp `20261013.185836.0` or newer.
- A Gotify server, and the token of a client on it. To only send messages, the
  token of an application is enough.
- A vault in the swamp repository. `swamp repo init` makes one.

## Usage

Create a client in the Gotify web interface and put its token in a swamp vault.
The command asks for the value, so the token does not end up in your shell
history:

```sh
swamp vault put default gotify-client-token
```

One definition is one application. Create it on the server:

```sh
swamp behavior create @mimor/gotify/application backup-app \
  --global-arg url=https://gotify.example.net \
  --global-arg 'clientToken=${{ vault.get(default, gotify-client-token) }}' \
  --global-arg name=backup \
  --global-arg description='Nightly backup' \
  --global-arg defaultPriority=4
swamp behavior run backup-app create
```

`create` puts the token of the new application in the vault and a reference to
it in the record `secret-backup`. A message definition takes it from there by
expression, so nobody types or sees it:

```sh
swamp behavior create @mimor/gotify/message alerts \
  --global-arg url=https://gotify.example.net \
  --global-arg 'appToken=${{ data.latest("backup-app", "secret-backup").attributes.token }}'
swamp behavior run alerts send \
  --input title=Backup \
  --input message='The backup **finished**.' \
  --input priority=5 \
  --input markdown=true
```

The first argument of `data.latest` is the name of the application definition,
the second is `secret-` and the `name` global argument.

For an application that was not created by swamp, put its token in the vault
yourself and use that:

```sh
swamp vault put default gotify-app-token
swamp behavior create @mimor/gotify/message reports \
  --global-arg url=https://gotify.example.net \
  --global-arg 'appToken=${{ vault.get(default, gotify-app-token) }}'
```

Read the latest message that was sent:

```sh
swamp data query 'behavior("alerts") && name == "sent"' --select content --json
```

## Global arguments

| Argument          | Type                    | Fallback              | Meaning                                                                      |
| ----------------- | ----------------------- | --------------------- | ---------------------------------------------------------------------------- |
| `url`             | all                     | `GOTIFY_URL`          | Base URL of the Gotify server. A trailing slash or a sub-path is fine.       |
| `clientToken`     | all                     | `GOTIFY_CLIENT_TOKEN` | Client token, used by every method except `send` and `status`. Sensitive.    |
| `name`            | `application`, `client` | required              | Name of the application or client on the server, and of its record in swamp. |
| `description`     | `application`           | none                  | Description of the application.                                              |
| `defaultPriority` | `application`           | none                  | Priority from 0 to 10 for messages that are sent without one.                |
| `appToken`        | `message`               | `GOTIFY_APP_TOKEN`    | Application token, used by `send`. Sensitive.                                |
| `applicationId`   | `message`               | none                  | Id of the application. Needed by every method of `message` except `send`.    |

A global argument overrides its environment variable. When a method needs one
that is not set, it fails before it sends anything, and the error names the
argument and its variable, if any. Swamp refuses a literal value for a sensitive
argument: use an expression.

## The application type

| Method   | Does                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create` | Creates the application and stores its token. Refuses when the definition already tracks one. Gotify allows two applications with one name, and so does this. |
| `adopt`  | Tracks the existing application with the given `id`, in place of any other. Changes nothing on the server.                                                    |
| `get`    | Reads the tracked application and stores it. Fails when it is gone.                                                                                           |
| `sync`   | The same, but records `status: not_found` when it is gone.                                                                                                    |
| `update` | Pushes `name`, `description` and `defaultPriority`. One that is not given stays as it is on the server.                                                       |
| `delete` | Deletes the tracked application, or the one with the given `id`. Needs an [elevated client](#deleting-needs-an-elevated-client).                              |
| `list`   | Stores every application on the server, one record each.                                                                                                      |

The records, all without a token except the second:

| Record          | Resource | Holds                                                           |
| --------------- | -------- | --------------------------------------------------------------- |
| `<name>`        | `state`  | The tracked application.                                        |
| `secret-<name>` | `secret` | `token`, as a reference to the vault. Written by `create` only. |
| `item-<id>`     | `state`  | An application `list` found, or one `delete` removed by its id. |

Characters in `name` that are not safe in a file name, such as `/` and `:`, are
a dash in the record names. A `name` such as `item-7` is refused, because `list`
uses those.

After a delete the record holds `id`, `deletedAt` and `status`: `deleted`, or
`not_found` when the application was already gone, which is not an error.
`create` works again from there. `list` does not touch the records of
applications that have gone since the last `list`.

### The token is shown once

The server shows the token of an application only in its answer to `create`.

- `adopt` cannot obtain the token. Take it from where it was kept when the
  application was made. When `adopt` replaces an application that `create` made,
  `secret-<name>` still holds the token of the old one; the run warns about it.
- If the vault fails while `create` stores the token, the token is lost. The
  application is tracked by then, so `delete` and `create` start over.

### Renaming

The state is stored under `name`, so after changing `name` in a definition it
tracks nothing. Do not run `create` then: it makes a second application. Run
`adopt` with the id of the existing one, and then `update` to give it the new
name on the server:

```sh
swamp behavior run backup-app adopt --input id=7
swamp behavior run backup-app update
```

The id is in the record under the old name, and `list` finds it too. The token
stays in `secret-` and the old name, so a message definition that uses it needs
no change.

### Deleting needs an elevated client

Gotify 3 deletes an application only for a client that its user has elevated,
for a limited time. A token cannot elevate itself, and this extension takes
tokens only, so do it by hand before a `delete`. Both commands ask for your
Gotify password; the first shows the id of the client to use in the second:

```sh
curl -u admin https://gotify.example.net/client
curl -u admin -X POST -H 'Content-Type: application/json' \
  -d '{"durationSeconds": 600}' https://gotify.example.net/client/3/elevate
swamp behavior run backup-app delete
```

Without it `delete` fails with HTTP 403 and an error that says so, and nothing
is changed. Only for an application that is already gone it succeeds all the
same.

## The client type

One definition is one client, such as a phone or a script that reads messages:

```sh
swamp behavior create @mimor/gotify/client phone \
  --global-arg url=https://gotify.example.net \
  --global-arg 'clientToken=${{ vault.get(default, gotify-client-token) }}' \
  --global-arg name=phone
swamp behavior run phone create
```

`clientToken` is the token the methods present, not that of the client they
track. The token of a client that `create` made is in `secret-phone`, for other
definitions to use:
`${{ data.latest("phone", "secret-phone").attributes.token }}`. Mind that a
client token reads and changes everything its user has on the server.

The methods, the records and what is said above about
[the token](#the-token-is-shown-once), [renaming](#renaming) and
[elevation](#deleting-needs-an-elevated-client) are the same as for an
application, with these differences:

- `update` pushes only `name`. The expiry that was set elsewhere and the
  elevation of the client stay as they are.
- The state also holds what the server tells about the client, such as
  `lastUsed`, `expiresAfterInactivitySeconds` and, while it lasts,
  `elevatedUntil`. They are as old as the last `sync`.

### Deleting the client whose token is in use

`list` also finds the client behind `clientToken`, and Gotify lets an elevated
client delete itself. `delete` does not guard against that: it succeeds and is
recorded, and from then on every definition that uses the token fails with HTTP
401, a second `delete` included. To recover, create a client in the Gotify web
interface and put its token in the vault under the same key.

## The message type

One definition is the messages of one application. `send` needs only `appToken`.
The other methods need `clientToken` and `applicationId`, which can come from
the application definition:

```sh
swamp behavior create @mimor/gotify/message backup-messages \
  --global-arg url=https://gotify.example.net \
  --global-arg 'appToken=${{ data.latest("backup-app", "secret-backup").attributes.token }}' \
  --global-arg 'clientToken=${{ vault.get(default, gotify-client-token) }}' \
  --global-arg 'applicationId=${{ data.latest("backup-app", "backup").attributes.id }}'
swamp behavior run backup-messages list --input limit=20
swamp behavior run backup-messages delete --input id=42
swamp behavior run backup-messages deleteAll
```

| Method      | Token       | Does                                                                                           |
| ----------- | ----------- | ---------------------------------------------------------------------------------------------- |
| `send`      | application | Sends one message.                                                                             |
| `list`      | client      | Stores the newest messages of the application, at most `limit` (default 100), one record each. |
| `delete`    | client      | Deletes the message with the given `id`.                                                       |
| `deleteAll` | client      | Deletes every message of the application, and none of another.                                 |

The arguments of `send`:

| Argument   | Default                            | Meaning                                |
| ---------- | ---------------------------------- | -------------------------------------- |
| `message`  | required                           | The text. Must not be empty.           |
| `title`    | the application's name             | The title.                             |
| `priority` | the application's default priority | A whole number from 0 to 10.           |
| `markdown` | `false`                            | Whether clients render it as markdown. |

The records, none of which holds a token:

| Record      | Resource  | Holds                                                           |
| ----------- | --------- | --------------------------------------------------------------- |
| `sent`      | `message` | The message `send` sent last, as the server returned it.        |
| `item-<id>` | `message` | A message `list` found, or the record that `delete` ran for it. |
| `cleared`   | `cleared` | `applicationId` and `deletedAt` of the last `deleteAll`.        |

A `message` record holds the text of the message as plain swamp data. Each
version is kept for 7 days. Swamp no longer shows a record whose latest version
is older than that, and `swamp data gc` removes the files.

After a `delete` the record holds `id`, `deletedAt` and `status`: `deleted`, or
`not_found` when the message was already gone, which is not an error. A message
of another application is refused, although the server would delete it. Neither
method needs an elevated client. `list` and `deleteAll` do not touch the records
of messages that an earlier `list` stored and that have gone since.

When `list` stops at `limit` while the server has older messages, the log of the
run says so.

## The server type

One definition is one Gotify server:

```sh
swamp behavior create @mimor/gotify/server gotify \
  --global-arg url=https://gotify.example.net \
  --global-arg 'clientToken=${{ vault.get(default, gotify-client-token) }}'
swamp behavior run gotify status
```

| Method              | Token  | Does                                                               |
| ------------------- | ------ | ------------------------------------------------------------------ |
| `status`            | none   | Stores the version and the health of the server.                   |
| `deleteAllMessages` | client | Deletes every message on the server, of every application at once. |

`status` presents no token, also when `clientToken` is set, so a definition that
only runs `status` needs no `clientToken`. Gotify answers a health check of an
unhealthy server with HTTP 500 and the health in the body. `status` records that
health like any other, and succeeds, but logs a warning naming it. Any other
failure, of the version or of the health check, fails `status` and records
nothing.

`deleteAllMessages` cannot be undone and asks no confirmation. To empty one
application only, use `deleteAll` of the message type.

The records, none of which holds a token:

| Record    | Resource  | Holds                                                                                                 |
| --------- | --------- | ----------------------------------------------------------------------------------------------------- |
| `status`  | `status`  | `version`, `commit` and `buildDate` of the server, and `health` and `database`: green, orange or red. |
| `cleared` | `cleared` | `deletedAt` of the last `deleteAllMessages`.                                                          |

Read the version of the server:

```sh
swamp data query 'behavior("gotify") && name == "status"' --select content --json
```

## Errors

When the server refuses a request, the run fails with the HTTP status and the
server's own reason, and nothing is written:

```text
Gotify answered HTTP 401: you need to provide a valid access token or user credentials to access this api
```

Redirects are not followed, because the token would travel along to the other
address. Set `url` to the final address, `https://` included.

## Development

```sh
deno task fmt:check
deno task lint
deno task check
deno task test
```

The tests run against a local stand-in for the server and never reach a real
one. The terms used here are in [GLOSSARY.md](GLOSSARY.md).

## Licence

MIT, see [LICENSE](LICENSE).
