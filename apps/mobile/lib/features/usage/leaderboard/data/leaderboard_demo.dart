import '../../../../l10n/app_text.dart';
import 'package:rcodex_protocol/models/leaderboard_board.dart';
import 'package:rcodex_protocol/models/leaderboard_honors.dart';
import 'package:rcodex_protocol/models/leaderboard_settings.dart';

/// 演示模式下的本地只读排行榜快照（严禁触发任何网络请求）。
class LeaderboardDemoFixtures {
  const LeaderboardDemoFixtures._();

  static UsageReportSettingsModel usageReportSettings() {
    return const UsageReportSettingsModel(
      enabled: true,
      lockedByEnv: false,
      tokenReportIntervalMinutes: 360,
      lastReportedAt: '2026-12-26T08:00:00.000Z',
    );
  }

  static LeaderboardRankStatusModel _demoRankStatus() {
    return const LeaderboardRankStatusModel(
      tierId: 'tier_grandmaster_vermilion',
      tierName: '宗师',
      rolling7dTokens: 486000000,
      percentileTop: 2.4,
      nextTierId: 'tier_singularity_gold',
      nextTierName: '奇点',
      nextTierGapTokens: 114000000,
      warning: null,
      freeze: LeaderboardRankFreezeModel(
        active: false,
        remainingMs: 0,
        quotaRemaining: 2,
        quotaTotal: 2,
      ),
      seasonHistory: <LeaderboardSeasonHistoryEntryModel>[
        LeaderboardSeasonHistoryEntryModel(
          month: '2026-12',
          peakTierId: 'tier_grandmaster_vermilion',
          peakTierName: '宗师',
        ),
        LeaderboardSeasonHistoryEntryModel(
          month: '2026-11',
          peakTierId: 'tier_chief_obsidian',
          peakTierName: '首席',
        ),
      ],
    );
  }

  static LeaderboardBoardModel board({
    LeaderboardPeriod period = LeaderboardPeriod.today,
    int page = 1,
  }) {
    final multiplier = switch (period) {
      LeaderboardPeriod.today => 1,
      LeaderboardPeriod.week => 6,
      LeaderboardPeriod.all => 24,
    };
    final windowLabel = switch (period) {
      LeaderboardPeriod.today => '今日',
      LeaderboardPeriod.week => '近 7 天',
      LeaderboardPeriod.all => '历史总计',
    };
    final rows = <LeaderboardRowModel>[
      LeaderboardRowModel(
        rank: 1,
        isMe: false,
        rankTierId: 'tier_singularity_gold',
        rankTierName: '奇点',
        rankWarning: false,
        identity: const LeaderboardIdentityModel(
          displayName: '林深见鹿',
          avatarMode: LeaderboardAvatarMode.defaultAvatar,
        ),
        heldCrownIds: const <String>['crown_daily_sovereign'],
        totalTokens: 142000000 * multiplier,
        cacheHitRate: 0.81,
        streakDays: 34,
        equippedBadges: const <LeaderboardBadgeSummaryModel>[
          LeaderboardBadgeSummaryModel(id: 'mastery_forge', name: '算力熔炉', stage: 5),
          LeaderboardBadgeSummaryModel(id: 'challenge_triple_crown', name: '日榜三连冠'),
        ],
      ),
      LeaderboardRowModel(
        rank: 2,
        isMe: false,
        rankTierId: 'tier_grandmaster_vermilion',
        rankTierName: '宗师',
        rankWarning: false,
        identity: const LeaderboardIdentityModel(
          displayName: 'NovaArchitect',
          avatarMode: LeaderboardAvatarMode.defaultAvatar,
        ),
        heldCrownIds: const <String>['crown_efficiency_apex'],
        totalTokens: 118000000 * multiplier,
        cacheHitRate: 0.86,
        streakDays: 21,
        equippedBadges: const <LeaderboardBadgeSummaryModel>[
          LeaderboardBadgeSummaryModel(id: 'mastery_cache_alchemy', name: '缓存炼金', stage: 4),
        ],
      ),
      LeaderboardRowModel(
        rank: 3,
        isMe: true,
        rankTierId: 'tier_grandmaster_vermilion',
        rankTierName: '宗师',
        rankWarning: false,
        identity: const LeaderboardIdentityModel(
          displayName: '演示开发者',
          avatarMode: LeaderboardAvatarMode.defaultAvatar,
        ),
        heldCrownIds: const <String>['crown_eternal_torch'],
        totalTokens: 96000000 * multiplier,
        cacheHitRate: 0.74,
        streakDays: 16,
        equippedBadges: const <LeaderboardBadgeSummaryModel>[
          LeaderboardBadgeSummaryModel(id: 'mastery_forge', name: '算力熔炉', stage: 3),
          LeaderboardBadgeSummaryModel(id: 'mastery_stellar_streak', name: '恒星连胜', stage: 2),
          LeaderboardBadgeSummaryModel(id: 'challenge_efficiency_prodigy', name: '效率奇才'),
        ],
      ),
      LeaderboardRowModel(
        rank: 4,
        isMe: false,
        rankTierId: 'tier_chief_obsidian',
        rankTierName: '首席',
        rankWarning: true,
        identity: const LeaderboardIdentityModel(
          displayName: '极客老周',
          avatarMode: LeaderboardAvatarMode.defaultAvatar,
        ),
        heldCrownIds: const <String>[],
        totalTokens: 74000000 * multiplier,
        cacheHitRate: 0.38,
        streakDays: 8,
        equippedBadges: const <LeaderboardBadgeSummaryModel>[
          LeaderboardBadgeSummaryModel(id: 'mastery_burst', name: '极限爆发', stage: 2),
        ],
      ),
    ];

    return LeaderboardBoardModel(
      period: period,
      windowLabel: windowLabel,
      updatedAt: '2026-12-26T09:00:00.000Z',
      totalParticipants: 312,
      publicCount: rows.length,
      maxTokensInBoard: rows.first.totalTokens,
      page: page.clamp(1, 1),
      pageSize: 20,
      items: rows,
      me: LeaderboardMeModel(
        publicOptIn: true,
        rank: 3,
        beatPercent: 97.6,
        gapToAbove: 22000000 * multiplier,
        rankStatus: _demoRankStatus(),
        identity: rows[2].identity,
        heldCrownIds: rows[2].heldCrownIds,
        totalTokens: rows[2].totalTokens,
        cacheHitRate: rows[2].cacheHitRate,
        streakDays: rows[2].streakDays,
        equippedBadges: rows[2].equippedBadges,
      ),
      crowns: const <LeaderboardCrownItemModel>[
        LeaderboardCrownItemModel(
          id: 'crown_daily_sovereign',
          name: '当日算力王冠',
          seats: 1,
          ruleText: '当日有效 Token 总量全服第一',
          holders: <LeaderboardCrownHolderModel>[
            LeaderboardCrownHolderModel(
              slot: 1,
              identity: LeaderboardIdentityModel(
                displayName: '林深见鹿',
                avatarMode: LeaderboardAvatarMode.defaultAvatar,
              ),
              isMe: false,
              metricValue: 142000000,
              metricLabel: '142M',
            ),
          ],
          myHistory: LeaderboardCrownHistoryModel(
            holding: false,
            heldCount: 2,
            bestDays: 2,
            gapToSeatLabel: '46M',
          ),
        ),
        LeaderboardCrownItemModel(
          id: 'crown_weekly_consul',
          name: '周榜执政官',
          seats: 3,
          ruleText: '本周累计有效 Token 前三席',
          holders: <LeaderboardCrownHolderModel>[
            LeaderboardCrownHolderModel(
              slot: 1,
              identity: LeaderboardIdentityModel(
                displayName: '林深见鹿',
                avatarMode: LeaderboardAvatarMode.defaultAvatar,
              ),
              isMe: false,
              metricValue: 852000000,
              metricLabel: '852M',
            ),
          ],
          myHistory: LeaderboardCrownHistoryModel(
            holding: true,
            heldCount: 1,
            bestDays: 5,
          ),
        ),
        LeaderboardCrownItemModel(
          id: 'crown_efficiency_apex',
          name: '效率之巅',
          seats: 1,
          ruleText: '近 7 天高消耗区间缓存命中率第一',
          holders: <LeaderboardCrownHolderModel>[
            LeaderboardCrownHolderModel(
              slot: 1,
              identity: LeaderboardIdentityModel(
                displayName: 'NovaArchitect',
                avatarMode: LeaderboardAvatarMode.defaultAvatar,
              ),
              isMe: false,
              metricValue: 86,
              metricLabel: '86%',
            ),
          ],
        ),
        LeaderboardCrownItemModel(
          id: 'crown_eternal_torch',
          name: '不熄火炬',
          seats: 1,
          ruleText: '当前全服最长有效连胜天数',
          holders: <LeaderboardCrownHolderModel>[
            LeaderboardCrownHolderModel(
              slot: 1,
              identity: LeaderboardIdentityModel(
                displayName: '演示开发者',
                avatarMode: LeaderboardAvatarMode.defaultAvatar,
              ),
              isMe: true,
              metricValue: 16,
              metricLabel: '16 天',
            ),
          ],
          myHistory: LeaderboardCrownHistoryModel(
            holding: true,
            heldCount: 1,
            bestDays: 16,
          ),
        ),
      ],
      lostCrowns: const <LeaderboardLostCrownEventModel>[],
      telemetryEnabled: true,
      lockedByEnv: false,
      tokenReportIntervalMinutes: 360,
      lastSyncedAt: '2026-12-26T08:50:00.000Z',
      syncCooldownRemainingSec: 0,
    );
  }

  static LeaderboardBadgeShowcaseModel showcase() {
    List<LeaderboardMasteryStageModel> stages(int reachedStage) {
      const numerals = <String>['I', 'II', 'III', 'IV', 'V'];
      const materials = <String>['钛银', '青铜', '黑曜石', '朱砂赤金', '奇点流金'];
      return List<LeaderboardMasteryStageModel>.generate(5, (i) {
        final s = i + 1;
        return LeaderboardMasteryStageModel(
          stage: s,
          numeral: numerals[i],
          target: s * 100,
          targetLabel: '${s * 100}M',
          materialName: materials[i],
          reached: s <= reachedStage,
        );
      });
    }

    return LeaderboardBadgeShowcaseModel(
      version: 3,
      unlockedCount: 6,
      equippedIds: const <String>[
        'mastery_forge',
        'mastery_stellar_streak',
        'challenge_efficiency_prodigy',
      ],
      masteryTotalStages: 25,
      masteryUnlockedStages: 11,
      challengeTotal: 6,
      challengeUnlocked: 2,
      rankStatus: _demoRankStatus(),
      masteryBadges: <LeaderboardMasteryBadgeModel>[
        LeaderboardMasteryBadgeModel(
          id: 'mastery_forge',
          name: '算力熔炉',
          description: '累计有效 Token 消耗',
          ruleHint: '按历史总有效 Token 进阶',
          stage: 3,
          maxStage: 5,
          equipped: true,
          unlockedAt: '2026-12-10T00:00:00.000Z',
          unlockRate: 18.4,
          currentValue: 320,
          nextStageTarget: 400,
          progressRatio: 0.8,
          progressLabel: '320M / 400M → IV',
          stages: stages(3),
        ),
        LeaderboardMasteryBadgeModel(
          id: 'mastery_burst',
          name: '极限爆发',
          description: '单日峰值 Token 消耗',
          ruleHint: '单日消耗突破阶梯阈值',
          stage: 2,
          maxStage: 5,
          equipped: false,
          unlockedAt: '2026-12-12T00:00:00.000Z',
          unlockRate: 24.1,
          currentValue: 220,
          nextStageTarget: 300,
          progressRatio: 0.73,
          progressLabel: '220M / 300M → III',
          stages: stages(2),
        ),
        LeaderboardMasteryBadgeModel(
          id: 'mastery_stellar_streak',
          name: '恒星连胜',
          description: '连续活跃开发天数',
          ruleHint: '有效连胜日需当日 ≥ 100M Token',
          stage: 2,
          maxStage: 5,
          equipped: true,
          unlockedAt: '2026-12-15T00:00:00.000Z',
          unlockRate: 14.7,
          currentValue: 16,
          nextStageTarget: 30,
          progressRatio: 0.53,
          progressLabel: '16 / 30 天 → III',
          stages: stages(2),
        ),
        LeaderboardMasteryBadgeModel(
          id: 'mastery_cache_alchemy',
          name: '缓存炼金',
          description: '累计缓存命中节省',
          ruleHint: '保持高缓存命中率持续累积',
          stage: 2,
          maxStage: 5,
          equipped: false,
          unlockedAt: '2026-12-16T00:00:00.000Z',
          unlockRate: 21.0,
          currentValue: 240,
          nextStageTarget: 300,
          progressRatio: 0.8,
          progressLabel: '240M / 300M → III',
          stages: stages(2),
        ),
        LeaderboardMasteryBadgeModel(
          id: 'mastery_multicore_cmd',
          name: '多核指挥',
          description: '多会话并行协作规模',
          ruleHint: '多会话并行高效交付',
          stage: 2,
          maxStage: 5,
          equipped: false,
          unlockedAt: '2026-12-18T00:00:00.000Z',
          unlockRate: 19.3,
          currentValue: 210,
          nextStageTarget: 300,
          progressRatio: 0.7,
          progressLabel: '210 / 300 → III',
          stages: stages(2),
        ),
      ],
      challengeBadges: <LeaderboardChallengeBadgeModel>[
        LeaderboardChallengeBadgeModel(
          id: 'challenge_efficiency_prodigy',
          name: '效率奇才',
          description: '高算力下维持卓越缓存命中',
          ruleHint: '单周有效消耗达标且命中率 ≥ 75%',
          unlocked: true,
          equipped: true,
          unlockedAt: '2026-12-20T00:00:00.000Z',
          unlockRate: 9.4,
          progress: LeaderboardChallengeProgressModel(
            current: 78,
            target: 75,
            ratio: 1,
            label: '78% / 75%',
          ),
        ),
        LeaderboardChallengeBadgeModel(
          id: 'challenge_high_steady',
          name: '高能稳态',
          description: '连续 7 天稳定输出',
          ruleHint: '连续 7 天每日均达标',
          unlocked: true,
          equipped: false,
          unlockedAt: '2026-12-19T00:00:00.000Z',
          unlockRate: 12.1,
          progress: LeaderboardChallengeProgressModel(
            current: 7,
            target: 7,
            ratio: 1,
            label: AppText.current('7 / 7 天'),
          ),
        ),
        LeaderboardChallengeBadgeModel(
          id: 'challenge_triple_crown',
          name: '日榜三连冠',
          description: '连续三天蝉联日榜第一',
          ruleHint: '连续 3 日持有当日算力王冠',
          unlocked: false,
          equipped: false,
          unlockRate: 1.8,
          progress: LeaderboardChallengeProgressModel(
            current: 1,
            target: 3,
            ratio: 0.33,
            label: AppText.current('1 / 3 天'),
          ),
        ),
        LeaderboardChallengeBadgeModel(
          id: 'challenge_weekly_sovereign',
          name: '周冠霸主',
          description: '登顶本周榜首',
          ruleHint: '周结算位列第一',
          unlocked: false,
          equipped: false,
          unlockRate: 2.3,
          progress: LeaderboardChallengeProgressModel(
            current: 0,
            target: 1,
            ratio: 0,
            label: '0 / 1',
          ),
        ),
        LeaderboardChallengeBadgeModel(
          id: 'challenge_full_day_pulse',
          name: '全天脉冲',
          description: '跨时段持续稳定开发',
          ruleHint: '单日多时段均有有效产出',
          unlocked: false,
          equipped: false,
          unlockRate: 6.5,
          progress: LeaderboardChallengeProgressModel(
            current: 5,
            target: 8,
            ratio: 0.625,
            label: AppText.current('5 / 8 时段'),
          ),
        ),
        LeaderboardChallengeBadgeModel(
          id: 'challenge_tri_core_resonance',
          name: '三核共振',
          description: '多模型协同工作流',
          ruleHint: '单周高效调度三种模型',
          unlocked: false,
          equipped: false,
          unlockRate: 5.2,
          progress: LeaderboardChallengeProgressModel(
            current: 2,
            target: 3,
            ratio: 0.667,
            label: '2 / 3',
          ),
        ),
      ],
    );
  }
}
