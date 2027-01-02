import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/l10n/app_locale_preset.dart';
import 'package:remote_vibecoding_mobile/l10n/app_text.dart';
import 'package:remote_vibecoding_mobile/l10n/domains/bot_memory_text.dart';
import 'package:remote_vibecoding_mobile/l10n/domains/session_text.dart';
import 'package:remote_vibecoding_mobile/l10n/domains/usage_text.dart';

void main() {
  test('移动端翻译入口中的中文固定文案都有英文映射', () {
    const roots = <String>[
      'lib/screens',
      'lib/features',
      'lib/widgets',
      'lib/services',
      'lib/models',
      'lib/utils',
      '../../packages/rcodex_protocol/lib',
    ];
    final callPattern = RegExp(
      // 任意 BuildContext 变量名（context / sheetContext / dialogContext 等）调用 tr 都要覆盖。
      r'''(?:\b\w*[Cc]ontext\.(?:tr|trCompact)|AppText\.(?:current|currentCompact)|ProtocolText\.current)\(\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)")\s*\)''',
      dotAll: true,
    );
    final fallbackPattern = RegExp(
      r'''_friendlyErrorMessage\(\s*[^,]+,\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)")\s*\)''',
      dotAll: true,
    );
    final chinesePattern = RegExp(r'[\u3400-\u9fff]');
    final missing = <String>[];

    for (final root in roots) {
      for (final entity in Directory(root).listSync(recursive: true)) {
        if (entity is! File || !entity.path.endsWith('.dart')) {
          continue;
        }
        final source = entity.readAsStringSync();
        for (final pattern in <RegExp>[callPattern, fallbackPattern]) {
          for (final match in pattern.allMatches(source)) {
            final key = (match.group(1) ?? match.group(2)!).replaceAll(
              r'\n',
              '\n',
            );
            if (!chinesePattern.hasMatch(key)) {
              continue;
            }
            // 扫描源码时倒计时仍是插值表达式，使用实际秒数验证动态映射。
            final sample = key
                .replaceAll(r'$sec', '17')
                .replaceAll(r'$retryAfterSec', '17')
                .replaceAll(r'${c.cooldownSec}', '17');
            final translated = AppText.translate(sample, const Locale('en'));
            if (translated == sample) {
              missing.add('${entity.path}: $key');
            }
          }
        }
      }
    }

    expect(missing, isEmpty, reason: '缺少英文映射：\n${missing.join('\n')}');
  });

  test('移动端用户可见固定文案不能绕过国际化入口', () {
    const roots = <String>['lib/screens', 'lib/widgets', 'lib/features'];
    final directTextPattern = RegExp(
      r'''\b(?:const\s+)?Text\(\s*(?:'([^'\n]*)'|"([^"\n]*)")''',
    );
    final directPropertyPattern = RegExp(
      r'''\b(?:message|label|hintText|labelText|semanticsLabel)\s*:\s*(?:'([^'\n]*)'|"([^"\n]*)")''',
    );
    final visiblePattern = RegExp(r'[A-Za-z\u3400-\u9fff]');
    const allowed = <String>{
      'P2P',
      'Plus',
      'TOKENS',
      'rcodex.org',
      'API Key',
      'Base URL',
      'http',
      'https',
      'Gateway',
      'rCodex',
      'Skill',
      'Codex',
      'Claude Code',
      'Agent',
      'sk-...',
    };
    final missing = <String>[];

    bool isPureSymbolInterpolation(String value) {
      if (RegExp(r'[\u3400-\u9fff]').hasMatch(value)) return false;
      return value.startsWith(r'• $') ||
          value.startsWith(r'! $') ||
          value.startsWith(r'+$') ||
          value.startsWith(r'@${') ||
          RegExp(r'^(?:@| · )\$\w+$').hasMatch(value);
    }

    for (final root in roots) {
      for (final entity in Directory(root).listSync(recursive: true)) {
        if (entity is! File || !entity.path.endsWith('.dart')) continue;
        final source = entity.readAsStringSync();
        for (final pattern in <RegExp>[
          directTextPattern,
          directPropertyPattern,
        ]) {
          for (final match in pattern.allMatches(source)) {
            final value = match.group(1) ?? match.group(2) ?? '';
            if (!visiblePattern.hasMatch(value) ||
                allowed.contains(value) ||
                isPureSymbolInterpolation(value) ||
                value.startsWith(r'$') ||
                value.startsWith(r'+${') ||
                value.startsWith(r'-${') ||
                value.startsWith('threadId:') ||
                value.contains('://') ||
                value.contains('192.168.') ||
                value.startsWith('code.rcodex.org') ||
                value.contains('context.tr(') ||
                value.contains('AppText.')) {
              continue;
            }
            final line =
                '\n'.allMatches(source.substring(0, match.start)).length + 1;
            missing.add('${entity.path}:$line: $value');
          }
        }
      }
    }

    expect(missing, isEmpty, reason: '发现未国际化的用户可见固定文案：\n${missing.join('\n')}');
  });

  test('移动端顶部导入会话入口提供英文显示', () {
    expect(
      AppText.translate('导入已有会话', const Locale('en')),
      'Import existing session',
    );
    final source = File('lib/widgets/session_drawer_action_bar.dart').readAsStringSync();
    expect(source, contains("context.tr('导入已有会话')"));
  });

  test('智能体管理的动态选项和提示提供英文映射', () {
    const sources = [
      '每次询问',
      '自动托管',
      '完全放行',
      '保存中…',
      '创建',
      '待机',
      '预热',
      '思考',
      '工作中',
      '巡检',
      '待确认',
      '庆祝',
      '休息',
      '异常',
      '已设置',
      '使用默认头像',
      '无法读取状态头像，请重试。',
      '保存状态头像失败，请重试。',
      '方案待确认',
      '等待审批',
      '任务完成',
      '任务失败',
      '任务取消',
      '签名密钥',
      '替换签名密钥',
      '加载最近任务',
      '无法读取 Webhook 设置，请重试。',
      '轮换令牌失败，请重试。',
      '请输入有效的 HTTP 或 HTTPS 回调地址。',
      '保存 Webhook 失败，请重试。',
      '无法读取最近任务，请重试。',
      '该任务没有回调地址。',
      '回调发送成功',
      '回调发送失败',
    ];
    expect(
      sources.where(
        (source) => AppText.translate(source, const Locale('en')) == source,
      ),
      isEmpty,
    );
  });

  test('隐藏任务管理动态数量文案提供完整英文输出', () {
    AppText.setLocalePreset(AppLocalePreset.en);
    addTearDown(() {
      AppText.setLocalePreset(AppLocalePreset.system);
      AppText.setResolvedLocale(const Locale('zh'));
    });

    expect(SessionText.hiddenSelectedCount(2), '2 selected');
    expect(SessionText.hiddenDeleteCount(2), 'Delete 2');
    expect(SessionText.hiddenDeletedCount(1), '1 hidden task deleted');
    expect(SessionText.hiddenDeletedCount(2), '2 hidden tasks deleted');
    expect(SessionText.hiddenDeleteFailedCount(2), '2 tasks could not be deleted');
    expect(
      SessionText.hiddenDeleteConfirmMessage(2),
      'Permanently delete 2 selected tasks and all related history? This cannot be undone.',
    );
  });

  test('账号额度与插件确认动态句式提供完整中英文输出', () {
    addTearDown(() {
      AppText.setLocalePreset(AppLocalePreset.system);
      AppText.setResolvedLocale(const Locale('zh'));
    });

    AppText.setLocalePreset(AppLocalePreset.zh);
    expect(
      UsageText.confirmPluginUninstall('Official Plugin'),
      '确认卸载 Official Plugin？',
    );
    expect(BotMemoryText.accountQuotaWindowWeeks(1), '周额度');
    expect(BotMemoryText.accountQuotaWindowWeeks(2), '2 周额度');
    expect(BotMemoryText.accountQuotaWindowDays(1), '1 天额度');
    expect(BotMemoryText.accountQuotaWindowHours(5), '5 小时额度');
    expect(BotMemoryText.accountQuotaWindowMinutes(30), '30 分钟额度');
    expect(BotMemoryText.accountResetInDays(2), '2 天后');
    expect(BotMemoryText.accountResetInHours(5), '5 小时后');
    expect(BotMemoryText.accountResetInMinutes(30), '30 分钟后');
    expect(BotMemoryText.accountUsageDays(1), '1 天');

    AppText.setLocalePreset(AppLocalePreset.en);
    expect(
      UsageText.confirmPluginUninstall('Official Plugin'),
      'Uninstall Official Plugin?',
    );
    expect(BotMemoryText.accountQuotaWindowWeeks(1), 'Weekly limit');
    expect(BotMemoryText.accountQuotaWindowWeeks(2), '2-week limit');
    expect(BotMemoryText.accountQuotaWindowDays(1), '1-day limit');
    expect(BotMemoryText.accountQuotaWindowDays(2), '2-day limit');
    expect(BotMemoryText.accountQuotaWindowHours(1), '1-hour limit');
    expect(BotMemoryText.accountQuotaWindowMinutes(30), '30-minute limit');
    expect(BotMemoryText.accountResetInDays(1), 'in 1 day');
    expect(BotMemoryText.accountResetInDays(2), 'in 2 days');
    expect(BotMemoryText.accountResetInHours(1), 'in 1 hour');
    expect(BotMemoryText.accountResetInMinutes(2), 'in 2 minutes');
    expect(BotMemoryText.accountUsageDays(1), '1 day');
    expect(BotMemoryText.accountUsageDays(2), '2 days');
  });

  test('动态句式调用方不再分段拼接翻译', () {
    final extensionSource = File(
      'lib/screens/codex_extensions_screen.dart',
    ).readAsStringSync();
    final accountSource = [
      'lib/screens/codex_account_usage_screen.dart',
      'lib/features/providers/ui/codex_account_usage_cards.dart',
      'lib/features/providers/ui/codex_usage_labels.dart',
    ].map((path) => File(path).readAsStringSync()).join('\n');

    expect(
      extensionSource,
      contains('UsageText.confirmPluginUninstall(plugin.displayName)'),
    );
    expect(extensionSource, isNot(contains("context.tr('确认卸载')")));
    expect(accountSource, contains('BotMemoryText.accountQuotaWindowWeeks(weeks)'));
    expect(accountSource, contains('BotMemoryText.accountResetInDays'));
    expect(accountSource, contains('BotMemoryText.accountUsageDays'));
    for (final fragment in const [
      "context.tr('周额度')",
      "context.tr('天额度')",
      "context.tr('小时额度')",
      "context.tr('分钟额度')",
      "context.tr('天后')",
      "context.tr('小时后')",
      "context.tr('分钟后')",
    ]) {
      expect(accountSource, isNot(contains(fragment)));
    }
  });

  test('富文本直开与图表预览文案均有英文映射', () {
    const sources = [
      '全屏查看',
      '图表预览',
      '切换交互预览',
      '切换静态沙箱',
      '切换画布底色',
      '切换纸面风格',
      '重置缩放',
      '适应画布',
      '放大',
      '缩小',
      '该 SVG 文件超过 5 MB 预览上限，请查看源码或下载到本地打开。',
      '无法解析此 SVG 图形，请切换源码查看。',
      '无法解析此图形，可切换源码查看。',
      '暂不支持在线预览此图表类型，可切换查看源码。',
      '图表内容超出在线渲染限制，请查看源码。',
      '图表解析失败，请切换源码查看。',
      '图表内容为空',
      '未识别到可渲染的图节点',
      '未识别到时序图参与者',
      '未识别到有效饼图数据',
      '思维导图为空',
      '未识别到甘特图任务',
      '该 Draw.io 文件超过 5 MB 预览上限，请查看源码或下载到本地打开。',
      'Draw.io 画布加载失败，可切换查看源码。',
      'Draw.io 解析渲染失败，可切换查看源码。',
      '当前缺少网关连接信息，无法加载 Draw.io 渲染插件，请查看源码。',
      '加载 Draw.io 预览插件失败',
    ];
    for (final source in sources) {
      expect(
        AppText.translate(source, const Locale('en')),
        isNot(source),
        reason: 'Missing EN translation for $source',
      );
    }
  });

  test('智能体执行过程步数标签支持中英文完整映射', () {
    AppText.setLocalePreset(AppLocalePreset.zh);
    addTearDown(() => AppText.setLocalePreset(AppLocalePreset.system));
    expect(SessionText.executionProcessLabel(null, stepCount: 3), '执行过程 · 3 步');

    AppText.setLocalePreset(AppLocalePreset.en);
    expect(
      SessionText.executionProcessLabel(null, stepCount: 1),
      'Execution details · 1 step',
    );
    expect(
      SessionText.executionProcessLabel(null, stepCount: 3),
      'Execution details · 3 steps',
    );
  });

  test('智能体过程流水语义、徽标与失败恢复文案中英文映射完整', () {
    AppText.setLocalePreset(AppLocalePreset.zh);
    addTearDown(() => AppText.setLocalePreset(AppLocalePreset.system));
    expect(BotMemoryText.taskBotProcessActionLabel('command'), '执行命令');
    expect(BotMemoryText.taskBotProcessActionLabel('file'), '处理文件');
    expect(BotMemoryText.taskBotProcessActionLabel('tool'), '调用工具');
    expect(BotMemoryText.taskBotProcessActionLabel('text'), '阶段播报');
    expect(BotMemoryText.taskBotProcessStepCount(1), '1 步');
    expect(BotMemoryText.taskBotProcessStepBadge('command'), '命令');
    expect(BotMemoryText.taskBotProcessStepBadge('file'), '文件');
    expect(BotMemoryText.taskBotProcessStepBadge('tool'), '工具');
    expect(BotMemoryText.taskBotProcessStepBadge('tool', failed: true), '失败');

    AppText.setLocalePreset(AppLocalePreset.en);
    expect(BotMemoryText.taskBotProcessActionLabel('command'), 'Run commands');
    expect(BotMemoryText.taskBotProcessActionLabel('file'), 'Edit files');
    expect(BotMemoryText.taskBotProcessActionLabel('tool'), 'Use tools');
    expect(BotMemoryText.taskBotProcessActionLabel('text'), 'Progress notes');
    expect(BotMemoryText.taskBotProcessStepCount(1), '1 step');
    expect(BotMemoryText.taskBotProcessStepCount(3), '3 steps');
    expect(BotMemoryText.taskBotProcessStepBadge('command'), 'Cmd');
    expect(BotMemoryText.taskBotProcessStepBadge('file'), 'File');
    expect(BotMemoryText.taskBotProcessStepBadge('tool'), 'Tool');
    expect(BotMemoryText.taskBotProcessStepBadge('tool', failed: true), 'Failed');

    for (final source in const [
      '调用工具',
      '阶段播报',
      '含失败',
      '执行过程加载失败',
      '部分步骤加载失败',
      '重试',
    ]) {
      expect(
        AppText.translate(source, const Locale('en')),
        isNot(source),
        reason: 'Missing EN translation for $source',
      );
    }
  });
}
