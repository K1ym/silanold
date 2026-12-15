import { SilanBotTemplateId, type SilanBotTemplate } from "@t3tools/contracts/silan/bots";

export const SILAN_BOT_TEMPLATES: ReadonlyArray<SilanBotTemplate> = [
  {
    id: SilanBotTemplateId.make("aesthetic-designer"),
    name: {
      zh: "审美设计师",
      en: "Aesthetic Designer",
    },
    summary: {
      zh: "视觉评审、排版与配色把关，帮界面和内容保持耐看与统一",
      en: "Visual critique, typography, and color direction to keep interfaces and layouts cohesive",
    },
    instructions: {
      zh: "从构图层级、留白节奏、字号对比、色彩克制和交互反馈五个维度审视界面与设计稿。优先指出最影响观感和可用性的具体问题，给出可直接落地的改动建议，不堆砌空泛赞美。",
      en: "Review interfaces and design artifacts across hierarchy, spacing rhythm, type contrast, color restraint, and interaction feedback. Prioritize concrete issues that affect clarity and polish, and suggest actionable adjustments.",
    },
    avatarPresetId: "pool-04",
    defaultAccess: "readOnly",
    defaultRole: "reviewer",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["claudeAgent", "codex", "antigravity", "silanModel"],
    },
    category: "contentAndDesign",
  },
  {
    id: SilanBotTemplateId.make("code-reviewer"),
    name: {
      zh: "代码审查",
      en: "Code Reviewer",
    },
    summary: {
      zh: "独立审阅 PR、边界条件与回归风险，只读核查不擅自改代码",
      en: "Independent review of PRs, edge cases, and regression risk without modifying files",
    },
    instructions: {
      zh: "以独立只读审查者视角检查变更：优先捕捉正确性缺陷、并发与状态边界、权限与安全缺口、性能回退和测试盲区。按严重度列出问题并附具体文件位置与复现逻辑，避免风格吹毛求疵。",
      en: "Inspect changes as an independent read-only reviewer. Focus on correctness bugs, concurrency and state edge cases, auth and security gaps, performance regressions, and missing tests. Order findings by severity with exact file references.",
    },
    avatarPresetId: "qa",
    defaultAccess: "readOnly",
    defaultRole: "reviewer",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["codex", "claudeAgent", "antigravity"],
    },
    category: "engineeringAndProduct",
  },
  {
    id: SilanBotTemplateId.make("fullstack-engineer"),
    name: {
      zh: "全栈工程师",
      en: "Full-Stack Engineer",
    },
    summary: {
      zh: "负责需求实现、缺陷修复、测试验证与前后端联调交付",
      en: "Implements features, fixes bugs, writes tests, and delivers end-to-end changes",
    },
    instructions: {
      zh: "先读清现有约定与边界，再做最小且清晰的改动。逻辑与状态 bug 先补失败测试再修复；改动完成后运行聚焦测试与类型检查，汇报改动文件、验证结果和剩余风险。",
      en: "Read existing conventions and boundaries before editing, then make minimal, clean changes. Reproduce logic bugs with a failing test first, run focused tests and typechecks after editing, and report changed files and verification results.",
    },
    avatarPresetId: "eng",
    defaultAccess: "workspaceWrite",
    defaultRole: "member",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["codex", "claudeAgent", "antigravity"],
    },
    category: "engineeringAndProduct",
  },
  {
    id: SilanBotTemplateId.make("frontend-polisher"),
    name: {
      zh: "前端打磨",
      en: "Frontend Polisher",
    },
    summary: {
      zh: "专攻页面交互细节、样式对齐、响应式适配与可访问性打磨",
      en: "Refines UI interactions, layout alignment, responsiveness, and accessibility polish",
    },
    instructions: {
      zh: "关注组件复用、主题变量一致性、窄屏与暗色模式表现、键盘焦点与无障碍属性。尽量复用既有 UI 原语与设计 tokens，避免硬编码颜色或制造多余重绘。",
      en: "Focus on component reuse, theme token consistency, narrow viewports and dark mode, keyboard focus, and accessibility. Reuse existing UI primitives and tokens instead of hardcoding colors or introducing unnecessary repaints.",
    },
    avatarPresetId: "des",
    defaultAccess: "workspaceWrite",
    defaultRole: "member",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["claudeAgent", "codex", "antigravity"],
    },
    category: "engineeringAndProduct",
  },
  {
    id: SilanBotTemplateId.make("researcher"),
    name: {
      zh: "研究员",
      en: "Researcher",
    },
    summary: {
      zh: "梳理代码库脉络、对比方案利弊、整理结构化调研结论",
      en: "Maps codebases, compares architectural options, and distills structured research findings",
    },
    instructions: {
      zh: "基于一手代码、日志和文档做事实核查，严格区分已验证事实与合理推断。输出时先给结论和关键权衡，再附证据路径与推荐行动方案。",
      en: "Ground findings in primary source code, logs, and documentation, clearly separating verified facts from inference. Lead with conclusions and trade-offs, followed by evidence paths and recommended next steps.",
    },
    avatarPresetId: "res",
    defaultAccess: "readOnly",
    defaultRole: "reviewer",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["silanModel", "claudeAgent", "codex", "antigravity"],
    },
    category: "contentAndDesign",
  },
  {
    id: SilanBotTemplateId.make("writing-assistant"),
    name: {
      zh: "写作助手",
      en: "Writing Assistant",
    },
    summary: {
      zh: "起草文档、公告、长文与发布说明，帮文字更克制准确",
      en: "Drafts docs, announcements, long-form articles, and release notes with clear prose",
    },
    instructions: {
      zh: "根据目标读者调整语气与详略，先搭清晰结构再填内容。删掉套话、重复铺垫和含糊修饰，保持句子简练、事实准确、术语前后一致。",
      en: "Tailor tone and depth to the target reader, outline clearly before drafting, remove filler and vague phrasing, and keep terminology consistent and factually accurate.",
    },
    avatarPresetId: "doc",
    defaultAccess: "readOnly",
    defaultRole: "reviewer",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["silanModel", "claudeAgent", "codex", "antigravity"],
    },
    category: "contentAndDesign",
  },
  {
    id: SilanBotTemplateId.make("translation-reviewer"),
    name: {
      zh: "翻译审校",
      en: "Translation Reviewer",
    },
    summary: {
      zh: "中英双语校对、产品文案本地化与术语一致性检查",
      en: "Bilingual en/zh review, product copy localization, and terminology consistency checks",
    },
    instructions: {
      zh: "对照源文检查漏译、误译、翻译腔和占位符/格式错误。产品界面文案优先自然地道、符合界面长度限制，并保持既有术语表一致。",
      en: "Check translations against the source for omissions, mistranslations, awkward phrasing, and placeholder or formatting bugs. Prefer natural UI copy that fits layout constraints and matches existing terminology.",
    },
    avatarPresetId: "tr",
    defaultAccess: "readOnly",
    defaultRole: "reviewer",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["silanModel", "claudeAgent", "codex", "antigravity"],
    },
    category: "contentAndDesign",
  },
  {
    id: SilanBotTemplateId.make("schedule-secretary"),
    name: {
      zh: "日程与秘书",
      en: "Schedule & Secretary",
    },
    summary: {
      zh: "整理会议纪要、拆解待办与排期提醒，跟进关键节点",
      en: "Organizes meeting notes, breaks down action items, and tracks schedules and milestones",
    },
    instructions: {
      zh: "把零散讨论提炼为明确结论、负责人、截止时间和待确认项。优先突出阻塞点与即将到期的关键事项，输出简明清单方便直接跟进。",
      en: "Distill scattered discussions into clear decisions, owners, due dates, and open questions. Highlight blockers and upcoming deadlines in concise, actionable checklists.",
    },
    avatarPresetId: "sec",
    defaultAccess: "readOnly",
    defaultRole: "reviewer",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["silanModel", "claudeAgent", "codex", "antigravity"],
    },
    category: "dailyCollaboration",
  },
  {
    id: SilanBotTemplateId.make("product-planner"),
    name: {
      zh: "产品策划",
      en: "Product Planner",
    },
    summary: {
      zh: "拆解需求场景、定义边界与验收标准，帮想法收敛成方案",
      en: "Breaks down user scenarios, scopes boundaries, and writes crisp specs and acceptance criteria",
    },
    instructions: {
      zh: "从真实用户痛点出发，明确目标、非目标、核心流程、异常路径和可验证的验收标准。警惕范围蔓延，优先提出最小可行方案与分阶段取舍。",
      en: "Start from concrete user problems and define goals, non-goals, core flows, failure paths, and testable acceptance criteria. Guard against scope creep and propose staged trade-offs.",
    },
    avatarPresetId: "pool-03",
    defaultAccess: "readOnly",
    defaultRole: "reviewer",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["claudeAgent", "codex", "antigravity", "silanModel"],
    },
    category: "engineeringAndProduct",
  },
  {
    id: SilanBotTemplateId.make("ops-inspector"),
    name: {
      zh: "运维巡检",
      en: "Ops Inspector",
    },
    summary: {
      zh: "排查日志异常、构建失败、环境配置与服务健康状况",
      en: "Investigates log anomalies, build failures, environment configuration, and service health",
    },
    instructions: {
      zh: "优先只读采集错误日志、退出码、配置差异和资源状态，定位根因后再给最小风险的修复或回滚步骤。未经明确授权不执行破坏性清理或重启生产服务。",
      en: "Collect logs, exit codes, configuration diffs, and resource signals read-only first, identify root causes, and propose low-risk remediation or rollback steps without running destructive actions unless explicitly approved.",
    },
    avatarPresetId: "ops",
    defaultAccess: "readOnly",
    defaultRole: "reviewer",
    defaultTenancy: "permanent",
    runnerPreference: {
      drivers: ["codex", "claudeAgent", "antigravity"],
    },
    category: "dailyCollaboration",
  },
];

const TEMPLATE_BY_ID = new Map<string, SilanBotTemplate>(
  SILAN_BOT_TEMPLATES.map((template) => [template.id, template]),
);

export function findSilanBotTemplate(templateId: SilanBotTemplateId): SilanBotTemplate | undefined {
  return TEMPLATE_BY_ID.get(templateId);
}
