# Gotify

The language of `@mimor/gotify`, a swamp extension that drives a
[Gotify](https://gotify.net) server.

## Language

**Application**: A sender registered on the Gotify server. Messages are sent as
an application. _Avoid_: app, channel, topic

**Client**: A reader or administrator registered on the Gotify server. _Avoid_:
device, subscriber, user

**Server**: One Gotify installation, with its own applications, clients and
messages. _Avoid_: instance, host

**Message**: One notification an application sent. _Avoid_: notification, alert,
push

**Application token**: The secret of one application. It can send messages and
nothing else. _Avoid_: API key, app key

**Client token**: The secret of one client. The extension uses it for everything
except sending. _Avoid_: API key, admin token

**Adopt**: To bring an application or client that already exists on the server
under a behavior, without creating it. _Avoid_: import, claim

**Track**: What a behavior does with the one application or client whose id its
stored state holds. _Avoid_: own, manage

**Elevated client**: A client that the user has confirmed with a password, for a
limited time. The server deletes applications and clients only for an elevated
client. _Avoid_: admin client, privileged token
