// The client against a real server (scripts/app-server.mjs): the only check that its headers arrive as written.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:telemoe/telemoe.dart';

void main() {
  final endpoint = Platform.environment['TELEMOE_TEST_ENDPOINT'];

  test('a real server records what the client sends', () async {
    final telemoe = await TeleMoe.start(endpoint: endpoint!, app: 'ShopApp', version: '1.2.0');
    telemoe.view('/orders');
    telemoe.track('tap');
    await telemoe.flush();
    await telemoe.stop();

    final stats = jsonDecode(await http.read(Uri.parse('$endpoint?stats&days=1'))) as Map<String, dynamic>;
    List<String> values(String list) => [for (final row in stats['top'][list] as List) row['value'] as String];
    expect(values('browser'), contains('ShopApp'));
    expect(values('version'), contains('1.2.0'));
    expect(values('location'), contains('/orders'));
    expect([for (final event in stats['events'] as List) event['name']], contains('tap'));
  }, skip: endpoint == null ? 'set TELEMOE_TEST_ENDPOINT to run against a server' : false);
}
