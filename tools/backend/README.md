Hono backend server for [Cyberismo Solution](https://cyberismo.com/solution)

## Mock identities

With `AUTH_MODE=mock` the roster is on: alice (Admin), bob (Editor) and carol
(Reader). `?user=<name>` sets a `mock-user` cookie and `?role=<role>` a
`mock-role` cookie, both sticky until `=default` clears them; the cookie is
per browser profile, so a tab cannot outrank the profile it lives in.
`?as=<name>` names a roster identity for that one request without touching
either cookie, which is how a second participant is scripted from a tab
already signed in as someone else; being a one-shot identity rather than the
tab's session, it is not subject to that expiry. `?ttl=<seconds>` gives
the session an expiry, which is how rotation and the 401 after it can be
watched without waiting out the default stream lifetime; `?ttl=default`
clears it. `?user=`, `?as=` and `?ttl=` all need the roster, so `cyberismo app`
sessions can neither switch identity nor expire; `?role=` works either way.

The open-source server has no access rules or user roles of its own:
`createServer` takes the host's policy, and `allowAll` lets everyone do
anything. The roles above are the mock's: the development server and
`cyberismo app` give `mockRolePolicy`, so that the app can be tried as each
of them (`MOCK_ROLE_GRANTS`). A host with signed-in users composes the
server with its own auth provider and policy; `AUTH_MODE=idp` is no longer
served.

Locally: `pnpm dev`, then visit `/api/auth/me?user=alice` and `?user=bob` in
separate browser profiles, reloading the app after a change. In one profile,
open the app as Alice and drive Bob from the console with `?as=bob`: his SSE
stream yields a `connectionId`, and `PUT .../events/presence?as=bob` or
`PATCH .../cards/:key/fields?as=bob` then shows up in Alice's tab.

## Logging

The standalone server (`pnpm start`, `pnpm dev`, the container) writes its
logs to stdout as JSON lines, one record each, from `LOG_LEVEL` up: `trace`,
`debug`, `info` (the default), `warn`, `error` or `fatal`, in any case;
`silent` turns logging off. Another value stops it at startup. Folders it skipped and projects that failed to load are log
records too. Its messages for people, such as the URL it serves, go to stderr.
With `--export` it logs to stderr instead, next to its messages.
`cyberismo app` logs to the daily files that `cyberismo logs` finds instead.

Every response carries `X-Request-Id`, a new ID such as `7F3K-92QD`, and
every record logged for the request carries it as `requestId`:
`cyberismo logs --request 7F3K-92QD` prints that request's records, and on
stdout the ID finds them in whatever collects the logs. An `X-Request-Id`
the request came with, from a proxy, is logged as `ingressId`.
