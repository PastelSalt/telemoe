# Security

Please report a vulnerability privately to Moeko Works (GitHub security advisory on this repository), not in a
public issue.

## Notes for apps that use TeleMoe

- Statistics are closed unless your `authorize` allows the request. Use your existing admin sign-in.
- `clientIp` must come from a proxy you trust, not from a header a visitor can set.
- The same-origin check and the rate limit reduce junk. They do not stop someone who scripts requests on purpose.
- The rate limit is per server instance. There is no database quota yet.
