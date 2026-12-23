/// TeleMoe for Flutter. Counts screens, time on them and the events the app declares, and sends them to the app's own
/// TeleMoe server. Nothing is written to the device: a random code per visit and a short queue live in memory.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';

const _sdk = 'flutter/0.1.0';
const _wait = Duration(seconds: 4);
const _retry = Duration(seconds: 30);
const _timeout = Duration(seconds: 10);

/// Back after this long away, the app is on a new visit.
const _away = Duration(minutes: 30);

/// A server dates nothing further back than this, so an older event is dropped rather than misdated.
const _tooOld = Duration(minutes: 10);
const _maxBatch = 25;
const _maxBytes = 15 * 1024; // a server refuses more than 16 KB
const _maxQueued = 200;

/// A device whose shorter side is under this is a phone.
const _tabletSide = 600;

final _appName = RegExp(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$');
final _appVersion = RegExp(r'^[0-9][0-9A-Za-z.+_-]{0,23}$');

class _Event {
  _Event(this.name, this.location, this.at, this.session, {this.ms, this.props});

  final String name, location, session;
  final DateTime at;
  final int? ms;
  final Map<String, Object>? props;

  Map<String, Object> toJson(DateTime sentAt) => {
    'name': name,
    'location': location,
    'ago_ms': max(0, sentAt.difference(at).inMilliseconds),
    'ms': ?ms,
    'props': ?props,
  };
}

class TeleMoe with WidgetsBindingObserver {
  TeleMoe._(
    this._endpoint,
    this._agent,
    this._model,
    this._client,
    this._ownsClient,
    this._now,
    this._enabled,
    this._debug,
  );

  /// Starts counting. [app] must be listed in the server's `allowApps`, and [endpoint] is the server's full TeleMoe
  /// address, such as `https://example.com/api/t`.
  ///
  /// [version] is read from the app when not given. [deviceModels] sends the phone's model ("SM-A546E",
  /// "iPhone 16 Pro"); the server keeps it only when its own `deviceModels` is on.
  static Future<TeleMoe> start({
    required String endpoint,
    required String app,
    String? version,
    bool enabled = true,
    bool deviceModels = false,
    bool debug = false,
    http.Client? client,
    @visibleForTesting DateTime Function()? now,
    @visibleForTesting Future<String?> Function()? model,
  }) async {
    if (!_appName.hasMatch(app)) throw ArgumentError.value(app, 'app', 'use letters, digits, ".", "_" or "-"');
    var address = Uri.parse(endpoint);
    if (kIsWeb) address = Uri.base.resolveUri(address);
    if (!address.isScheme('https') && !address.isScheme('http')) {
      throw ArgumentError.value(endpoint, 'endpoint', 'give the full address, starting with https://');
    }
    WidgetsFlutterBinding.ensureInitialized();

    var ownVersion = version;
    if (ownVersion == null && !kIsWeb) {
      ownVersion = await _quietly(() async => (await PackageInfo.fromPlatform()).version);
    }
    // a page may not choose its User-Agent; the server knows it by where it was loaded from
    String? agent;
    if (!kIsWeb) {
      final named = ownVersion != null && _appVersion.hasMatch(ownVersion) ? '$app/$ownVersion' : app;
      agent = '$named (${_systemName()})';
    }
    final telemoe = TeleMoe._(
      address,
      agent,
      deviceModels ? await _quietly(model ?? _readModel) : null,
      client ?? http.Client(),
      client == null,
      now ?? DateTime.now,
      enabled,
      debug,
    );
    WidgetsBinding.instance.addObserver(telemoe);
    return telemoe;
  }

  final Uri _endpoint;
  final String? _agent, _model;
  final http.Client _client;
  final bool _ownsClient, _debug;
  final DateTime Function() _now;
  bool _enabled, _stopped = false;

  /// the last send did not get through: wait for the retry, rather than try again for every event
  bool _failing = false;

  String _session = _newSession();
  final _queue = <_Event>[];
  Timer? _timer;
  Future<void>? _sending;
  String? _screen;
  // the clock runs while the app is in front; `_seen` is what it has counted and not yet reported
  DateTime? _since;
  Duration _seen = Duration.zero;
  DateTime? _leftAt;
  final _unfollow = <VoidCallback>[];

  /// Turning this off drops what is waiting and sends nothing more, for an app's own "don't count me" setting. The
  /// app remembers the choice: TeleMoe stores nothing.
  bool get enabled => _enabled;
  set enabled(bool value) {
    _enabled = value;
    if (value) {
      _watch();
    } else {
      _queue.clear();
      _timer?.cancel();
      _timer = null;
      _since = null;
      _seen = Duration.zero;
    }
  }

  /// Counts a screen. Give the route's pattern ("/orders/:id"), not an address that holds anything private.
  void view(String location) {
    if (!_enabled || _stopped) return;
    _report();
    _screen = location.startsWith('/') ? location : '/$location';
    _watch();
    _push('view', _screen!);
    unawaited(flush());
  }

  /// Records an event from the app's catalogue. Values are text, numbers or true and false.
  void track(String name, {Map<String, Object?>? props, Duration? duration}) {
    if (!_enabled || _stopped) return;
    final kept = <String, Object>{
      for (final MapEntry(:key, :value) in (props ?? const <String, Object?>{}).entries)
        if (value is String || value is bool || (value is num && value.isFinite)) key: value!,
    };
    _push(
      name,
      _screen ?? '/',
      ms: duration == null || duration.isNegative ? null : duration.inMilliseconds,
      props: kept.isEmpty ? null : kept,
    );
  }

  /// Counts the screens of a plain [Navigator] by their route names: `navigatorObservers: [telemoe.observer]`.
  /// Pages without a name, and dialogs, are not counted.
  late final NavigatorObserver observer = _Screens(this);

  /// Counts a screen whenever [changes] announces one, for routers such as go_router:
  ///
  /// ```dart
  /// telemoe.follow(router.routerDelegate,
  ///     location: () => router.state.fullPath!, address: () => router.state.uri.path);
  /// ```
  ///
  /// [location] is what is recorded. [address] tells two screens of one pattern apart; it is never sent.
  void follow(Listenable changes, {required String Function() location, String Function()? address}) {
    String? last;
    void changed() {
      try {
        final key = (address ?? location)();
        if (key == last) return;
        final next = location();
        last = key;
        view(next);
      } catch (error) {
        _log('$error'); // a router with no screen yet, or an app's mistake
      }
    }

    changes.addListener(changed);
    _unfollow.add(() => changes.removeListener(changed));
    changed();
  }

  /// Sends what is waiting now. It never fails: what could not be sent is kept for a while.
  Future<void> flush() {
    _timer?.cancel();
    _timer = null;
    if (_sending != null) return _sending!;
    if (_queue.isEmpty) return Future.value();
    return _sending = _drain();
  }

  /// Sends what is waiting and stops counting.
  Future<void> stop() async {
    if (_stopped) return;
    _report();
    _stopped = true;
    WidgetsBinding.instance.removeObserver(this);
    for (final undo in _unfollow) {
      undo();
    }
    await flush();
    if (_ownsClient) _client.close();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!_enabled) return;
    if (state == AppLifecycleState.resumed) {
      final left = _leftAt;
      _leftAt = null;
      if (left != null && _now().difference(left) > _away) {
        _session = _newSession();
        if (_screen case final screen?) view(screen);
      }
      _watch(state);
      return;
    }
    _watch(state);
    if (state == AppLifecycleState.inactive) return;
    // out of sight: report now, because the system may stop the app without another word
    _leftAt ??= _now();
    _report();
    unawaited(flush());
  }

  /// Starts or pauses the clock.
  void _watch([AppLifecycleState? state]) {
    final current = state ?? WidgetsBinding.instance.lifecycleState;
    if (current == null || current == AppLifecycleState.resumed) {
      _since ??= _now();
    } else if (_since != null) {
      _seen += _now().difference(_since!);
      _since = null;
    }
  }

  /// Time on the screen since the last report, as an event for the screen it was spent on.
  void _report() {
    final time = _seen + (_since == null ? Duration.zero : _now().difference(_since!));
    _seen = Duration.zero;
    _since = null;
    if (time.inMilliseconds > 0 && _screen != null && _enabled) {
      _push('engagement', _screen!, ms: time.inMilliseconds);
    }
  }

  void _push(String name, String location, {int? ms, Map<String, Object>? props}) {
    _queue.add(_Event(name, location, _now(), _session, ms: ms, props: props));
    if (_queue.length > _maxQueued) _queue.removeAt(0);
    if (_queue.length >= _maxBatch && !_failing) {
      unawaited(flush());
    } else {
      _timer ??= Timer(_failing ? _retry : _wait, flush);
    }
  }

  Future<void> _drain() async {
    await null; // so that `_sending` is set before anything here can clear it
    try {
      while (true) {
        final sentAt = _now();
        _queue.removeWhere((event) => sentAt.difference(event.at) > _tooOld);
        if (_queue.isEmpty) return;
        final session = _queue.first.session;
        final batch = <_Event>[];
        var body = '';
        for (final event in _queue) {
          if (event.session != session || batch.length == _maxBatch) break;
          final longer = _encode(session, [...batch, event], sentAt);
          if (batch.isNotEmpty && utf8.encode(longer).length > _maxBytes) break;
          batch.add(event);
          body = longer;
        }
        _queue.removeRange(0, batch.length);
        _failing = !await _send(body);
        if (!_failing) continue;
        if (!_enabled) return;
        _queue.insertAll(0, batch);
        // no timer while out of sight: the next event, or coming back, sends it
        if (!_stopped && _leftAt == null) _timer ??= Timer(_retry, flush);
        return;
      }
    } finally {
      _sending = null;
    }
  }

  /// False when it is worth sending again.
  Future<bool> _send(String body) async {
    try {
      final response = await _client
          .post(_endpoint, body: body, headers: {'content-type': 'text/plain;charset=UTF-8', 'user-agent': ?_agent})
          .timeout(_timeout);
      final outcome = response.headers['x-telemoe'];
      _log('${response.statusCode} $outcome');
      return response.statusCode < 500 && response.statusCode != 429 && outcome != 'dropped:error';
    } catch (error) {
      _log('$error');
      return false;
    }
  }

  String _encode(String session, List<_Event> events, DateTime sentAt) => jsonEncode({
    'v': 1,
    'sdk': _sdk,
    'session': session,
    'context': _context(),
    'events': [for (final event in events) event.toJson(sentAt)],
  });

  /// Coarse facts about the device, read when sending: at start the window may have no size yet.
  Map<String, Object> _context() {
    final views = WidgetsBinding.instance.platformDispatcher.views;
    final size = views.isEmpty ? Size.zero : views.first.physicalSize / views.first.devicePixelRatio;
    final handheld = defaultTargetPlatform == TargetPlatform.android || defaultTargetPlatform == TargetPlatform.iOS;
    final language = WidgetsBinding.instance.platformDispatcher.locale.languageCode;
    return {
      if (!handheld)
        'device': 'desktop'
      else if (size.width > 0)
        'device': size.shortestSide < _tabletSide ? 'mobile' : 'tablet',
      if (language != 'und') 'locale': language,
      if (size.width > 0) 'width': size.width.round(),
      'model': ?_model,
    };
  }

  void _log(String message) {
    if (_debug) debugPrint('telemoe $message');
  }
}

class _Screens extends NavigatorObserver {
  _Screens(this._telemoe);

  final TeleMoe _telemoe;

  void _count(Route<dynamic>? route) {
    final name = route is PageRoute ? route.settings.name : null;
    if (name != null) _telemoe.view(name);
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) => _count(route);

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) => _count(newRoute);

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    // closing a dialog does not show the screen again
    if (route is PageRoute) _count(previousRoute);
  }
}

String _newSession() {
  final random = Random.secure();
  return List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
}

String _systemName() => switch (defaultTargetPlatform) {
  TargetPlatform.android => 'Android',
  TargetPlatform.iOS => 'iOS',
  TargetPlatform.macOS => 'macOS',
  TargetPlatform.windows => 'Windows',
  TargetPlatform.linux => 'Linux',
  TargetPlatform.fuchsia => 'Fuchsia',
};

Future<String?> _readModel() async {
  if (kIsWeb) return null;
  final device = DeviceInfoPlugin();
  return switch (defaultTargetPlatform) {
    TargetPlatform.android => (await device.androidInfo).model,
    TargetPlatform.iOS => (await device.iosInfo).modelName,
    _ => null,
  };
}

/// What [read] gives, or null where the app cannot tell: a missing plugin must not stop the app from starting.
Future<String?> _quietly(Future<String?> Function() read) async {
  try {
    return await read().timeout(const Duration(seconds: 2));
  } catch (_) {
    return null;
  }
}
