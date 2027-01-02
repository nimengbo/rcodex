import 'dart:async';
import 'package:remote_vibecoding_mobile/theme/app_modal_style.dart';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_tokens.dart';
import 'package:remote_vibecoding_mobile/l10n/app_locale_preset.dart';
import 'package:remote_vibecoding_mobile/l10n/app_text.dart';
import 'package:remote_vibecoding_mobile/models/provider_capabilities.dart';
import 'package:remote_vibecoding_mobile/models/runtime_model_catalog.dart';
import 'package:remote_vibecoding_mobile/widgets/session_reasoning_effort_icon.dart';
import 'package:remote_vibecoding_mobile/widgets/session_runtime_config_sheet.dart';
import 'package:remote_vibecoding_mobile/widgets/session_runtime_quick_selector.dart';

void main() {
  const models = [
    RuntimeModelOptionModel(
      id: 'gpt-5.6-sol',
      label: 'GPT-5.6 Sol',
      source: 'codex',
      supportedReasoningEfforts: [
        'low',
        'medium',
        'high',
        'xhigh',
        'max',
        'ultra',
      ],
      supportedServiceTiers: ['fast'],
    ),
    RuntimeModelOptionModel(
      id: 'gpt-5.6-terra',
      label: 'GPT-5.6 Terra',
      source: 'codex',
      supportedReasoningEfforts: [
        'low',
        'medium',
        'high',
        'xhigh',
        'max',
        'ultra',
      ],
      supportedServiceTiers: ['fast'],
    ),
    RuntimeModelOptionModel(
      id: 'gpt-5.6-luna',
      label: 'GPT-5.6 Luna',
      source: 'codex',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    ),
  ];

  setUp(() {
    AppText.setLocalePreset(AppLocalePreset.zh);
  });

  tearDown(() {
    AppText.setLocalePreset(AppLocalePreset.zh);
  });

  Future<void> tapEffortStop(WidgetTester tester, String effort) async {
    final stop = find.byKey(ValueKey('session-runtime-effort-stop-$effort'));
    expect(stop, findsOneWidget);
    await tester.tap(stop);
    await tester.pump();
  }

  testWidgets('两排快捷弹窗展示模型能力并即时切换推理强度', (tester) async {
    SessionRuntimeConfigDraft? selected;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT 5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'max',
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (config) async {
                selected = config;
              },
            ),
          ),
        ),
      ),
    );

    expect(find.text('GPT 5.6 Sol'), findsOneWidget);
    expect(find.textContaining('最高 Max'), findsNothing);
    final effortIcon = tester.widget<SessionReasoningEffortIcon>(
      find.byKey(const ValueKey('session-runtime-anchor-reasoning-icon')),
    );
    expect(effortIcon.effort, 'max');
    expect(reasoningEffortIconLevel(effortIcon.effort), 5);
    expect(
      find.descendant(
        of: find.byKey(const ValueKey('session-runtime-anchor-reasoning-icon')),
        matching: find.byIcon(Icons.psychology_rounded),
      ),
      findsOneWidget,
    );
    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
      findsOneWidget,
    );
    expect(find.text('最高 Max'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('session-runtime-model-button')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('session-runtime-effort-slider')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('session-runtime-effort-stop-xhigh')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('session-runtime-effort-stop-ultra')),
      findsOneWidget,
    );

    await tapEffortStop(tester, 'ultra');

    expect(selected?.model, 'gpt-5.6-sol');
    expect(selected?.reasoningEffort, 'ultra');
    // 选完推理强度后保留浮层方便微调，点击菜单外区域后平滑关闭。
    await tester.pump(const Duration(milliseconds: 300));
    expect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
      findsOneWidget,
    );
    await tester.tapAt(const Offset(12, 12));
    await tester.pumpAndSettle();
    expect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
      findsNothing,
    );
  });

  testWidgets('推理强度选择器支持手指左右拖动跨档位', (tester) async {
    SessionRuntimeConfigDraft? selected;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT 5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'low',
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (config) async => selected = config,
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();
    final sliderRect = tester.getRect(
      find.byKey(const ValueKey('session-runtime-effort-slider')),
    );
    await tester.dragFrom(
      Offset(sliderRect.left + 24, sliderRect.center.dy),
      Offset(sliderRect.width - 48, 0),
    );
    await tester.pump();

    expect(selected?.reasoningEffort, 'ultra');
    await tester.pump(const Duration(milliseconds: 300));
    expect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
      findsOneWidget,
    );
    await tester.tapAt(const Offset(12, 12));
    await tester.pumpAndSettle();
    expect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
      findsNothing,
    );
  });

  testWidgets('切换到 Luna 时清除不支持的 Ultra', (tester) async {
    SessionRuntimeConfigDraft? selected;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT 5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'ultra',
              serviceTier: 'fast',
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (config) async {
                selected = config;
              },
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 550));
    await tester.tap(
      find.byKey(const ValueKey('session-runtime-model-button')),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('GPT-5.6 Luna'));
    await tester.pump();
    await tester.pump();

    expect(selected?.model, 'gpt-5.6-luna');
    expect(selected?.reasoningEffort, isNull);
    expect(selected?.serviceTier, isNull);
    expect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
      findsOneWidget,
    );
  });

  testWidgets('快捷模型菜单不展示 Provider 默认项，只列具体模型', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: '模型同步中',
              selectedModel: null,
              effectiveModel: '',
              reasoningEffort: null,
              enabled: true,
              loadAvailableModels: () async => models,
              loadProviderCatalog: () async => const RuntimeModelProviderModel(
                provider: 'deepseek-harness',
                label: 'DSH',
                models: models,
                capabilities: ProviderCapabilitiesModel.safe(),
                defaultModelSource: 'runtime-default',
              ),
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();
    await tester.tap(
      find.byKey(const ValueKey('session-runtime-model-button')),
    );
    await tester.pumpAndSettle();

    expect(find.text('由 Provider 决定'), findsNothing);
    expect(find.textContaining('默认'), findsNothing);
  });

  testWidgets('Fast 闪电使用主色并启动向右粒子，点击后切回标准', (tester) async {
    SessionRuntimeConfigDraft? selected;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT 5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'max',
              serviceTier: 'fast',
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (config) async {
                selected = config;
              },
            ),
          ),
        ),
      ),
    );

    expect(find.text('GPT 5.6 Sol'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('session-runtime-anchor-fast-icon')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('session-runtime-anchor-reasoning-icon')),
      findsOneWidget,
    );
    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 550));

    final fastIcon = tester.widget<Icon>(
      find.descendant(
        of: find.byKey(const ValueKey('session-runtime-fast-toggle')),
        matching: find.byIcon(Icons.bolt_rounded),
      ),
    );
    expect(fastIcon.color, AppThemeTokens.professionalLight.primary);
    expect(
      find.byKey(const ValueKey('session-runtime-fast-particles')),
      findsOneWidget,
    );
    await tester.tap(find.byKey(const ValueKey('session-runtime-fast-toggle')));
    await tester.pump();

    expect(selected?.model, 'gpt-5.6-sol');
    expect(selected?.reasoningEffort, 'max');
    expect(selected?.serviceTier, isNull);
    expect(
      find.byKey(const ValueKey('session-runtime-fast-particles')),
      findsNothing,
    );
  });

  testWidgets('Fast 弹窗关闭后停止粒子动画', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT 5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'max',
              serviceTier: 'fast',
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 550));
    expect(
      find.byKey(const ValueKey('session-runtime-fast-particles')),
      findsOneWidget,
    );

    await tester.tapAt(const Offset(12, 12));
    await tester.pumpAndSettle();
    expect(
      find.byKey(const ValueKey('session-runtime-fast-particles')),
      findsNothing,
    );
  });

  testWidgets('Ultra 档位使用独立强调色，其他档位使用主色', (tester) async {
    Future<Color?> openWithEffort(String effort) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Align(
              alignment: Alignment.bottomRight,
              child: SessionRuntimeQuickSelector(
                key: ValueKey('selector-$effort'),
                modelLabel: 'GPT 5.6 Sol',
                selectedModel: 'gpt-5.6-sol',
                effectiveModel: 'gpt-5.6-sol',
                reasoningEffort: effort,
                enabled: true,
                loadAvailableModels: () async => models,
                onSelected: (_) async {},
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
      await tester.pumpAndSettle();
      final fill = tester.widget<AnimatedContainer>(
        find.byKey(const ValueKey('session-runtime-effort-fill')),
      );
      return (fill.decoration as BoxDecoration).gradient!.colors[1];
    }

    expect(await openWithEffort('high'), AppThemeTokens.professionalLight.primary);
    expect(await openWithEffort('ultra'), AppThemeTokens.professionalLight.accent);
  });

  testWidgets('Luna 菜单不展示 Ultra', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT 5.6 Luna',
              selectedModel: 'gpt-5.6-luna',
              effectiveModel: 'gpt-5.6-luna',
              reasoningEffort: 'max',
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();

    expect(find.text('最高 Max'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('session-runtime-effort-stop-max')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('session-runtime-effort-stop-ultra')),
      findsNothing,
    );
  });

  testWidgets('英文小屏和大字体下快捷菜单不溢出', (tester) async {
    tester.view.physicalSize = const Size(320, 568);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    AppText.setLocalePreset(AppLocalePreset.en);

    await tester.pumpWidget(
      MaterialApp(
        home: MediaQuery(
          data: MediaQueryData.fromView(
            tester.view,
          ).copyWith(textScaler: const TextScaler.linear(1.35)),
          child: Scaffold(
            body: Align(
              alignment: Alignment.bottomRight,
              child: SessionRuntimeQuickSelector(
                modelLabel: 'GPT-5.6 Sol Extended Display Name',
                selectedModel: 'gpt-5.6-sol',
                effectiveModel: 'gpt-5.6-sol',
                reasoningEffort: 'ultra',
                enabled: true,
                loadAvailableModels: () async => models,
                onSelected: (_) async {},
              ),
            ),
          ),
        ),
      ),
    );

    await tester.tap(
      find.byTooltip('Choose model, speed, and reasoning effort'),
    );
    await tester.pumpAndSettle();

    expect(find.text('Ultra'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('模型列表与思考强度共用全宽面板', (tester) async {
    tester.view.physicalSize = const Size(400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    var loadCount = 0;
    var selectionCount = 0;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT-5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'max',
              enabled: true,
              loadAvailableModels: () async {
                loadCount += 1;
                return models;
              },
              onSelected: (_) async => selectionCount += 1,
            ),
          ),
        ),
      ),
    );

    final anchor = find.byTooltip('选择模型、速度和推理强度');
    await tester.tap(anchor);
    await tester.pumpAndSettle();

    final anchorRect = tester.getRect(anchor);
    final rootMenuRect = tester.getRect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
    );
    expect(rootMenuRect.width, 400);
    expect(rootMenuRect.left, 0);
    expect(rootMenuRect.right, 400);
    expect(rootMenuRect.height, lessThanOrEqualTo(210));
    expect(rootMenuRect.bottom, lessThanOrEqualTo(anchorRect.top));
    expect(anchorRect.top - rootMenuRect.bottom, inInclusiveRange(0, 12));
    expect(anchorRect.right - rootMenuRect.right, 0);

    await tester.tap(
      find.byKey(const ValueKey('session-runtime-model-button')),
    );
    await tester.pumpAndSettle();

    final modelMenuRect = tester.getRect(
      find.byKey(const ValueKey('session-runtime-model-panel')),
    );
    expect(
      find.byKey(const ValueKey('session-runtime-model-menu-back')),
      findsOneWidget,
    );
    expect(modelMenuRect.width, rootMenuRect.width);
    expect(modelMenuRect.left, rootMenuRect.left);
    expect(modelMenuRect.right, rootMenuRect.right);
    expect(modelMenuRect.height, lessThanOrEqualTo(360));
    expect(modelMenuRect.bottom, closeTo(rootMenuRect.bottom, 1));
    expect(
      find.byKey(const ValueKey('session-runtime-fast-toggle')),
      findsNothing,
    );

    final menuStyle = tester.widget<MenuAnchor>(find.byType(MenuAnchor)).style!;
    expect(menuStyle.minimumSize?.resolve({})?.width, 400);
    expect(menuStyle.maximumSize?.resolve({})?.width, 400);
    expect(menuStyle.backgroundColor?.resolve({}), Colors.transparent);
    expect(menuStyle.elevation?.resolve({}), 0);
    expect(menuStyle.shadowColor?.resolve({}), Colors.transparent);
    final background = tester.widget<DecoratedBox>(
      find.byKey(const ValueKey('session-runtime-menu-background')),
    );
    final decoration = background.decoration as BoxDecoration;
    final radius = decoration.borderRadius!.resolve(TextDirection.ltr);
    expect(radius, BorderRadius.circular(24));
    expect(decoration.gradient, isNull);
    expect(decoration.color, AppThemeTokens.professionalLight.surface);
    final style = AppModalStyle.menuDecoration(AppThemeTokens.professionalLight);
    expect(decoration.border, style.border);
    expect(decoration.boxShadow, style.boxShadow);

    await tester.tap(
      find.byKey(const ValueKey('session-runtime-model-menu-back')),
    );
    await tester.pumpAndSettle();
    expect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
      findsOneWidget,
    );
    expect(selectionCount, 0);
    expect(loadCount, 1);
  });

  testWidgets('快捷面板在内缩锚点下仍铺满屏幕两侧', (tester) async {
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    for (final width in [360.0, 400.0]) {
      tester.view.physicalSize = Size(width, 800);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Align(
                alignment: Alignment.bottomRight,
                child: SessionRuntimeQuickSelector(
                  modelLabel: 'GPT-5.6 Sol',
                  selectedModel: 'gpt-5.6-sol',
                  effectiveModel: 'gpt-5.6-sol',
                  reasoningEffort: 'max',
                  enabled: true,
                  loadAvailableModels: () async => models,
                  onSelected: (_) async {},
                ),
              ),
            ),
          ),
        ),
      );
      final anchor = find.byTooltip('选择模型、速度和推理强度');
      await tester.tap(anchor);
      await tester.pumpAndSettle();

      final panelRect = tester.getRect(
        find.byKey(const ValueKey('session-runtime-control-panel')),
      );
      expect(panelRect.left, 0);
      expect(panelRect.right, width);
      expect(panelRect.width, width);
      expect(tester.takeException(), isNull);

      await tester.tap(
        find.byKey(const ValueKey('session-runtime-model-button')),
      );
      await tester.pumpAndSettle();
      final modelPanelRect = tester.getRect(
        find.byKey(const ValueKey('session-runtime-model-panel')),
      );
      expect(modelPanelRect.left, 0);
      expect(modelPanelRect.right, width);
      expect(modelPanelRect.bottom, closeTo(panelRect.bottom, 1));
      expect(tester.takeException(), isNull);

      await tester.tap(anchor);
      await tester.pumpAndSettle();
    }
  });

  testWidgets('闪电位于左侧且模型与推理文字组严格居中', (tester) async {
    tester.view.physicalSize = const Size(400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT-5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'max',
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();

    final panelRect = tester.getRect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
    );
    final summaryRect = tester.getRect(
      find.byKey(const ValueKey('session-runtime-summary')),
    );
    final fastRect = tester.getRect(
      find.byKey(const ValueKey('session-runtime-fast-toggle')),
    );
    expect(find.byIcon(Icons.chevron_right_rounded), findsOneWidget);
    expect(
      (summaryRect.center.dx - panelRect.center.dx).abs(),
      lessThanOrEqualTo(1),
    );
    expect(fastRect.right, lessThan(summaryRect.left));
  });

  testWidgets('模型入口保持正常字号且弹窗全宽使用统一四角表面', (tester) async {
    tester.view.physicalSize = const Size(400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT-5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'max',
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );

    final anchor = find.byTooltip('选择模型、速度和推理强度');
    expect(
      find.descendant(of: anchor, matching: find.byType(FittedBox)),
      findsNothing,
    );

    final menuAnchor = tester.widget<MenuAnchor>(find.byType(MenuAnchor));
    final menuStyle = menuAnchor.style!;
    expect(menuStyle.minimumSize?.resolve({})?.width, 400);
    expect(menuStyle.maximumSize?.resolve({})?.width, 400);
    expect(menuStyle.backgroundColor?.resolve({}), Colors.transparent);
    expect(menuStyle.side?.resolve({}), BorderSide.none);
    expect(menuStyle.elevation?.resolve({}), 0);
    expect(menuStyle.shadowColor?.resolve({}), Colors.transparent);
    final shape = menuStyle.shape?.resolve({}) as RoundedRectangleBorder;
    final radius = shape.borderRadius.resolve(TextDirection.ltr);
    expect(radius.topLeft.x, greaterThan(0));
    expect(radius.topRight.x, greaterThan(0));
    expect(radius.bottomLeft, const Radius.circular(24));
    expect(radius.bottomRight, const Radius.circular(24));

    await tester.tap(anchor);
    await tester.pumpAndSettle();
    final rootMenuRect = tester.getRect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
    );
    expect(rootMenuRect.width, 400);
    expect(rootMenuRect.left, 0);
    expect(rootMenuRect.right, 400);
    final background = tester.widget<DecoratedBox>(
      find.byKey(const ValueKey('session-runtime-menu-background')),
    );
    final decoration = background.decoration as BoxDecoration;
    expect(decoration.gradient, isNull);
    expect(decoration.color!.a, 1);
    expect(decoration.borderRadius, BorderRadius.circular(24));
    expect(decoration.boxShadow, AppModalStyle.menuDecoration(
      tester.element(find.byKey(const ValueKey('session-runtime-menu-background'))).appThemeTokens,
    ).boxShadow);

    await tester.tap(
      find.byKey(const ValueKey('session-runtime-model-button')),
    );
    await tester.pumpAndSettle();
    final modelText = tester.widget<Text>(
      find.descendant(
        of: find.byKey(const ValueKey('session-runtime-model-panel')),
        matching: find.text('GPT-5.6 Sol'),
      ),
    );
    final context = tester.element(
      find.descendant(
        of: find.byKey(const ValueKey('session-runtime-model-panel')),
        matching: find.text('GPT-5.6 Sol'),
      ),
    );
    expect(
      modelText.style?.fontSize,
      Theme.of(context).textTheme.bodyMedium?.fontSize,
    );
    // 上一验收包已改为完整换行标签，顶部勾选不再挤占文字宽度。
    expect(modelText.maxLines, isNull);
    expect(modelText.softWrap, isTrue);
  });

  testWidgets('上下文圆环位于模型后且点击后只显示百分比浮窗', (tester) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT-5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'max',
              contextUsedTokens: 42000,
              contextWindowTokens: 100000,
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final contextButton = find.byTooltip('查看上下文用量');
    final modelButton = find.byTooltip('选择模型、速度和推理强度');
    final modelLabel = find.textContaining('GPT-5.6 Sol');
    expect(contextButton, findsOneWidget);
    expect(modelButton, findsOneWidget);
    expect(find.text('42%'), findsNothing);
    expect(
      tester.getRect(modelLabel).right,
      lessThanOrEqualTo(tester.getRect(contextButton).left),
    );
    expect(tester.getRect(contextButton).height, lessThanOrEqualTo(36));

    await tester.tap(contextButton);
    await tester.pumpAndSettle();

    expect(find.text('上下文已用 42%'), findsOneWidget);
    expect(find.text('推理强度'), findsNothing);

    await tester.tapAt(const Offset(12, 12));
    await tester.pumpAndSettle();
    await tester.tap(modelButton);
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('DSH 精确上下文快照显示 7% 且字段缺失时隐藏', (tester) async {
    Future<void> pumpSelector({
      required int? usedTokens,
      required int contextWindowTokens,
    }) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Align(
              alignment: Alignment.bottomRight,
              child: SessionRuntimeQuickSelector(
                modelLabel: 'DeepSeek Chat',
                selectedModel: 'deepseek-chat',
                effectiveModel: 'deepseek-chat',
                reasoningEffort: null,
                contextUsedTokens: usedTokens,
                contextWindowTokens: contextWindowTokens,
                enabled: true,
                loadAvailableModels: () async => const [],
                onSelected: (_) async {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
    }

    await pumpSelector(usedTokens: 17525, contextWindowTokens: 262144);
    expect(find.byTooltip('查看上下文用量'), findsOneWidget);
    await tester.tap(find.byTooltip('查看上下文用量'));
    await tester.pumpAndSettle();
    expect(find.text('上下文已用 7%'), findsOneWidget);

    await pumpSelector(usedTokens: null, contextWindowTokens: 262144);
    expect(find.byTooltip('查看上下文用量'), findsNothing);

    await pumpSelector(usedTokens: 17525, contextWindowTokens: 0);
    expect(find.byTooltip('查看上下文用量'), findsNothing);
  });

  testWidgets('DSH 快捷运行配置只展示模型且可保留上下文用量', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'DeepSeek Chat',
              selectedModel: 'deepseek-chat',
              effectiveModel: 'deepseek-chat',
              reasoningEffort: null,
              supportsReasoningEffort: false,
              supportsServiceTier: false,
              contextUsedTokens: 17525,
              contextWindowTokens: 262144,
              enabled: true,
              loadAvailableModels: () async => const [
                RuntimeModelOptionModel(
                  id: 'deepseek-chat',
                  label: 'DeepSeek Chat',
                  source: 'config',
                ),
              ],
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );

    expect(find.byTooltip('查看上下文用量'), findsOneWidget);
    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();

    expect(find.text('模型'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('session-runtime-effort-slider')),
      findsNothing,
    );
    expect(
      find.byKey(const ValueKey('session-runtime-fast-toggle')),
      findsOneWidget,
    );
  });

  testWidgets('模型条文字靠右且加载动画使用固定槽位', (tester) async {
    final pendingModels = Completer<List<RuntimeModelOptionModel>>();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT-5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'max',
              enabled: true,
              loadAvailableModels: () => pendingModels.future,
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );

    final label = find.text('GPT-5.6 Sol');
    final indicator = find.byKey(
      const ValueKey('session-runtime-selector-indicator'),
    );
    expect(
      find.byKey(const ValueKey('session-runtime-anchor-reasoning-icon')),
      findsOneWidget,
    );
    expect(tester.widget<Text>(label).textAlign, TextAlign.right);
    final idleIndicatorRect = tester.getRect(indicator);
    final anchorRect = tester.getRect(find.byTooltip('选择模型、速度和推理强度'));
    expect(anchorRect.right - idleIndicatorRect.right, inInclusiveRange(3, 5));

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pump();

    final loadingIndicatorRect = tester.getRect(indicator);
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(
      find.descendant(
        of: indicator,
        matching: find.byType(CircularProgressIndicator),
      ),
      findsNothing,
    );
    expect(
      find.descendant(
        of: indicator,
        matching: find.byIcon(Icons.keyboard_arrow_down_rounded),
      ),
      findsOneWidget,
    );
    expect(loadingIndicatorRect.size, idleIndicatorRect.size);
    expect(loadingIndicatorRect.right, idleIndicatorRect.right);

    pendingModels.complete(models);
    await tester.pumpAndSettle();
  });

  test('推理强度图标等级映射精确覆盖 0~6 级含 max 与 ultra', () {
    expect(reasoningEffortIconLevel(null), 0);
    expect(reasoningEffortIconLevel('none'), 0);
    expect(reasoningEffortIconLevel('off'), 0);
    expect(reasoningEffortIconLevel('minimal'), 1);
    expect(reasoningEffortIconLevel('low'), 1);
    expect(reasoningEffortIconLevel('medium'), 2);
    expect(reasoningEffortIconLevel('high'), 3);
    expect(reasoningEffortIconLevel('xhigh'), 4);
    expect(reasoningEffortIconLevel('max'), 5);
    expect(reasoningEffortIconLevel('ultra'), 6);
  });

  testWidgets('模型加载失败后可在同一锚定菜单重试', (tester) async {
    var loadCount = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT-5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'max',
              enabled: true,
              loadAvailableModels: () async {
                loadCount += 1;
                if (loadCount == 1) {
                  throw StateError('temporary failure');
                }
                return models;
              },
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();
    expect(find.text('重新加载模型'), findsOneWidget);

    await tester.tap(find.text('重新加载模型'));
    await tester.pumpAndSettle();

    expect(loadCount, 2);
    expect(
      find.byKey(const ValueKey('session-runtime-control-panel')),
      findsOneWidget,
    );
  });

  testWidgets('推理强度不提供默认档，未设置时不选中任何档位', (tester) async {
    final selections = <SessionRuntimeConfigDraft>[];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'Claude Sonnet',
              selectedModel: 'claude-sonnet',
              effectiveModel: 'claude-sonnet',
              reasoningEffort: null,
              supportsServiceTier: false,
              enabled: true,
              loadAvailableModels: () async => const [
                RuntimeModelOptionModel(
                  id: 'claude-sonnet',
                  label: 'Claude Sonnet',
                  source: 'claude-code',
                  supportedReasoningEfforts: ['low', 'medium', 'high', 'max'],
                  defaultReasoningEffort: 'high',
                ),
              ],
              onSelected: (value) async => selections.add(value),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('session-runtime-effort-stop-default')),
      findsNothing,
    );
    // 即使模型声明了默认档，也不替用户预选，标题提示需要选择。
    expect(find.text('选择推理强度'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('session-runtime-effort-thumb')),
      findsNothing,
    );

    await tapEffortStop(tester, 'high');
    expect(selections.single.reasoningEffort, 'high');
  });

  testWidgets('日常助手快捷选择不回传权限模式', (tester) async {
    SessionRuntimeConfigDraft? selected;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT-5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'high',
              permissionMode: 'full',
              includePermissionMode: false,
              enabled: true,
              loadAvailableModels: () async => models,
              onSelected: (value) async => selected = value,
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();
    await tapEffortStop(tester, 'low');

    expect(selected?.reasoningEffort, 'low');
    expect(selected?.permissionMode, isNull);
  });

  testWidgets('模型目录本地复用不重复拉取，点击刷新小图标更新列表', (tester) async {
    var loadCount = 0;
    var refreshCount = 0;
    const initialModels = [
      RuntimeModelOptionModel(
        id: 'gpt-5.6-sol',
        label: 'GPT-5.6 Sol',
        source: 'codex',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      ),
    ];
    const updatedModels = [
      RuntimeModelOptionModel(
        id: 'gpt-5.6-sol',
        label: 'GPT-5.6 Sol',
        source: 'codex',
        supportedReasoningEfforts: [
          'low',
          'medium',
          'high',
          'xhigh',
          'max',
          'ultra',
        ],
      ),
      RuntimeModelOptionModel(
        id: 'gpt-5.7-nova',
        label: 'GPT-5.7 Nova',
        source: 'codex',
        supportedReasoningEfforts: ['high', 'ultra'],
      ),
    ];

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomRight,
            child: SessionRuntimeQuickSelector(
              modelLabel: 'GPT-5.6 Sol',
              selectedModel: 'gpt-5.6-sol',
              effectiveModel: 'gpt-5.6-sol',
              reasoningEffort: 'high',
              enabled: true,
              loadAvailableModels: () async => initialModels,
              loadProviderCatalog: () async {
                loadCount += 1;
                return const RuntimeModelProviderModel(
                  providerConfigId: 'codex-1',
                  provider: 'codex',
                  label: 'Codex',
                  models: initialModels,
                  capabilities: ProviderCapabilitiesModel.safe(),
                );
              },
              onRefreshCatalog: () async {
                refreshCount += 1;
                return const RuntimeModelProviderModel(
                  providerConfigId: 'codex-1',
                  provider: 'codex',
                  label: 'Codex',
                  models: updatedModels,
                  capabilities: ProviderCapabilitiesModel.safe(),
                );
              },
              onSelected: (_) async {},
            ),
          ),
        ),
      ),
    );

    // 首次打开触发加载。
    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();
    expect(loadCount, 1);
    expect(refreshCount, 0);

    // 关闭后再次打开直接复用本地缓存，不再重复拉取。
    await tester.tapAt(const Offset(10, 10));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pumpAndSettle();
    expect(loadCount, 1);

    // 点击刷新小图标强制更新并解锁 ultra 档位与新模型。
    await tester.tap(
      find.byKey(const ValueKey('session-runtime-refresh-button')),
    );
    await tester.pumpAndSettle();
    expect(refreshCount, 1);
    expect(
      find.byKey(const ValueKey('session-runtime-effort-stop-ultra')),
      findsOneWidget,
    );

    await tester.tap(
      find.byKey(const ValueKey('session-runtime-model-button')),
    );
    await tester.pumpAndSettle();
    expect(find.text('GPT-5.7 Nova'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('session-runtime-refresh-button')),
      findsOneWidget,
    );
  });
}
