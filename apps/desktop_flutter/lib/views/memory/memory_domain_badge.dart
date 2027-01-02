/// 记忆共治中心徽章体系与格式化工具（1:1 对齐 Console memory-badges.tsx）。
library;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

String memoryScopeLabel(String scope) => switch (scope) {
  'project' => '项目共享',
  'group' || 'botgroup' => '协作群',
  'bot_project' => 'Bot 工程',
  'bot_global' => 'Bot 通用',
  'user' || 'global' => '用户偏好',
  _ => scope,
};

String memoryScopeLongLabel(String scope) => switch (scope) {
  'project' => '项目共享',
  'group' || 'botgroup' => '协作群',
  'bot_project' => 'Bot × 项目',
  'bot_global' => 'Bot 通用',
  'user' || 'global' => '用户全局',
  _ => scope,
};

String memoryKindLabel(String kind) => switch (kind) {
  'digest' => '模块摘要',
  'decision' => '架构决策',
  'pitfall' => '避坑指南',
  'convention' => '群约定',
  'experience' => '执行经验',
  'rule' => '规范规则',
  'preference' => '个人偏好',
  'memory_create' => '新增记忆',
  _ => '经验摘要',
};

String memoryConstitutionTypeLabel(String targetType) => switch (targetType) {
  'bot_soul' => '修改 Bot 人设',
  'bot_skill' => '更新 Bot 知识规范',
  'bot_global_promotion' => '晋升跨项目通用规则',
  'pinned_override' => '修改置顶记忆',
  'project_constitution' => '新增项目规范',
  _ => '规范提案',
};

String memoryOperationLabel(String operation) => switch (operation) {
  'create' => '新增',
  'modify' => '更新',
  'promote' => '晋升',
  'override_pinned' => '覆写置顶',
  _ => '变更',
};

String memoryEntryStatusLabel(String status) => switch (status) {
  'active' => '已生效',
  'stale' => '已过期',
  'superseded' => '已替代',
  'forgotten' => '回收站',
  'pending_approval' => '待审批',
  _ => status,
};

/// 保留旧调用兼容性（新界面不再用 L1/L2/L3 列表筛选）。
String memoryTierLabel(String tier) => switch (tier) {
  'L1_CACHE' => '临时记忆',
  'L2_EXPERIENCE' => '实践经验',
  'L3_CONSTITUTION' => '核心规范',
  _ => tier,
};

/// 计算记忆条目或全库采纳率（0 曝光返回 null）。
int? computeMemoryAdoptionRate(int hitCount, int readCount) {
  if (hitCount <= 0) return null;
  final pct = ((readCount / hitCount) * 100).round();
  return pct.clamp(0, 100);
}

/// 格式化相对时间（面向用户，简洁自然）。
String formatMemoryRelativeTime(String iso) {
  final raw = iso.trim();
  if (raw.isEmpty) return '—';
  final dt = DateTime.tryParse(raw)?.toLocal();
  if (dt == null) return raw.length >= 10 ? raw.substring(0, 10) : raw;
  final diff = DateTime.now().difference(dt);
  if (diff.inSeconds < 45) return '刚刚';
  if (diff.inMinutes < 60) return '${diff.inMinutes} 分钟前';
  if (diff.inHours < 24) return '${diff.inHours} 小时前';
  if (diff.inDays < 30) return '${diff.inDays} 天前';
  final y = dt.year.toString().padLeft(4, '0');
  final m = dt.month.toString().padLeft(2, '0');
  final d = dt.day.toString().padLeft(2, '0');
  return '$y-$m-$d';
}

/// 格式化剩余保留天数（用于回收站倒计时徽标）。
int? computeMemoryPurgeDaysLeft(String? purgeAt, {String? forgottenAt}) {
  final now = DateTime.now();
  if (purgeAt != null && purgeAt.trim().isNotEmpty) {
    final target = DateTime.tryParse(purgeAt)?.toLocal();
    if (target != null) {
      return target.difference(now).inDays.clamp(0, 365);
    }
  }
  if (forgottenAt != null && forgottenAt.trim().isNotEmpty) {
    final forgotten = DateTime.tryParse(forgottenAt)?.toLocal();
    if (forgotten != null) {
      final target = forgotten.add(const Duration(days: 30));
      return target.difference(now).inDays.clamp(0, 30);
    }
  }
  return null;
}

/// 格式化数字千分位 / k 简写。
String formatMemoryCompactCount(int value) {
  if (value >= 10000) return '${(value / 1000).toStringAsFixed(1)}k';
  return '$value';
}

/// 格式化字节 / token 估算。
String formatMemoryTokens(int tokens) {
  if (tokens >= 1000000) return '${(tokens / 1000000).toStringAsFixed(1)}M';
  if (tokens >= 1000) return '${(tokens / 1000).toStringAsFixed(1)}k';
  return '$tokens';
}

/// 作用域圆点徽标（对齐 Console `MemoryScopeBadge`）。
final class MemoryDomainBadge extends StatelessWidget {
  const MemoryDomainBadge({super.key, required this.scope, this.compact = false});

  final String scope;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final domainKey = switch (scope) {
      'project' => 'project',
      'group' || 'botgroup' => 'group',
      'bot_project' || 'bot_global' => 'bot',
      'user' || 'global' => 'user',
      _ => 'project',
    };
    final palette = RcodexDesktopTokens.of(context).memoryDomain(domainKey);
    return Container(
      padding: EdgeInsets.symmetric(
        horizontal: compact ? 6 : 7,
        vertical: compact ? 1.5 : 2,
      ),
      decoration: BoxDecoration(
        color: palette.bg,
        borderRadius: BorderRadius.circular(DesktopRadius.pill),
        border: Border.all(color: palette.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 5,
            height: 5,
            decoration: BoxDecoration(
              color: palette.fg,
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: 4),
          Text(
            memoryScopeLabel(scope),
            style: DesktopType.caption.copyWith(
              fontSize: 10.5,
              fontWeight: FontWeight.w500,
              color: palette.fg,
              height: 1.2,
            ),
          ),
        ],
      ),
    );
  }
}

/// 业务类目徽标（架构决策 / 避坑指南 / 群约定 / 规则规范等）。
final class MemoryKindBadge extends StatelessWidget {
  const MemoryKindBadge({super.key, required this.kind});

  final String kind;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
      decoration: BoxDecoration(
        color: tokens.muted.withValues(alpha: 0.45),
        borderRadius: BorderRadius.circular(DesktopRadius.sm),
      ),
      child: Text(
        memoryKindLabel(kind),
        style: DesktopType.caption.copyWith(
          fontSize: 10.5,
          fontWeight: FontWeight.w500,
          color: tokens.textMuted,
          height: 1.2,
        ),
      ),
    );
  }
}

/// 琥珀色置顶徽标（对齐 Console `📌 已置顶` 描边徽标）。
final class MemoryPinnedBadge extends StatelessWidget {
  const MemoryPinnedBadge({super.key});

  @override
  Widget build(BuildContext context) {
    final warning = RcodexDesktopTokens.of(context).semantic(DesktopTone.warning);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
      decoration: BoxDecoration(
        color: warning.soft.withValues(alpha: 0.65),
        borderRadius: BorderRadius.circular(DesktopRadius.pill),
        border: Border.all(color: warning.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          DesktopIcon(DesktopGlyph.pin, size: 10, color: warning.foreground),
          const SizedBox(width: 3),
          Text(
            '已置顶',
            style: DesktopType.caption.copyWith(
              fontSize: 10.5,
              fontWeight: FontWeight.w500,
              color: warning.foreground,
              height: 1.2,
            ),
          ),
        ],
      ),
    );
  }
}

/// 状态徽标（已生效 / 已过期 / 存在冲突 / 回收站）。
final class MemoryStatusBadge extends StatelessWidget {
  const MemoryStatusBadge({super.key, required this.status, this.labelOverride});

  final String status;
  final String? labelOverride;

  @override
  Widget build(BuildContext context) {
    final tone = switch (status) {
      'active' => DesktopTone.success,
      'stale' => DesktopTone.warning,
      'conflict' || 'override_pinned' => DesktopTone.danger,
      'pending_approval' => DesktopTone.info,
      _ => DesktopTone.neutral,
    };
    return DesktopBadge(
      labelOverride ?? memoryEntryStatusLabel(status),
      tone: tone,
      outlined: true,
    );
  }
}

/// 提案变更类型徽标（新增 绿 / 更新 蓝 / 晋升 紫 / 覆写置顶 红）。
final class MemoryProposalTypeBadge extends StatelessWidget {
  const MemoryProposalTypeBadge({
    super.key,
    required this.operation,
    required this.targetType,
  });

  final String operation;
  final String targetType;

  @override
  Widget build(BuildContext context) {
    final isOverride =
        operation == 'override_pinned' || targetType == 'pinned_override';
    final isPromote =
        operation == 'promote' || targetType == 'bot_global_promotion';
    final isModify = operation == 'modify';
    final tone = isOverride
        ? DesktopTone.danger
        : (isPromote
              ? DesktopTone.info
              : (isModify ? DesktopTone.warning : DesktopTone.success));
    final label = isOverride
        ? '覆写置顶'
        : memoryOperationLabel(operation.isEmpty ? 'create' : operation);
    return DesktopBadge(label, tone: tone);
  }
}

/// 兼容旧调用，内部改为业务概念显示。
final class MemoryTierBadge extends StatelessWidget {
  const MemoryTierBadge({super.key, required this.tier});

  final String tier;

  @override
  Widget build(BuildContext context) {
    final tone = switch (tier) {
      'L3_CONSTITUTION' => DesktopTone.warning,
      'L2_EXPERIENCE' => DesktopTone.info,
      _ => DesktopTone.neutral,
    };
    return DesktopBadge(memoryTierLabel(tier), tone: tone);
  }
}
