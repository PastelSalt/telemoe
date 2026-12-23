import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:telemoe/telemoe.dart';

/// A server that remembers what it was sent and can be told how to answer.
class Server {
  final requests = <http.Request>[];
  bool offline = false;
  int attempts = 0;
  int status = 204;
  String outcome = 'ok:1';

  late final client = MockClient((request) async {
    attempts++;
    if (offline) throw http.ClientException('offline');
    requests.add(request);
    return http.Response('', status, headers: {'x-telemoe': outcome});
  });

  List<Map<String, dynamic>> get bodies => [for (final r in requests) jsonDecode(r.body) as Map<String, dynamic>];
  List<Map<String, dynamic>> get events => [for (final b in bodies) ...(b['events'] as List).cast()];
  List<String> get views => [
    for (final e in events)
      if (e['name'] == 'view') e['location'] as String,
  ];
}

var clock = DateTime(2026, 12, 23, 12);

/// What a test started, to be stopped before it ends so that no timer or listener outlives it.
final started = <TeleMoe>[];

Future<TeleMoe> start(
  Server server, {
  String? version = '1.2.0',
  bool enabled = true,
  bool deviceModels = false,
  Future<String?> Function()? model,
}) async {
  final telemoe = await TeleMoe.start(
    endpoint: 'https://api.test/api/t',
    app: 'ShopApp',
    version: version,
    enabled: enabled,
    deviceModels: deviceModels,
    client: server.client,
    now: () => clock,
    model: model,
  );
  started.add(telemoe);
  return telemoe;
}

extension on WidgetTester {
  Future<void> wait(Duration time) async {
    clock = clock.add(time);
    await pump(time);
  }

  Future<void> settle() => pump(const Duration(milliseconds: 1));

  Future<void> stopAll() async {
    for (final telemoe in started) {
      unawaited(telemoe.stop());
    }
    started.clear();
    await settle();
  }

  void phone([Size size = const Size(393, 852)]) {
    view.devicePixelRatio = 3;
    view.physicalSize = size * 3;
    binding.platformDispatcher.localeTestValue = const Locale('en', 'US');
  }

  Future<void> states(List<AppLifecycleState> states) async {
    for (final state in states) {
      binding.handleAppLifecycleStateChanged(state);
    }
    await settle();
  }

  Future<void> leave() => states([AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]);

  Future<void> comeBack() => states([AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]);
}

void main() {
  final android = TargetPlatformVariant.only(TargetPlatform.android);

  void screen(String description, Future<void> Function(WidgetTester tester, Server server) body) {
    testWidgets(description, (tester) async {
      clock = DateTime(2026, 12, 23, 12);
      tester.phone();
      addTearDown(tester.view.reset);
      addTearDown(tester.binding.platformDispatcher.clearLocaleTestValue);
      addTearDown(() => tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed));
      await body(tester, Server());
      await tester.stopAll();
    }, variant: android);
  }

  screen('sends the first view as the shared fixture has it', (tester, server) async {
    final fixture = jsonDecode(File('../../spec/fixtures/flutter-app.json').readAsStringSync())['request'];
    (await start(server)).view('/orders');
    await tester.settle();
    final request = server.requests.single;
    expect(request.url.toString(), 'https://api.test/api/t');
    expect(request.headers['user-agent'], fixture['headers']['user-agent']);
    expect(request.headers['content-type'], startsWith('text/plain'));
    final body = jsonDecode(request.body) as Map<String, dynamic>;
    expect(body['session'], matches(RegExp(r'^[0-9a-f]{32}$')));
    expect({...body, 'session': 'fixture-session'}, fixture['body']);
  });

  screen('reads the app version itself when none is given', (tester, server) async {
    PackageInfo.setMockInitialValues(
      appName: 'Shop',
      packageName: 'test.shop',
      version: '3.1.0',
      buildNumber: '7',
      buildSignature: '',
    );
    (await start(server, version: null)).view('/');
    await tester.settle();
    expect(server.requests.single.headers['user-agent'], 'ShopApp/3.1.0 (Android)');
  });

  screen('sends events a moment later, together, with their properties', (tester, server) async {
    final telemoe = await start(server);
    telemoe.view('/');
    await tester.settle();
    telemoe.track('button_click', props: {'which': 'save', 'count': 2, 'on': true, 'bad': double.nan});
    telemoe.track('section_time', props: {'section': 'home'}, duration: const Duration(seconds: 9));
    await tester.settle();
    expect(server.requests, hasLength(1));
    await tester.wait(const Duration(seconds: 4));
    expect(server.requests, hasLength(2));
    final [click, time] = (server.bodies.last['events'] as List);
    expect(click, {
      'name': 'button_click',
      'location': '/',
      'ago_ms': 4000,
      'props': {'which': 'save', 'count': 2, 'on': true},
    });
    expect(time['ms'], 9000);
  });

  screen('reports time on each screen, counted only while the app is in front', (tester, server) async {
    final telemoe = await start(server);
    telemoe.view('/a');
    await tester.wait(const Duration(seconds: 10));
    await tester.states([AppLifecycleState.inactive]); // a notification shade, a phone call
    await tester.wait(const Duration(seconds: 100));
    await tester.states([AppLifecycleState.resumed]);
    await tester.wait(const Duration(seconds: 5));
    telemoe.view('b'); // a name without a slash is given one
    await tester.wait(const Duration(seconds: 7));
    await tester.leave();
    final time = [
      for (final e in server.events)
        if (e['name'] == 'engagement') (e['location'], e['ms']),
    ];
    expect(time, [('/a', 15000), ('/b', 7000)]);
    expect(server.views, ['/a', '/b']);
  });

  screen('starts a new visit, on the same screen, after half an hour away', (tester, server) async {
    final telemoe = await start(server);
    telemoe.view('/cart');
    await tester.settle();
    final first = server.bodies.first['session'];

    await tester.leave();
    clock = clock.add(const Duration(minutes: 29));
    await tester.comeBack();
    await tester.wait(const Duration(seconds: 4));
    expect(server.views, ['/cart']);

    await tester.leave();
    clock = clock.add(const Duration(minutes: 31));
    await tester.comeBack();
    await tester.wait(const Duration(seconds: 4));
    expect(server.views, ['/cart', '/cart']);
    expect(server.bodies.last['session'], isNot(first));
  });

  screen('keeps what it could not send, and drops it once it is too old to date', (tester, server) async {
    final telemoe = await start(server);
    server.offline = true;
    telemoe.view('/old');
    await tester.wait(const Duration(minutes: 8));
    telemoe.view('/new');
    await tester.settle();
    clock = clock.add(const Duration(minutes: 3));
    server.offline = false;
    await telemoe.flush();
    expect(server.views, ['/new']);
    expect(server.events.firstWhere((e) => e['name'] == 'view')['ago_ms'], 180000);
  });

  screen('tries again after a server fault, and not after a refusal', (tester, server) async {
    final telemoe = await start(server);
    server.status = 503;
    telemoe.view('/');
    await tester.settle();
    server.status = 204;
    server.outcome = 'dropped:error';
    await tester.wait(const Duration(seconds: 30));
    server.outcome = 'dropped:origin';
    await tester.wait(const Duration(seconds: 30));
    await tester.wait(const Duration(seconds: 90));
    expect(server.requests, hasLength(3));
  });

  screen('does not try again for every event while the server cannot be reached', (tester, server) async {
    final telemoe = await start(server);
    server.offline = true;
    for (var i = 0; i < 60; i++) {
      telemoe.track('tap');
      await tester.settle();
    }
    expect(server.attempts, 1);
    await tester.wait(const Duration(seconds: 30));
    expect(server.attempts, 2);
  });

  screen('sends no more in one request than a server accepts', (tester, server) async {
    final telemoe = await start(server);
    server.offline = true;
    for (var i = 0; i < 60; i++) {
      telemoe.track('tap');
    }
    await tester.settle();
    server.offline = false;
    await telemoe.flush();
    expect([for (final b in server.bodies) (b['events'] as List).length], [25, 25, 10]);

    server.requests.clear();
    for (var i = 0; i < 25; i++) {
      telemoe.track('note', props: {for (var p = 0; p < 8; p++) 'p$p': 'x' * 64});
    }
    await telemoe.flush();
    await tester.settle();
    expect(server.requests.every((r) => r.bodyBytes.length <= 16 * 1024), isTrue);
    expect(server.events, hasLength(25));
  });

  screen('sends nothing while turned off, and forgets what was waiting', (tester, server) async {
    final telemoe = await start(server, enabled: false);
    telemoe.view('/');
    telemoe.track('tap');
    await tester.wait(const Duration(seconds: 5));
    expect(server.requests, isEmpty);
    telemoe.enabled = true;
    telemoe.track('tap');
    telemoe.enabled = false;
    await tester.wait(const Duration(seconds: 5));
    expect(server.requests, isEmpty);
  });

  screen('sends the model only when asked', (tester, server) async {
    var asked = 0;
    Future<String?> model() async => ++asked > 0 ? 'SM-A546E' : null;
    (await start(server, model: model)).view('/');
    await tester.settle();
    expect(asked, 0);
    expect(server.bodies.last['context'], isNot(contains('model')));
    (await start(server, deviceModels: true, model: model)).view('/');
    await tester.settle();
    expect(server.bodies.last['context']['model'], 'SM-A546E');
  });

  screen('works where the model cannot be read', (tester, server) async {
    (await start(server, deviceModels: true, model: () => Future.error(StateError('no plugin')))).view('/');
    await tester.settle();
    expect(server.views, ['/']);
  });

  screen('tells a tablet from a phone', (tester, server) async {
    tester.phone(const Size(820, 1180));
    (await start(server)).view('/');
    await tester.settle();
    expect(server.bodies.single['context'], {'device': 'tablet', 'locale': 'en', 'width': 820});
  });

  testWidgets('names a computer as one', (tester) async {
    final server = Server();
    (await start(server)).view('/');
    await tester.pump(const Duration(milliseconds: 1));
    expect(server.bodies.single['context']['device'], 'desktop');
    expect(
      server.requests.single.headers['user-agent'],
      'ShopApp/1.2.0 (${{TargetPlatform.macOS: 'macOS', TargetPlatform.windows: 'Windows', TargetPlatform.linux: 'Linux'}[defaultTargetPlatform]})',
    );
    await tester.stopAll();
  }, variant: TargetPlatformVariant.desktop());

  screen('never throws into the app', (tester, server) async {
    final telemoe = await TeleMoe.start(
      endpoint: 'https://api.test/api/t',
      app: 'ShopApp',
      version: '1.0',
      client: MockClient((_) => throw StateError('broken')),
    );
    telemoe.view('/');
    telemoe.track('tap', props: {'when': DateTime(2026)});
    telemoe.follow(ValueNotifier(0), location: () => throw StateError('app bug'));
    await tester.wait(const Duration(seconds: 5));
    await telemoe.stop();
    expect(tester.takeException(), isNull);
  });

  test('refuses a name or an address a server could not accept', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    for (final app in ['', 'My App', 'x' * 41]) {
      await expectLater(TeleMoe.start(endpoint: 'https://a.test/api/t', app: app, version: '1'), throwsArgumentError);
    }
    await expectLater(TeleMoe.start(endpoint: '/api/t', app: 'ShopApp', version: '1'), throwsArgumentError);
  });

  screen('counts the screens of a plain Navigator by their route names', (tester, server) async {
    final telemoe = await start(server);
    final navigator = GlobalKey<NavigatorState>();
    await tester.pumpWidget(
      MaterialApp(
        navigatorKey: navigator,
        navigatorObservers: [telemoe.observer],
        routes: {'/': (_) => const Text('home'), '/about': (_) => const Text('about')},
      ),
    );
    navigator.currentState!.pushNamed('/about');
    await tester.pumpAndSettle();
    showDialog<void>(context: navigator.currentContext!, builder: (_) => const Text('hello'));
    await tester.pumpAndSettle();
    navigator.currentState!
      ..pop()
      ..pop();
    await tester.pumpAndSettle();
    await telemoe.flush();
    expect(server.views, ['/', '/about', '/']);
  });

  screen('follows a router, naming screens by their pattern', (tester, server) async {
    final telemoe = await start(server);
    final router = GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (_, _) => const Text('home'),
          routes: [GoRoute(path: 'orders/:id', builder: (_, _) => const Text('order'))],
        ),
        GoRoute(path: '/about', builder: (_, _) => const Text('about')),
      ],
    );
    telemoe.follow(router.routerDelegate, location: () => router.state.fullPath!, address: () => router.state.uri.path);
    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();
    router.go('/orders/41');
    await tester.pumpAndSettle();
    router.go('/orders/42');
    await tester.pumpAndSettle();
    router.push('/about');
    await tester.pumpAndSettle();
    router.pop();
    await tester.pumpAndSettle();
    await telemoe.flush();
    expect(server.views, ['/', '/orders/:id', '/orders/:id', '/about', '/orders/:id']);
  });
}
