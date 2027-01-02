(function () {
  "use strict";

  var MAX_TEMPLATE_BYTES = 128 * 1024;
  var PREVIEW_DEBOUNCE_MS = 240;

  var I18N = {
    zh: {
      pageTitle: "协作群克隆",
      pageSubtitle: "导出脱敏群配置模板，或在本机与跨机快速克隆重建协作群",
      tabExport: "导出模板",
      tabImport: "导入 / 克隆",
      refresh: "刷新",
      exportGroupLabel: "选择源协作群",
      exportFormatLabel: "输出格式",
      fmtMarkdown: "可读文本",
      fmtJson: "JSON 模板",
      copy: "一键复制",
      download: "下载文件",
      useForClone: "以此模板克隆",
      noGroups: "暂无可导出的协作群，请先创建一个协作群。",
      sanitizedClean: "已脱敏校验：未检测到路径、内网地址或密钥泄露",
      sanitizedCount: function (n) { return "已自动脱敏 " + n + " 处敏感字段"; },
      findingsSummary: function (n) { return "查看脱敏明细（" + n + " 项）"; },
      copiedOk: "已复制到剪贴板",
      downloadedOk: function (name) { return "已开始下载 " + name; },
      srcLocal: "从本机群克隆",
      srcJson: "粘贴 / 上传 JSON",
      cloneSourceLabel: "选择本机源协作群",
      loadSource: "载入源群配置",
      jsonInputLabel: "粘贴脱敏模板 JSON（上限 128 KiB）",
      jsonPlaceholder: "粘贴 rcodex.botgroup-template JSON 内容…",
      uploadJson: "上传 .json",
      parseJson: "解析模板",
      fileTooLarge: "文件大小超过 128 KiB 上限，请精简后重试。",
      jsonEmpty: "请先粘贴或上传模板 JSON。",
      jsonInvalid: "JSON 格式无效，请检查内容后重试。",
      basicTitle: "目标协作群配置",
      targetNameLabel: "新协作群名称",
      targetDescLabel: "群简介",
      policyModeLabel: "权限策略模式",
      policyShadow: "shadow（推荐，仅审计对比）",
      policyEnforced: "enforced（强制按显式权限执行）",
      nameConflictHint: function (s) { return "群名称已存在，建议修改为：" + s; },
      membersTitle: "成员与模型映射",
      reuseAll: "全部复用匹配 Bot",
      createAll: "全部新建独立 Bot",
      applyDefaultModel: "未匹配项套用默认模型",
      noProvidersAvailable: "本机暂无可用模型源，请先在模型设置页启用至少一个模型源。",
      modeCreate: "新建独立 Bot",
      modeReuse: "复用现有 Bot",
      botNameLabel: "新建名称",
      reuseBotLabel: "选择现有 Bot",
      disabledBotTag: " [已停用]",
      providerLabel: "模型源",
      modelLabel: "模型",
      effortLabel: "推理档位",
      effortDefault: "跟随默认",
      selectPlaceholder: "请选择…",
      statusReused: "复用现有",
      statusMatched: "已匹配",
      statusFallback: "已降级",
      statusNeedsSelection: "待选模型",
      highRiskTag: "含高危权限",
      missingSkillsPrefix: "本机缺少技能（将自动跳过）：",
      capacityText: function (c) {
        return "协作群 " + c.groupsCurrent + "/" + c.groupsLimit + " · 智能体 " + c.botsCurrent + " (+" + c.willCreateBots + ")/" + c.botsLimit;
      },
      submitSummary: function (createCount, reuseCount) {
        return "将新建 " + createCount + " 名、复用 " + reuseCount + " 名智能体";
      },
      resetImport: "清空草稿",
      submitImport: "确认创建协作群",
      submitting: "创建中…",
      confirmTitle: "确认创建协作群",
      confirmBtn: "确认创建",
      confirmDesc: function (name, createCount, reuseCount, policyMode, highRisk) {
        var base = "将在本机创建协作群「" + name + "」（新建 " + createCount + " 名、复用 " + reuseCount + " 名智能体，权限模式：" + policyMode + "）。";
        if (highRisk) {
          base += "\n注意：模板包含高危权限能力（推送分支/建 PR/生产发布），请确认成员映射无误。";
        }
        return base;
      },
      importDoneTitle: "协作群已创建",
      importDoneDesc: "所有成员配置已落盘生效，可在协作群列表中立即使用。",
      metaGroupName: "协作群名称",
      metaGroupId: "协作群 ID",
      metaCreatedBots: "新建智能体",
      metaReusedBots: "复用智能体",
      metaPolicy: "权限模式",
      cloneAnother: "继续克隆其他群",
      loading: "加载中…",
      previewChecking: "正在预检配置…",
      defaultAppliedOk: "已为未匹配成员套用默认模型",
      errGeneric: "操作失败，请稍后重试",
    },
    en: {
      pageTitle: "Group Cloner",
      pageSubtitle: "Export sanitized group templates and clone or rebuild groups locally or across machines",
      tabExport: "Export Template",
      tabImport: "Import / Clone",
      refresh: "Refresh",
      exportGroupLabel: "Source Group",
      exportFormatLabel: "Format",
      fmtMarkdown: "Readable Text",
      fmtJson: "JSON Template",
      copy: "Copy",
      download: "Download",
      useForClone: "Clone from Template",
      noGroups: "No groups available to export yet.",
      sanitizedClean: "Sanitized: no host paths, private IPs, or secrets detected",
      sanitizedCount: function (n) { return "Redacted " + n + " sensitive item(s)"; },
      findingsSummary: function (n) { return "View redaction details (" + n + ")"; },
      copiedOk: "Copied to clipboard",
      downloadedOk: function (name) { return "Download started: " + name; },
      srcLocal: "Clone Local Group",
      srcJson: "Paste / Upload JSON",
      cloneSourceLabel: "Local Source Group",
      loadSource: "Load Source Group",
      jsonInputLabel: "Paste Sanitized Template JSON (max 128 KiB)",
      jsonPlaceholder: "Paste rcodex.botgroup-template JSON…",
      uploadJson: "Upload .json",
      parseJson: "Parse Template",
      fileTooLarge: "File exceeds the 128 KiB limit.",
      jsonEmpty: "Paste or upload a template JSON first.",
      jsonInvalid: "Invalid JSON syntax. Please check and retry.",
      basicTitle: "Target Group Settings",
      targetNameLabel: "New Group Name",
      targetDescLabel: "Description",
      policyModeLabel: "Capability Policy Mode",
      policyShadow: "shadow (recommended, audit only)",
      policyEnforced: "enforced (strict capability check)",
      nameConflictHint: function (s) { return "Group name already exists. Suggested: " + s; },
      membersTitle: "Members & Model Mapping",
      reuseAll: "Reuse Matched Bots",
      createAll: "Recreate All Bots",
      applyDefaultModel: "Apply Default to Unmatched",
      noProvidersAvailable: "No enabled model provider found. Enable a provider in Settings first.",
      modeCreate: "Create New Bot",
      modeReuse: "Reuse Existing Bot",
      botNameLabel: "New Bot Name",
      reuseBotLabel: "Existing Bot",
      disabledBotTag: " [Disabled]",
      providerLabel: "Provider",
      modelLabel: "Model",
      effortLabel: "Reasoning Effort",
      effortDefault: "Default",
      selectPlaceholder: "Select…",
      statusReused: "Reused",
      statusMatched: "Matched",
      statusFallback: "Downgraded",
      statusNeedsSelection: "Select Model",
      highRiskTag: "High-risk caps",
      missingSkillsPrefix: "Missing local skills (skipped): ",
      capacityText: function (c) {
        return "Groups " + c.groupsCurrent + "/" + c.groupsLimit + " · Bots " + c.botsCurrent + " (+" + c.willCreateBots + ")/" + c.botsLimit;
      },
      submitSummary: function (createCount, reuseCount) {
        return "Will create " + createCount + " bot(s), reuse " + reuseCount + " bot(s)";
      },
      resetImport: "Clear Draft",
      submitImport: "Create Group",
      submitting: "Creating…",
      confirmTitle: "Confirm Group Creation",
      confirmBtn: "Create Group",
      confirmDesc: function (name, createCount, reuseCount, policyMode, highRisk) {
        var base = 'Create group "' + name + '" (create ' + createCount + ", reuse " + reuseCount + " bots; policy: " + policyMode + ").";
        if (highRisk) {
          base += "\nNote: Template includes high-risk capabilities (push/PR/production deploy). Verify member mappings carefully.";
        }
        return base;
      },
      importDoneTitle: "Group Created",
      importDoneDesc: "All members are saved and ready to use in the Groups list.",
      metaGroupName: "Group Name",
      metaGroupId: "Group ID",
      metaCreatedBots: "Created Bots",
      metaReusedBots: "Reused Bots",
      metaPolicy: "Policy Mode",
      cloneAnother: "Clone Another Group",
      loading: "Loading…",
      previewChecking: "Validating configuration…",
      defaultAppliedOk: "Applied default model to unmatched members",
      errGeneric: "Operation failed. Please retry.",
    },
  };

  var state = {
    lang: "zh",
    activeTab: "export",
    groups: [],
    resources: null,
    exportGroupId: "",
    exportFormat: "markdown",
    exportData: null,
    importSourceMode: "local",
    template: null,
    groupName: "",
    groupDesc: "",
    policyMode: "shadow",
    memberPlans: [],
    preview: null,
    previewLoading: false,
    submitting: false,
    clientRequestId: "",
    previewTimer: null,
    previewSeq: 0,
  };

  function tr() {
    return state.lang === "en" ? I18N.en : I18N.zh;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function nextRequestId() {
    return "cloner-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function resetRequestId() {
    state.clientRequestId = nextRequestId();
  }

  function applyTheme(theme, tokens) {
    document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
    if (tokens && typeof tokens === "object") {
      Object.keys(tokens).forEach(function (k) {
        if (k.indexOf("--") === 0 && typeof tokens[k] === "string") {
          document.documentElement.style.setProperty(k, tokens[k]);
        }
      });
    }
  }

  function showGlobalBanner(msg) {
    var el = $("global-banner");
    if (!msg) {
      el.classList.add("is-hidden");
      el.textContent = "";
      return;
    }
    el.textContent = msg;
    el.classList.remove("is-hidden");
  }

  function applyStaticCopy() {
    var t = tr();
    document.title = t.pageTitle;
    $("page-title").textContent = t.pageTitle;
    $("page-subtitle").textContent = t.pageSubtitle;
    $("tab-export").textContent = t.tabExport;
    $("tab-import").textContent = t.tabImport;
    $("btn-refresh").textContent = t.refresh;
    $("lbl-export-group").textContent = t.exportGroupLabel;
    $("lbl-export-format").textContent = t.exportFormatLabel;
    $("fmt-markdown").textContent = t.fmtMarkdown;
    $("fmt-json").textContent = t.fmtJson;
    $("btn-copy-export").textContent = t.copy;
    $("btn-download-export").textContent = t.download;
    $("btn-use-for-clone").textContent = t.useForClone;
    $("export-empty").textContent = t.noGroups;

    $("src-local").textContent = t.srcLocal;
    $("src-json").textContent = t.srcJson;
    $("lbl-clone-source").textContent = t.cloneSourceLabel;
    $("btn-load-source").textContent = t.loadSource;
    $("lbl-json-input").textContent = t.jsonInputLabel;
    $("import-json-textarea").placeholder = t.jsonPlaceholder;
    $("btn-upload-json").textContent = t.uploadJson;
    $("btn-parse-json").textContent = t.parseJson;

    $("sec-basic-title").textContent = t.basicTitle;
    $("lbl-target-name").textContent = t.targetNameLabel;
    $("lbl-target-desc").textContent = t.targetDescLabel;
    $("lbl-policy-mode").textContent = t.policyModeLabel;
    var policySelect = $("target-policy-mode");
    policySelect.options[0].textContent = t.policyShadow;
    policySelect.options[1].textContent = t.policyEnforced;

    $("sec-members-title").textContent = t.membersTitle;
    $("btn-reuse-all").textContent = t.reuseAll;
    $("btn-create-all").textContent = t.createAll;
    $("btn-apply-default-model").textContent = t.applyDefaultModel;
    $("btn-reset-import").textContent = t.resetImport;
    $("btn-submit-import").textContent = state.submitting ? t.submitting : t.submitImport;

    $("success-title").textContent = t.importDoneTitle;
    $("success-desc").textContent = t.importDoneDesc;
    $("btn-clone-another").textContent = t.cloneAnother;
  }

  function switchTab(tab) {
    state.activeTab = tab;
    var isExport = tab === "export";
    $("tab-export").classList.toggle("is-active", isExport);
    $("tab-export").setAttribute("aria-selected", String(isExport));
    $("tab-import").classList.toggle("is-active", !isExport);
    $("tab-import").setAttribute("aria-selected", String(!isExport));
    $("view-export").classList.toggle("is-hidden", !isExport);
    $("view-import").classList.toggle("is-hidden", isExport);
  }

  function switchSourceMode(mode) {
    state.importSourceMode = mode;
    var isLocal = mode === "local";
    $("src-local").classList.toggle("is-active", isLocal);
    $("src-json").classList.toggle("is-active", !isLocal);
    $("import-local-box").classList.toggle("is-hidden", !isLocal);
    $("import-json-box").classList.toggle("is-hidden", isLocal);
  }

  function populateGroupSelects() {
    var selects = [$("export-group-select"), $("clone-source-select")];
    selects.forEach(function (sel) {
      var prev = sel.value;
      sel.textContent = "";
      if (state.groups.length === 0) {
        var opt = document.createElement("option");
        opt.value = "";
        opt.textContent = tr().noGroups;
        sel.appendChild(opt);
        sel.disabled = true;
        return;
      }
      sel.disabled = false;
      state.groups.forEach(function (g) {
        var opt = document.createElement("option");
        opt.value = g.id;
        opt.textContent = g.name + " (" + g.memberCount + ")";
        sel.appendChild(opt);
      });
      if (prev && state.groups.some(function (g) { return g.id === prev; })) {
        sel.value = prev;
      } else {
        sel.value = state.groups[0].id;
      }
    });
    $("btn-load-source").disabled = state.groups.length === 0;
  }

  function renderExportView() {
    var t = tr();
    if (state.groups.length === 0) {
      $("export-empty").classList.remove("is-hidden");
      $("export-result").classList.add("is-hidden");
      return;
    }
    $("export-empty").classList.add("is-hidden");
    if (!state.exportData) {
      $("export-result").classList.add("is-hidden");
      return;
    }
    $("export-result").classList.remove("is-hidden");

    var isMd = state.exportFormat === "markdown";
    $("fmt-markdown").classList.toggle("is-active", isMd);
    $("fmt-json").classList.toggle("is-active", !isMd);

    var badge = $("export-sanitize-badge");
    var count = (state.exportData.sanitization && state.exportData.sanitization.redactedCount) || 0;
    badge.textContent = count > 0 ? t.sanitizedCount(count) : t.sanitizedClean;
    badge.className = "badge " + (count > 0 ? "badge-warn" : "badge-ok");

    var findings = (state.exportData.sanitization && state.exportData.sanitization.findings) || [];
    var box = $("export-findings-box");
    var list = $("export-findings-list");
    list.textContent = "";
    if (findings.length > 0) {
      box.classList.remove("is-hidden");
      $("export-findings-summary").textContent = t.findingsSummary(findings.length);
      findings.forEach(function (f) {
        var li = document.createElement("li");
        li.textContent = "[" + f.field + "] " + f.suggestion + (f.matchPreview ? " (" + f.matchPreview + ")" : "");
        list.appendChild(li);
      });
    } else {
      box.classList.add("is-hidden");
    }

    $("export-preview").textContent = isMd
      ? state.exportData.markdownText
      : JSON.stringify(state.exportData.template, null, 2);
  }

  function safeFilenameBase(name) {
    var cleaned = String(name || "botgroup")
      .trim()
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
      .replace(/^\.+|\.+$/g, "")
      .replace(/\s+/g, "-")
      .slice(0, 48);
    return cleaned || "botgroup";
  }

  async function loadExportForGroup(groupId) {
    if (!groupId) {
      state.exportData = null;
      renderExportView();
      return;
    }
    state.exportGroupId = groupId;
    try {
      showGlobalBanner("");
      state.exportData = await window.rcodex.botgroups.exportTemplate(groupId);
      renderExportView();
    } catch (err) {
      showGlobalBanner((err && err.message) || tr().errGeneric);
    }
  }

  function findProvider(providerConfigId) {
    if (!state.resources || !Array.isArray(state.resources.providers)) return null;
    return state.resources.providers.find(function (p) {
      return p.providerConfigId === providerConfigId;
    }) || null;
  }

  function defaultLocalSelection() {
    if (!state.resources || !Array.isArray(state.resources.providers) || state.resources.providers.length === 0) {
      return null;
    }
    var prov = state.resources.providers[0];
    var modelId = prov.defaultModel || (prov.models[0] && prov.models[0].id) || undefined;
    var modelObj = prov.models.find(function (m) { return m.id === modelId; });
    return {
      provider: prov.provider,
      providerConfigId: prov.providerConfigId,
      model: modelId,
      reasoningEffort: (modelObj && modelObj.defaultEffort) || null,
    };
  }

  function autoSelectionForTemplateMember(m) {
    if (!state.resources || !Array.isArray(state.resources.providers)) return undefined;
    var providers = state.resources.providers;
    var desiredProvider = m.bot && m.bot.provider;
    var desiredModel = m.bot && m.bot.model;
    var desiredEffort = m.bot ? m.bot.reasoningEffort : undefined;
    if (!desiredProvider) return undefined;
    var matched = providers.find(function (p) {
      if (p.provider !== desiredProvider) return false;
      if (!desiredModel) return true;
      return p.models.length === 0 || p.models.some(function (x) { return x.id === desiredModel; });
    });
    if (!matched) return undefined;
    var chosenModel = desiredModel || matched.defaultModel || (matched.models[0] && matched.models[0].id);
    if (chosenModel && matched.models.length > 0 && !matched.models.some(function (x) { return x.id === chosenModel; })) {
      return undefined;
    }
    return {
      provider: matched.provider,
      providerConfigId: matched.providerConfigId,
      model: chosenModel,
      reasoningEffort: desiredEffort !== undefined ? desiredEffort : null,
    };
  }

  function loadTemplateIntoEditor(template, preferReuse) {
    state.template = template;
    state.groupName = (template.group && template.group.name) || "";
    state.groupDesc = (template.group && template.group.description) || "";
    state.policyMode = "shadow";
    resetRequestId();

    var existingBots = (state.resources && state.resources.existingBots) || [];
    var usedReuse = new Set();

    state.memberPlans = (template.members || []).map(function (m) {
      var hintId = m.bot && m.bot.sourceBotIdHint;
      var matchedBot = preferReuse && hintId
        ? existingBots.find(function (b) { return b.id === hintId && !usedReuse.has(b.id); })
        : null;
      if (matchedBot) {
        usedReuse.add(matchedBot.id);
        return {
          handle: m.handle,
          role: m.role,
          mode: "reuse",
          reuseBotId: matchedBot.id,
          botName: (m.bot && m.bot.name) || m.handle,
          modelSelection: autoSelectionForTemplateMember(m),
        };
      }
      return {
        handle: m.handle,
        role: m.role,
        mode: "create",
        reuseBotId: "",
        botName: (m.bot && m.bot.name) || m.handle,
        modelSelection: autoSelectionForTemplateMember(m),
      };
    });

    $("import-success").classList.add("is-hidden");
    $("import-editor").classList.remove("is-hidden");
    $("submit-error").classList.add("is-hidden");
    $("target-group-name").value = state.groupName;
    $("target-group-desc").value = state.groupDesc;
    $("target-policy-mode").value = state.policyMode;

    renderMemberCards();
    runPreviewImmediate(true);
  }

  function buildOverridesPayload() {
    return {
      groupName: state.groupName,
      description: state.groupDesc,
      capabilityPolicyMode: state.policyMode,
      memberPlans: state.memberPlans.map(function (p) {
        if (p.mode === "reuse") {
          return {
            handle: p.handle,
            mode: "reuse",
            reuseBotId: p.reuseBotId || undefined,
          };
        }
        return {
          handle: p.handle,
          mode: "create",
          botName: p.botName,
          modelSelection: p.modelSelection,
        };
      }),
    };
  }

  function schedulePreview() {
    resetRequestId();
    $("submit-error").classList.add("is-hidden");
    state.previewLoading = true;
    renderPreviewSummary();
    if (state.previewTimer) clearTimeout(state.previewTimer);
    state.previewTimer = setTimeout(function () {
      runPreviewImmediate(false);
    }, PREVIEW_DEBOUNCE_MS);
  }

  async function runPreviewImmediate(adoptSuggestedNameIfConflict) {
    if (!state.template) return;
    var seq = ++state.previewSeq;
    state.previewLoading = true;
    renderPreviewSummary();

    try {
      var res = await window.rcodex.botgroups.previewImport({
        template: state.template,
        overrides: buildOverridesPayload(),
      });
      if (seq !== state.previewSeq) return;

      if (adoptSuggestedNameIfConflict && res.groupNameConflict && res.suggestedGroupName) {
        state.groupName = res.suggestedGroupName;
        $("target-group-name").value = state.groupName;
        var res2 = await window.rcodex.botgroups.previewImport({
          template: state.template,
          overrides: buildOverridesPayload(),
        });
        if (seq !== state.previewSeq) return;
        state.preview = res2;
      } else {
        state.preview = res;
      }

      // 仅在草稿已有 modelSelection 且服务端执行了降级时同步 reasoningEffort，避免覆盖用户显式清空项
      if (state.preview && Array.isArray(state.preview.memberResolutions)) {
        state.preview.memberResolutions.forEach(function (mr) {
          var plan = state.memberPlans.find(function (p) { return p.handle === mr.handle; });
          if (plan && plan.mode === "create" && plan.modelSelection && mr.resolvedModel) {
            plan.modelSelection.reasoningEffort = mr.resolvedModel.reasoningEffort !== undefined
              ? mr.resolvedModel.reasoningEffort
              : null;
          }
        });
      }

      state.previewLoading = false;
      patchMemberCardsFromPreview();
      renderPreviewSummary();
    } catch (err) {
      if (seq !== state.previewSeq) return;
      state.previewLoading = false;
      state.preview = null;
      var errEl = $("preview-errors");
      errEl.textContent = (err && err.message) || tr().errGeneric;
      errEl.classList.remove("is-hidden");
      $("btn-submit-import").disabled = true;
    }
  }

  function renderStatusBadgesInto(holder, res) {
    var t = tr();
    holder.textContent = "";
    if (!res) return;
    var stBadge = document.createElement("span");
    var stClass = "badge";
    var stText = t.statusMatched;
    if (res.mappingStatus === "reused") {
      stClass = "badge badge-ok";
      stText = t.statusReused;
    } else if (res.mappingStatus === "matched") {
      stClass = "badge badge-ok";
      stText = t.statusMatched;
    } else if (res.mappingStatus === "fallback") {
      stClass = "badge badge-warn";
      stText = t.statusFallback;
    } else if (res.mappingStatus === "needs_selection") {
      stClass = "badge badge-err";
      stText = t.statusNeedsSelection;
    }
    stBadge.className = stClass;
    stBadge.textContent = stText;
    holder.appendChild(stBadge);

    if (res.highRiskCapabilities && res.highRiskCapabilities.length > 0) {
      var hrBadge = document.createElement("span");
      hrBadge.className = "badge badge-warn";
      hrBadge.textContent = t.highRiskTag;
      holder.appendChild(hrBadge);
    }
  }

  function renderMemberNotesInto(noteEl, res) {
    var t = tr();
    noteEl.textContent = "";
    var notes = [];
    if (res && Array.isArray(res.warnings)) {
      notes = notes.concat(res.warnings);
    }
    if (res && Array.isArray(res.missingSkills) && res.missingSkills.length > 0) {
      notes.push(t.missingSkillsPrefix + res.missingSkills.join(", "));
    }
    if (notes.length === 0) {
      noteEl.classList.add("is-hidden");
      return;
    }
    noteEl.classList.remove("is-hidden");
    notes.forEach(function (n) {
      var p = document.createElement("div");
      p.textContent = n;
      noteEl.appendChild(p);
    });
  }

  /** 按节点原地增量更新成员卡片状态徽章、告警与降级档位，保留输入框焦点与中文 IME 组合态。 */
  function patchMemberCardsFromPreview() {
    var container = $("member-list");
    var cards = container.querySelectorAll(".member-card");
    if (cards.length !== state.memberPlans.length) {
      renderMemberCards();
      return;
    }
    var resolutions = (state.preview && state.preview.memberResolutions) || [];
    for (var i = 0; i < cards.length; i += 1) {
      var card = cards[i];
      var handle = card.dataset.handle;
      var plan = state.memberPlans[i];
      if (!plan || plan.handle !== handle) {
        renderMemberCards();
        return;
      }
      var res = resolutions.find(function (r) { return r.handle === handle; });
      card.classList.toggle("has-issue", Boolean(res && res.mappingStatus === "needs_selection"));

      var badgeHolder = card.querySelector(".member-status-badges");
      if (badgeHolder) renderStatusBadgesInto(badgeHolder, res);

      var noteEl = card.querySelector(".member-notes");
      if (noteEl) renderMemberNotesInto(noteEl, res);

      if (plan.mode === "create" && plan.modelSelection) {
        var effortSel = card.querySelector('select[data-field="effort"]');
        var nextEffort = plan.modelSelection.reasoningEffort || "";
        if (effortSel && document.activeElement !== effortSel && effortSel.value !== nextEffort) {
          effortSel.value = nextEffort;
        }
      }
    }
  }

  function renderMemberCards() {
    var t = tr();
    var container = $("member-list");
    container.textContent = "";
    var providers = (state.resources && state.resources.providers) || [];
    var existingBots = (state.resources && state.resources.existingBots) || [];
    var resolutions = (state.preview && state.preview.memberResolutions) || [];

    state.memberPlans.forEach(function (plan, idx) {
      var res = resolutions.find(function (r) { return r.handle === plan.handle; });
      var card = document.createElement("div");
      card.className = "member-card" + (res && res.mappingStatus === "needs_selection" ? " has-issue" : "");
      card.dataset.handle = plan.handle;

      // Header
      var head = document.createElement("div");
      head.className = "member-head";

      var ident = document.createElement("div");
      ident.className = "member-ident";

      var handleSpan = document.createElement("span");
      handleSpan.className = "member-handle";
      handleSpan.textContent = "@" + plan.handle;
      ident.appendChild(handleSpan);

      var roleBadge = document.createElement("span");
      roleBadge.className = "badge badge-info";
      roleBadge.textContent = plan.role;
      ident.appendChild(roleBadge);

      var badgeHolder = document.createElement("span");
      badgeHolder.className = "member-status-badges";
      renderStatusBadgesInto(badgeHolder, res);
      ident.appendChild(badgeHolder);

      head.appendChild(ident);

      // Mode segmented control
      var modeSeg = document.createElement("div");
      modeSeg.className = "segmented";

      var btnCreate = document.createElement("button");
      btnCreate.type = "button";
      btnCreate.className = "seg-btn" + (plan.mode === "create" ? " is-active" : "");
      btnCreate.textContent = t.modeCreate;
      btnCreate.addEventListener("click", function () {
        if (plan.mode === "create") return;
        plan.mode = "create";
        renderMemberCards();
        schedulePreview();
      });

      var btnReuse = document.createElement("button");
      btnReuse.type = "button";
      btnReuse.className = "seg-btn" + (plan.mode === "reuse" ? " is-active" : "");
      btnReuse.textContent = t.modeReuse;
      btnReuse.disabled = existingBots.length === 0;
      btnReuse.addEventListener("click", function () {
        if (plan.mode === "reuse") return;
        plan.mode = "reuse";
        if (!plan.reuseBotId && existingBots.length > 0) {
          plan.reuseBotId = existingBots[0].id;
        }
        renderMemberCards();
        schedulePreview();
      });

      modeSeg.appendChild(btnCreate);
      modeSeg.appendChild(btnReuse);
      head.appendChild(modeSeg);
      card.appendChild(head);

      // Controls grid
      var controls = document.createElement("div");
      controls.className = "member-controls";

      if (plan.mode === "reuse") {
        var fReuse = document.createElement("div");
        fReuse.className = "field";
        var lReuse = document.createElement("label");
        lReuse.textContent = t.reuseBotLabel;
        var sReuse = document.createElement("select");
        var phOpt = document.createElement("option");
        phOpt.value = "";
        phOpt.textContent = t.selectPlaceholder;
        sReuse.appendChild(phOpt);
        existingBots.forEach(function (b) {
          var o = document.createElement("option");
          o.value = b.id;
          o.textContent =
            b.name
            + (b.enabled === false ? t.disabledBotTag : "")
            + " (" + b.provider + (b.model ? " / " + b.model : "") + ")";
          sReuse.appendChild(o);
        });
        sReuse.value = plan.reuseBotId || "";
        sReuse.addEventListener("change", function () {
          plan.reuseBotId = sReuse.value;
          schedulePreview();
        });
        fReuse.appendChild(lReuse);
        fReuse.appendChild(sReuse);
        controls.appendChild(fReuse);
      } else {
        // Bot name
        var fName = document.createElement("div");
        fName.className = "field";
        var lName = document.createElement("label");
        lName.textContent = t.botNameLabel;
        var iName = document.createElement("input");
        iName.type = "text";
        iName.maxLength = 64;
        iName.value = plan.botName;
        iName.addEventListener("input", function () {
          plan.botName = iName.value;
          schedulePreview();
        });
        fName.appendChild(lName);
        fName.appendChild(iName);
        controls.appendChild(fName);

        // Provider select
        var fProv = document.createElement("div");
        fProv.className = "field";
        var lProv = document.createElement("label");
        lProv.textContent = t.providerLabel;
        var sProv = document.createElement("select");
        var pOpt0 = document.createElement("option");
        pOpt0.value = "";
        pOpt0.textContent = t.selectPlaceholder;
        sProv.appendChild(pOpt0);
        providers.forEach(function (p) {
          var o = document.createElement("option");
          o.value = p.providerConfigId;
          o.textContent = p.displayName + " (" + p.provider + ")";
          sProv.appendChild(o);
        });
        var curProvId = (plan.modelSelection && plan.modelSelection.providerConfigId) || "";
        sProv.value = curProvId;
        var activeProv = findProvider(curProvId);

        sProv.addEventListener("change", function () {
          var nextProv = findProvider(sProv.value);
          if (!nextProv) {
            plan.modelSelection = undefined;
          } else {
            var nextModelId = nextProv.defaultModel || (nextProv.models[0] && nextProv.models[0].id);
            var nextModelObj = nextProv.models.find(function (m) { return m.id === nextModelId; });
            plan.modelSelection = {
              provider: nextProv.provider,
              providerConfigId: nextProv.providerConfigId,
              model: nextModelId,
              reasoningEffort: (nextModelObj && nextModelObj.defaultEffort) || null,
            };
          }
          renderMemberCards();
          schedulePreview();
        });
        fProv.appendChild(lProv);
        fProv.appendChild(sProv);
        controls.appendChild(fProv);

        // Model select
        var fModel = document.createElement("div");
        fModel.className = "field";
        var lModel = document.createElement("label");
        lModel.textContent = t.modelLabel;
        var sModel = document.createElement("select");
        var mOpt0 = document.createElement("option");
        mOpt0.value = "";
        mOpt0.textContent = t.selectPlaceholder;
        sModel.appendChild(mOpt0);
        var modelList = activeProv ? activeProv.models : [];
        modelList.forEach(function (m) {
          var o = document.createElement("option");
          o.value = m.id;
          o.textContent = m.label || m.id;
          sModel.appendChild(o);
        });
        var curModelId = (plan.modelSelection && plan.modelSelection.model) || "";
        sModel.value = curModelId;
        sModel.disabled = !activeProv;
        sModel.addEventListener("change", function () {
          if (!activeProv) return;
          var chosen = activeProv.models.find(function (m) { return m.id === sModel.value; });
          plan.modelSelection = {
            provider: activeProv.provider,
            providerConfigId: activeProv.providerConfigId,
            model: sModel.value || undefined,
            reasoningEffort: (chosen && chosen.defaultEffort) || null,
          };
          renderMemberCards();
          schedulePreview();
        });
        fModel.appendChild(lModel);
        fModel.appendChild(sModel);
        controls.appendChild(fModel);

        // Effort select (only enabled when model supports efforts)
        var chosenModelObj = modelList.find(function (m) { return m.id === curModelId; });
        var efforts = (chosenModelObj && chosenModelObj.supportedReasoningEfforts) || [];
        var fEffort = document.createElement("div");
        fEffort.className = "field";
        var lEffort = document.createElement("label");
        lEffort.textContent = t.effortLabel;
        var sEffort = document.createElement("select");
        sEffort.dataset.field = "effort";
        var eOpt0 = document.createElement("option");
        eOpt0.value = "";
        eOpt0.textContent = t.effortDefault;
        sEffort.appendChild(eOpt0);
        efforts.forEach(function (ef) {
          var o = document.createElement("option");
          o.value = ef;
          o.textContent = ef;
          sEffort.appendChild(o);
        });
        sEffort.value = (plan.modelSelection && plan.modelSelection.reasoningEffort) || "";
        sEffort.disabled = efforts.length === 0;
        sEffort.addEventListener("change", function () {
          if (!plan.modelSelection) return;
          plan.modelSelection.reasoningEffort = sEffort.value || null;
          schedulePreview();
        });
        fEffort.appendChild(lEffort);
        fEffort.appendChild(sEffort);
        controls.appendChild(fEffort);
      }

      card.appendChild(controls);

      // Member-specific warnings/missing skills (always mounted for in-place incremental patching)
      var noteEl = document.createElement("div");
      noteEl.className = "member-notes is-hidden";
      renderMemberNotesInto(noteEl, res);
      card.appendChild(noteEl);

      card.dataset.index = String(idx);
      container.appendChild(card);
    });
  }

  function renderPreviewSummary() {
    var t = tr();
    var p = state.preview;

    var nameHint = $("target-name-hint");
    if (p && p.groupNameConflict) {
      nameHint.textContent = t.nameConflictHint(p.suggestedGroupName);
      nameHint.classList.remove("is-hidden");
    } else {
      nameHint.classList.add("is-hidden");
      nameHint.textContent = "";
    }

    var meter = $("capacity-meter");
    if (p && p.capacity) {
      meter.textContent = t.capacityText(p.capacity);
    } else if (state.resources) {
      meter.textContent = t.capacityText({
        groupsCurrent: state.resources.existingGroupNames.length,
        groupsLimit: state.resources.limits.maxGroups,
        botsCurrent: state.resources.existingBots.length,
        botsLimit: state.resources.limits.maxBots,
        willCreateBots: 0,
      });
    }

    var errBox = $("preview-errors");
    errBox.textContent = "";
    var blockingErrors = (p && Array.isArray(p.errors)) ? p.errors.slice() : [];
    if (p && p.groupNameConflict) {
      blockingErrors.unshift(t.nameConflictHint(p.suggestedGroupName));
    }
    if (blockingErrors.length > 0) {
      var ulErr = document.createElement("ul");
      blockingErrors.forEach(function (msg) {
        var li = document.createElement("li");
        li.textContent = msg;
        ulErr.appendChild(li);
      });
      errBox.appendChild(ulErr);
      errBox.classList.remove("is-hidden");
    } else {
      errBox.classList.add("is-hidden");
    }

    var warnBox = $("preview-warnings");
    warnBox.textContent = "";
    var warns = (p && Array.isArray(p.warnings)) ? p.warnings : [];
    if (warns.length > 0) {
      var ulWarn = document.createElement("ul");
      warns.forEach(function (msg) {
        var li = document.createElement("li");
        li.textContent = msg;
        ulWarn.appendChild(li);
      });
      warnBox.appendChild(ulWarn);
      warnBox.classList.remove("is-hidden");
    } else {
      warnBox.classList.add("is-hidden");
    }

    var createCount = state.memberPlans.filter(function (x) { return x.mode === "create"; }).length;
    var reuseCount = state.memberPlans.length - createCount;
    $("submit-summary").textContent = state.previewLoading
      ? t.previewChecking
      : t.submitSummary(createCount, reuseCount);

    var submitBtn = $("btn-submit-import");
    submitBtn.textContent = state.submitting ? t.submitting : t.submitImport;
    submitBtn.disabled = state.submitting || state.previewLoading || !p || !p.valid || p.groupNameConflict;
  }

  function renderSuccessCard(result) {
    var t = tr();
    $("import-editor").classList.add("is-hidden");
    $("import-success").classList.remove("is-hidden");

    var dl = $("success-meta");
    dl.textContent = "";
    var items = [
      [t.metaGroupName, (result.group && result.group.name) || state.groupName],
      [t.metaGroupId, (result.group && result.group.id) || "-"],
      [t.metaCreatedBots, String((result.createdBots && result.createdBots.length) || 0)],
      [t.metaReusedBots, String((result.reusedBotIds && result.reusedBotIds.length) || 0)],
      [t.metaPolicy, (result.group && result.group.capabilityPolicyMode) || state.policyMode],
    ];
    items.forEach(function (pair) {
      var div = document.createElement("div");
      div.className = "meta-item";
      var dt = document.createElement("dt");
      dt.textContent = pair[0];
      var dd = document.createElement("dd");
      dd.textContent = pair[1];
      div.appendChild(dt);
      div.appendChild(dd);
      dl.appendChild(div);
    });

    var warnEl = $("success-warnings");
    warnEl.textContent = "";
    if (result.warnings && result.warnings.length > 0) {
      var ul = document.createElement("ul");
      result.warnings.forEach(function (w) {
        var li = document.createElement("li");
        li.textContent = w;
        ul.appendChild(li);
      });
      warnEl.appendChild(ul);
      warnEl.classList.remove("is-hidden");
    } else {
      warnEl.classList.add("is-hidden");
    }
  }

  async function refreshAll() {
    showGlobalBanner("");
    try {
      var results = await Promise.all([
        window.rcodex.botgroups.list(),
        window.rcodex.botgroups.getCloneResources(),
      ]);
      state.groups = Array.isArray(results[0]) ? results[0] : [];
      state.resources = results[1] || null;
      populateGroupSelects();
      renderPreviewSummary();
      if (state.groups.length > 0) {
        var targetId = state.exportGroupId && state.groups.some(function (g) { return g.id === state.exportGroupId; })
          ? state.exportGroupId
          : state.groups[0].id;
        $("export-group-select").value = targetId;
        await loadExportForGroup(targetId);
      } else {
        state.exportData = null;
        renderExportView();
      }
    } catch (err) {
      showGlobalBanner((err && err.message) || tr().errGeneric);
    }
  }

  function bindEvents() {
    $("tab-export").addEventListener("click", function () { switchTab("export"); });
    $("tab-import").addEventListener("click", function () { switchTab("import"); });
    $("btn-refresh").addEventListener("click", function () { void refreshAll(); });

    $("export-group-select").addEventListener("change", function (ev) {
      void loadExportForGroup(ev.target.value);
    });
    $("fmt-markdown").addEventListener("click", function () {
      state.exportFormat = "markdown";
      renderExportView();
    });
    $("fmt-json").addEventListener("click", function () {
      state.exportFormat = "json";
      renderExportView();
    });

    $("btn-copy-export").addEventListener("click", async function () {
      if (!state.exportData) return;
      var text = state.exportFormat === "markdown"
        ? state.exportData.markdownText
        : JSON.stringify(state.exportData.template, null, 2);
      try {
        await window.rcodex.ui.copyText(text);
        await window.rcodex.ui.notify({ level: "success", message: tr().copiedOk });
      } catch (err) {
        await window.rcodex.ui.notify({ level: "error", message: (err && err.message) || tr().errGeneric });
      }
    });

    $("btn-download-export").addEventListener("click", async function () {
      if (!state.exportData) return;
      var isMd = state.exportFormat === "markdown";
      var base = safeFilenameBase(state.exportData.template && state.exportData.template.group && state.exportData.template.group.name);
      var filename = base + "-template." + (isMd ? "md" : "json");
      var content = isMd
        ? state.exportData.markdownText
        : JSON.stringify(state.exportData.template, null, 2);
      try {
        await window.rcodex.ui.downloadFile({
          filename: filename,
          content: content,
          mimeType: isMd ? "text/markdown" : "application/json",
        });
        await window.rcodex.ui.notify({ level: "success", message: tr().downloadedOk(filename) });
      } catch (err) {
        await window.rcodex.ui.notify({ level: "error", message: (err && err.message) || tr().errGeneric });
      }
    });

    $("btn-use-for-clone").addEventListener("click", function () {
      if (!state.exportData || !state.exportData.template) return;
      switchTab("import");
      switchSourceMode("local");
      loadTemplateIntoEditor(state.exportData.template, true);
    });

    $("src-local").addEventListener("click", function () { switchSourceMode("local"); });
    $("src-json").addEventListener("click", function () { switchSourceMode("json"); });

    $("btn-load-source").addEventListener("click", async function () {
      var groupId = $("clone-source-select").value;
      if (!groupId) return;
      try {
        showGlobalBanner("");
        var exported = await window.rcodex.botgroups.exportTemplate(groupId);
        loadTemplateIntoEditor(exported.template, true);
      } catch (err) {
        showGlobalBanner((err && err.message) || tr().errGeneric);
      }
    });

    $("btn-upload-json").addEventListener("click", function () {
      $("import-file-input").value = "";
      $("import-file-input").click();
    });

    $("import-file-input").addEventListener("change", function (ev) {
      var file = ev.target.files && ev.target.files[0];
      if (!file) return;
      if (file.size > MAX_TEMPLATE_BYTES) {
        showGlobalBanner(tr().fileTooLarge);
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        showGlobalBanner("");
        $("import-json-textarea").value = typeof reader.result === "string" ? reader.result : "";
        parseJsonFromTextarea();
      };
      reader.readAsText(file, "utf-8");
    });

    $("btn-parse-json").addEventListener("click", parseJsonFromTextarea);

    $("target-group-name").addEventListener("input", function (ev) {
      state.groupName = ev.target.value;
      schedulePreview();
    });
    $("target-group-desc").addEventListener("input", function (ev) {
      state.groupDesc = ev.target.value;
      schedulePreview();
    });
    $("target-policy-mode").addEventListener("change", function (ev) {
      state.policyMode = ev.target.value === "enforced" ? "enforced" : "shadow";
      schedulePreview();
    });

    $("btn-reuse-all").addEventListener("click", function () {
      var existingBots = (state.resources && state.resources.existingBots) || [];
      var used = new Set();
      state.memberPlans.forEach(function (plan) {
        var tplMember = state.template && state.template.members.find(function (m) { return m.handle === plan.handle; });
        var hintId = tplMember && tplMember.bot && tplMember.bot.sourceBotIdHint;
        var matched = hintId && existingBots.find(function (b) { return b.id === hintId && !used.has(b.id); });
        if (matched) {
          used.add(matched.id);
          plan.mode = "reuse";
          plan.reuseBotId = matched.id;
        }
      });
      renderMemberCards();
      schedulePreview();
    });

    $("btn-create-all").addEventListener("click", function () {
      state.memberPlans.forEach(function (plan) {
        plan.mode = "create";
      });
      renderMemberCards();
      schedulePreview();
    });

    $("btn-apply-default-model").addEventListener("click", function () {
      var def = defaultLocalSelection();
      if (!def) {
        showGlobalBanner(tr().noProvidersAvailable);
        return;
      }
      var resolutions = (state.preview && state.preview.memberResolutions) || [];
      state.memberPlans.forEach(function (plan) {
        if (plan.mode !== "create") return;
        var res = resolutions.find(function (r) { return r.handle === plan.handle; });
        if (!plan.modelSelection || (res && res.mappingStatus === "needs_selection")) {
          plan.modelSelection = {
            provider: def.provider,
            providerConfigId: def.providerConfigId,
            model: def.model,
            reasoningEffort: def.reasoningEffort,
          };
        }
      });
      renderMemberCards();
      schedulePreview();
      void window.rcodex.ui.notify({ level: "info", message: tr().defaultAppliedOk });
    });

    $("btn-reset-import").addEventListener("click", function () {
      state.template = null;
      state.memberPlans = [];
      state.preview = null;
      $("import-editor").classList.add("is-hidden");
      $("import-success").classList.add("is-hidden");
      $("submit-error").classList.add("is-hidden");
    });

    $("btn-clone-another").addEventListener("click", function () {
      state.template = null;
      state.memberPlans = [];
      state.preview = null;
      $("import-success").classList.add("is-hidden");
      $("import-editor").classList.add("is-hidden");
      void refreshAll();
    });

    $("btn-submit-import").addEventListener("click", async function () {
      if (state.submitting || state.previewLoading || !state.template || !state.preview || !state.preview.valid) return;
      var t = tr();
      var createCount = state.memberPlans.filter(function (x) { return x.mode === "create"; }).length;
      var reuseCount = state.memberPlans.length - createCount;

      // 在拉起二次确认前即上锁，防止确认框期间双击重入；任意异常均在 catch/finally 复位
      state.submitting = true;
      $("submit-error").classList.add("is-hidden");
      renderPreviewSummary();

      try {
        var confirmed = await window.rcodex.ui.confirm({
          title: t.confirmTitle,
          description: t.confirmDesc(
            state.groupName,
            createCount,
            reuseCount,
            state.policyMode,
            Boolean(state.preview.hasHighRiskCapabilities),
          ),
          confirmText: t.confirmBtn,
        });
        if (!confirmed) {
          state.submitting = false;
          renderPreviewSummary();
          return;
        }

        if (!state.clientRequestId) resetRequestId();
        var result = await window.rcodex.botgroups.importTemplate({
          template: state.template,
          overrides: buildOverridesPayload(),
          clientRequestId: state.clientRequestId,
          confirmedByUser: true,
        });
        state.submitting = false;
        resetRequestId();
        renderSuccessCard(result);
        void window.rcodex.ui.notify({ level: "success", message: t.importDoneTitle });
        void refreshAll();
      } catch (err) {
        state.submitting = false;
        // 保留全部草稿与 clientRequestId，支持原地安全重试
        var errBox = $("submit-error");
        errBox.textContent = (err && err.message) || t.errGeneric;
        errBox.classList.remove("is-hidden");
        renderPreviewSummary();
      }
    });
  }

  function parseJsonFromTextarea() {
    var t = tr();
    var raw = $("import-json-textarea").value.trim();
    if (!raw) {
      showGlobalBanner(t.jsonEmpty);
      return;
    }
    if (new Blob([raw]).size > MAX_TEMPLATE_BYTES) {
      showGlobalBanner(t.fileTooLarge);
      return;
    }
    try {
      var parsed = JSON.parse(raw);
      showGlobalBanner("");
      loadTemplateIntoEditor(parsed, false);
    } catch (_err) {
      showGlobalBanner(t.jsonInvalid);
    }
  }

  async function init() {
    bindEvents();
    var ctx = await window.rcodex.ui.getContext();
    state.lang = ctx && /^en/i.test(String(ctx.locale || "")) ? "en" : "zh";
    applyTheme((ctx && ctx.theme) || "light", ctx && ctx.themeTokens);
    applyStaticCopy();

    window.rcodex.events.on("theme.changed", function (payload) {
      if (payload && typeof payload === "object") {
        applyTheme(payload.theme, payload.themeTokens);
      }
    });

    await refreshAll();
  }

  void init();
})();
