# TeleMoe for Flutter

Counts screens, the time on them and your declared events, and sends them to your app's own TeleMoe server (set up as
in [AGENTS.md](../../AGENTS.md)). Android, iOS, desktop and web.

## Add it

```yaml
dependencies:
  telemoe:
    git:
      url: https://github.com/PastelSalt/telemoe.git
      path: clients/flutter
      ref: # the commit your server pins
```

On the server, name the app: `createTeleMoe({ ..., allowApps: ['ShopApp'] })`. A Flutter **web** app is a page instead:
list the address it is served from in `allowOrigins`, unless that is the server's own.

In the app:

```dart
final telemoe = await TeleMoe.start(
  endpoint: 'https://example.com/api/t',
  app: 'ShopApp',
  enabled: kReleaseMode, // or your runs while developing are counted too
);
```

Android release builds need `<uses-permission android:name="android.permission.INTERNET"/>` in
`android/app/src/main/AndroidManifest.xml`; a macOS app needs the `com.apple.security.network.client` entitlement.

## Count screens

With go_router, by the route's pattern, so no identifier is sent:

```dart
telemoe.follow(router.routerDelegate,
    location: () => router.state.fullPath!, address: () => router.state.uri.path);
```

With a plain `Navigator`, by route name: `MaterialApp(navigatorObservers: [telemoe.observer], ...)`.
Anywhere else: `telemoe.view('/cart')`.

## Count events

Events must be in the server's event list, as for a website.

```dart
telemoe.track('button_click', props: {'which': 'save'});
```

## What it does

- Time on a screen counts only while the app is in front. After more than 30 minutes away, a new visit starts.
- Events wait in memory and are sent within seconds. Without a connection they are retried, and dropped once they are
  10 minutes old: the server cannot date anything older. Nothing is written to the device.
- The app's version is sent in the User-Agent and listed on the statistics screen.
- `telemoe.enabled = false` sends nothing more. To keep that choice, store it in your app and pass it to `start`.
- `deviceModels: true` sends the model (`SM-A546E`, `iPhone 16 Pro`). The server keeps it only with its own
  `deviceModels` on; add it to your privacy page.
- `debug: true` prints each reply, such as `204 ok:1` or `204 dropped:origin` (the app is not in `allowApps`).

An app on Google Play or the App Store must declare these statistics: "App interactions" for Google, "Product
Interaction" for Apple, both for analytics.

## Develop

`flutter test` and `flutter analyze`. To try it against a real server, from the repository's root:

```sh
npm run build && node scripts/app-server.mjs
```

then, here, with `TELEMOE_TEST_ENDPOINT=http://127.0.0.1:4181/api/t` set, `flutter test`.
