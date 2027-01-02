import 'package:remote_vibecoding_mobile/theme/app_theme_tokens.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/models/provider_capabilities.dart';
import 'package:remote_vibecoding_mobile/models/runtime_model_catalog.dart';
import 'package:remote_vibecoding_mobile/widgets/session_provider_model_picker.dart';
import 'package:remote_vibecoding_mobile/widgets/session_runtime_quick_selector.dart';
import 'package:remote_vibecoding_mobile/widgets/session_runtime_reasoning_slider.dart';
import 'package:remote_vibecoding_mobile/widgets/session_selection_label.dart';

const _duration = Duration(milliseconds: 180);
const _models = [
  RuntimeModelOptionModel(
    id: 'reasoning',
    label: '推理模型',
    source: 'codex',
    supportedReasoningEfforts: ['low', 'high'],
  ),
  RuntimeModelOptionModel(id: 'plain', label: '普通模型', source: 'codex'),
];
Finder _key(String key) => find.byKey(ValueKey(key));
Widget _host(Widget child, {bool disabled = false, bool accessible = false}) =>
    MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(
          disableAnimations: disabled,
          accessibleNavigation: accessible,
        ),
        child: child!,
      ),
      home: Scaffold(body: child),
    );
Finder get _labelOpacity => find.descendant(
  of: find.byType(SessionSelectionLabel),
  matching: find.byType(Opacity),
);
Finder get _stepOpacity => find
    .descendant(
      of: find.byType(SessionSelectionTransition),
      matching: find.byType(Opacity),
    )
    .first;

void main() {
  testWidgets('勾选180ms淡入轻缩放，取消及反向点选不移动文字', (tester) async {
    Future<void> mount(bool selected) => tester.pumpWidget(
      _host(SessionSelectionLabel(label: '模型', selected: selected)),
    );
    await mount(false);
    final textRect = tester.getRect(find.text('模型'));
    await mount(true);
    expect(tester.widget<Opacity>(_labelOpacity).opacity, 0);
    await tester.pump(const Duration(milliseconds: 90));
    expect(
      tester.widget<Opacity>(_labelOpacity).opacity,
      inExclusiveRange(0, 1),
    );
    expect(tester.getRect(find.text('模型')), textRect);
    await tester.pump(const Duration(milliseconds: 90));
    expect(tester.widget<Opacity>(_labelOpacity).opacity, 1);
    await mount(false);
    await tester.pump(const Duration(milliseconds: 60));
    expect(
      tester.widget<Opacity>(_labelOpacity).opacity,
      inExclusiveRange(0, 1),
    );
    await mount(true);
    await tester.pump(_duration);
    expect(find.byIcon(Icons.check_rounded), findsOneWidget);
    expect(tester.widget<Opacity>(_labelOpacity).opacity, 1);
    await mount(false);
    await tester.pump(_duration);
    expect(find.byIcon(Icons.check_rounded), findsNothing);
    expect(tester.getRect(find.text('模型')), textRect);
    await tester.pumpAndSettle();
    expect(tester.binding.transientCallbackCount, 0);
  });

  for (final accessible in [false, true]) {
    testWidgets('减少动效直接显示最终状态：辅助导航=$accessible', (tester) async {
      Future<void> mount(bool selected) => tester.pumpWidget(
        _host(
          Column(
            children: [
              SessionSelectionLabel(label: '模型', selected: selected),
              SessionSelectionTransition(
                stage: selected,
                child: const Text('当前步骤'),
              ),
              SessionRuntimeReasoningSlider(
                options: const [
                  SessionRuntimeReasoningOption(value: 'low', label: '低'),
                  SessionRuntimeReasoningOption(value: 'high', label: '高'),
                ],
                selectedEffort: selected ? 'high' : 'low',
                activeColor: Colors.blue,
                fastEnabled: true,
                enabled: true,
                onPreviewIndex: (_) {},
                onChanged: (_) {},
              ),
            ],
          ),
          disabled: !accessible,
          accessible: accessible,
        ),
      );
      await mount(false);
      await mount(true);
      expect(tester.widget<Opacity>(_labelOpacity).opacity, 1);
      expect(tester.widget<Opacity>(_stepOpacity).opacity, 1);
      expect(_key('session-runtime-fast-particles'), findsNothing);
      for (final positioned in tester.widgetList<AnimatedPositioned>(
        find.byType(AnimatedPositioned),
      )) {
        expect(positioned.duration, Duration.zero);
      }
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('步骤切换不保留旧树，可立即操作并快速返回，无逐帧子树重建', (tester) async {
    final sharedKey = GlobalKey();
    var builds = 0;
    var taps = 0;
    Future<void> mount(String stage) => tester.pumpWidget(
      _host(
        SessionSelectionTransition(
          stage: stage,
          child: Builder(
            key: sharedKey,
            builder: (context) {
              builds++;
              return TextButton(onPressed: () => taps++, child: Text(stage));
            },
          ),
        ),
      ),
    );
    await mount('模型');
    await tester.pumpAndSettle();
    await mount('推理');
    final buildsBeforeFrames = builds;
    expect(find.text('模型'), findsNothing);
    expect(tester.widget<Opacity>(_stepOpacity).opacity, closeTo(0.72, 0.001));
    await tester.tap(find.text('推理'));
    await tester.pump(const Duration(milliseconds: 60));
    expect(taps, 1);
    expect(builds, buildsBeforeFrames);
    await mount('模型');
    expect(find.text('推理'), findsNothing);
    expect(find.byKey(sharedKey), findsOneWidget);
    await tester.pump(_duration);
    expect(tester.widget<Opacity>(_stepOpacity).opacity, 1);
    await tester.pumpAndSettle();
    expect(tester.binding.transientCallbackCount, 0);
    await tester.pumpWidget(const SizedBox());
    expect(tester.takeException(), isNull);
  });

  testWidgets('分组模型表面过渡并保留600ms提交，步骤切换无旧列表', (tester) async {
    final selected = <SessionProviderModelSelection>[];
    await tester.pumpWidget(
      _host(
        SessionProviderModelPicker(
          providers: [
            RuntimeModelProviderModel(
              provider: 'codex',
              providerConfigId: 'p',
              label: 'Provider',
              models: _models,
              capabilities: ProviderCapabilitiesModel.fallback(
                sessionProvider: 'codex',
              ),
            ),
          ],
          onSelected: selected.add,
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('普通模型'));
    await tester.pump();
    final tile = find.byKey(
      const ValueKey(('session-model-picker-model', 'p', 'plain')),
    );
    final surface = tester.widget<Material>(
      find.ancestor(of: tile, matching: find.byType(Material)).first,
    );
    expect(surface.animationDuration, _duration);
    expect(surface.color, tester.element(tile).appThemeTokens.primarySoft);
    await tester.pump(_duration);
    expect(selected, isEmpty);
    await tester.pump(const Duration(milliseconds: 419));
    expect(selected, isEmpty);
    await tester.pump(const Duration(milliseconds: 1));
    expect(selected.single.model.id, 'plain');
    await tester.tap(find.text('推理模型'));
    await tester.pump();
    expect(_key('session-model-picker-models'), findsNothing);
    expect(_key('session-model-picker-reasoning'), findsOneWidget);
    await tester.tap(_key('session-model-picker-back'));
    await tester.pump();
    expect(_key('session-model-picker-reasoning'), findsNothing);
    expect(_key('session-model-picker-models'), findsOneWidget);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });

  testWidgets('快捷选择切步骤只挂载新面板，不等待180ms才允许选择', (tester) async {
    var saves = 0;
    await tester.pumpWidget(
      _host(
        Align(
          alignment: Alignment.bottomRight,
          child: SessionRuntimeQuickSelector(
            modelLabel: '推理模型',
            selectedModel: 'reasoning',
            effectiveModel: 'reasoning',
            reasoningEffort: 'low',
            enabled: true,
            startWithModels: true,
            loadAvailableModels: () async => _models,
            onSelected: (_) async => saves++,
          ),
        ),
      ),
    );
    await tester.tap(find.byType(TextButton));
    await tester.pumpAndSettle();
    await tester.tap(
      find.descendant(
        of: _key('session-runtime-model-panel'),
        matching: find.text('推理模型'),
      ),
    );
    await tester.pump();
    expect(_key('session-runtime-model-panel'), findsNothing);
    expect(_key('session-runtime-control-panel'), findsOneWidget);
    expect(saves, 1);
    expect(tester.widget<Opacity>(_stepOpacity).opacity, closeTo(0.72, 0.001));
    await tester.tap(_key('session-runtime-effort-stop-high'));
    await tester.pump();
    expect(saves, 2);
    await tester.pump(const Duration(milliseconds: 300));
    expect(_key('session-runtime-control-panel'), findsOneWidget);
    await tester.tapAt(const Offset(12, 12));
    await tester.pumpAndSettle();
    expect(_key('session-runtime-control-panel'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
