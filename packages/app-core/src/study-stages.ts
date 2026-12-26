import type { StudyStageId } from "@kaoyan-open/kernel-schema";

export interface StudyStageConfig {
  id: StudyStageId;
  code: string;
  label: string;
  summary: string;
  primaryActions: Array<{ label: string; href: string; hint: string }>;
  collapsibleTip: string;
}

export const STUDY_STAGES: StudyStageConfig[] = [
  {
    id: "stage0_school",
    code: "阶段 0",
    label: "择校与范围核对",
    summary: "先选定报考年度、考试代码与参考书目，弄清楚哪些范围已经核实、哪些只能按学科通用准备。",
    primaryActions: [
      { label: "核对考试范围与依据", href: "/study", hint: "查看已核 / 通用 / 缺证三种状态" },
      { label: "管理内容包", href: "/tools", hint: "接入正式资料库" },
    ],
    collapsibleTip: "「官方明确不指定书目」和「暂未查到」会分开标记；往年书目只做参考，不会冒充当年要求。",
  },
  {
    id: "stage1_reading",
    code: "阶段 1",
    label: "一轮纸书伴读",
    summary: "边读书边看 3 分钟速查与 1 分钟微检，读不懂的地方一键标记卡壳，之后会优先安排相关练习。",
    primaryActions: [
      { label: "看速查与微检", href: "/study", hint: "标记卡壳不影响正式掌握度" },
      { label: "合上书试一题", href: "/practice", hint: "随时可以闭卷试答" },
    ],
    collapsibleTip: "阅读卡壳和选择题微检只作为关注提醒，不会改变主观题的正式掌握度。",
  },
  {
    id: "stage2_notes",
    code: "阶段 2",
    label: "笔记整理与对照",
    summary: "记下自己的原话，并与考点清单对照差异，避免考前再从头抄一遍。",
    primaryActions: [
      { label: "整理本地笔记", href: "/study", hint: "删除后旧备份也不会让它复活" },
      { label: "闭卷练漏点题", href: "/practice", hint: "检验自己是否真的会写" },
    ],
    collapsibleTip: "删除的笔记会留下删除记录，以后导入较早的备份时，已删笔记不会意外复活。",
  },
  {
    id: "stage3_practice",
    code: "阶段 3",
    label: "分章闭卷刷题",
    summary: "闭卷完整作答或写提纲，逐点核对后，漏掉的要点会自动安排在第 6–9 天换一道题复测。",
    primaryActions: [
      { label: "开始闭卷练习", href: "/practice", hint: "支持完整作答、提纲与分印" },
      { label: "查看复盘", href: "/review", hint: "自主复习与换题复测分开记录" },
      { label: "打印 A4 题答分册", href: "/practice/print", hint: "题册与答案册分开打印" },
    ],
    collapsibleTip: "同一题目每天只有第一次无提示闭卷作答计入正式掌握度；看过答案后的补写记作辅助练习。",
  },
  {
    id: "stage4_recite",
    code: "阶段 4",
    label: "抽背与 A4 默写",
    summary: "打印 A4 题册离线默写，写完扫卷面二维码找到对应题目和采分点，纸上和电脑上的进度合在一起。",
    primaryActions: [
      { label: "生成 A4 默写题册", href: "/practice/print", hint: "只含题干与定位码" },
      { label: "扫码核对", href: "/qr", hint: "完全离线，失效时可本地手查" },
    ],
    collapsibleTip: "二维码只包含题目与采分点的定位信息，不含答案，也不含任何个人身份。",
  },
  {
    id: "stage5_sprint",
    code: "阶段 5",
    label: "模考与考前冲刺",
    summary: "聚焦重要但还没补回的要点，按「再写一次 / 扫一眼 / 可暂缓」三张短清单压缩考前整理时间。",
    primaryActions: [
      { label: "查看考前清单", href: "/review", hint: "按重要程度与未补回排序" },
      { label: "生成 A4 止血题册", href: "/practice/print?filter=rewrite", hint: "只印高重要未补回漏点" },
    ],
    collapsibleTip: "任务积压时可以暂停新题、今天只做 2 项或重排并撤销，不会把没做完记成错误。",
  },
  {
    id: "stage6_retest",
    code: "阶段 6",
    label: "复试与跨考季继承",
    summary: "复试口述记录与换题复测分开保存；跨考季可以先备份，再重新选择考试范围。",
    primaryActions: [
      { label: "导出学习备份", href: "/tools", hint: "含版本清单、删除记录与 Markdown" },
      { label: "回看历史薄弱点", href: "/review", hint: "可追溯原答与修订" },
    ],
    collapsibleTip: "复试口述与换题复测各自记账，不会互相覆盖。",
  },
];

export function getStageConfig(stageId: string): StudyStageConfig {
  return STUDY_STAGES.find((s) => s.id === stageId) ?? STUDY_STAGES[3];
}
